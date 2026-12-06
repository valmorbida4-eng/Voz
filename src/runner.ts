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

export interface RunnerJob {
  name: string;
  text: string;
  ref: string;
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
}

export interface RunnerOptions {
  exe: string;
  model: string;
  tokenizer: string;
  cacheDir: string;
  spawn?: typeof spawn;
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
  kill(signal?: NodeJS.Signals): boolean;
}

/**
 * Encerra o processo filho atual: no Windows mata a árvore inteira com
 * `taskkill /PID <pid> /T /F` (sem shell, janela oculta); nos demais sistemas
 * manda SIGTERM ao próprio filho. Nunca toca em outro PID.
 */
export function killChild(
  child: KillableChild,
  platform: NodeJS.Platform = process.platform,
  spawnFn: typeof spawn = spawn,
): void {
  if (platform === 'win32' && typeof child.pid === 'number') {
    const killer = spawnFn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
    });
    killer.on('error', () => undefined);
    killer.unref();
    return;
  }
  child.kill('SIGTERM');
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

/** Fila sequencial de geração de WAVs pelo higgs_cli, com cache por trecho. */
export class Runner {
  private exe: string;
  private model: string;
  private tokenizer: string;
  private cacheDir: string;
  private spawnFn: typeof spawn;
  private current: ChildProcess | null = null;
  private cancelRequested = false;

  busy = false;

  constructor({ exe, model, tokenizer, cacheDir, spawn: spawnFn }: RunnerOptions) {
    this.exe = exe;
    this.model = model;
    this.tokenizer = tokenizer;
    this.cacheDir = cacheDir;
    this.spawnFn = spawnFn || spawn;
  }

  cancel(): void {
    if (!this.busy) return;
    this.cancelRequested = true;
    const child = this.current;
    if (child && child.exitCode === null && !child.killed) {
      killChild(child);
    }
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
      this.current = null;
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

      for (const paragraph of paragraphs) {
        const wavs: Buffer[] = [];
        for (const text of paragraph) {
          if (this.cancelRequested) throw new CancelledError();
          chunkIndex++;
          const result = await this.getChunk(text, job.ref);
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

  private async getChunk(text: string, ref: string): Promise<{ wav: Buffer; rtf: number | null }> {
    const key = cacheKey(text, ref, this.model);
    const cached = path.join(this.cacheDir, key + '.wav');
    const tmp = path.join(this.cacheDir, key + '.tmp.wav');

    try {
      const existing = await fs.promises.readFile(cached);
      readWav(existing);
      if (this.cancelRequested) throw new CancelledError();
      return { wav: existing, rtf: null };
    } catch (err) {
      if (err instanceof CancelledError) throw err;
      // Cache ausente ou inválido: gera novamente.
    }

    if (this.cancelRequested) throw new CancelledError();
    await fs.promises.rm(tmp, { force: true });
    await fs.promises.mkdir(this.cacheDir, { recursive: true });

    const args = buildArgs(
      { model: this.model, tokenizer: this.tokenizer },
      ref,
      text,
      tmp,
    );

    try {
      const child = await this.runChild(args);
      if (this.cancelRequested) throw new CancelledError();

      const tail = outputTail(child.stdout, child.stderr);
      if (child.spawnError) {
        throw new Error(
          `Falha ao executar o higgs_cli: ${child.spawnError.message}` +
            (tail ? `\n${tail}` : ''),
        );
      }
      if (child.code !== 0) {
        throw new Error(
          `higgs_cli terminou com código ${child.code === null ? 'desconhecido' : child.code}.` +
            (tail ? `\n${tail}` : ''),
        );
      }

      let wav: Buffer;
      try {
        wav = await fs.promises.readFile(tmp);
      } catch {
        throw new Error(
          'higgs_cli não gravou o arquivo de áudio.' + (tail ? `\n${tail}` : ''),
        );
      }

      readWav(wav);
      await fs.promises.rename(tmp, cached);
      const parsed = parseOutput(child.stdout);
      return { wav, rtf: parsed.rtf };
    } catch (err) {
      await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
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