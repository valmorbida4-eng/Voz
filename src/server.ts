import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import * as stream from 'node:stream';
import * as streamPromises from 'node:stream/promises';
import { CHANNELS, DESKTOP_ONLY_CHANNELS } from './channels';
import { createCore, mergeHandlers, type Host, type Input } from './core';
import { loadToken, tokenMatches } from './token';

const UNAVAILABLE = 'Indisponível no modo servidor.';
const MAX_BODY = 1024 * 1024;
const MAX_UPLOAD = 50 * 1024 * 1024;
const UPLOAD_TOO_BIG = 'Arquivo grande demais (máximo 50 MB).';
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

/**
 * Só o nome do arquivo enviado: sem pastas (`/`, `\`), sem pontos/espaços no
 * fim, sem caracteres proibidos e sem nomes reservados do Windows; `null` = inválido.
 */
export function uploadName(raw: string): string | null {
  const name = (raw.split(/[\\/]/).pop() ?? '')
    .replace(/[\x00-\x1f<>:"|?*]/g, '_')
    .trim()
    .replace(/[. ]+$/, '');
  if (!name || name.startsWith('.')) return null;
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) return null;
  return name;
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
  const uploads = path.join(opts.dataDir, 'uploads');
  const clients = new Set<http.ServerResponse>();
  /** Caminho enviado pela ponte para o `choose-file` em curso (lido em seguida pelo núcleo). */
  let pendingPick: string | null = null;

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
    chooseFile: async () => {
      const picked = pendingPick;
      pendingPick = null;
      return picked ?? unavailable();
    },
    reveal: () => unavailable(),
    openFolder: () => unavailable(),
  };
  const core = createCore(host);
  if (!core.config().python && fs.existsSync(venvPython(opts.dataDir))) {
    core.updateConfig({ python: venvPython(opts.dataDir) });
  }
  const desktop: Record<string, (input: Input) => unknown> = Object.fromEntries(
    DESKTOP_ONLY_CHANNELS.map((channel) => [channel, unavailable]),
  );
  // No navegador a pasta de saída é fixa: `<dataDir>/saidas`.
  desktop['choose-out-dir'] = () => {
    core.updateConfig({ outDir: documents });
    return documents;
  };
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

  /** Mesma origem (quando o navegador manda `Origin`). Ver nota sobre o Host abaixo. */
  function sameOrigin(req: http.IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    try {
      const originHost = new URL(origin).host;
      return !!originHost && originHost === req.headers.host;
    } catch {
      return false;
    }
  }

  function tooBig(req: http.IncomingMessage, res: http.ServerResponse, msg: string): void {
    res.setHeader('connection', 'close');
    json(res, 413, { ok: false, message: msg });
    res.on('finish', () => req.destroy());
  }

  /** `POST /api/upload`: corpo binário, nome em `x-voz-name`; grava em `<dataDir>/uploads`. */
  async function handleUpload(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/octet-stream') {
      json(res, 415, { ok: false, message: 'Use content-type application/octet-stream.' });
      return;
    }
    let raw = '';
    try {
      raw = decodeURIComponent(String(req.headers['x-voz-name'] ?? ''));
    } catch {
      raw = '';
    }
    const name = uploadName(raw);
    if (!name) {
      json(res, 400, { ok: false, message: 'Nome de arquivo inválido.' });
      return;
    }
    if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD) {
      tooBig(req, res, UPLOAD_TOO_BIG);
      return;
    }
    fs.mkdirSync(uploads, { recursive: true });
    const part = path.join(uploads, `.${crypto.randomBytes(8).toString('hex')}.parte`);
    let size = 0;
    const counter = new stream.Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length;
        if (size > MAX_UPLOAD) done(new HttpError(413, UPLOAD_TOO_BIG));
        else done(null, chunk);
      },
    });
    // `pipeline` não percebe o aborto do cliente em todos os casos: 'close' antes de 'end' aborta.
    let ended = false;
    req.once('end', () => (ended = true));
    const aborted = new Promise<never>((_, reject) => {
      req.once('close', () => {
        if (!ended) reject(new Error('Envio interrompido.'));
      });
    });
    aborted.catch(() => undefined);
    const out = fs.createWriteStream(part, { flags: 'wx' });
    try {
      await Promise.race([streamPromises.pipeline(req, counter, out), aborted]);
    } catch (err) {
      // Fecha o arquivo antes de apagar: no Windows um handle aberto impede o rm.
      if (!out.closed) {
        await new Promise<void>((resolve) => {
          out.once('close', () => resolve());
          out.destroy();
        });
      }
      fs.rmSync(part, { force: true });
      if (err instanceof HttpError) tooBig(req, res, err.message);
      else if (!res.destroyed) {
        res.setHeader('connection', 'close');
        json(res, 400, { ok: false, message: message(err) });
      }
      return;
    }
    const ext = path.extname(name);
    const base = name.slice(0, name.length - ext.length);
    let file = '';
    try {
      for (let n = 1; ; n++) {
        const candidate = path.join(uploads, n === 1 ? name : `${base}-${n}${ext}`);
        try {
          // `wx` reserva o nome de forma atômica; dois envios simultâneos não colidem.
          fs.closeSync(fs.openSync(candidate, 'wx'));
          file = candidate;
          break;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n > 1000) throw err;
        }
      }
      fs.renameSync(part, file);
    } catch (err) {
      fs.rmSync(part, { force: true });
      // Libera o nome reservado: o placeholder de 0 bytes não deve sobrar.
      if (file) fs.rmSync(file, { force: true });
      json(res, 500, { ok: false, message: message(err) });
      return;
    }
    json(res, 200, { ok: true, data: file });
  }

  /** `GET /api/file?path=…`: WAV dentro das pastas permitidas; `download=1` baixa. */
  function handleFile(url: URL, res: http.ServerResponse): void {
    let file: string;
    try {
      file = core.allowedPath(url.searchParams.get('path') ?? '');
      if (path.extname(file).toLowerCase() !== '.wav') throw new Error('Apenas arquivos WAV.');
    } catch (err) {
      json(res, 403, { ok: false, message: message(err) });
      return;
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      json(res, 404, { ok: false, message: 'Arquivo não encontrado.' });
      return;
    }
    const headers: http.OutgoingHttpHeaders = {
      'content-type': MIME['.wav'],
      'content-length': fs.statSync(file).size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    };
    if (url.searchParams.get('download')) {
      const name = path.basename(file);
      headers['content-disposition'] =
        `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;
    }
    res.writeHead(200, headers);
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

    if (url.pathname === '/api/file' && req.method === 'GET') {
      handleFile(url, res);
      return;
    }

    if (url.pathname === '/api/upload') {
      if (req.method !== 'POST') {
        json(res, 405, { ok: false, message: 'Use POST.' });
        return;
      }
      // Upload exige Origin (o navegador sempre manda em POST de fetch).
      if (req.headers.origin === undefined || !sameOrigin(req)) {
        json(res, 403, { ok: false, message: 'Origem não permitida.' });
        return;
      }
      await handleUpload(req, res);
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
      if (!sameOrigin(req)) {
        json(res, 403, { ok: false, message: 'Origem não permitida.' });
        return;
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
          tooBig(req, res, err.message);
        } else {
          json(res, 400, { ok: false, message: message(err) });
        }
        return;
      }
      try {
        if (channel === 'choose-file') {
          // A ponte envia o arquivo antes (`/api/upload`) e manda o caminho aqui.
          const uploaded = path.resolve(String(input.uploaded ?? ''));
          const inside = uploaded.startsWith(path.resolve(uploads) + path.sep);
          if (!input.uploaded || !inside || !fs.existsSync(uploaded)) throw new Error('Envie o arquivo pelo navegador.');
          pendingPick = uploaded;
        }
        const data = await handlers[channel](input);
        json(res, 200, { ok: true, data: data ?? null });
      } catch (err) {
        json(res, 200, { ok: false, message: message(err) });
      } finally {
        pendingPick = null;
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
