import * as fs from 'fs';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import {
  MAX_CHARS,
  buildArgs,
  cacheKey,
  joinWavs,
  parseOutput,
  readWav,
  splitText,
} from './tts';
import type { EngineId } from './engines';
import type { PyWorker } from './py_worker';

export interface RunnerJob {
  name: string;
  text: string;
  /** WAV de referência; `null` para a voz própria do modelo ou motores sem referência. */
  ref: string | null;
  /** Transcrição da voz de referência (null quando ausente). */
  refText?: string | null;
  out: string;
}

export interface RunnerProgress {
  file: number;
  files: number;
  chunk: number;
  chunks: number;
  elapsedSec: number;
  rtf: number | null;
}

export interface RunnerResult {
  name: string;
  out: string;
  ok: boolean;
  error?: string;
  audioSec?: number;
  elapsedSec?: number;
  /** Trechos reaproveitados do cache nesta geração. */
  cachedChunks?: number;
  /** Total de trechos do job (reaproveitados do cache ou gerados agora). */
  totalChunks?: number;
}

/**
 * Motor de síntese de um trecho. `say` grava o WAV em `out` e devolve o RTF
 * real (ou null quando não medido). `cancel` interrompe o que estiver em curso.
 */
export interface Synth {
  /**
   * Prepara o motor (carrega o modelo) uma única vez, antes do primeiro trecho.
   * Opcional: o Higgs carrega por processo em cada `say`, então não implementa.
   */
  load?(): Promise<void>;
  say(
    text: string,
    ref: string | null,
    refText: string | null,
    out: string,
  ): Promise<{ rtf: number | null }>;
  /** Interrompe o que estiver em curso e resolve quando o processo sair. */
  cancel(): Promise<void>;
}

export interface HiggsSynthOptions {
  exe: string;
  model: string;
  tokenizer: string;
  spawn?: typeof spawn;
}

export interface RunnerOptions {
  synth: Synth;
  /** Modelo atual: entra na chave de cache junto com o motor. */
  model: string;
  engine: EngineId;
  cacheDir: string;
  /**
   * Ignora a leitura do cache por trecho e regenera pela voz atual,
   * sobrescrevendo o cache. Usado pela caixa "Gerar de novo, sem reaproveitar".
   */
  ignoreCache?: boolean;
}

interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  spawnError?: Error;
}

const CANCELLED = 'Cancelado.';

class CancelledError extends Error {
  constructor() {
    super(CANCELLED);
    this.name = 'CancelledError';
  }
}

function elapsedSince(startMs: number): number {
  return Math.max(0, (Date.now() - startMs) / 1000);
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Processo filho mínimo necessário para encerrar a árvore. */
interface KillableChild {
  pid?: number;
  killed: boolean;
  exitCode: number | null;
  signalCode?: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
  once?(event: string, listener: (...args: any[]) => void): unknown;
}

/** Prazo máximo para esperar a saída de um processo filho, em milissegundos. */
export const KILL_TIMEOUT_MS = 10000;

/** Resolve quando o filho sair (ou quando estourar o prazo). */
function waitForExit(child: KillableChild, timeoutMs: number): Promise<void> {
  const once = child.once;
  if (!once || hasExited(child)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    once.call(child, 'exit', finish);
    once.call(child, 'close', finish);
    once.call(child, 'error', finish);
  });
}

/**
 * Encerra o processo filho atual: no Windows mata a árvore inteira com
 * `taskkill /PID <pid> /T /F` (sem shell, janela oculta); nos demais sistemas
 * manda SIGTERM ao próprio filho. Nunca toca em outro PID. A Promise resolve
 * quando o processo sai (ou após `timeoutMs`, para não travar a saída do app).
 */
/** Terminou por código ou por sinal (no Linux, morte por sinal deixa exitCode nulo). */
export function hasExited(child: { exitCode: number | null; signalCode?: NodeJS.Signals | null }): boolean {
  return child.exitCode !== null || (child.signalCode ?? null) !== null;
}

export function killChild(
  child: KillableChild,
  platform: NodeJS.Platform = process.platform,
  spawnFn: typeof spawn = spawn,
  timeoutMs = KILL_TIMEOUT_MS,
): Promise<void> {
  if (hasExited(child)) return Promise.resolve();
  const exited = waitForExit(child, timeoutMs);
  if (platform === 'win32' && typeof child.pid === 'number') {
    const killer = spawnFn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
    });
    killer.on('error', () => undefined);
    killer.unref();
  } else {
    child.kill('SIGTERM');
  }
  return exited;
}

function outputTail(stdout: string, stderr: string): string {
  const output = (stdout + stderr).trim();
  if (!output) return '';
  return output.length > 2000 ? output.slice(-2000) : output;
}

/** Apaga arquivos de cache mais antigos que `days` dias. */
export function pruneCache(dir: string, days = 7): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }

  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = path.join(dir, entry.name);
    try {
      if (fs.statSync(file).mtimeMs < cutoff) {
        fs.unlinkSync(file);
        removed++;
      }
    } catch {
      // Arquivo concorrentemente removido ou inacessível: ignora.
    }
  }
  return removed;
}

/**
 * Grava o WAV final sem seguir link: se o destino já existir e for um link
 * simbólico, recusa; caso contrário grava num arquivo temporário na mesma
 * pasta e renomeia sobre o destino.
 */
export async function writeWavNoFollow(target: string, data: Buffer): Promise<void> {
  try {
    const stat = await fs.promises.lstat(target);
    if (stat.isSymbolicLink()) {
      throw new Error('O destino do WAV é um link simbólico; gravação recusada.');
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const dir = path.dirname(target);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fs.promises.writeFile(tmp, data);
    await fs.promises.rename(tmp, target);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** Motor Higgs: um processo `higgs_cli` por trecho. */
export class HiggsSynth implements Synth {
  private readonly exe: string;
  private readonly model: string;
  private readonly tokenizer: string;
  private readonly spawnFn: typeof spawn;
  private current: ChildProcess | null = null;

  constructor({ exe, model, tokenizer, spawn: spawnFn }: HiggsSynthOptions) {
    this.exe = exe;
    this.model = model;
    this.tokenizer = tokenizer;
    this.spawnFn = spawnFn || spawn;
  }

  async cancel(): Promise<void> {
    const child = this.current;
    if (child && child.exitCode === null && !child.killed) {
      await killChild(child);
    }
  }

  async say(
    text: string,
    ref: string | null,
    _refText: string | null,
    out: string,
  ): Promise<{ rtf: number | null }> {
    const args = buildArgs({ model: this.model, tokenizer: this.tokenizer }, ref ?? '', text, out);
    const child = await this.runChild(args);
    const tail = outputTail(child.stdout, child.stderr);

    if (child.spawnError) {
      throw new Error(
        `Falha ao executar o higgs_cli: ${child.spawnError.message}` + (tail ? `\n${tail}` : ''),
      );
    }
    if (child.code !== 0) {
      throw new Error(
        `higgs_cli terminou com código ${child.code === null ? 'desconhecido' : child.code}.` +
          (tail ? `\n${tail}` : ''),
      );
    }
    try {
      await fs.promises.stat(out);
    } catch {
      throw new Error('higgs_cli não gravou o arquivo de áudio.' + (tail ? `\n${tail}` : ''));
    }

    return { rtf: parseOutput(child.stdout).rtf };
  }

  private runChild(args: string[]): Promise<ChildResult> {
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let spawnError: Error | undefined;
      let child: ChildProcess;

      try {
        child = this.spawnFn(this.exe, args, { windowsHide: true });
      } catch (err) {
        resolve({
          code: null,
          signal: null,
          stdout,
          stderr,
          spawnError: err instanceof Error ? err : new Error(String(err)),
        });
        return;
      }

      this.current = child;
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => { stdout += chunk; });
      child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
      child.once('error', (err) => { spawnError = err; });
      child.once('close', (code, signal) => {
        if (this.current === child) this.current = null;
        resolve({ code, signal, stdout, stderr, spawnError });
      });
    });
  }
}

/**
 * Motor Python persistente (Chatterbox/Qwen/Kokoro): manda `load` (idempotente)
 * e `say` ao `PyWorker`. O RTF é `elapsed_sec / audio_sec`.
 */
export class PySynth implements Synth {
  private readonly worker: PyWorker;
  private readonly engine: EngineId;

  constructor(worker: PyWorker, engine: EngineId) {
    this.worker = worker;
    this.engine = engine;
  }

  async cancel(): Promise<void> {
    await this.worker.kill();
  }

  /** Carrega o modelo do motor no worker (o `say` repete sem custo depois). */
  async load(): Promise<void> {
    await this.worker.load(this.engine);
  }

  async say(
    text: string,
    ref: string | null,
    refText: string | null,
    out: string,
  ): Promise<{ rtf: number | null }> {
    await this.worker.load(this.engine);
    const res = await this.worker.say({ text, ref, ref_text: refText, out });
    const rtf = res.audio_sec > 0 ? res.elapsed_sec / res.audio_sec : null;
    return { rtf };
  }
}

/** Fila sequencial de geração de WAVs por um `Synth`, com cache por trecho. */
export class Runner {
  private synth: Synth;
  private model: string;
  private engine: EngineId;
  private cacheDir: string;
  private ignoreCache: boolean;
  private cancelRequested = false;

  busy = false;

  constructor({ synth, model, engine, cacheDir, ignoreCache }: RunnerOptions) {
    this.synth = synth;
    this.model = model;
    this.engine = engine;
    this.cacheDir = cacheDir;
    this.ignoreCache = Boolean(ignoreCache);
  }

  async cancel(): Promise<void> {
    this.cancelRequested = true;
    await this.synth.cancel();
  }

  async run(
    jobs: RunnerJob[],
    onProgress: (p: RunnerProgress) => void,
  ): Promise<RunnerResult[]> {
    if (this.busy) throw new Error('Runner ocupado.');

    this.busy = true;
    this.cancelRequested = false;
    const runStart = Date.now();

    try {
      await fs.promises.mkdir(this.cacheDir, { recursive: true });
      const results: RunnerResult[] = [];

      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        if (this.cancelRequested) {
          results.push({
            name: job.name,
            out: job.out,
            ok: false,
            error: CANCELLED,
            elapsedSec: elapsedSince(runStart),
          });
          continue;
        }
        results.push(await this.runJob(job, i, jobs.length, onProgress));
      }

      return results;
    } finally {
      this.cancelRequested = false;
      this.busy = false;
    }
  }

  private async runJob(
    job: RunnerJob,
    fileIndex: number,
    files: number,
    onProgress: (p: RunnerProgress) => void,
  ): Promise<RunnerResult> {
    const started = Date.now();
    try {
      if (!job.text.replace(/^\uFEFF/, '').trim()) {
        return {
          name: job.name,
          out: job.out,
          ok: false,
          error: 'Texto vazio.',
          elapsedSec: elapsedSince(started),
        };
      }
      if (job.text.length > MAX_CHARS) {
        return {
          name: job.name,
          out: job.out,
          ok: false,
          error: `Texto excede o limite de ${MAX_CHARS} caracteres.`,
          elapsedSec: elapsedSince(started),
        };
      }

      const paragraphs = splitText(job.text);
      const chunks = paragraphs.reduce((total, paragraph) => total + paragraph.length, 0);
      if (chunks === 0) {
        return {
          name: job.name,
          out: job.out,
          ok: false,
          error: 'Texto vazio.',
          elapsedSec: elapsedSince(started),
        };
      }

      const paragraphWavs: Buffer[][] = [];
      let chunkIndex = 0;
      let cachedChunks = 0;

      for (const paragraph of paragraphs) {
        const wavs: Buffer[] = [];
        for (const text of paragraph) {
          if (this.cancelRequested) throw new CancelledError();
          chunkIndex++;
          const result = await this.getChunk(text, job.ref, job.refText ?? null);
          if (result.cached) cachedChunks++;
          wavs.push(result.wav);
          onProgress({
            file: fileIndex + 1,
            files,
            chunk: chunkIndex,
            chunks,
            elapsedSec: elapsedSince(started),
            rtf: result.rtf,
          });
        }
        paragraphWavs.push(wavs);
      }

      if (this.cancelRequested) throw new CancelledError();

      const wav = joinWavs(paragraphWavs);
      const info = readWav(wav);
      const byteRate = info.fmt.readUInt32LE(8);
      const audioSec = byteRate > 0 ? info.data.length / byteRate : 0;

      await writeWavNoFollow(job.out, wav);

      return {
        name: job.name,
        out: job.out,
        ok: true,
        audioSec,
        elapsedSec: elapsedSince(started),
        cachedChunks,
        totalChunks: chunks,
      };
    } catch (err) {
      return {
        name: job.name,
        out: job.out,
        ok: false,
        error: this.cancelRequested || err instanceof CancelledError
          ? CANCELLED
          : errorMessage(err),
        elapsedSec: elapsedSince(started),
      };
    }
  }

  private async getChunk(
    text: string,
    ref: string | null,
    refText: string | null,
  ): Promise<{ wav: Buffer; rtf: number | null; cached: boolean }> {
    const key = cacheKey(text, ref ?? '', this.model, this.engine, refText ?? '');
    const cached = path.join(this.cacheDir, key + '.wav');
    const tmp = path.join(this.cacheDir, key + '.tmp.wav');

    // "Gerar de novo, sem reaproveitar": pula a leitura do cache e regenera,
    // sobrescrevendo o arquivo guardado.
    if (!this.ignoreCache) {
      try {
        const existing = await fs.promises.readFile(cached);
        readWav(existing);
        if (this.cancelRequested) throw new CancelledError();
        return { wav: existing, rtf: null, cached: true };
      } catch (err) {
        if (err instanceof CancelledError) throw err;
        // Cache ausente ou inválido: gera novamente.
      }
    }

    if (this.cancelRequested) throw new CancelledError();
    await fs.promises.rm(tmp, { force: true });
    await fs.promises.mkdir(this.cacheDir, { recursive: true });

    try {
      const { rtf } = await this.synth.say(text, ref, refText, tmp);
      if (this.cancelRequested) throw new CancelledError();

      let wav: Buffer;
      try {
        wav = await fs.promises.readFile(tmp);
      } catch {
        throw new Error('O motor não gravou o arquivo de áudio.');
      }

      readWav(wav);
      await fs.promises.rename(tmp, cached);
      return { wav, rtf, cached: false };
    } catch (err) {
      await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }
}
