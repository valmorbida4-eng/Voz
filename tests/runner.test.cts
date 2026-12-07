'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { MAX_CHARS, readWav } = require('../build/tts');
const {
  Runner,
  HiggsSynth,
  PySynth,
  pruneCache,
  killChild,
  writeWavNoFollow,
} = require('../build/runner');
const { PyWorker } = require('../build/py_worker');

const higgsFixture = path.join(__dirname, 'fixtures', 'fake-higgs.cts');
const workerFixture = path.join(__dirname, 'fixtures', 'fake-worker.cts');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-runner-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeFakeSpawn(env = {}, onSpawn) {
  return (exe, args, options) => {
    if (onSpawn) onSpawn();
    return spawn(process.execPath, [higgsFixture, ...args], {
      ...options,
      env: { ...process.env, ...env },
    });
  };
}

function makeHiggsSynth(env = {}, onSpawn) {
  return new HiggsSynth({
    exe: 'higgs_cli_fake',
    model: 'modelo-teste',
    tokenizer: 'tokenizer-teste',
    spawn: makeFakeSpawn(env, onSpawn),
  });
}

function makeRunner(dir, options: any = {}) {
  const synth = options.synth || makeHiggsSynth(options.env, options.onSpawn);
  return new Runner({
    synth,
    model: options.model || 'modelo-teste',
    engine: options.engine || 'higgs',
    cacheDir: options.cacheDir || path.join(dir, 'cache'),
    ignoreCache: options.ignoreCache,
  });
}

function makeWorker(t, env: any = {}) {
  const worker = new PyWorker({
    python: 'python-fake',
    script: 'voz_worker.py',
    spawn: (exe, args, options) => spawn(process.execPath, [workerFixture, ...args], {
      ...options,
      env: { ...process.env, ...env },
    }),
  });
  t.after(() => worker.kill());
  return worker;
}

function job(dir, name, text) {
  return {
    name,
    text,
    ref: path.join(dir, 'voz.wav'),
    out: path.join(dir, 'saida', name + '.wav'),
  };
}

function wavInfo(file) {
  const wav = readWav(fs.readFileSync(file));
  return {
    dataBytes: wav.data.length,
    byteRate: wav.fmt.readUInt32LE(8),
  };
}

test('run gera um WAV por job e reporta progresso', async (t) => {
  const dir = tempDir(t);
  const runner = makeRunner(dir);
  const progress: any[] = [];
  const jobs = [
    job(dir, 'primeiro', 'Primeiro parágrafo.\n\nSegundo parágrafo.'),
    job(dir, 'segundo', 'Outro texto.'),
  ];

  const results = await runner.run(jobs, (p) => progress.push(p));

  assert.strictEqual(results.length, 2);
  for (let i = 0; i < jobs.length; i++) {
    assert.strictEqual(results[i].name, jobs[i].name);
    assert.strictEqual(results[i].out, jobs[i].out);
    assert.strictEqual(results[i].ok, true);
    assert.ok(fs.existsSync(jobs[i].out), 'WAV de saída deve existir');
    const info = wavInfo(jobs[i].out);
    assert.ok(info.dataBytes > 0);
    assert.ok(results[i].audioSec > 0);
    assert.ok(results[i].elapsedSec >= 0);
  }

  assert.ok(progress.length >= 3, 'deve haver progresso para cada trecho');
  assert.deepStrictEqual(
    progress.map((p) => [p.file, p.files, p.chunk, p.chunks]),
    [[1, 2, 1, 2], [1, 2, 2, 2], [2, 2, 1, 1]],
  );
  assert.ok(progress.every((p) => p.elapsedSec >= 0));
  assert.strictEqual(progress[progress.length - 1].rtf, 1.2);
  assert.strictEqual(runner.busy, false);
});

test('segunda execução dos mesmos jobs usa o cache e não chama o filho', async (t) => {
  const dir = tempDir(t);
  let spawns = 0;
  const runner = makeRunner(dir, { onSpawn: () => { spawns++; } });
  const jobs = [job(dir, 'cache', 'Texto que será guardado no cache.')];

  const first = await runner.run(jobs, () => {});
  assert.strictEqual(first[0].ok, true);
  const afterFirstRun = spawns;
  assert.ok(afterFirstRun > 0);

  const second = await runner.run(jobs, () => {});
  assert.strictEqual(second[0].ok, true);
  assert.strictEqual(spawns, afterFirstRun, 'cache deve evitar novos processos');
  assert.ok(fs.existsSync(jobs[0].out));
});

test('cache separa a transcrição de referência (Qwen)', async (t) => {
  const dir = tempDir(t);
  let spawns = 0;
  const runner = makeRunner(dir, { engine: 'qwen', onSpawn: () => { spawns++; } });
  const withText = (refText) => ({ ...job(dir, 'voz', 'Texto com transcrição.'), refText });

  await runner.run([withText('Fala A.')], () => {});
  const after = spawns;
  await runner.run([withText('Fala B.')], () => {});
  assert.strictEqual(spawns, after + 1, 'transcrição diferente deve gerar de novo');

  await runner.run([withText('Fala A.')], () => {});
  assert.strictEqual(spawns, after + 1, 'a mesma transcrição reusa o cache');
});

test('cache separa motores: o mesmo trecho em motores diferentes não colide', async (t) => {
  const dir = tempDir(t);
  let spawns = 0;
  const synth = makeHiggsSynth({}, () => { spawns++; });
  const cacheDir = path.join(dir, 'cache');
  const runnerHiggs = new Runner({ synth, model: 'modelo-teste', engine: 'higgs', cacheDir });
  const runnerQwen = new Runner({ synth, model: 'modelo-teste', engine: 'qwen', cacheDir });
  const jobs = [job(dir, 'mesmo', 'Mesmo texto e mesma voz.')];

  await runnerHiggs.run(jobs, () => {});
  const afterHiggs = spawns;
  await runnerQwen.run(jobs, () => {});
  assert.strictEqual(spawns, afterHiggs + 1, 'o motor diferente deve gerar de novo');

  await runnerHiggs.run(jobs, () => {});
  await runnerQwen.run(jobs, () => {});
  assert.strictEqual(spawns, afterHiggs + 1, 'cada motor usa o próprio cache');

  const files = fs.readdirSync(cacheDir).filter((name) => name.endsWith('.wav'));
  assert.strictEqual(files.length, 2, 'um arquivo de cache por motor');
});

test('PySynth com worker (fake-worker) gera WAV pelo Runner', async (t) => {
  const dir = tempDir(t);
  const worker = makeWorker(t);
  const runner = makeRunner(dir, { synth: new PySynth(worker, 'chatterbox'), engine: 'chatterbox' });
  const progress: any[] = [];
  const jobs = [job(dir, 'py', 'Olá, gerado pelo worker Python.')];

  const results = await runner.run(jobs, (p) => progress.push(p));

  assert.strictEqual(results[0].ok, true);
  assert.ok(fs.existsSync(jobs[0].out));
  assert.ok(progress.length > 0);
  assert.ok(progress[0].rtf === null || typeof progress[0].rtf === 'number');
});

test('erro do worker falha o job e a fila segue para o próximo', async (t) => {
  const dir = tempDir(t);
  const worker = makeWorker(t, { FAKE_WORKER_FAIL_FIRST_SAY: '1' });
  const runner = makeRunner(dir, { synth: new PySynth(worker, 'chatterbox'), engine: 'chatterbox' });
  const jobs = [
    job(dir, 'primeiro', 'Primeiro trecho.'),
    job(dir, 'segundo', 'Segundo trecho.'),
  ];

  const results = await runner.run(jobs, () => {});

  assert.strictEqual(results[0].ok, false);
  assert.match(results[0].error, /primeira geração|Falha simulada/i);
  assert.strictEqual(results[1].ok, true, 'a fila não pode parar por causa do erro');
  assert.ok(fs.existsSync(jobs[1].out));
});

test('texto vazio ou acima de MAX_CHARS falha sem interromper o próximo job', async (t) => {
  const dir = tempDir(t);
  let spawns = 0;
  const runner = makeRunner(dir, { onSpawn: () => { spawns++; } });
  const jobs = [
    job(dir, 'vazio', '   '),
    job(dir, 'grande', 'a'.repeat(MAX_CHARS + 1)),
    job(dir, 'valido', 'Este job deve ser processado.'),
  ];

  const results = await runner.run(jobs, () => {});

  assert.strictEqual(results[0].ok, false);
  assert.match(results[0].error, /vazio/i);
  assert.strictEqual(results[1].ok, false);
  assert.match(results[1].error, /10\.000|limite/i);
  assert.strictEqual(results[2].ok, true);
  assert.ok(fs.existsSync(jobs[2].out));
  assert.strictEqual(spawns, 1, 'somente o job válido deve gerar processo');
});

test('cancel mata o filho atual, devolve Cancelado e limpa .tmp.wav', async (t) => {
  const dir = tempDir(t);
  let notifySpawn;
  const spawned = new Promise((resolve) => { notifySpawn = resolve; });
  const runner = makeRunner(dir, {
    env: { FAKE_HIGGS_DELAY_MS: '5000' },
    onSpawn: notifySpawn,
  });
  const jobs = [
    job(dir, 'cancelado', 'Texto que será cancelado.'),
    job(dir, 'nao-processado', 'Este não deve começar.'),
  ];

  const running = runner.run(jobs, () => {});
  await spawned;
  runner.cancel();
  const results = await running;

  assert.strictEqual(results[0].ok, false);
  assert.strictEqual(results[0].error, 'Cancelado.');
  assert.strictEqual(results[1].ok, false);
  assert.strictEqual(results[1].error, 'Cancelado.');
  assert.strictEqual(runner.busy, false);

  const cacheDir = path.join(dir, 'cache');
  const leftovers = fs.existsSync(cacheDir)
    ? fs.readdirSync(cacheDir).filter((name) => name.endsWith('.tmp.wav'))
    : [];
  assert.deepStrictEqual(leftovers, []);
});

test('filho que termina sem gravar o arquivo devolve ok:false com o fim da saída', async (t) => {
  const dir = tempDir(t);
  const runner = makeRunner(dir, { env: { FAKE_HIGGS_NO_FILE: '1' } });
  const jobs = [job(dir, 'sem-arquivo', 'Texto sem WAV.')];

  const results = await runner.run(jobs, () => {});

  assert.strictEqual(results[0].ok, false);
  assert.match(results[0].error, /FIM_DA_SAIDA_SEM_ARQUIVO/);
});

test('pruneCache apaga somente arquivos com mais de 7 dias e devolve a contagem', (t) => {
  const dir = tempDir(t);
  const oldFile = path.join(dir, 'antigo.wav');
  const newFile = path.join(dir, 'novo.wav');
  const oldDir = path.join(dir, 'pasta-antiga');
  fs.writeFileSync(oldFile, 'antigo');
  fs.writeFileSync(newFile, 'novo');
  fs.mkdirSync(oldDir);

  const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldFile, eightDaysAgo, eightDaysAgo);
  fs.utimesSync(oldDir, eightDaysAgo, eightDaysAgo);

  assert.strictEqual(pruneCache(dir), 1);
  assert.strictEqual(fs.existsSync(oldFile), false);
  assert.strictEqual(fs.existsSync(newFile), true);
  assert.strictEqual(fs.existsSync(oldDir), true);
  assert.strictEqual(pruneCache(path.join(dir, 'inexistente')), 0);
});

test('progresso traz rtf null para trechos vindos do cache (não contam na média)', async (t) => {
  const dir = tempDir(t);
  const runner = makeRunner(dir);
  const jobs = [job(dir, 'cache-rtf', 'Trecho que entra no cache.')];

  const first: any[] = [];
  await runner.run(jobs, (p) => first.push(p));
  assert.ok(first.length > 0);
  assert.ok(first.every((p) => p.rtf === 1.2), 'trechos gerados reportam o RTF');

  const second: any[] = [];
  await runner.run(jobs, (p) => second.push(p));
  assert.ok(second.length > 0);
  assert.ok(second.every((p) => p.rtf === null), 'trechos do cache não reportam RTF');
});

test('resultado conta os trechos reaproveitados: tudo do cache e parcial', async (t) => {
  const dir = tempDir(t);
  let spawns = 0;
  const runner = makeRunner(dir, { onSpawn: () => { spawns++; } });
  // Dois parágrafos = dois trechos; o primeiro sozinho reaproveita o mesmo trecho.
  const primeiro = job(dir, 'primeiro-trecho', 'Primeiro parágrafo.');
  const inteiro = job(dir, 'dois-trechos', 'Primeiro parágrafo.\n\nSegundo parágrafo.');

  // Popula o cache apenas do primeiro trecho.
  const first = await runner.run([primeiro], () => {});
  assert.strictEqual(first[0].ok, true);
  assert.strictEqual(first[0].totalChunks, 1);
  assert.strictEqual(first[0].cachedChunks, 0, 'a primeira geração não reaproveita');
  const afterFirst = spawns;

  // Parcial: um trecho do cache, outro gerado agora.
  const partial = await runner.run([inteiro], () => {});
  assert.strictEqual(partial[0].ok, true);
  assert.strictEqual(partial[0].totalChunks, 2);
  assert.strictEqual(partial[0].cachedChunks, 1);
  assert.strictEqual(spawns, afterFirst + 1, 'só o trecho novo deve gerar processo');

  // Tudo do cache: nada novo é gerado.
  const allCached = await runner.run([inteiro], () => {});
  assert.strictEqual(allCached[0].ok, true);
  assert.strictEqual(allCached[0].totalChunks, 2);
  assert.strictEqual(allCached[0].cachedChunks, 2);
  assert.strictEqual(spawns, afterFirst + 1, 'o cache evita novos processos');
});

test('ignoreCache regenera e sobrescreve o cache, sem reaproveitar', async (t) => {
  const dir = tempDir(t);
  let spawns = 0;
  const jobs = [job(dir, 'sem-cache', 'Texto que ignora o cache.')];

  const first = await makeRunner(dir, { onSpawn: () => { spawns++; } }).run(jobs, () => {});
  assert.strictEqual(first[0].ok, true);
  assert.strictEqual(first[0].cachedChunks, 0);
  assert.strictEqual(first[0].totalChunks, 1);
  const afterFirst = spawns;
  assert.ok(afterFirst > 0);

  const again = makeRunner(dir, { ignoreCache: true, onSpawn: () => { spawns++; } });
  const result = await again.run(jobs, () => {});
  assert.strictEqual(result[0].ok, true);
  assert.strictEqual(result[0].cachedChunks, 0, 'não pode reaproveitar do cache');
  assert.strictEqual(result[0].totalChunks, 1);
  assert.strictEqual(spawns, afterFirst + 1, 'deve regenerar mesmo com cache disponível');
});

// --- gravação do WAV final -------------------------------------------------

test('writeWavNoFollow grava o arquivo e não deixa temporário para trás', async (t) => {
  const dir = tempDir(t);
  const target = path.join(dir, 'saida', 'voz.wav');
  await writeWavNoFollow(target, Buffer.from('conteudo'));
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'conteudo');
  const leftovers = fs.readdirSync(path.dirname(target)).filter((name) => name.endsWith('.tmp'));
  assert.deepStrictEqual(leftovers, []);
});

test('writeWavNoFollow recusa destino que é link simbólico e não o segue', async (t) => {
  const dir = tempDir(t);
  const real = path.join(dir, 'real.wav');
  const link = path.join(dir, 'link.wav');
  fs.writeFileSync(real, 'original');
  try {
    fs.symlinkSync(real, link);
  } catch {
    t.skip('criação de link simbólico indisponível neste ambiente');
    return;
  }
  await assert.rejects(writeWavNoFollow(link, Buffer.from('novo')), /simbólico/i);
  assert.strictEqual(fs.readFileSync(real, 'utf8'), 'original', 'o alvo do link não pode ser sobrescrito');
});

// --- killChild -------------------------------------------------------------

test('killChild no Windows mata a árvore com taskkill /PID <pid> /T /F, sem shell', () => {
  const calls: any[] = [];
  const spawnFn = (...args) => {
    calls.push(args);
    return { on() {}, unref() {} };
  };
  const child = {
    pid: 4321,
    killed: false,
    exitCode: null,
    kill() { throw new Error('no Windows não deve usar child.kill'); },
  };
  killChild(child, 'win32', spawnFn);
  assert.deepStrictEqual(calls, [['taskkill', ['/PID', '4321', '/T', '/F'], { windowsHide: true }]]);
});

test('killChild fora do Windows manda SIGTERM ao próprio filho', () => {
  const signals: any[] = [];
  const spawnFn = () => { throw new Error('não deve spawnar taskkill fora do Windows'); };
  const child = {
    pid: 4321,
    killed: false,
    exitCode: null,
    kill(signal) { signals.push(signal); return true; },
  };
  killChild(child, 'linux', spawnFn);
  assert.deepStrictEqual(signals, ['SIGTERM']);
});

test('killChild devolve Promise que resolve quando o processo sai', async () => {
  const { EventEmitter } = require('node:events');
  const child = new EventEmitter();
  child.pid = 5555;
  child.killed = false;
  child.exitCode = null;
  child.kill = () => true;
  const spawnFn = () => {
    const killer = new EventEmitter();
    killer.unref = () => {};
    setImmediate(() => child.emit('exit', 0, 'SIGTERM'));
    return killer;
  };
  const promise = killChild(child, 'win32', spawnFn);
  assert.ok(promise instanceof Promise, 'deve ser aguardável');
  await promise;
});

test('killChild respeita o limite de tempo quando o processo não sai', async () => {
  const { EventEmitter } = require('node:events');
  const child = new EventEmitter();
  child.pid = 6666;
  child.killed = false;
  child.exitCode = null;
  child.kill = () => true;
  const spawnFn = () => ({ on() {}, unref() {} });
  const started = Date.now();
  await killChild(child, 'win32', spawnFn, 40);
  assert.ok(Date.now() - started >= 35, 'não pode travar esperando para sempre');
});

// --- cancel aguardável -----------------------------------------------------

test('Runner.cancel aguarda o encerramento do motor antes de resolver', async (t) => {
  const dir = tempDir(t);
  let releaseSay;
  const sayGate = new Promise((resolve) => { releaseSay = resolve; });
  let releaseCancel;
  const cancelGate = new Promise((resolve) => { releaseCancel = resolve; });
  let cancelled = false;
  const synth = {
    async say() { await sayGate; return { rtf: null }; },
    cancel() { cancelled = true; releaseSay(); return cancelGate; },
  };
  const runner = new Runner({
    synth,
    model: 'modelo-teste',
    engine: 'higgs',
    cacheDir: path.join(dir, 'cache'),
  });
  const running = runner.run([job(dir, 'aguarda', 'Texto.')], () => {});
  await sleep(20);

  let settled = false;
  const cancelling = runner.cancel().then(() => { settled = true; });
  await sleep(20);
  assert.strictEqual(settled, false, 'não pode resolver antes do motor encerrar');

  releaseCancel();
  await cancelling;
  assert.strictEqual(settled, true);
  assert.strictEqual(cancelled, true);
  await running;
});
