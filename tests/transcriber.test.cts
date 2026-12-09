'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { Transcriber } = require('../build/transcriber');

const fixture = path.join(__dirname, 'fixtures', 'fake-whisper.cts');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-transcriber-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function touch(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  return file;
}

/** Spawn que roda a fixture no lugar do `whisper-cli`, com o env indicado. */
function fakeSpawn(env = {}) {
  return (exe, args, options = {}) =>
    spawn(process.execPath, [fixture, ...args], {
      ...options,
      env: { ...process.env, ...env },
    });
}

/** Spawn que troca o env a cada chamada (para dar falha/atraso ao 2º item). */
function fakeSpawnPerCall(envs) {
  let call = 0;
  return (exe, args, options = {}) => {
    const env = envs[call++] || {};
    return spawn(process.execPath, [fixture, ...args], {
      ...options,
      env: { ...process.env, ...env },
    });
  };
}

function makeTranscriber(dir, options: any = {}) {
  return new Transcriber({
    exe: 'whisper-cli-falso',
    model: 'modelo.bin',
    lang: options.lang || 'pt',
    srt: options.srt === undefined ? true : options.srt,
    outDir: options.outDir || path.join(dir, 'saida'),
    ffmpeg: options.ffmpeg === undefined ? null : options.ffmpeg,
    spawn: options.spawn || fakeSpawn(options.env),
  });
}

test('transcreve gerando .txt e .srt e reporta o progresso', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'audio.wav'));
  const transcriber = makeTranscriber(dir);
  const progress: any[] = [];

  const results = await transcriber.run([{ file: source }], (p) => progress.push(p));

  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].file, source);
  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.ok(!results[0].error);
  assert.ok(results[0].txt.endsWith('audio.txt'));
  assert.ok(results[0].srt.endsWith('audio.srt'));
  assert.ok(fs.existsSync(results[0].txt));
  assert.ok(fs.existsSync(results[0].srt));

  assert.deepStrictEqual(
    progress.map((p) => p.percent),
    [50, 100],
  );
  assert.strictEqual(progress[0].fileIndex, 1);
  assert.strictEqual(progress[0].files, 1);
  assert.strictEqual(progress[0].name, 'audio.wav');
  assert.ok(progress.every((p) => p.elapsedSec >= 0));
  assert.strictEqual(transcriber.busy, false);
});

test('sem .srt quando a opção está desligada', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'audio.wav'));
  const transcriber = makeTranscriber(dir, { srt: false });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.strictEqual(results[0].srt, undefined);
  assert.strictEqual(fs.existsSync(path.join(dir, 'saida', 'audio.srt')), false);
  assert.ok(fs.existsSync(results[0].txt));
});

test('não sobrescreve: saída existente vira "r (2).txt"', async (t) => {
  const dir = tempDir(t);
  const outDir = path.join(dir, 'saida');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'r.txt'), 'antigo');
  const source = touch(path.join(dir, 'r.wav'));
  const transcriber = makeTranscriber(dir, { outDir });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.ok(results[0].txt.endsWith('r (2).txt'));
  assert.strictEqual(fs.readFileSync(path.join(outDir, 'r.txt'), 'utf8'), 'antigo');
});

test('erro do whisper-cli preenche error e a fila segue para o próximo', async (t) => {
  const dir = tempDir(t);
  const first = touch(path.join(dir, 'a.wav'));
  const second = touch(path.join(dir, 'b.wav'));
  const transcriber = makeTranscriber(dir, {
    spawn: fakeSpawnPerCall([{ FAKE_WHISPER_FAIL: '1' }, {}]),
  });

  const results = await transcriber.run([{ file: first }, { file: second }], () => {});

  assert.strictEqual(results.length, 2);
  assert.ok(results[0].error);
  assert.ok(!results[0].text);
  assert.strictEqual(results[1].text, 'Olá mundo.');
});

test('transcrição vazia marca empty sem error', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'silencio.wav'));
  const transcriber = makeTranscriber(dir, { env: { FAKE_WHISPER_TEXT: '' } });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].empty, true);
  assert.strictEqual(results[0].error, undefined);
  assert.ok(!results[0].text);
  assert.ok(fs.existsSync(results[0].txt));
});

test('.m4a sem ffmpeg devolve o aviso e não chama o whisper-cli', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'gravacao.m4a'));
  const transcriber = makeTranscriber(dir, { ffmpeg: null });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].error, 'Formato não suportado sem o ffmpeg');
  assert.strictEqual(fs.existsSync(path.join(dir, 'saida', 'gravacao.txt')), false);
});

test('formato não suportado devolve erro', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'notas.txt'));
  const transcriber = makeTranscriber(dir);

  const results = await transcriber.run([{ file: source }], () => {});

  assert.ok(results[0].error);
  assert.ok(!results[0].text);
});

test('cancelar mata o processo e mantém somente os prontos', async (t) => {
  const dir = tempDir(t);
  const first = touch(path.join(dir, 'a.wav'));
  const second = touch(path.join(dir, 'b.wav'));
  let notifySpawn;
  const spawned = new Promise((resolve) => {
    notifySpawn = resolve;
  });
  const base = fakeSpawnPerCall([{}, {}]);
  let call = 0;
  const spawnFn = (exe, args, options = {}) => {
    const current = call++;
    const env = current === 1 ? { FAKE_WHISPER_MS: '5000' } : {};
    if (current === 1) notifySpawn();
    return base(exe, args, { ...options, env: { ...process.env, ...env } });
  };
  const transcriber = makeTranscriber(dir, { spawn: spawnFn });

  const running = transcriber.run([{ file: first }, { file: second }], () => {});
  await spawned;
  await transcriber.cancel();
  const results = await running;

  assert.strictEqual(results.length, 1, 'só o primeiro item deve estar pronto');
  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.strictEqual(transcriber.busy, false);
});

test('caminho com espaço e acento funciona e cria a pasta de saída', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'Áudios da reunião', 'reunião 1.mp3'));
  const outDir = path.join(dir, 'saida nova');
  const transcriber = makeTranscriber(dir, { outDir });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.ok(fs.existsSync(outDir));
  assert.ok(results[0].txt.startsWith(outDir));
  assert.ok(fs.existsSync(results[0].txt));
});
