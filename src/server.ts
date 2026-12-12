import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { CHANNELS, DESKTOP_ONLY_CHANNELS } from './channels';
import { createCore, mergeHandlers, type Host, type Input } from './core';
import { loadToken, tokenMatches } from './token';

const UNAVAILABLE = 'Indisponível no modo servidor.';
const MAX_BODY = 1024 * 1024;
const COOKIE = 'voz_token';
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60;
const MAX_SSE_CLIENTS = 8;
const HEARTBEAT_MS = 25000;
/** Arquivos que o `index.html` carrega (o resto de `build/` é código do servidor). */
const STATIC_FILES = new Set([
  'index.html',
  'style.css',
  'renderer.js',
  'wav16.js',
  'cvaudio.js',
  'web-bridge.js',
  'icon.png',
  'icon.ico',
]);
const STATIC_EXT = new Set(['.html', '.js', '.css', '.png', '.svg', '.ico', '.woff2', '.json']);

class HttpError extends Error {
  constructor(readonly status: number, msg: string) {
    super(msg);
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wav': 'audio/wav',
};

export interface ServerArgs {
  port: number;
  host: string;
  renewToken: boolean;
  dataDir: string;
}

/** `--porta N`, `--host H`, `--novo-token`, `--pasta DIR`. */
export function parseServerArgs(argv: string[]): ServerArgs {
  const out: ServerArgs = { port: 8790, host: '127.0.0.1', renewToken: false, dataDir: path.join(os.homedir(), '.voz') };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`Falta o valor de ${arg}.`);
      return value;
    };
    if (arg === '--porta' || arg === '--port') {
      const port = Number(next());
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Porta inválida.');
      out.port = port;
    } else if (arg === '--host') out.host = next();
    else if (arg === '--novo-token') out.renewToken = true;
    else if (arg === '--pasta') out.dataDir = path.resolve(next());
    else throw new Error(`Opção desconhecida: ${arg}`);
  }
  return out;
}

export interface ServerOptions {
  port: number;
  host: string;
  dataDir: string;
  token: string;
  /** Pasta dos estáticos (padrão: a pasta deste arquivo, `build/`). */
  staticDir?: string;
  /** Saída de log (nunca recebe o token). */
  log?: (line: string) => void;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.removeAllListeners('data');
        req.pause();
        reject(new HttpError(413, 'Pedido grande demais.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function venvPython(dataDir: string): string {
  const env = path.join(dataDir, 'python-env');
  return process.platform === 'win32' ? path.join(env, 'Scripts', 'python.exe') : path.join(env, 'bin', 'python');
}

/** Sobe o servidor HTTP do Voz. O token nunca vai para o log. */
export async function startServer(opts: ServerOptions): Promise<{
  url: string;
  send(channel: string, payload: unknown): void;
  close(): Promise<void>;
}> {
  const staticDir = path.resolve(opts.staticDir ?? __dirname);
  const log = opts.log ?? ((line: string) => console.log(line));
  const documents = path.join(opts.dataDir, 'saidas');
  fs.mkdirSync(documents, { recursive: true });
  const clients = new Set<http.ServerResponse>();

  function send(channel: string, payload: unknown): void {
    const frame = `event: ${channel}\ndata: ${JSON.stringify(payload ?? null)}\n\n`;
    for (const res of clients) res.write(frame);
  }

  const unavailable = (): never => {
    throw new Error(UNAVAILABLE);
  };
  const host: Host = {
    isServer: true,
    dataDir: () => opts.dataDir,
    documentsDir: () => documents,
    appRoot: () => path.join(__dirname, '..'),
    send,
    chooseFile: async () => unavailable(),
    reveal: () => unavailable(),
    openFolder: () => unavailable(),
  };
  const core = createCore(host);
  if (!core.config().python && fs.existsSync(venvPython(opts.dataDir))) {
    core.updateConfig({ python: venvPython(opts.dataDir) });
  }
  const desktop = Object.fromEntries(DESKTOP_ONLY_CHANNELS.map((channel) => [channel, unavailable]));
  const handlers = mergeHandlers(core.handlers, desktop);
  core.ensureProbe();

  function json(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  function serveStatic(pathname: string, res: http.ServerResponse): void {
    let rel: string;
    try {
      rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    } catch {
      rel = '';
    }
    const name = rel.replace(/^\/+/, '');
    const allowed =
      /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)?$/.test(name) &&
      !name.split('/').some((part) => part.startsWith('.')) &&
      STATIC_EXT.has(path.extname(name).toLowerCase()) &&
      (STATIC_FILES.has(name) || name.startsWith('assets/'));
    const file = path.resolve(staticDir, name);
    const inside = file.startsWith(staticDir + path.sep);
    if (!allowed || !inside || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Não encontrado.');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    fs.createReadStream(file).pipe(res);
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const queryToken = url.searchParams.get('token');
    if (queryToken !== null) {
      if (!tokenMatches(opts.token, queryToken)) {
        res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Token inválido.');
        return;
      }
      res.writeHead(303, {
        location: '/',
        'set-cookie': `${COOKIE}=${opts.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_MAX_AGE}`,
      });
      res.end();
      return;
    }
    if (!tokenMatches(opts.token, readCookie(req.headers.cookie, COOKIE))) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Acesso negado: abra o link com o token.');
      return;
    }

    if (url.pathname === '/api/events' && req.method === 'GET') {
      if (clients.size >= MAX_SSE_CLIENTS) {
        json(res, 503, { ok: false, message: 'Conexões de eventos demais.' });
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      res.write(': ok\n\n');
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
      ping.unref();
      req.on('close', () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      const channel = url.pathname.slice('/api/'.length);
      if (req.method !== 'POST') {
        json(res, 405, { ok: false, message: 'Use POST.' });
        return;
      }
      if (!CHANNELS.includes(channel) || !Object.prototype.hasOwnProperty.call(handlers, channel)) {
        json(res, 404, { ok: false, message: 'Canal desconhecido.' });
        return;
      }
      // Sem checagem do cabeçalho Host de propósito: no Colab o servidor fica em
      // 127.0.0.1 atrás do túnel (cloudflared) e o Host chega como o domínio do
      // túnel. Token + Origin bastam contra CSRF.
      const origin = req.headers.origin;
      if (origin !== undefined) {
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          /* Origin inválida: recusa abaixo */
        }
        if (!originHost || originHost !== req.headers.host) {
          json(res, 403, { ok: false, message: 'Origem não permitida.' });
          return;
        }
      }
      const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/json') {
        json(res, 415, { ok: false, message: 'Use content-type application/json.' });
        return;
      }
      let input: Input;
      try {
        const text = await readBody(req);
        const parsed: unknown = text ? JSON.parse(text) : {};
        input = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Input) : {};
      } catch (err) {
        if (err instanceof HttpError) {
          res.setHeader('connection', 'close');
          json(res, err.status, { ok: false, message: err.message });
          res.on('finish', () => req.destroy());
        } else {
          json(res, 400, { ok: false, message: message(err) });
        }
        return;
      }
      try {
        const data = await handlers[channel](input);
        json(res, 200, { ok: true, data: data ?? null });
      } catch (err) {
        json(res, 200, { ok: false, message: message(err) });
      }
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }
    serveStatic(url.pathname, res);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      log(`Erro no pedido: ${message(err)}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host, () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : opts.port;
  const shownHost = opts.host.includes(':') ? `[${opts.host}]` : opts.host;

  return {
    url: `http://${shownHost}:${port}/`,
    send,
    async close(): Promise<void> {
      for (const res of clients) res.end();
      server.closeAllConnections();
      clients.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await core.dispose();
    },
  };
}

async function main(): Promise<void> {
  const args = parseServerArgs(process.argv.slice(2));
  fs.mkdirSync(args.dataDir, { recursive: true });
  const token = loadToken(process.env, path.join(args.dataDir, 'config', 'token'), args.renewToken);
  const server = await startServer({ ...args, token });
  // Única linha que mostra o token.
  console.log(`Voz no navegador: ${server.url}?token=${token}`);
  const stop = (): void => {
    void server.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(message(err));
    process.exit(1);
  });
}
