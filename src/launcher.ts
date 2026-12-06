import * as fs from 'fs';
import { spawn as nodeSpawn, type ChildProcess } from 'child_process';

/** Estado do launcher mapeado do contrato real da API de controle. */
export interface LauncherState {
  running: boolean;
  model: string | null;
  models: { path: string; name: string }[];
}

export interface LauncherClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
  /** Prazo de cada pedido HTTP, em milissegundos. */
  timeoutMs?: number;
}

/** Escolha de fim da geração: deixar parado, religar o mesmo ou carregar outro. */
export interface AfterChoice {
  mode: 'stop' | 'same' | 'other';
  model?: string;
}

/** Intervalo entre tentativas de `state` enquanto o launcher abre. */
const POLL_MS = 250;

/** Prazo padrão de cada pedido HTTP da API de controle. */
const REQUEST_TIMEOUT_MS = 5000;

/** Únicos hosts aceitos para a API de controle (sempre loopback). */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Valida o endereço da API de controle: só `http:` e só loopback
 * (`127.0.0.1`, `localhost` ou `[::1]`), sem usuário/senha, sem caminho além
 * de `/` e sem consulta ou fragmento. Devolve a origem normalizada; caso
 * contrário, lança `Error` em português.
 */
export function validateApiUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(String(url ?? '').trim());
  } catch {
    throw new Error('Endereço da API inválido. Use http://127.0.0.1:8787.');
  }
  if (parsed.protocol !== 'http:') {
    throw new Error('O endereço da API deve usar http:// (apenas local).');
  }
  if (parsed.username || parsed.password) {
    throw new Error('O endereço da API não pode ter usuário ou senha.');
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error('A API de controle só pode ficar em 127.0.0.1, localhost ou [::1].');
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('O endereço da API não pode ter caminho, consulta ou fragmento.');
  }
  return parsed.origin;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function causeMessage(err: unknown): string {
  const cause = (err as { cause?: { message?: unknown } } | undefined)?.cause;
  return typeof cause?.message === 'string' ? cause.message : '';
}

/**
 * Só erros de rede viram `connection_failed` (o `ensureLauncher` então tenta abrir
 * o exe). Um `TypeError: fetch failed` sem código de rede, mas com sintoma de
 * URL/protocolo (ex.: `hppt://x` → "unknown scheme"), é problema de configuração
 * e deve propagar.
 */
function isConnectionFailure(err: unknown): boolean {
  const code = (err as { cause?: { code?: unknown } } | undefined)?.cause?.code;
  if (typeof code === 'string') {
    if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ENOTFOUND') return true;
    if (/TIMEOUT/i.test(code)) return true;
  }
  if (err instanceof TypeError && /fetch failed/i.test(err.message)) {
    return !/unknown scheme|bad port|invalid url|unsupported protocol/i.test(causeMessage(err));
  }
  return false;
}

/**
 * Cliente da API de controle do llama-desktop-launcher.
 * Contrato real (control_api.ts): Bearer em toda chamada; erros `{error:{code,message}}`.
 * O servidor principal é o papel "chat"; start/stop sempre usam esse papel.
 */
export class LauncherClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly pending = new Set<AbortController>();

  constructor({ baseUrl, token, fetch: fetchFn, timeoutMs }: LauncherClientOptions) {
    this.baseUrl = validateApiUrl(baseUrl);
    this.token = token;
    this.fetchFn = fetchFn ?? globalThis.fetch;
    this.timeoutMs = timeoutMs && timeoutMs > 0 ? timeoutMs : REQUEST_TIMEOUT_MS;
  }

  /** Aborta os pedidos ainda pendentes (usado ao cancelar a geração). */
  abort(): void {
    for (const controller of this.pending) controller.abort();
    this.pending.clear();
  }

  /**
   * GET /v1/control/state → {version, models:[{id,name,role}], servers:{chat,decider,reviewer}}.
   * A API nunca expõe caminhos de arquivo: o identificador do catálogo (`id`) ocupa o
   * campo `path` da interface e é o que `start(model)` devolve como `model_id`.
   * Só modelos de papel "chat" entram na lista (são os que o servidor principal aceita).
   */
  async state(): Promise<LauncherState> {
    const s = await this.request('GET', '/v1/control/state');
    const chat = s?.servers?.chat ?? null;
    const models: any[] = Array.isArray(s?.models) ? s.models : [];
    return {
      running: chat != null,
      model: chat?.model_id ? String(chat.model_id) : null,
      models: models
        .filter((m) => m?.role === 'chat')
        .map((m) => ({ path: String(m.id), name: String(m.name ?? m.id) })),
    };
  }

  /** POST /v1/control/start com {role:'chat', model_id} (ID vindo de `state`). */
  async start(model: string): Promise<void> {
    await this.request('POST', '/v1/control/start', { role: 'chat', model_id: model });
  }

  /** POST /v1/control/stop com {role:'chat'} — para só o servidor principal. */
  async stop(): Promise<void> {
    await this.request('POST', '/v1/control/stop', { role: 'chat' });
  }

  private async request(method: 'GET' | 'POST', route: string, body?: unknown): Promise<any> {
    const controller = new AbortController();
    this.pending.add(controller);
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchFn(this.baseUrl + route, {
        method,
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || (err as { code?: string })?.code === 'ABORT_ERR') {
        // Prazo do pedido esgotado (ou cancelamento): o ensureLauncher tenta de novo.
        const error = new Error('A API de controle não respondeu no prazo.') as Error & { code?: string };
        error.code = 'connection_failed';
        throw error;
      }
      if (isConnectionFailure(err)) {
        // Falha de conexão (launcher fechado): marcada para o ensureLauncher abrir o exe.
        const error = new Error('Não foi possível conectar à API de controle do launcher.') as Error & { code?: string };
        error.code = 'connection_failed';
        throw error;
      }
      // URL/protocolo inválido (ex.: 'hppt://x'): propaga um erro claro, sem mascarar.
      const detail = causeMessage(err);
      throw new Error(
        `URL da API de controle inválida (${this.baseUrl}): ${detail || errorMessage(err)}`,
      );
    } finally {
      clearTimeout(timer);
      this.pending.delete(controller);
    }
    let payload: any = null;
    try {
      payload = await res.json();
    } catch {
      /* corpo vazio ou não JSON */
    }
    if (!res.ok) {
      if (res.status === 401) {
        throw new Error('API de controle: token ausente ou inválido (401).');
      }
      const message = payload?.error?.message;
      throw new Error(
        message ? `API de controle (${res.status}): ${message}` : `API de controle respondeu ${res.status}.`,
      );
    }
    return payload;
  }
}

/**
 * Garante que a API de controle responde. Se a conexão falhar (launcher fechado),
 * abre o executável configurado via `spawnFn` (sem shell) e repete `state` até
 * `timeoutMs`. Erro HTTP (ex.: token inválido) significa API ligada: repassa na hora.
 * No timeout, a mensagem cita o card 08, onde a API é ativada no launcher.
 */
export async function ensureLauncher(
  client: LauncherClient,
  launcherExe: string,
  spawnFn: (exe: string) => unknown,
  timeoutMs = 60000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let spawned = false;
  for (;;) {
    try {
      await client.state();
      return;
    } catch (err) {
      if ((err as { code?: string })?.code !== 'connection_failed') throw err;
      if (!spawned) {
        spawned = true;
        if (launcherExe) {
          try {
            // Aguarda 'spawn' ou 'error'; executável ausente vira erro claro.
            await spawnFn(launcherExe);
          } catch (spawnErr) {
            throw new Error(`Não foi possível abrir o launcher: ${errorMessage(spawnErr)}`);
          }
        }
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          'A API de controle do launcher não respondeu a tempo. Abra o launcher e ative a API de controle no card 08.',
        );
      }
      await sleep(Math.min(POLL_MS, remaining));
    }
  }
}

/**
 * Abre o executável do launcher desacoplado do processo atual (sem shell) e
 * aguarda o evento `spawn` ou `error` do ChildProcess. Executável ausente
 * resulta em `Error` clara, sem erro não tratado.
 */
export function spawnDetached(exe: string, spawnFn: typeof nodeSpawn = nodeSpawn): Promise<void> {
  if (!exe) {
    return Promise.reject(
      new Error(
        'Configure o executável do launcher nas Configurações para que ele possa ser aberto automaticamente.',
      ),
    );
  }
  return new Promise<void>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawnFn(exe, [], { detached: true, stdio: 'ignore', windowsHide: true });
    } catch (err) {
      reject(new Error(`Não foi possível abrir o launcher (${exe}): ${errorMessage(err)}`));
      return;
    }
    let spawned = false;
    child.once('spawn', () => {
      spawned = true;
      child.unref();
      resolve();
    });
    child.once('error', (err) => {
      if (spawned) return;
      const code = (err as NodeJS.ErrnoException).code;
      reject(
        new Error(
          code === 'ENOENT'
            ? `Executável do launcher não encontrado: ${exe}`
            : `Não foi possível abrir o launcher (${exe}): ${errorMessage(err)}`,
        ),
      );
    });
  });
}

async function applyAfter(client: LauncherClient, after: AfterChoice, saved: string | null): Promise<void> {
  if (after.mode === 'same' && saved) {
    await client.start(saved);
  } else if (after.mode === 'other' && after.model) {
    await client.start(after.model);
  }
}

/**
 * Libera a GPU antes do job e aplica a escolha de fim depois, mesmo se o job
 * rejeitar (cancelamento). Se o `stop` falhar, o erro propaga: o job não roda
 * e nada é religado. O servidor só é parado pela API, nunca por PID ou nome.
 */
export async function withGpuFree<T>(
  client: LauncherClient,
  job: () => Promise<T>,
  after: AfterChoice,
): Promise<T> {
  const s = await client.state();
  const saved = s.running ? s.model : null;
  if (s.running) await client.stop();
  let result: T;
  try {
    result = await job();
  } catch (jobError) {
    // A escolha de fim ainda é aplicada; o erro do job tem prioridade sobre o do religamento.
    try {
      await applyAfter(client, after, saved);
    } catch {
      /* mantém o erro original do job */
    }
    throw jobError;
  }
  await applyAfter(client, after, saved);
  return result;
}

/**
 * Token da API: variável DEPTRIAGEM_LAUNCHER_TOKEN primeiro, depois
 * DEVTOOLS_LAUNCHER_TOKEN, senão o arquivo `control-api-token.txt` gerado pelo
 * launcher; sem nenhum, null (usuário cola na tela).
 */
export function readToken(env: Record<string, string | undefined>, tokenFile: string): string | null {
  const fromEnv = (env.DEPTRIAGEM_LAUNCHER_TOKEN ?? '').trim();
  if (fromEnv) return fromEnv;
  const fromDevtools = (env.DEVTOOLS_LAUNCHER_TOKEN ?? '').trim();
  if (fromDevtools) return fromDevtools;
  try {
    const saved = fs.readFileSync(tokenFile, 'utf8').trim();
    if (saved) return saved;
  } catch {
    /* arquivo ausente ou ilegível */
  }
  return null;
}
