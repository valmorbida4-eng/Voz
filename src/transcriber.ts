import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import {
  buildWhisperArgs,
  isOggOpus,
  isSupportedAudio,
  needsFfmpeg,
  parseProgress,
  uniqueOutBase,
  type WhisperDevice,
  type WhisperLang,
} from './whisper';
import { killChild } from './runner';

/** Um arquivo de áudio a transcrever. */
export interface TranscribeItem {
  /** Caminho absoluto do áudio de origem. */
  file: string;
  /**
   * O mesmo áudio já convertido pelo app para WAV 16 kHz mono (o renderizador
   * decodifica o que o `whisper-cli` não lê quando não há `ffmpeg`). Quando
   * vem, é ele que vai ao `whisper-cli`; `file` continua dando nome à saída.
   */
  wav?: Uint8Array;
}

/**
 * `true` quando o arquivo não pode ir direto ao `whisper-cli`: pela extensão
 * (M4A, OPUS, WEBM…) ou, num `.ogg`, pelo conteúdo — Ogg com Opus, como as
 * mensagens de voz do WhatsApp. Um `.ogg` ilegível é tratado como direto.
 */
export async function needsConversion(file: string): Promise<boolean> {
  if (needsFfmpeg(file)) return true;
  if (path.extname(file).toLowerCase() !== '.ogg') return false;
  let handle: fs.promises.FileHandle | undefined;
  try {
    handle = await fs.promises.open(file, 'r');
    const head = Buffer.alloc(64);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return isOggOpus(head.subarray(0, bytesRead));
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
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

/** Dono de uma sessão: geração de fala ou transcrição. */
export type SessionOwner = 'gerar' | 'transcrever';

/**
 * Trava de sessão compartilhada entre geração e transcrição: as duas nunca
 * rodam ao mesmo tempo. A geração segura a trava durante **toda** a operação —
 * inclusive a carga do motor e o encerramento — e não apenas enquanto algum
 * `Runner` está `busy`.
 */
export class SessionLock {
  private holder: SessionOwner | null = null;

  /** `true` enquanto qualquer das duas operações estiver em curso. */
  get busy(): boolean {
    return this.holder !== null;
  }

  /** Dono atual, ou `null` quando livre. */
  get owner(): SessionOwner | null {
    return this.holder;
  }

  /** Reserva a trava para `owner`; devolve `false` se já estiver ocupada. */
  acquire(owner: SessionOwner): boolean {
    if (this.holder !== null) return false;
    this.holder = owner;
    return true;
  }

  /** Libera a trava quando `owner` é o dono atual. */
  release(owner: SessionOwner): void {
    if (this.holder === owner) this.holder = null;
  }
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
  /** Onde o Whisper roda: GPU (padrão) ou CPU. */
  device?: WhisperDevice;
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

/** Caracteres inválidos em nomes de arquivo (Windows). */
const INVALID_NAME_CHARS = /[\\/:*?"<>|]/g;

/**
 * Nome-base seguro para a saída: remove separadores e caracteres inválidos,
 * descarta pontos/espaços finais e nunca resulta em `.`, `..` ou vazio (um
 * áudio chamado `...wav` tem nome-base `..` e escaparia da pasta).
 */
export function safeOutName(file: string): string {
  const raw = path.basename(file, path.extname(file));
  const cleaned = raw
    .replace(INVALID_NAME_CHARS, '_')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/[. ]+$/, '');
  return cleaned || 'transcricao';
}

/**
 * `true` quando o caminho está ocupado no disco. Usa `lstat` (e não
 * `existsSync`) para reconhecer também link simbólico/junction **sem alvo**:
 * `existsSync` segue o link e devolve `false`, mas criar por cima dele ainda dá
 * `EEXIST`, o que faria o mesmo nome-base ser escolhido para sempre.
 */
function pathOccupied(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** `true` quando `target` fica dentro de `dir` (pelos caminhos absolutos). */
function isInsideDir(dir: string, target: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Fila de transcrição por arquivo: chama o `whisper-cli` uma vez por item,
 * lê o progresso do `-pp` e devolve o `.txt` (e `.srt`). Formatos fora do
 * conjunto direto (inclusive `.ogg` com Opus) chegam já convertidos pelo app
 * (`item.wav`) ou passam antes por uma conversão `ffmpeg` para WAV 16 kHz mono
 * num arquivo temporário. Cancelar mata só o processo em curso, por PID.
 */
export class Transcriber {
  private readonly exe: string;
  private readonly model: string;
  private readonly lang: WhisperLang;
  private readonly srt: boolean;
  private readonly device: WhisperDevice;
  private readonly outDir: string;
  private readonly ffmpeg: string | null;
  private readonly spawnFn: typeof spawn;
  private current: ChildProcess | null = null;
  private cancelRequested = false;

  busy = false;

  constructor({ exe, model, lang, srt, device, outDir, ffmpeg, spawn: spawnFn }: TranscriberOptions) {
    this.exe = exe;
    this.model = model;
    this.lang = lang;
    this.srt = srt;
    this.device = device ?? 'gpu';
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
    const tempWav = () => path.join(
      os.tmpdir(),
      `voz-whisper-${process.pid}-${Date.now()}-${fileIndex}.wav`,
    );
    if (item.wav) {
      // O app já converteu: grava o WAV num temporário e segue por ele.
      temp = tempWav();
      try {
        await fs.promises.writeFile(temp, item.wav);
      } catch (err) {
        await fs.promises.rm(temp, { force: true }).catch(() => undefined);
        return fail(`Falha ao preparar o áudio: ${errorMessage(err)}`);
      }
      input = temp;
    } else if (await needsConversion(item.file)) {
      if (!this.ffmpeg) return fail('Formato não suportado sem o ffmpeg');
      temp = tempWav();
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
      // Escreve primeiro num nome temporário e só publica os arquivos finais
      // depois de dar certo: assim cancelar ou falhar não deixa `.txt`/`.srt`
      // parciais na pasta de saída. O nome-base é normalizado e conferido para
      // nunca gravar fora de `outDir` (ex.: um áudio chamado "...wav").
      const outName = this.safeOutBase(item.file);
      const tmpBase = path.join(
        this.outDir,
        `.voz-whisper-${process.pid}-${Date.now()}-${fileIndex}`,
      );
      const args = buildWhisperArgs({
        exe: this.exe,
        model: this.model,
        input,
        outBase: tmpBase,
        lang: this.lang,
        srt: this.srt,
        device: this.device,
      });

      // O progresso vem em linhas; um bloco `data` pode trazer a linha
      // dividida, então acumula por stream e só lê as linhas completas.
      const buffers: { stdout: string; stderr: string } = { stdout: '', stderr: '' };
      const child = await this.runChild(this.exe, args, (chunk, stream) => {
        stderr += chunk;
        buffers[stream] += chunk;
        const parts = buffers[stream].split(/\r?\n/);
        buffers[stream] = parts.pop() ?? '';
        for (const line of parts) {
          const percent = parseProgress(line);
          if (percent !== null) {
            onProgress({ fileIndex: fileIndex + 1, files, percent, elapsedSec: elapsed(), name });
          }
        }
      });

      if (this.cancelRequested) {
        await this.cleanupTmp(tmpBase);
        return null;
      }
      if (child.spawnError) {
        await this.cleanupTmp(tmpBase);
        return fail(`Falha ao executar o whisper-cli: ${child.spawnError.message}${tail(stderr)}`);
      }
      if (child.code !== 0) {
        const code = child.code === null ? 'desconhecido' : child.code;
        await this.cleanupTmp(tmpBase);
        return fail(`whisper-cli terminou com código ${code}.${tail(stderr)}`);
      }

      const tmpTxt = tmpBase + '.txt';
      let raw: string;
      try {
        raw = await fs.promises.readFile(tmpTxt, 'utf8');
      } catch {
        await this.cleanupTmp(tmpBase);
        return fail(`whisper-cli não gerou o arquivo de texto.${tail(stderr)}`);
      }

      // Cancelar durante a leitura também descarta o item: o processo já
      // terminou, mas o resultado do usuário não deve ser publicado.
      if (this.cancelRequested) {
        await this.cleanupTmp(tmpBase);
        return null;
      }

      // Publica os temporários como finais sem nunca sobrescrever: cada destino
      // é criado de forma exclusiva (link rígido) e, se surgir nesse meio-tempo,
      // avança para o próximo sufixo.
      const tmpSrt = tmpBase + '.srt';
      const hasSrt = this.srt && fs.existsSync(tmpSrt);
      let published: { txt: string; srt?: string };
      try {
        published = await this.publish(tmpTxt, hasSrt ? tmpSrt : null, outName);
      } catch (err) {
        await this.cleanupTmp(tmpBase);
        return fail(`Falha ao gravar a transcrição: ${errorMessage(err)}`);
      }

      // Cancelar durante a publicação também descarta o item: o processo já
      // terminou, mas os arquivos finais recém-criados são desfeitos e os
      // temporários, apagados, para o usuário não receber um resultado cancelado.
      if (this.cancelRequested) {
        await this.undoPublished(published);
        await this.cleanupTmp(tmpBase);
        return null;
      }

      const text = raw.replace(/^\uFEFF/, '').trim();
      const result: TranscribeResult = { file: item.file, txt: published.txt, elapsedSec: elapsed() };

      if (published.srt) result.srt = published.srt;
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

  /**
   * Nome-base de saída (sem pasta nem extensão), normalizado e conferido para
   * não escapar de `outDir`. Nomes inseguros caem para "transcricao".
   */
  private safeOutBase(file: string): string {
    const name = safeOutName(file);
    if (isInsideDir(this.outDir, path.join(this.outDir, name) + '.txt')) return name;
    // Defensivo: nunca deve ocorrer, mas se ocorrer não gravamos fora da pasta.
    return 'transcricao';
  }

  /**
   * Publica o `.txt` (e o `.srt`) como finais sem nunca sobrescrever. Cada
   * destino é criado de forma exclusiva; se ele aparecer nesse meio-tempo
   * (EEXIST), avança para o próximo sufixo. Ao final, apaga os temporários.
   */
  private async publish(
    tmpTxt: string,
    tmpSrt: string | null,
    name: string,
  ): Promise<{ txt: string; srt?: string }> {
    let createdTxt: string | null = null;
    try {
      for (;;) {
        const base = uniqueOutBase(this.outDir, name, pathOccupied);
        const txt = base + '.txt';
        if (!(await this.linkExclusive(tmpTxt, txt))) continue;
        createdTxt = txt;
        if (tmpSrt === null) {
          await fs.promises.rm(tmpTxt, { force: true }).catch(() => undefined);
          return { txt };
        }
        const srt = base + '.srt';
        if (await this.linkExclusive(tmpSrt, srt)) {
          await fs.promises.rm(tmpTxt, { force: true }).catch(() => undefined);
          await fs.promises.rm(tmpSrt, { force: true }).catch(() => undefined);
          return { txt, srt };
        }
        // O `.srt` do mesmo número surgiu: desfaz o `.txt` e tenta de novo.
        await fs.promises.rm(txt, { force: true }).catch(() => undefined);
        createdTxt = null;
      }
    } catch (err) {
      if (createdTxt) await fs.promises.rm(createdTxt, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Cria `dest` a partir de `src` sem sobrescrever. Devolve `false` quando o
   * destino já existe (EEXIST); cai para cópia exclusiva quando o sistema não
   * suporta link rígido (ex.: pasta de rede).
   */
  private async linkExclusive(src: string, dest: string): Promise<boolean> {
    try {
      await fs.promises.link(src, dest);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
      try {
        await fs.promises.copyFile(src, dest, fs.constants.COPYFILE_EXCL);
        return true;
      } catch (copyErr) {
        if ((copyErr as NodeJS.ErrnoException).code === 'EEXIST') return false;
        throw copyErr;
      }
    }
  }

  /** Apaga os arquivos temporários de saída (`<base>.txt`/`<base>.srt`). */
  private async cleanupTmp(base: string): Promise<void> {
    await fs.promises.rm(base + '.txt', { force: true }).catch(() => undefined);
    await fs.promises.rm(base + '.srt', { force: true }).catch(() => undefined);
  }

  /** Desfaz os arquivos finais já publicados de um item (cancelamento). */
  private async undoPublished(published: { txt: string; srt?: string }): Promise<void> {
    await fs.promises.rm(published.txt, { force: true }).catch(() => undefined);
    if (published.srt) {
      await fs.promises.rm(published.srt, { force: true }).catch(() => undefined);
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
    onData: (chunk: string, stream: 'stdout' | 'stderr') => void,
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
      child.stdout?.on('data', (chunk: string) => onData(chunk, 'stdout'));
      child.stderr?.on('data', (chunk: string) => onData(chunk, 'stderr'));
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
