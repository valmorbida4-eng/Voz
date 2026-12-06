'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { EventEmitter } = require('node:events');

const {
  LauncherClient,
  ensureLauncher,
  spawnDetached,
  validateApiUrl,
  withGpuFree,
  readToken,
} = require('../build/launcher');

// --- helpers -------------------------------------------------------------

const TOKEN = 't'.repeat(40);
const ID_A = 'm_' + 'a'.repeat(16);
const ID_B = 'm_' + 'b'.repeat(16);
const ID_DEC = 'm_' + 'c'.repeat(16);
const CATALOG = [
  { id: ID_A, name: 'Modelo A', role: 'chat' },
  { id: ID_B, name: 'Modelo B', role: 'chat' },
  { id: ID_DEC, name: 'Modelo C', role: 'decider' },
];

// Servidor HTTP falso que reproduz o contrato real do launcher (control_api.ts):
// Bearer, GET state → {version, models:[{id,name,role}], servers:{chat,decider,reviewer}},
// POST start {role:'chat', model_id}, POST stop {role:'chat'}, erros {error:{code,message}}.
async function fakeApi({ token = TOKEN, running = null, failStop = false, port = 0 } = {}) {
  const state = {
    chat: running ? { model_id: running, port: 8080, api_model: 'modelo', host: '127.0.0.1' } : null,
    requests: [],
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : {};
      const auth = String(req.headers.authorization || '');
      state.requests.push({ method: req.method, url: req.url, auth, body });
      const send = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(payload));
      };
      const snapshot = () => ({
        version: 1,
        models: CATALOG,
        servers: { chat: state.chat, decider: null, reviewer: null },
      });
      if (auth !== `Bearer ${token}`) {
        return send(401, { error: { code: 'unauthorized', message: 'Token ausente ou inválido.' } });
      }
      if (req.url === '/v1/control/state' && req.method === 'GET') return send(200, snapshot());
      if (req.url === '/v1/control/stop' && req.method === 'POST') {
        if (body.role !== 'chat') {
          return send(400, { error: { code: 'invalid_role', message: 'role deve ser "chat", "decider" ou "reviewer".' } });
        }
        if (failStop) return send(500, { error: { code: 'internal_error', message: 'Erro interno do launcher.' } });
        state.chat = null;
        return send(200, snapshot());
      }
      if (req.url === '/v1/control/start' && req.method === 'POST') {
        if (body.role !== 'chat') {
          return send(400, { error: { code: 'invalid_role', message: 'role deve ser "chat", "decider" ou "reviewer".' } });
        }
        const model = CATALOG.find((m) => m.id === body.model_id);
        if (!model) return send(404, { error: { code: 'model_not_found', message: 'Modelo não encontrado no catálogo.' } });
        if (model.role !== 'chat') {
          return send(422, { error: { code: 'role_mismatch', message: 'Este é um modelo de decisão: use role "decider".' } });
        }
        state.chat = { model_id: model.id, port: 8080, api_model: 'modelo', host: '127.0.0.1' };
        return send(200, snapshot());
      }
      return send(404, { error: { code: 'not_found', message: 'Rota não encontrada.' } });
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
  return { server, baseUrl, state, close };
}

// Porta efêmera garantidamente livre (nada escutando → conexão recusada).
async function freePort() {
  const srv = http.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  await new Promise((r) => srv.close(r));
  return port;
}

// Servidor que aceita a conexão e nunca responde (testa o prazo dos pedidos).
async function hangingServer() {
  const server = http.createServer(() => { /* nunca responde */ });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });
  return { server, baseUrl, close };
}

const urls = (api) => api.state.requests.map((r) => `${r.method} ${r.url}`);

// --- validateApiUrl --------------------------------------------------------

test('validateApiUrl aceita apenas http loopback e devolve a origem normalizada', () => {
  assert.strictEqual(validateApiUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.strictEqual(validateApiUrl('http://localhost:8787/'), 'http://localhost:8787');
  assert.strictEqual(validateApiUrl('http://[::1]:8787/'), 'http://[::1]:8787');
  assert.strictEqual(validateApiUrl('  http://127.0.0.1:8787  '), 'http://127.0.0.1:8787');
});

test('validateApiUrl recusa protocolo, host, credenciais, caminho, query e hash', () => {
  const invalidos = [
    'https://127.0.0.1:8787',
    'ftp://127.0.0.1:8787',
    'http://192.168.0.1:8787',
    'http://example.com',
    'http://user:pass@127.0.0.1:8787',
    'http://127.0.0.1:8787/v1',
    'http://127.0.0.1:8787?token=x',
    'http://127.0.0.1:8787#frag',
    'hppt://x',
    'não é url',
    '',
  ];
  for (const url of invalidos) {
    assert.throws(() => validateApiUrl(url), /API|endereço/i, `deveria recusar ${JSON.stringify(url)}`);
  }
});

test('LauncherClient valida o endereço no construtor', () => {
  assert.throws(() => new LauncherClient({ baseUrl: 'http://example.com', token: TOKEN }), /loopback|127\.0\.0\.1|API/i);
  assert.doesNotThrow(() => new LauncherClient({ baseUrl: 'http://127.0.0.1:8787', token: TOKEN }));
});

// --- LauncherClient.state --------------------------------------------------

test('state envia Bearer e mapeia servers.chat e o catálogo real para a interface', async () => {
  const api = await fakeApi({ running: ID_A });
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
    const got = await client.state();
    assert.deepStrictEqual(got, {
      running: true,
      model: ID_A,
      models: [
        { path: ID_A, name: 'Modelo A' },
        { path: ID_B, name: 'Modelo B' },
      ],
    });
    const req = api.state.requests.at(-1);
    assert.strictEqual(req.method, 'GET');
    assert.strictEqual(req.url, '/v1/control/state');
    assert.strictEqual(req.auth, `Bearer ${TOKEN}`);
  } finally {
    await api.close();
  }
});

test('state com servidor parado → running:false e model:null', async () => {
  const api = await fakeApi({ running: null });
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
    const got = await client.state();
    assert.strictEqual(got.running, false);
    assert.strictEqual(got.model, null);
    assert.strictEqual(got.models.length, 2);
  } finally {
    await api.close();
  }
});

test('state com 401 rejeita com Error citando o token', async () => {
  const api = await fakeApi();
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: 'x'.repeat(40) });
    await assert.rejects(client.state(), /token/i);
  } finally {
    await api.close();
  }
});

test('start com modelo desconhecido repassa a mensagem de erro da API', async () => {
  const api = await fakeApi();
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
    await assert.rejects(client.start('m_' + '9'.repeat(16)), /Modelo não encontrado/);
    const req = api.state.requests.at(-1);
    assert.deepStrictEqual(req.body, { role: 'chat', model_id: 'm_' + '9'.repeat(16) });
  } finally {
    await api.close();
  }
});

// --- ensureLauncher --------------------------------------------------------

test('ensureLauncher: conexão recusada → chama spawnFn e repete até a API responder', async () => {
  const port = await freePort();
  const client = new LauncherClient({ baseUrl: `http://127.0.0.1:${port}`, token: TOKEN });
  const calls = [];
  let started;
  const spawnFn = (exe) => {
    calls.push(exe);
    started = fakeApi({ port, running: ID_A });
  };
  await ensureLauncher(client, 'C:\\fake\\launcher.exe', spawnFn, 5000);
  assert.deepStrictEqual(calls, ['C:\\fake\\launcher.exe']);
  const api = await started;
  try {
    assert.ok(api.state.requests.some((r) => r.url === '/v1/control/state'), 'deveria repetir o state');
  } finally {
    await api.close();
  }
});

test('ensureLauncher: API já responde → não chama spawnFn', async () => {
  const api = await fakeApi();
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
    let calls = 0;
    await ensureLauncher(client, 'C:\\fake\\launcher.exe', () => calls++, 1000);
    assert.strictEqual(calls, 0);
  } finally {
    await api.close();
  }
});

test('ensureLauncher: timeout → erro citando o card 08', async () => {
  const port = await freePort();
  const client = new LauncherClient({ baseUrl: `http://127.0.0.1:${port}`, token: TOKEN });
  const calls = [];
  await assert.rejects(
    ensureLauncher(client, 'C:\\fake\\launcher.exe', (exe) => calls.push(exe), 300),
    /card 08/i,
  );
  assert.strictEqual(calls.length, 1, 'spawnFn chamado uma vez só');
});

test('ensureLauncher: 401 (API ligada, token errado) não abre o launcher', async () => {
  const api = await fakeApi();
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: 'x'.repeat(40) });
    let calls = 0;
    await assert.rejects(ensureLauncher(client, 'exe', () => calls++, 1000), /token/i);
    assert.strictEqual(calls, 0);
  } finally {
    await api.close();
  }
});

// --- withGpuFree -----------------------------------------------------------

test('withGpuFree: servidor rodando + same → stop, job com GPU livre, start(mesmo)', async () => {
  const api = await fakeApi({ running: ID_A });
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
    let chatDuringJob = 'não rodou';
    const result = await withGpuFree(
      client,
      async () => {
        chatDuringJob = api.state.chat;
        return 42;
      },
      { mode: 'same' },
    );
    assert.strictEqual(result, 42);
    assert.strictEqual(chatDuringJob, null, 'servidor parado durante o job');
    assert.deepStrictEqual(urls(api), [
      'GET /v1/control/state',
      'POST /v1/control/stop',
      'POST /v1/control/start',
    ]);
    assert.strictEqual(api.state.requests[1].body.role, 'chat');
    assert.deepStrictEqual(api.state.requests[2].body, { role: 'chat', model_id: ID_A });
    assert.strictEqual(api.state.chat.model_id, ID_A, 'religou o mesmo modelo');
  } finally {
    await api.close();
  }
});

test('withGpuFree: other → stop, job e start(outro modelo)', async () => {
  const api = await fakeApi({ running: ID_A });
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
    await withGpuFree(client, async () => 'ok', { mode: 'other', model: ID_B });
    assert.deepStrictEqual(urls(api), [
      'GET /v1/control/state',
      'POST /v1/control/stop',
      'POST /v1/control/start',
    ]);
    assert.deepStrictEqual(api.state.requests[2].body, { role: 'chat', model_id: ID_B });
    assert.strictEqual(api.state.chat.model_id, ID_B);
  } finally {
    await api.close();
  }
});

test('withGpuFree: stop (deixar parado) → stop, job e nenhum start', async () => {
  const api = await fakeApi({ running: ID_A });
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
    const result = await withGpuFree(client, async () => 'ok', { mode: 'stop' });
    assert.strictEqual(result, 'ok');
    assert.deepStrictEqual(urls(api), ['GET /v1/control/state', 'POST /v1/control/stop']);
    assert.strictEqual(api.state.chat, null);
  } finally {
    await api.close();
  }
});

test('withGpuFree: stop com erro → job não roda e nada é religado', async () => {
  const api = await fakeApi({ running: ID_A, failStop: true });
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
    let jobCalled = false;
    await assert.rejects(
      withGpuFree(client, async () => { jobCalled = true; }, { mode: 'same' }),
      /500/,
    );
    assert.strictEqual(jobCalled, false);
    assert.strictEqual(api.state.requests.filter((r) => r.url === '/v1/control/start').length, 0);
    assert.strictEqual(api.state.chat.model_id, ID_A, 'servidor continua como estava');
  } finally {
    await api.close();
  }
});

test('withGpuFree: job que rejeita (cancelado) → after ainda aplicado e o erro repassado', async () => {
  for (const after of [{ mode: 'same' }, { mode: 'other', model: ID_B }]) {
    const api = await fakeApi({ running: ID_A });
    try {
      const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
      const err = new Error('Cancelado.');
      await assert.rejects(
        withGpuFree(client, async () => { throw err; }, after),
        (e) => e === err,
      );
      const starts = api.state.requests.filter((r) => r.url === '/v1/control/start');
      assert.strictEqual(starts.length, 1, `after ${after.mode} deveria religar`);
      assert.strictEqual(starts[0].body.model_id, after.mode === 'same' ? ID_A : ID_B);
    } finally {
      await api.close();
    }
  }
});

test('withGpuFree: servidor já parado → não chama stop; same não religa nada', async () => {
  const api = await fakeApi({ running: null });
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
    await withGpuFree(client, async () => 'ok', { mode: 'same' });
    assert.deepStrictEqual(urls(api), ['GET /v1/control/state']);
    assert.strictEqual(api.state.chat, null);
  } finally {
    await api.close();
  }
});

test('withGpuFree: servidor já parado + other → inicia o modelo escolhido', async () => {
  const api = await fakeApi({ running: null });
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN });
    await withGpuFree(client, async () => 'ok', { mode: 'other', model: ID_B });
    assert.deepStrictEqual(urls(api), ['GET /v1/control/state', 'POST /v1/control/start']);
    assert.strictEqual(api.state.chat.model_id, ID_B);
  } finally {
    await api.close();
  }
});

// --- readToken -------------------------------------------------------------

test('readToken: variável DEPTRIAGEM_LAUNCHER_TOKEN tem prioridade sobre o arquivo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-token-'));
  try {
    const file = path.join(dir, 'control-api-token.txt');
    fs.writeFileSync(file, 'f'.repeat(40) + '\n');
    const env = { DEPTRIAGEM_LAUNCHER_TOKEN: ' ' + 'e'.repeat(40) + ' ' };
    assert.strictEqual(readToken(env, file), 'e'.repeat(40));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readToken: sem variável, lê o arquivo com trim (BOM e \\r\\n)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-token-'));
  try {
    const file = path.join(dir, 'control-api-token.txt');
    fs.writeFileSync(file, '\uFEFF' + 'f'.repeat(40) + '\r\n');
    assert.strictEqual(readToken({}, file), 'f'.repeat(40));
    assert.strictEqual(readToken({ DEPTRIAGEM_LAUNCHER_TOKEN: '   ' }, file), 'f'.repeat(40));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readToken: sem variável nem arquivo → null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-token-'));
  try {
    const missing = path.join(dir, 'nao-existe.txt');
    assert.strictEqual(readToken({}, missing), null);
    assert.strictEqual(readToken({ DEPTRIAGEM_LAUNCHER_TOKEN: '' }, missing), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readToken: DEVTOOLS_LAUNCHER_TOKEN vale quando DEPTRIAGEM não está definido', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-token-'));
  try {
    const file = path.join(dir, 'control-api-token.txt');
    fs.writeFileSync(file, 'f'.repeat(40) + '\n');
    const env = { DEVTOOLS_LAUNCHER_TOKEN: ' ' + 'd'.repeat(40) + ' ' };
    assert.strictEqual(readToken(env, file), 'd'.repeat(40));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readToken: DEPTRIAGEM tem prioridade sobre DEVTOOLS, que tem prioridade sobre o arquivo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-token-'));
  try {
    const file = path.join(dir, 'control-api-token.txt');
    fs.writeFileSync(file, 'f'.repeat(40) + '\n');
    const env = {
      DEPTRIAGEM_LAUNCHER_TOKEN: 'e'.repeat(40),
      DEVTOOLS_LAUNCHER_TOKEN: 'd'.repeat(40),
    };
    assert.strictEqual(readToken(env, file), 'e'.repeat(40));
    assert.strictEqual(readToken({ DEVTOOLS_LAUNCHER_TOKEN: '   ' }, file), 'f'.repeat(40));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- erros de rede x URL inválida -----------------------------------------

test('request: conexão recusada vira connection_failed', async () => {
  const port = await freePort();
  const client = new LauncherClient({ baseUrl: `http://127.0.0.1:${port}`, token: TOKEN });
  await assert.rejects(client.state(), (err) => {
    assert.strictEqual(err.code, 'connection_failed');
    assert.match(err.message, /conectar/i);
    return true;
  });
});

test('request: URL inválida (hppt://x) é recusada na construção, sem connection_failed', () => {
  assert.throws(
    () => new LauncherClient({ baseUrl: 'hppt://x', token: TOKEN }),
    (err) => {
      assert.notStrictEqual(err.code, 'connection_failed');
      assert.match(err.message, /API|endereço/i);
      return true;
    },
  );
});

// --- prazo dos pedidos e cancelamento --------------------------------------

test('request: servidor que aceita e nunca responde é abortado com connection_failed', async () => {
  const api = await hangingServer();
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN, timeoutMs: 100 });
    await assert.rejects(client.state(), (err) => {
      assert.strictEqual(err.code, 'connection_failed');
      assert.match(err.message, /prazo|tempo/i);
      return true;
    });
  } finally {
    await api.close();
  }
});

test('request: POST com corpo também respeita o prazo por pedido', async () => {
  const api = await hangingServer();
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN, timeoutMs: 100 });
    await assert.rejects(client.start(ID_A), (err) => {
      assert.strictEqual(err.code, 'connection_failed');
      return true;
    });
  } finally {
    await api.close();
  }
});

test('abort: cancelar aborta os pedidos pendentes', async () => {
  const api = await hangingServer();
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN, timeoutMs: 5000 });
    const pending = client.state();
    setTimeout(() => client.abort(), 30);
    await assert.rejects(pending, (err) => {
      assert.strictEqual(err.code, 'connection_failed');
      return true;
    });
  } finally {
    await api.close();
  }
});

test('ensureLauncher: respeita o prazo total com servidor que nunca responde', async () => {
  const api = await hangingServer();
  try {
    const client = new LauncherClient({ baseUrl: api.baseUrl, token: TOKEN, timeoutMs: 50 });
    const started = Date.now();
    await assert.rejects(
      ensureLauncher(client, 'C:\\fake\\launcher.exe', () => {}, 300),
      /card 08/i,
    );
    assert.ok(Date.now() - started < 5000, 'não deve estourar o prazo total');
  } finally {
    await api.close();
  }
});

// --- abertura do launcher: evento 'error' ----------------------------------

test('ensureLauncher: falha ao abrir o launcher propaga mensagem clara', async () => {
  const port = await freePort();
  const client = new LauncherClient({ baseUrl: `http://127.0.0.1:${port}`, token: TOKEN, timeoutMs: 50 });
  const spawnFn = () => Promise.reject(new Error('Executável do launcher não encontrado: C:\\x.exe'));
  await assert.rejects(
    ensureLauncher(client, 'C:\\x.exe', spawnFn, 5000),
    /não encontrado|não foi possível abrir/i,
  );
});

test("spawnDetached: evento 'error' do ChildProcess vira erro claro, sem erro não tratado", async () => {
  const spawnFn = () => {
    const child = new EventEmitter();
    child.unref = () => {};
    process.nextTick(() => {
      child.emit('error', Object.assign(new Error('spawn C:\\x ENOENT'), { code: 'ENOENT' }));
    });
    return child;
  };
  await assert.rejects(spawnDetached('C:\\x.exe', spawnFn), /não encontrado/i);
});

test('spawnDetached: executável vazio orienta a configuração', async () => {
  await assert.rejects(spawnDetached(''), /Configur/i);
});
