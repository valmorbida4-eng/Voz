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
  if (!server) server = await startServer({ port: 0, host: '127.0.0.1', dataDir, token: TOKEN, log: () => {} });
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
  const headers = { cookie: cookie.split(';')[0] };
  const index = await request('GET', s.url, headers);
  assert.equal(index.status, 200);
  assert.match(index.text, /<html/i);
  const state = await request('POST', s.url + 'api/state', { ...headers, 'content-type': 'application/json' }, '{}');
  assert.equal(state.status, 200);
  assert.equal(JSON.parse(state.text).ok, true);
  const missing = await request('POST', s.url + 'api/inexistente', headers, '{}');
  assert.equal(missing.status, 404);
  const desktop = await request('POST', s.url + 'api/choose-texts', headers, '{}');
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
