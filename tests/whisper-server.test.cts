'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const {
  WhisperServer,
  buildServerArgs,
  findFreePort,
  SERVER_HOST,
} = require('../build/whisper-server');
const { buildWhisperArgs } = require('../build/whisper');
const { checkWhisper, GIB } = require('../build/resources');

const fixture = path.join(__dirname, 'fixtures', 'fake-whisper-server.cts');

/** WAV mínimo (RIFF + 16 bytes de dados) para o corpo multipart. */
function wavBuffer() {
  const data = Buffer.alloc(16);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/**
 * Cria um `WhisperServer` cujo `spawn` roda a fixture no lugar do executável.
 * As chamadas de spawn ficam em `capture` (exe, args e processo) para inspeção.
 */
function makeServer(options: any = {}) {
  const capture: any[] = [];
  const spawnFn = (exe: any, args: any, spawnOptions: any = {}) => {
    const child = spawn(process.execPath, [fixture, ...args], {
      ...spawnOptions,
      env: { ...process.env, ...(options.env || {}) },
    });
    capture.push({ exe, args, child });
    return child;
  };
  const server = new WhisperServer({
    exe: 'whisper-server-falso',
    model: 'modelo.bin',
    lang: 'pt',
    device: options.device || 'gpu',
    idleMs: options.idleMs ?? 50,
    startTimeoutMs: options.startTimeoutMs ?? 8000,
    spawn: spawnFn,
  });
  return { server, capture };
}

/** Espera a condição virar verdadeira (com prazo), para os estados assíncronos. */
async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail('tempo esgotado aguardando a condição');
}

/** Resolve quando o processo filho termina; rejeita se não terminar no prazo. */
function waitExit(child: any, timeoutMs = 5000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('o processo filho não encerrou dentro do prazo'));
    }, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Confirma que o filho realmente terminou (não apenas sumiu da referência). */
function assertExited(child: any) {
  assert.ok(child.exitCode !== null || child.signalCode !== null, 'o processo filho deveria ter terminado');
}

// --- argumentos ------------------------------------------------------------

test('buildWhisperArgs só acrescenta -ng na CPU', () => {
  const base = { exe: 'w', model: 'm.bin', input: 'a.wav', outBase: 'o/a', lang: 'pt', srt: true };
  const gpu = buildWhisperArgs({ ...base, device: 'gpu' });
  const cpu = buildWhisperArgs({ ...base, device: 'cpu' });
  assert.ok(!gpu.includes('-ng'), 'a GPU não leva -ng');
  assert.ok(cpu.includes('-ng'), 'a CPU leva -ng');
  assert.deepStrictEqual(cpu.filter((a) => a !== '-ng'), gpu, 'a única diferença é o -ng');
});

test('buildServerArgs monta os argumentos do servidor na ordem esperada', () => {
  assert.deepStrictEqual(buildServerArgs({ model: 'm.bin', port: 8123, lang: 'pt', device: 'gpu' }), [
    '-m', 'm.bin', '--host', '127.0.0.1', '--port', '8123', '-l', 'pt', '-bs', '1',
  ]);
});

test('buildServerArgs acrescenta -ng só na CPU', () => {
  const gpu = buildServerArgs({ model: 'm.bin', port: 1, lang: 'auto', device: 'gpu' });
  const cpu = buildServerArgs({ model: 'm.bin', port: 1, lang: 'auto', device: 'cpu' });
  assert.ok(!gpu.includes('-ng'));
  assert.ok(cpu.includes('-ng'));
  assert.strictEqual(cpu[cpu.indexOf('-l') + 1], 'auto');
});

test('findFreePort devolve uma porta utilizável', async () => {
  const port = await findFreePort();
  assert.ok(Number.isInteger(port) && port > 0, `porta inválida: ${port}`);
});

// --- servidor sob demanda --------------------------------------------------

test('transcribe sobe o servidor na porta livre e devolve o texto da fixture', async () => {
  const { server, capture } = makeServer();
  try {
    const res = await server.transcribe(wavBuffer());
    assert.strictEqual(res.text, 'Olá mundo.');
    assert.ok(res.elapsedSec >= 0);
    assert.strictEqual(capture.length, 1, 'deve subir um único processo');

    const args = capture[0].args;
    assert.strictEqual(args[args.indexOf('--host') + 1], SERVER_HOST);
    assert.strictEqual(args[args.indexOf('-bs') + 1], '1');
    const port = Number(args[args.indexOf('--port') + 1]);
    assert.ok(Number.isInteger(port) && port > 0, 'a porta passada em --port deve ser válida');
    assert.strictEqual(server.running, true);
  } finally {
    await server.stop();
  }
});

test('segundo transcribe reutiliza o mesmo processo', async () => {
  const { server, capture } = makeServer({ idleMs: 60000 });
  try {
    await server.transcribe(wavBuffer());
    await server.transcribe(wavBuffer());
    assert.strictEqual(capture.length, 1, 'não deve subir um segundo processo');
  } finally {
    await server.stop();
  }
});

test('idleMs encerra o processo ocioso', async () => {
  const { server, capture } = makeServer({ idleMs: 50 });
  await server.transcribe(wavBuffer());
  assert.strictEqual(server.running, true);
  await waitFor(() => !server.running);
  assert.strictEqual(server.running, false);
  await waitExit(capture[0].child);
  assertExited(capture[0].child);
});

test('stop encerra o processo em curso', async () => {
  const { server, capture } = makeServer({ idleMs: 60000 });
  await server.transcribe(wavBuffer());
  assert.strictEqual(server.running, true);
  await server.stop();
  assert.strictEqual(server.running, false);
  await waitExit(capture[0].child);
  assertExited(capture[0].child);
});

test('stop durante a escolha da porta não deixa processo órfão', async () => {
  const { server, capture } = makeServer({ idleMs: 60000 });
  // Dispara a subida e, antes de `findFreePort` resolver, pede para parar.
  const pending = server.transcribe(wavBuffer()).catch((err) => err);
  await server.stop();
  try {
    const err = await pending;
    assert.ok(err instanceof Error, 'o ditado interrompido deve falhar');
    // Nada pode ter nascido depois do stop (nem ficado órfão).
    assert.strictEqual(capture.length, 0, 'nenhum processo pode subir após o stop');
    assert.strictEqual(server.running, false);
  } finally {
    // Sem o cancelamento (bug), o processo nasce depois do stop; encerra aqui.
    await server.stop();
    if (capture[0]) await waitExit(capture[0].child);
  }
});

test('servidor que não responde no tempo-limite avisa que não iniciou', async () => {
  const { server, capture } = makeServer({
    env: { FAKE_WHISPER_SERVER_SILENT: '1' },
    startTimeoutMs: 300,
  });
  await assert.rejects(
    () => server.transcribe(wavBuffer()),
    (err) => {
      assert.match(err.message, /O servidor do Whisper não iniciou/);
      return true;
    },
  );
  assert.strictEqual(server.running, false);
  await waitExit(capture[0].child);
  assertExited(capture[0].child);
});

test('processo morto entre chamadas: o próximo transcribe sobe outro', async () => {
  const { server, capture } = makeServer({
    env: { FAKE_WHISPER_SERVER_EXIT_AFTER: '1' },
    idleMs: 60000,
  });
  try {
    const first = await server.transcribe(wavBuffer());
    assert.strictEqual(first.text, 'Olá mundo.');
    await waitExit(capture[0].child);
    assertExited(capture[0].child);
    assert.strictEqual(server.running, false);

    const second = await server.transcribe(wavBuffer());
    assert.strictEqual(second.text, 'Olá mundo.');
    assert.strictEqual(capture.length, 2, 'deve subir um novo processo');
  } finally {
    await server.stop();
  }
});

test('trocar device reinicia o servidor com os argumentos novos', async () => {
  const { server, capture } = makeServer({ device: 'gpu', idleMs: 60000 });
  try {
    await server.transcribe(wavBuffer());
    assert.ok(!capture[0].args.includes('-ng'));

    await server.setDevice('cpu');
    assert.strictEqual(server.running, false, 'trocar o device deve encerrar');
    // O processo antigo precisa ter terminado de fato antes de subir outro.
    await waitExit(capture[0].child);
    assertExited(capture[0].child);

    await server.transcribe(wavBuffer());
    assert.strictEqual(capture.length, 2);
    assert.ok(capture[1].args.includes('-ng'), 'na CPU o servidor reinicia com -ng');

    await server.setDevice('cpu');
    assert.strictEqual(capture.length, 2, 'trocar para o mesmo device não reinicia');
  } finally {
    await server.stop();
  }
});

// --- ociosidade e saúde ----------------------------------------------------

test('a ociosidade não encerra o servidor no meio de uma inferência', async () => {
  const { server, capture } = makeServer({
    env: { FAKE_WHISPER_SERVER_INFERENCE_MS: '800' },
    idleMs: 50,
  });
  try {
    // A primeira inferência agenda a ociosidade de 50 ms.
    const first = await server.transcribe(wavBuffer());
    assert.strictEqual(first.text, 'Olá mundo.');
    // A segunda demora 800 ms: sem suspender a ociosidade, o timer de 50 ms
    // encerraria o servidor no meio dela.
    const second = await server.transcribe(wavBuffer());
    assert.strictEqual(second.text, 'Olá mundo.');
    assert.strictEqual(capture.length, 1, 'não pode subir outro processo no meio');
  } finally {
    await server.stop();
    await waitExit(capture[0].child);
  }
});

test('erro HTTP na inferência ainda reagenda a ociosidade', async () => {
  const { server, capture } = makeServer({
    env: { FAKE_WHISPER_SERVER_INFERENCE_FAIL_ONCE: '1' },
    idleMs: 50,
  });
  try {
    await assert.rejects(() => server.transcribe(wavBuffer()), /código 500/);
    // O servidor continua vivo e precisa do timer para não ficar aberto para sempre.
    assert.strictEqual(server.running, true);
    await waitFor(() => !server.running);
    assert.strictEqual(server.running, false);
    await waitExit(capture[0].child);
    assertExited(capture[0].child);
  } finally {
    // Sem o timer (bug), o `waitFor` falha; o stop aqui evita deixar o filho vivo.
    await server.stop();
    await waitExit(capture[0].child);
  }
});

test('a saúde 503 não conta como pronta: espera responder 200', async () => {
  const { server, capture } = makeServer({
    env: { FAKE_WHISPER_SERVER_HEALTH_503_COUNT: '3' },
    idleMs: 60000,
  });
  try {
    const res = await server.transcribe(wavBuffer());
    assert.strictEqual(res.text, 'Olá mundo.');
    assert.strictEqual(capture.length, 1);
  } finally {
    await server.stop();
    await waitExit(capture[0].child);
  }
});

test('servidor que só responde 503 na saúde nunca é considerado pronto', async () => {
  const { server, capture } = makeServer({
    env: { FAKE_WHISPER_SERVER_HEALTH_503_COUNT: '100000' },
    startTimeoutMs: 400,
  });
  try {
    await assert.rejects(
      () => server.transcribe(wavBuffer()),
      (err) => {
        assert.match(err.message, /O servidor do Whisper não iniciou/);
        return true;
      },
    );
    assert.strictEqual(server.running, false);
    await waitExit(capture[0].child);
    assertExited(capture[0].child);
  } finally {
    await server.stop();
    if (capture[0]) await waitExit(capture[0].child);
  }
});

test('waitExit rejeita quando o processo não encerra no prazo', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  try {
    await assert.rejects(() => waitExit(child, 150), /não encerrou/);
  } finally {
    child.kill();
    await once(child, 'exit');
  }
});

// --- aviso de memória na CPU ----------------------------------------------

test('na CPU o aviso de memória cita RAM e ignora a VRAM', () => {
  const lowRam = checkWhisper({ free: 0.5 * GIB, total: 16 * GIB }, { free: 8 * GIB, total: 8 * GIB }, 'cpu');
  assert.strictEqual(lowRam.level, 'insuficiente');
  assert.ok(lowRam.mensagens.some((m) => m.includes('RAM')), lowRam.mensagens.join(' | '));
  assert.ok(!lowRam.mensagens.some((m) => m.includes('GPU')), 'na CPU não se avisa sobre GPU');

  const lowVram = checkWhisper({ free: 16 * GIB, total: 32 * GIB }, { free: 0.5 * GIB, total: 8 * GIB }, 'cpu');
  assert.strictEqual(lowVram.level, 'ok', 'na CPU a VRAM baixa não conta');
});
