import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import {
  buildWhisperArgs,
  isSupportedAudio,
  needsFfmpeg,
  parseProgress,
  uniqueOutBase,
  type WhisperLang,
} from './whisper';
import { killChild } from './runner';

/** Um arquivo de áudio a transcrever. */
export interface TranscribeItem {
  /** Caminho absoluto do áudio de origem. */
  file: string;
}

/** Resultado da transcrição de um arquivo. */
export interface TranscribeResult {
  /** Áudio de origem. */
  file: string;
  /** Caminho do `.txt` gerado (quando houve saída). */
  txt?: string;
  /** Caminho do `.srt` gerado (quando pedido e existente). */
  srt?: string;
  /** Texto transcrito (ausente em erro ou silêncio). */
  text?: string;
  /** Mensagem do erro que impediu a transcrição deste arquivo. */
  error?: string;
  /** `true` quando não houve fala detectada (sem erro). */
  empty?: boolean;
  /** Tempo gasto neste arquivo, em segundos. */
  elapsedSec: number;
}

/** Progresso de um arquivo da fila. */
export interface TranscribeProgress {
  /** Posição do arquivo na fila (1-based). */
  fileIndex: number;
  /** Total de arquivos da fila. */
  files: number;
  /** Porcentagem informada pelo `whisper-cli` (0–100). */
  percent: number;
  /** Tempo decorrido neste arquivo, em segundos. */
  elapsedSec: number;
  /** Nome do arquivo de origem (para exibição). */
  name: string;
}

export interface TranscriberOptions {
  /** Executável `whisper-cli`. */
  exe: string;
  /** Modelo `ggml-*.bin`. */
  model: string;
  /** Idioma da transcrição. */
  lang: WhisperLang;
  /** Gera também o `.srt`. */
  srt: boolean;
  /** Pasta de saída (criada se não existir). */
  outDir: string;
  /** `ffmpeg` do PATH, ou `null` quando ausente. */
  ffmpeg?: string | null;
  /** Injetável nos testes; por padrão, o `spawn` do `child_process`. */
  spawn?: typeof spawn;
}

interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  spawnError?: Error;
}

/** Tamanho do fim da saída guardado na mensagem de erro. */
const OUTPUT_TAIL = 2000;

function elapsedSince(startMs: number): number {
  return Math.max(0, (Date.now() - startMs) / 1000);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function tail(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return '\n' + (trimmed.length > OUTPUT_TAIL ? trimmed.slice(-OUTPUT_TAIL) : trimmed);
}

/**
 * Fila de transcrição por arquivo: chama o `whisper-cli` uma vez por item,
 * lê o progresso do `-pp` e devolve o `.txt` (e `.srt`). Formatos fora do
 * conjunto direto passam antes por uma conversão `ffmpeg` para WAV 16 kHz mono
 * num arquivo temporário. Cancelar mata só o processo em curso, por PID.
 */
export class Transcriber {
  private readonly exe: string;
  private readonly model: string;
  private readonly lang: WhisperLang;
  private readonly srt: boolean;
  private readonly outDir: string;
  private readonly ffmpeg: string | null;
  private readonly spawnFn: typeof spawn;
  private current: ChildProcess | null = null;
  private cancelRequested = false;

  busy = false;

  constructor({ exe, model, lang, srt, outDir, ffmpeg, spawn: spawnFn }: TranscriberOptions) {
    this.exe = exe;
    this.model = model;
    this.lang = lang;
    this.srt = srt;
    this.outDir = outDir;
    this.ffmpeg = ffmpeg ?? null;
    this.spawnFn = spawnFn || spawn;
  }

  /** Marca o cancelamento e encerra o processo em curso (aguarda a saída). */
  async cancel(): Promise<void> {
    this.cancelRequested = true;
    const child = this.current;
    if (child && child.exitCode === null && !child.killed) {
      await killChild(child);
    }
  }

  /**
   * Processa a fila em sequência. Devolve apenas os resultados já prontos: ao
   * cancelar, o arquivo em curso e os seguintes ficam de fora.
   */
  async run(
    items: TranscribeItem[],
    onProgress: (p: TranscribeProgress) => void,
  ): Promise<TranscribeResult[]> {
    if (this.busy) throw new Error('Transcriber ocupado.');

    this.busy = true;
    this.cancelRequested = false;

    try {
      await fs.promises.mkdir(this.outDir, { recursive: true });
      const results: TranscribeResult[] = [];

      for (let i = 0; i < items.length; i++) {
        if (this.cancelRequested) break;
        const result = await this.transcribeItem(items[i], i, items.length, onProgress);
        if (result === null) break;
        results.push(result);
      }

      return results;
    } finally {
      this.cancelRequested = false;
      this.busy = false;
    }
  }

  /** Transcreve um item. Devolve `null` quando o cancelamento interrompeu. */
  private async transcribeItem(
    item: TranscribeItem,
    fileIndex: number,
    files: number,
    onProgress: (p: TranscribeProgress) => void,
  ): Promise<TranscribeResult | null> {
    const started = Date.now();
    const name = path.basename(item.file);
    const elapsed = () => elapsedSince(started);
    const fail = (error: string): TranscribeResult => ({ file: item.file, error, elapsedSec: elapsed() });

    if (!isSupportedAudio(item.file)) {
      return fail('Formato não suportado.');
    }

    let input = item.file;
    let temp: string | null = null;
    if (needsFfmpeg(item.file)) {
      if (!this.ffmpeg) return fail('Formato não suportado sem o ffmpeg');
      temp = path.join(
        os.tmpdir(),
        `voz-whisper-${process.pid}-${Date.now()}-${fileIndex}.wav`,
      );
      try {
        await this.convert(item.file, temp);
      } catch (err) {
        await fs.promises.rm(temp, { force: true }).catch(() => undefined);
        if (this.cancelRequested) return null;
        return fail(`Falha ao converter o áudio: ${errorMessage(err)}`);
      }
      if (this.cancelRequested) {
        await fs.promises.rm(temp, { force: true }).catch(() => undefined);
        return null;
      }
      input = temp;
    }

    try {
      let stderr = '';
      const outBase = uniqueOutBase(
        this.outDir,
        path.basename(item.file, path.extname(item.file)),
        (p) => fs.existsSync(p),
      );
      const args = buildWhisperArgs({
        exe: this.exe,
        model: this.model,
        input,
        outBase,
        lang: this.lang,
        srt: this.srt,
      });

      const child = await this.runChild(this.exe, args, (chunk) => {
        stderr += chunk;
        for (const line of chunk.split(/\r?\n/)) {
          const percent = parseProgress(line);
          if (percent !== null) {
            onProgress({ fileIndex: fileIndex + 1, files, percent, elapsedSec: elapsed(), name });
          }
        }
      });

      if (this.cancelRequested) return null;
      if (child.spawnError) {
        return fail(`Falha ao executar o whisper-cli: ${child.spawnError.message}${tail(stderr)}`);
      }
      if (child.code !== 0) {
        const code = child.code === null ? 'desconhecido' : child.code;
        return fail(`whisper-cli terminou com código ${code}.${tail(stderr)}`);
      }

      const txtPath = outBase + '.txt';
      let raw: string;
      try {
        raw = await fs.promises.readFile(txtPath, 'utf8');
      } catch {
        return fail(`whisper-cli não gerou o arquivo de texto.${tail(stderr)}`);
      }

      const text = raw.replace(/^\uFEFF/, '').trim();
      const result: TranscribeResult = { file: item.file, txt: txtPath, elapsedSec: elapsed() };

      if (this.srt) {
        const srtPath = outBase + '.srt';
        if (fs.existsSync(srtPath)) result.srt = srtPath;
      }
      if (!text) {
        result.empty = true;
        return result;
      }
      result.text = text;
      return result;
    } finally {
      if (temp) await fs.promises.rm(temp, { force: true }).catch(() => undefined);
    }
  }

  /** Converte o áudio para WAV 16 kHz mono no arquivo temporário indicado. */
  private convert(input: string, out: string): Promise<void> {
    const args = ['-y', '-i', input, '-ar', '16000', '-ac', '1', out];
    return new Promise((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = this.spawnFn(this.ffmpeg as string, args, { windowsHide: true });
      } catch (err) {
        reject(err);
        return;
      }
      this.current = child;
      let stderr = '';
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.once('error', (err) => {
        if (this.current === child) this.current = null;
        reject(err);
      });
      child.once('close', (code) => {
        if (this.current === child) this.current = null;
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg terminou com código ${code === null ? 'desconhecido' : code}.${tail(stderr)}`));
      });
    });
  }

  /** Roda um processo e devolve código/sinal; cada bloco de saída vai ao `onData`. */
  private runChild(
    exe: string,
    args: string[],
    onData: (chunk: string) => void,
  ): Promise<ChildResult> {
    return new Promise((resolve) => {
      let spawnError: Error | undefined;
      let child: ChildProcess;

      try {
        child = this.spawnFn(exe, args, { windowsHide: true });
      } catch (err) {
        resolve({
          code: null,
          signal: null,
          spawnError: err instanceof Error ? err : new Error(String(err)),
        });
        return;
      }

      this.current = child;
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      child.once('error', (err) => {
        spawnError = err;
      });
      child.once('close', (code, signal) => {
        if (this.current === child) this.current = null;
        resolve({ code, signal, spawnError });
      });
    });
  }
}
