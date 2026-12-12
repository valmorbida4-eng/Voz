'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { startServer, parseServerArgs } = require('../build/server.js');
const { createCore, mergeHandlers } = require('../build/core.js');
const { CHANNELS, DESKTOP_ONLY_CHANNELS } = require('../build/channels.js');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-server-'));
fs.writeFileSync(
  path.join(dataDir, 'config.json'),
  JSON.stringify({ python: '', updateCheck: false, setupSeen: true }),
);
const TOKEN = 'a'.repeat(64);
let server: any;
const logs: string[] = [];
const JSON_TYPE = { 'content-type': 'application/json' };
const AUTH = { cookie: 'voz_token=' + TOKEN, ...JSON_TYPE };

function request(method: string, url: string, headers: any = {}, body?: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res: any) => {
      let text = '';
      res.on('data', (c: Buffer) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function boot() {
  if (!server) server = await startServer({ port: 0, host: '127.0.0.1', dataDir, token: TOKEN, log: (line: string) => logs.push(line) });
  return server;
}

after(async () => {
  if (server) await server.close();
});

test('parseServerArgs: padrões e opções', () => {
  const d = parseServerArgs([]);
  assert.equal(d.port, 8790);
  assert.equal(d.host, '127.0.0.1');
  assert.equal(d.renewToken, false);
  assert.equal(d.dataDir, path.join(os.homedir(), '.voz'));
  const o = parseServerArgs(['--porta', '9000', '--host', '0.0.0.0', '--novo-token', '--pasta', dataDir]);
  assert.deepEqual(o, { port: 9000, host: '0.0.0.0', renewToken: true, dataDir: path.resolve(dataDir) });
});

test('mergeHandlers recusa canal duplicado', () => {
  assert.throws(() => mergeHandlers({ a: () => 1 }, { a: () => 2 }), /duplicado/);
});

test('núcleo + canais do desktop cobrem exatamente CHANNELS', async () => {
  const core = createCore({
    isServer: true,
    dataDir: () => dataDir,
    documentsDir: () => dataDir,
    appRoot: () => path.join(__dirname, '..'),
    send: () => {},
    chooseFile: async () => null,
    reveal: () => {},
    openFolder: () => {},
  });
  try {
    const desktop = Object.fromEntries(DESKTOP_ONLY_CHANNELS.map((c: string) => [c, () => null]));
    const all = Object.keys(mergeHandlers(core.handlers, desktop)).sort();
    assert.deepEqual(all, [...CHANNELS].sort());
  } finally {
    await core.dispose();
  }
  // O main.ts registra exatamente esses canais do desktop.
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
  const body = main.slice(main.indexOf('function desktopHandlers'), main.indexOf('function isMainWindow'));
  const keys = [...body.matchAll(/^    '([a-z-]+)':/gm)].map((m) => m[1]).sort();
  assert.deepEqual(keys, [...DESKTOP_ONLY_CHANNELS].sort());
});

test('sem token: 401, inclusive estáticos', async () => {
  const s = await boot();
  assert.equal((await request('GET', s.url)).status, 401);
  assert.equal((await request('GET', s.url + 'style.css')).status, 401);
  assert.equal((await request('POST', s.url + 'api/state', {}, '{}')).status, 401);
});

test('token errado: 401 sem cookie', async () => {
  const s = await boot();
  const r = await request('GET', s.url + '?token=errado');
  assert.equal(r.status, 401);
  assert.equal(r.headers['set-cookie'], undefined);
});

test('token certo: 303 com cookie; cookie abre / e a API', async () => {
  const s = await boot();
  const r = await request('GET', s.url + '?token=' + TOKEN);
  assert.equal(r.status, 303);
  assert.equal(r.headers.location, '/');
  const cookie = r.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Max-Age=2592000/);
  const headers = { cookie: cookie.split(';')[0] };
  const index = await request('GET', s.url, headers);
  assert.equal(index.status, 200);
  assert.match(index.text, /<html/i);
  const state = await request('POST', s.url + 'api/state', { ...headers, 'content-type': 'application/json' }, '{}');
  assert.equal(state.status, 200);
  assert.equal(JSON.parse(state.text).ok, true);
  const missing = await request('POST', s.url + 'api/inexistente', { ...headers, ...JSON_TYPE }, '{}');
  assert.equal(missing.status, 404);
  const desktop = await request('POST', s.url + 'api/choose-texts', { ...headers, ...JSON_TYPE }, '{}');
  assert.deepEqual(JSON.parse(desktop.text), { ok: false, message: 'Indisponível no modo servidor.' });
  const traversal = await request('GET', s.url + '..%2Fpackage.json', headers);
  assert.equal(traversal.status, 404);
});

test('SSE recebe evento de host.send', async () => {
  const s = await boot();
  const got = await new Promise<string>((resolve, reject) => {
    const req = http.get(s.url + 'api/events', { headers: { cookie: 'voz_token=' + TOKEN } }, (res: any) => {
      assert.equal(res.statusCode, 200);
      let text = '';
      res.on('data', (c: Buffer) => {
        text += c;
        if (text.includes('"ola"')) {
          req.destroy();
          resolve(text);
        }
      });
      setImmediate(() => s.send('teste', { msg: 'ola' }));
    });
    req.on('error', reject);
  });
  assert.match(got, /event: teste\ndata: \{"msg":"ola"\}\n\n/);
});

test('POST exige JSON e mesma origem', async () => {
  const s = await boot();
  const plain = await request('POST', s.url + 'api/state', { cookie: AUTH.cookie, 'content-type': 'text/plain' }, '{}');
  assert.equal(plain.status, 415);
  const cross = await request('POST', s.url + 'api/state', { ...AUTH, host: '127.0.0.1:8790', origin: 'http://127.0.0.1:9999' }, '{}');
  assert.equal(cross.status, 403);
  const same = await request('POST', s.url + 'api/state', { ...AUTH, host: '127.0.0.1:8790', origin: 'http://127.0.0.1:8790' }, '{}');
  assert.equal(same.status, 200);
  assert.equal(JSON.parse(same.text).ok, true);
});

test('corpo maior que 1 MB dá 413', async () => {
  const s = await boot();
  const r = await request('POST', s.url + 'api/state', AUTH, JSON.stringify({ x: 'a'.repeat(1024 * 1024 + 10) })).catch((err: any) => ({ status: 'erro:' + err.code }));
  assert.equal(r.status, 413);
});

test('estáticos: só a allowlist, sem traversal', async () => {
  const s = await boot();
  const h = { cookie: AUTH.cookie };
  for (const p of ['style.css', 'renderer.js', 'assets/logo.svg']) {
    assert.equal((await request('GET', s.url + p, h)).status, 200, p);
  }
  for (const p of [
    'server.js', 'token.js', 'core.js', 'main.js', 'preload.js', 'setup-cli.js', 'channels.js',
    '%2e%2e/package.json', '%2e%2e%2fpackage.json', '..%5Cpackage.json', '..\\package.json',
    encodeURIComponent(path.join(__dirname, '..', 'package.json')),
    '%2F' + encodeURIComponent(path.join(__dirname, '..', 'package.json').replace(/^\//, '')),
  ]) {
    assert.equal((await request('GET', s.url + p, h)).status, 404, p);
  }
});

test('SSE: no máximo 8 conexões', async () => {
  const s = await boot();
  const open: any[] = [];
  const statuses: number[] = [];
  for (let i = 0; i < 9; i++) {
    statuses.push(await new Promise<number>((resolve, reject) => {
      const req = http.get(s.url + 'api/events', { headers: { cookie: AUTH.cookie } }, (res: any) => {
        open.push(req);
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
    }));
  }
  for (const req of open) req.destroy();
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 200, 200, 503]);
  await new Promise((r) => setTimeout(r, 50));
});

test('o log nunca contém o token', () => {
  assert.ok(!logs.some((line) => line.includes(TOKEN)));
});

function upload(s: any, name: string, body: Buffer, extra: any = {}): Promise<any> {
  const host = new URL(s.url).host;
  return request('POST', s.url + 'api/upload', {
    cookie: AUTH.cookie,
    origin: 'http://' + host,
    'content-type': 'application/octet-stream',
    'x-voz-name': encodeURIComponent(name),
    ...extra,
  }, body as any);
}

test('upload: nome com ../ vira só o nome, dentro de uploads', async () => {
  const s = await boot();
  const r = await upload(s, '../x.wav', Buffer.from('RIFF'));
  assert.equal(r.status, 200);
  const body = JSON.parse(r.text);
  assert.equal(body.ok, true);
  assert.equal(body.data, path.join(dataDir, 'uploads', 'x.wav'));
  assert.equal(fs.readFileSync(body.data, 'utf8'), 'RIFF');
  const win = await upload(s, '..\\..\\y.wav', Buffer.from('a'));
  assert.equal(JSON.parse(win.text).data, path.join(dataDir, 'uploads', 'y.wav'));
  const bad = await upload(s, '..', Buffer.from('a'));
  assert.equal(bad.status, 400);
  const plain = await upload(s, 'z.wav', Buffer.from('a'), { 'content-type': 'application/json' });
  assert.equal(plain.status, 415);
  const cross = await upload(s, 'z.wav', Buffer.from('a'), { host: '127.0.0.1:8790', origin: 'http://evil:1' });
  assert.equal(cross.status, 403);
  const anon = await request('POST', s.url + 'api/upload', { 'content-type': 'application/octet-stream' }, 'a');
  assert.equal(anon.status, 401);
});

test('upload de 51 MB: 413 com mensagem clara', async () => {
  const s = await boot();
  const size = 51 * 1024 * 1024;
  const r = await new Promise<any>((resolve, reject) => {
    const req = http.request(s.url + 'api/upload', {
      method: 'POST',
      headers: {
        cookie: AUTH.cookie,
        'content-type': 'application/octet-stream',
        'x-voz-name': 'grande.wav',
        origin: s.url.replace(/\/$/, ''),
        'content-length': String(size),
      },
    }, (res: any) => {
      let text = '';
      res.on('data', (c: Buffer) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.write(Buffer.alloc(1024));
  });
  assert.equal(r.status, 413);
  assert.match(JSON.parse(r.text).message, /50 MB/);
  assert.equal(fs.existsSync(path.join(dataDir, 'uploads', 'grande.wav')), false);
});

test('choose-file com arquivo enviado grava o caminho; fora de uploads recusa', async () => {
  const s = await boot();
  const up = JSON.parse((await upload(s, 'voz.wav', Buffer.from('RIFF'))).text).data;
  const r = await request('POST', s.url + 'api/choose-file', AUTH, JSON.stringify({ kind: 'wav', target: 'voiceOutro', uploaded: up }));
  assert.deepEqual(JSON.parse(r.text), { ok: true, data: up });
  const out = await request('POST', s.url + 'api/choose-file', AUTH, JSON.stringify({ kind: 'wav', target: 'voiceOutro', uploaded: path.join(dataDir, 'config.json') }));
  assert.equal(JSON.parse(out.text).ok, false);
  const dir = JSON.parse((await request('POST', s.url + 'api/choose-out-dir', AUTH, '{}')).text);
  assert.deepEqual(dir, { ok: true, data: path.join(dataDir, 'saidas') });
});

test('GET /api/file: só caminhos permitidos, WAV com content-type certo', async () => {
  const s = await boot();
  await request('POST', s.url + 'api/choose-out-dir', AUTH, '{}');
  const wav = path.join(dataDir, 'saidas', 'frase.wav');
  fs.writeFileSync(wav, 'RIFFdados');
  const h = { cookie: AUTH.cookie };
  const ok = await request('GET', s.url + 'api/file?path=' + encodeURIComponent(wav), h);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['content-type'], 'audio/wav');
  assert.equal(ok.text, 'RIFFdados');
  const dl = await request('GET', s.url + 'api/file?download=1&path=' + encodeURIComponent(wav), h);
  assert.match(dl.headers['content-disposition'], /attachment/);
  const outside = await request('GET', s.url + 'api/file?path=' + encodeURIComponent(path.join(dataDir, 'config.json')), h);
  assert.equal(outside.status, 403);
  assert.equal((await request('GET', s.url + 'api/file?path=' + encodeURIComponent(wav))).status, 401);
});

test('index.html: todo script/css/img referenciado responde 200', async () => {
  const s = await boot();
  const h = { cookie: AUTH.cookie };
  const index = await request('GET', s.url, h);
  const refs = [...index.text.matchAll(/(?:src|href)="([^"#:]+)"/g)].map((m) => m[1]);
  assert.ok(refs.includes('web-bridge.js'));
  assert.ok(refs.indexOf('web-bridge.js') < refs.indexOf('renderer.js'));
  for (const ref of refs) assert.equal((await request('GET', s.url + ref, h)).status, 200, ref);
  assert.match(index.text, /connect-src 'self'/);
});

function partFiles() {
  const dir = path.join(dataDir, 'uploads');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f: string) => f.endsWith('.parte')) : [];
}

test('upload sem Origin: 403', async () => {
  const s = await boot();
  const r = await request('POST', s.url + 'api/upload', { cookie: AUTH.cookie, 'content-type': 'application/octet-stream', 'x-voz-name': 'a.wav' }, 'a');
  assert.equal(r.status, 403);
});

test('upload: nomes reservados do Windows recusados; ponto/espaço final removido', async () => {
  const s = await boot();
  for (const n of ['CON.wav', 'con', 'Lpt1.txt', 'nul.wav. ']) assert.equal((await upload(s, n, Buffer.from('a'))).status, 400, n);
  const r = await upload(s, 'a.wav.', Buffer.from('a'));
  assert.equal(JSON.parse(r.text).data, path.join(dataDir, 'uploads', 'a.wav'));
});

test('upload abortado não deixa .parte', async () => {
  const s = await boot();
  await new Promise<void>((resolve) => {
    const req = http.request(s.url + 'api/upload', {
      method: 'POST',
      headers: { cookie: AUTH.cookie, origin: s.url.replace(/\/$/, ''), 'content-type': 'application/octet-stream', 'x-voz-name': 'cortado.wav', 'content-length': '100000' },
    });
    req.on('error', () => resolve());
    req.write(Buffer.alloc(1000), () => setTimeout(() => req.destroy(), 50));
  });
  for (let i = 0; i < 40 && partFiles().length; i++) await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(partFiles(), []);
  assert.equal(fs.existsSync(path.join(dataDir, 'uploads', 'cortado.wav')), false);
});

test('dois uploads simultâneos com o mesmo nome geram dois arquivos', async () => {
  const s = await boot();
  const [a, b] = await Promise.all([upload(s, 'par.wav', Buffer.from('1')), upload(s, 'par.wav', Buffer.from('2'))]);
  const pa = JSON.parse(a.text).data;
  const pb = JSON.parse(b.text).data;
  assert.notEqual(pa, pb);
  assert.deepEqual([fs.readFileSync(pa, 'utf8'), fs.readFileSync(pb, 'utf8')].sort(), ['1', '2']);
});
