import { spawn, ChildProcess } from 'child_process';
import { killChild } from './runner';
import type { EngineId } from './engines';

export interface PyWorkerOptions {
  python: string;
  script: string;
  spawn?: typeof spawn;
  idleMs?: number;
  /** Encerra a árvore do processo; injetável nos testes. */
  kill?: (child: ChildProcess) => Promise<void> | void;
}

export interface ProbeEngines {
  chatterbox: boolean;
  qwen: boolean;
  kokoro: boolean;
}

export interface SayRequest {
  text: string;
  ref: string | null;
  ref_text: string | null;
  out: string;
}

export interface SayResult {
  audio_sec: number;
  elapsed_sec: number;
}

interface WorkerResponse {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

interface Pending {
  resolve: (value: WorkerResponse) => void;
  reject: (err: Error) => void;
}

const STDERR_TAIL = 2000;
const DEFAULT_IDLE_MS = 600000;

/**
 * Worker Python persistente por stdio (`python/voz_worker.py`): uma linha JSON
 * por comando, uma linha JSON por resposta; logs só em stderr. Um comando por
 * vez (pedidos simultâneos são enfileirados); após `idleMs` sem pedidos o
 * processo é encerrado e o próximo pedido inicia outro. Morte inesperada ou
 * erro de spawn rejeitam o pedido pendente com o fim do stderr.
 */
export class PyWorker {
  private readonly python: string;
  private readonly script: string;
  private readonly spawnFn: typeof spawn;
  private readonly killFn: (child: ChildProcess) => Promise<void> | void;
  private readonly idleMs: number;
  private child: ChildProcess | null = null;
  private pending: Pending | null = null;
  private stdoutBuf = '';
  private stderrTail = '';
  private idleTimer: NodeJS.Timeout | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private loadedEngine: EngineId | null = null;

  constructor({ python, script, spawn: spawnFn, idleMs, kill: killFn }: PyWorkerOptions) {
    this.python = python;
    this.script = script;
    this.spawnFn = spawnFn || spawn;
    this.killFn = killFn || ((child) => killChild(child));
    this.idleMs = idleMs === undefined ? DEFAULT_IDLE_MS : idleMs;
  }

  /** Quais motores o Python consegue importar (rápido, não carrega modelo). */
  async probe(): Promise<ProbeEngines> {
    const res = await this.enqueue({ cmd: 'probe' });
    return res.engines as ProbeEngines;
  }

  /**
   * Carrega o modelo do motor no processo (uma vez por processo). Repetir o
   * mesmo motor com o processo vivo é ignorado, para gerar trechos seguidos
   * sem recarregar o modelo.
   */
  async load(engine: EngineId): Promise<void> {
    if (
      this.loadedEngine === engine &&
      this.child &&
      this.child.exitCode === null &&
      !this.child.killed
    ) {
      return;
    }
    await this.enqueue({ cmd: 'load', engine });
    this.loadedEngine = engine;
  }

  /** Gera um trecho e grava o WAV em `req.out`. */
  async say(req: SayRequest): Promise<SayResult> {
    const res = await this.enqueue({ cmd: 'say', ...req });
    return {
      audio_sec: res.audio_sec as number,
      elapsed_sec: res.elapsed_sec as number,
    };
  }

  /**
   * Encerra a árvore do processo atual e rejeita o pedido pendente. A Promise
   * resolve quando o processo sai (ou após o limite do `killChild`).
   */
  async kill(): Promise<void> {
    this.clearIdle();
    const child = this.child;
    this.child = null;
    this.loadedEngine = null;
    this.failPending(new Error('Worker Python encerrado.'));
    if (child && child.exitCode === null && !child.killed) {
      await this.killFn(child);
    }
  }

  private enqueue(cmd: Record<string, unknown>): Promise<WorkerResponse> {
    const task = this.queue.then(() => this.request(cmd));
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  private request(cmd: Record<string, unknown>): Promise<WorkerResponse> {
    return new Promise<WorkerResponse>((resolve, reject) => {
      this.clearIdle();
      let child: ChildProcess;
      try {
        child = this.ensureChild();
      } catch (err) {
        reject(new Error(
          `Falha ao executar o Python (${this.python}): ` +
            (err instanceof Error ? err.message : String(err)),
        ));
        return;
      }
      this.pending = { resolve, reject };
      const stdin = child.stdin;
      if (!stdin) {
        this.failPending(new Error('Worker Python sem stdin.'));
        return;
      }
      stdin.write(JSON.stringify(cmd) + '\n', 'utf8', (err) => {
        if (err) {
          this.failPending(new Error(`Falha ao enviar comando ao worker Python: ${err.message}`));
        }
      });
    });
  }

  private ensureChild(): ChildProcess {
    if (this.child && this.child.exitCode === null && !this.child.killed) {
      return this.child;
    }
    this.stdoutBuf = '';
    this.stderrTail = '';
    this.loadedEngine = null;
    const child = this.spawnFn(this.python, [this.script], { windowsHide: true });
    this.child = child;

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    // Eventos de processos substituídos são ignorados por completo: só o filho
    // atual mexe no buffer, no timer ocioso e no pedido pendente.
    child.stdout?.on('data', (chunk: string) => {
      if (this.child === child) this.onStdout(chunk);
    });
    child.stderr?.on('data', (chunk: string) => {
      if (this.child === child) this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL);
    });
    child.once('error', (err) => {
      if (this.child !== child) return;
      this.child = null;
      this.loadedEngine = null;
      this.clearIdle();
      this.failPending(new Error(`Falha ao executar o Python (${this.python}): ${err.message}`));
    });
    child.once('close', (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.loadedEngine = null;
      this.clearIdle();
      const tail = this.stderrTail.trim();
      this.failPending(new Error(
        `Worker Python terminou inesperadamente (código ${code === null ? 'desconhecido' : code}).` +
          (tail ? `\n${tail}` : ''),
      ));
    });

    return child;
  }

  private onStdout(chunk: string): void {
    this.stdoutBuf += chunk;
    let index: number;
    while ((index = this.stdoutBuf.indexOf('\n')) >= 0) {
      const line = this.stdoutBuf.slice(0, index).trim();
      this.stdoutBuf = this.stdoutBuf.slice(index + 1);
      if (!line) continue;
      let res: WorkerResponse;
      try {
        res = JSON.parse(line) as WorkerResponse;
      } catch {
        continue; // Linha fora do protocolo (log solto): ignora.
      }
      if (!res || typeof res !== 'object') continue;
      const pending = this.pending;
      if (!pending) continue;
      this.pending = null;
      if (res.ok) {
        pending.resolve(res);
      } else {
        pending.reject(new Error(
          typeof res.error === 'string' && res.error
            ? res.error
            : 'Erro desconhecido no worker Python.',
        ));
      }
      this.armIdle();
    }
  }

  private armIdle(): void {
    this.clearIdle();
    if (this.idleMs <= 0) return;
    const child = this.child;
    if (!child) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.child !== child || this.pending) return;
      this.child = null;
      this.loadedEngine = null;
      if (child.exitCode === null && !child.killed) void this.killFn(child);
    }, this.idleMs);
  }

  private clearIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private failPending(err: Error): void {
    const pending = this.pending;
    this.pending = null;
    if (pending) pending.reject(err);
  }
}
