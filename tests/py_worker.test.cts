'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { PyWorker } = require('../build/py_worker');
const { readWav } = require('../build/tts');

const fixture = path.join(__dirname, 'fixtures', 'fake-worker.cts');
const venvPython = 'C:\\tts-teste\\venv\\Scripts\\python.exe';
const realScript = path.join(__dirname, '..', 'python', 'voz_worker.py');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-pyworker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeWorker(t, opts: any = {}) {
  let spawns = 0;
  const worker = new PyWorker({
    python: 'python-fake',
    script: 'voz_worker.py',
    idleMs: opts.idleMs === undefined ? 600000 : opts.idleMs,
    spawn: (exe, args, options) => {
      spawns++;
      return spawn(process.execPath, [fixture, ...args], {
        ...options,
        env: { ...process.env, ...(opts.env || {}) },
      });
    },
  });
  t.after(() => worker.kill());
  return { worker, spawns: () => spawns };
}

function sayReq(dir, name, text = 'Olá, mundo.') {
  return { text, ref: null, ref_text: null, out: path.join(dir, name + '.wav') };
}

test('probe devolve quais motores estão instalados', async (t) => {
  const { worker } = makeWorker(t);
  const engines = await worker.probe();
  assert.deepStrictEqual(engines, { chatterbox: true, qwen: true, kokoro: false });
});

test('load e say geram WAV com audio_sec e elapsed_sec', async (t) => {
  const dir = tempDir(t);
  const { worker } = makeWorker(t);

  await worker.load('chatterbox');
  const req = sayReq(dir, 'saida');
  const result = await worker.say(req);

  assert.ok(result.audio_sec > 0);
  assert.ok(result.elapsed_sec >= 0);
  assert.ok(fs.existsSync(req.out), 'WAV de saída deve existir');
  const wav = readWav(fs.readFileSync(req.out));
  assert.ok(wav.data.length > 0);
});

test('erro do worker rejeita com a mensagem devolvida', async (t) => {
  const dir = tempDir(t);
  const { worker } = makeWorker(t, { env: { FAKE_WORKER_FAIL_SAY: '1' } });
  await assert.rejects(worker.say(sayReq(dir, 'falha')), /Falha simulada na geração/);
});

test('load com erro rejeita com a mensagem devolvida', async (t) => {
  const { worker } = makeWorker(t, { env: { FAKE_WORKER_FAIL_LOAD: '1' } });
  await assert.rejects(worker.load('qwen'), /Falha simulada no load/);
});

test('load repetido do mesmo motor é ignorado (não recarrega o modelo)', async (t) => {
  const { worker, spawns } = makeWorker(t, { env: { FAKE_WORKER_FAIL_SECOND_LOAD: '1' } });
  await worker.load('chatterbox');
  await worker.load('chatterbox');
  assert.strictEqual(spawns(), 1, 'o mesmo processo segue vivo e não envia um 2º load');
});

test('morte inesperada rejeita com o stderr e o próximo pedido reinicia', async (t) => {
  const dir = tempDir(t);
  const { worker, spawns } = makeWorker(t, { env: { FAKE_WORKER_DIE_ON_SAY: '1' } });

  await assert.rejects(worker.say(sayReq(dir, 'morte')), /ERRO_SIMULADO/);
  assert.strictEqual(spawns(), 1);

  const engines = await worker.probe();
  assert.strictEqual(engines.chatterbox, true);
  assert.strictEqual(spawns(), 2, 'deve iniciar um processo novo depois da morte');
});

test('pedidos simultâneos são serializados e todos concluem', async (t) => {
  const dir = tempDir(t);
  const { worker } = makeWorker(t, { env: { FAKE_WORKER_SAY_MS: '30' } });

  const a = sayReq(dir, 'a', 'Primeiro texto.');
  const b = sayReq(dir, 'b', 'Segundo texto.');
  const [ra, rb] = await Promise.all([worker.say(a), worker.say(b)]);

  assert.ok(ra.audio_sec > 0);
  assert.ok(rb.audio_sec > 0);
  assert.ok(fs.existsSync(a.out));
  assert.ok(fs.existsSync(b.out));
});

test('linha fora do protocolo no stdout não derruba o pedido', async (t) => {
  const dir = tempDir(t);
  const { worker } = makeWorker(t, { env: { FAKE_WORKER_JUNK: '1' } });
  const result = await worker.say(sayReq(dir, 'junk'));
  assert.ok(result.audio_sec > 0);
});

test('timeout ocioso encerra o processo e o próximo pedido reinicia', async (t) => {
  const { worker, spawns } = makeWorker(t, { idleMs: 60 });

  await worker.probe();
  assert.strictEqual(spawns(), 1);
  await sleep(250);
  assert.strictEqual(spawns(), 1, 'processo ocioso deve ter sido encerrado');

  await worker.probe();
  assert.strictEqual(spawns(), 2, 'pedido após o timeout inicia processo novo');
});

test('kill rejeita o pedido pendente e encerra o filho', async (t) => {
  const dir = tempDir(t);
  const { worker } = makeWorker(t, { env: { FAKE_WORKER_SAY_MS: '5000' } });

  const pending = worker.say(sayReq(dir, 'cancelado'));
  await sleep(80);
  worker.kill();
  await assert.rejects(pending, /encerrado/i);
});

test('eventos do processo antigo são ignorados ao substituí-lo', async (t) => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');

  const children: any[] = [];
  const spawnFn = () => {
    const child = new EventEmitter();
    child.pid = 4000 + children.length;
    child.killed = false;
    child.exitCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {
      child.killed = true;
      return true;
    };
    child.stdin.setEncoding('utf8');
    child.stdin.on('data', (chunk) => {
      for (const line of String(chunk).split('\n')) {
        if (!line.trim()) continue;
        const req = JSON.parse(line);
        if (req.cmd === 'probe') {
          child.stdout.write(
            JSON.stringify({ ok: true, engines: { chatterbox: true, qwen: false, kokoro: false } }) + '\n',
          );
        }
        // 'say' fica sem resposta: o teste responde (ou não) manualmente.
      }
    });
    children.push(child);
    return child;
  };

  const worker = new PyWorker({
    python: 'python-fake',
    script: 'voz_worker.py',
    spawn: spawnFn,
    kill: () => Promise.resolve(),
  });
  t.after(() => worker.kill());

  const dir = tempDir(t);
  const first = worker.say(sayReq(dir, 'primeiro'));
  await sleep(20);
  assert.strictEqual(children.length, 1);

  // Substitui o processo: o pedido antigo é rejeitado e um novo worker nasce.
  const killing = worker.kill();
  await assert.rejects(first, /encerrado/i);
  await killing;

  const second = worker.say(sayReq(dir, 'segundo'));
  await sleep(20);
  assert.strictEqual(children.length, 2);

  // Eventos atrasados do processo antigo não podem tocar o pedido novo.
  children[0].emit('error', new Error('processo antigo'));
  children[0].stdout.write(JSON.stringify({ ok: false, error: 'processo antigo' }) + '\n');
  children[0].emit('close', 1);
  await sleep(20);
  let settled = false;
  second.then(() => { settled = true; }, () => { settled = true; });
  await sleep(10);
  assert.strictEqual(settled, false, 'o pedido novo não pode ser afetado pelo processo antigo');

  // O processo novo responde normalmente.
  children[1].stdout.write(JSON.stringify({ ok: true, audio_sec: 1, elapsed_sec: 1 }) + '\n');
  const result = await second;
  assert.strictEqual(result.audio_sec, 1);
});

test('python ausente rejeita o probe sem travar', async (t) => {
  const dir = tempDir(t);
  const worker = new PyWorker({
    python: path.join(dir, 'python-inexistente.exe'),
    script: realScript,
  });
  t.after(() => worker.kill());
  await assert.rejects(worker.probe(), /Python/);
});

test(
  'probe real no venv de teste confirma chatterbox e qwen e informa o kokoro',
  { skip: !fs.existsSync(venvPython), timeout: 60000 },
  async (t) => {
    const worker = new PyWorker({ python: venvPython, script: realScript });
    t.after(() => worker.kill());
    const engines = await worker.probe();
    assert.strictEqual(engines.chatterbox, true);
    assert.strictEqual(engines.qwen, true);
    assert.strictEqual(typeof engines.kokoro, 'boolean');
  },
);
