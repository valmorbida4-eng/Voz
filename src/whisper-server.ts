import * as http from 'http';
import * as net from 'net';
import { randomBytes } from 'crypto';
import { spawn, type ChildProcess } from 'child_process';
import { hasExited, killChild } from './runner';
import type { WhisperDevice, WhisperLang } from './whisper';

/** Endereço do servidor: só o loopback, nunca a rede. */
export const SERVER_HOST = '127.0.0.1';

/** Prazo padrão para o `whisper-server` ficar pronto (60 s). */
export const SERVER_START_TIMEOUT_MS = 60000;

/** Tempo ocioso padrão antes de encerrar o servidor (10 min). */
export const SERVER_IDLE_MS = 10 * 60 * 1000;

/** Argumentos que montam o `whisper-server`. */
export interface ServerArgs {
  /** Caminho do modelo `ggml-*.bin`. */
  model: string;
  /** Porta local (escolhida livre pelo Voz). */
  port: number;
  /** Idioma fixo (`pt`) ou detecção automática (`auto`). */
  lang: WhisperLang;
  /** Onde roda: GPU (padrão) ou CPU (acrescenta `-ng`). */
  device: WhisperDevice;
}

/**
 * Monta os argumentos do `whisper-server`: modelo, host/porta em loopback,
 * idioma, busca simples (`-bs 1`) e — só na CPU — `-ng` (sem GPU).
 */
export function buildServerArgs(o: ServerArgs): string[] {
  const args = [
    '-m', o.model,
    '--host', SERVER_HOST,
    '--port', String(o.port),
    '-l', o.lang,
    '-bs', '1',
  ];
  if (o.device === 'cpu') args.push('-ng');
  return args;
}

/**
 * Escolhe uma porta livre em loopback (deixa o sistema operacional reservar e
 * libera em seguida). Pode haver uma corrida mínima até o `whisper-server`
 * subir; na prática a janela é curta e o processo sobe logo.
 */
export function findFreePort(host: string = SERVER_HOST): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, host, () => {
      const address = probe.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        probe.close(() => resolve(port));
      } else {
        probe.close(() => reject(new Error('Não foi possível escolher uma porta livre.')));
      }
    });
  });
}

/** Resposta mínima do cliente HTTP. */
export interface HttpResponse {
  status: number;
  body: string;
}

/** Pedido HTTP mínimo, injetável nos testes. */
export interface HttpRequestOptions {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: Buffer;
}

export type HttpRequestFn = (options: HttpRequestOptions) => Promise<HttpResponse>;

/** Cliente HTTP padrão: fala só com `127.0.0.1`, sem proxy nem rede externa. */
function httpRequest(options: HttpRequestOptions): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: SERVER_HOST,
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

export interface WhisperServerOptions {
  /** Caminho do executável `whisper-server`. */
  exe: string;
  /** Caminho do modelo `ggml-*.bin`. */
  model: string;
  /** Idioma da transcrição. */
  lang: WhisperLang;
  /** Onde roda: GPU ou CPU. */
  device: WhisperDevice;
  /** Tempo ocioso até encerrar (padrão 10 min). */
  idleMs?: number;
  /** Prazo para o servidor ficar pronto (padrão 60 s). */
  startTimeoutMs?: number;
  /** Injetável nos testes; por padrão, o `spawn` do `child_process`. */
  spawn?: typeof spawn;
  /** Injetável nos testes; por padrão, o cliente HTTP local. */
  request?: HttpRequestFn;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function elapsedSince(startMs: number): number {
  return Math.max(0, (Date.now() - startMs) / 1000);
}

const NOT_STARTED = 'O servidor do Whisper não iniciou';

/**
 * Servidor `whisper-server` sob demanda: sobe no primeiro `transcribe`, fica
 * pronto atrás de uma checagem de saúde, reutiliza o processo nas chamadas
 * seguintes, encerra por ociosidade ou sob pedido (`stop`) e sempre o faz por
 * PID (`killChild`). Só fala com `127.0.0.1`.
 */
export class WhisperServer {
  private readonly exe: string;
  private readonly model: string;
  private readonly lang: WhisperLang;
  private device: WhisperDevice;
  private readonly idleMs: number;
  private readonly startTimeoutMs: number;
  private readonly spawnFn: typeof spawn;
  private readonly request: HttpRequestFn;
  private child: ChildProcess | null = null;
  private port: number | null = null;
  private idleTimer: NodeJS.Timeout | undefined;
  private startTask: Promise<void> | null = null;
  /** Muda a cada `stop()`: invalida uma subida em curso (evita órfão). */
  private startToken = 0;

  constructor(options: WhisperServerOptions) {
    this.exe = options.exe;
    this.model = options.model;
    this.lang = options.lang;
    this.device = options.device;
    this.idleMs = options.idleMs ?? SERVER_IDLE_MS;
    this.startTimeoutMs = options.startTimeoutMs ?? SERVER_START_TIMEOUT_MS;
    this.spawnFn = options.spawn ?? spawn;
    this.request = options.request ?? httpRequest;
  }

  /** `true` enquanto o processo está vivo. */
  get running(): boolean {
    return this.child !== null && !hasExited(this.child);
  }

  /**
   * Troca a GPU pela CPU (ou o contrário); se o servidor estiver aberto, encerra
   * para o próximo `transcribe` subir com os argumentos novos. Device igual não
   * faz nada.
   */
  async setDevice(device: WhisperDevice): Promise<void> {
    if (device === this.device) return;
    this.device = device;
    if (this.child !== null) await this.stop();
  }

  /**
   * Transcreve um WAV: sobe o servidor se preciso, manda `POST /inference`
   * (multipart, `response_format=text`) e devolve o texto e o tempo gasto.
   */
  async transcribe(wav: Buffer): Promise<{ text: string; elapsedSec: number }> {
    const started = Date.now();
    await this.ensureRunning();
    // Suspende a ociosidade enquanto a inferência roda: o timer agendado pela
    // chamada anterior não pode encerrar o servidor no meio desta.
    this.clearIdle();
    const port = this.port;
    if (port === null) throw new Error(NOT_STARTED);

    const { body, contentType } = multipart(wav);
    try {
      let res: HttpResponse;
      try {
        res = await this.request({
          port,
          method: 'POST',
          path: '/inference',
          headers: { 'Content-Type': contentType, 'Content-Length': String(body.length) },
          body,
        });
      } catch (err) {
        // A falha pode ser o processo ter morrido: encerra para o próximo subir outro.
        await this.stop();
        throw new Error(`Falha ao falar com o servidor do Whisper: ${message(err)}`);
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`O servidor do Whisper respondeu com código ${res.status}.`);
      }

      return { text: res.body.trim(), elapsedSec: elapsedSince(started) };
    } finally {
      // Reagenda a ociosidade mesmo quando a inferência falha: o processo vivo
      // precisa do timer; se já foi encerrado, não há o que agendar.
      if (this.running) this.scheduleIdle();
    }
  }

  /**
   * Encerra o processo (se houver), por PID, e cancela a ociosidade. Também
   * cancela uma subida em curso: se `stop()` chega enquanto `findFreePort`
   * ainda está resolvendo, o processo que nasceria depois é abortado.
   */
  async stop(): Promise<void> {
    this.startToken += 1;
    this.clearIdle();
    const pending = this.startTask;
    await this.killChildNow();
    if (pending) {
      await pending.catch(() => undefined);
      await this.killChildNow();
    }
  }

  /** Encerra o processo atual, se houver, por PID, e esquece a porta. */
  private async killChildNow(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.port = null;
    if (child && child.exitCode === null && !child.killed) {
      await killChild(child);
    }
  }

  /** Garante um processo vivo, subindo um quando necessário (uma vez só). */
  private async ensureRunning(): Promise<void> {
    if (this.startTask) {
      await this.startTask;
      return;
    }
    if (this.running) return;
    this.startTask = this.start().finally(() => {
      this.startTask = null;
    });
    await this.startTask;
  }

  /** Sobe o processo numa porta livre e espera ele ficar pronto. */
  private async start(): Promise<void> {
    const token = this.startToken;
    const port = await findFreePort();
    // `stop()` durante a escolha da porta: não subir nada, para não deixar
    // um processo órfão que ninguém mais encerraria.
    if (token !== this.startToken) throw new Error(NOT_STARTED);
    const args = buildServerArgs({ model: this.model, port, lang: this.lang, device: this.device });
    let child: ChildProcess;
    try {
      child = this.spawnFn(this.exe, args, { windowsHide: true });
    } catch (err) {
      throw new Error(`${NOT_STARTED}: ${message(err)}`);
    }
    this.child = child;
    this.port = port;
    child.stdout?.resume();
    child.stderr?.resume();
    try {
      await this.waitReady(child, port);
    } catch (err) {
      await this.killChildNow();
      throw err;
    }
  }

  /**
   * Espera o servidor responder a uma requisição de saúde, dentro do
   * `startTimeoutMs`. Processo que sai antes ou que nunca responde → erro.
   */
  private waitReady(child: ChildProcess, port: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let deadlineTimer: NodeJS.Timeout;
      let poller: NodeJS.Timeout;
      const finish = (err?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(deadlineTimer);
        clearInterval(poller);
        if (err) reject(err);
        else resolve();
      };
      const gone = (): void => finish(new Error(NOT_STARTED));
      deadlineTimer = setTimeout(gone, this.startTimeoutMs);
      child.once('exit', gone);
      child.once('error', gone);
      const poll = (): void => {
        this.request({ port, method: 'GET', path: '/health' }).then(
          (res) => {
            // Só um status saudável (2xx) conta como pronto: um 503, por
            // exemplo, significa que o servidor ainda está subindo.
            if (res.status >= 200 && res.status < 300) finish();
          },
          () => undefined,
        );
      };
      poll();
      poller = setInterval(poll, 100);
    });
  }

  /** Reagenda o encerramento por ociosidade. */
  private scheduleIdle(): void {
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      void this.stop().catch(() => undefined);
    }, this.idleMs);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }
}

/** Corpo multipart com o WAV e `response_format=text`. */
function multipart(wav: Buffer): { body: Buffer; contentType: string } {
  const boundary = '----voz' + randomBytes(8).toString('hex');
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\ntext\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\n` +
      `Content-Type: audio/wav\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    body: Buffer.concat([head, wav, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}
