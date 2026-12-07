'use strict';

// Worker falso no lugar do python/voz_worker.py: mesmo protocolo JSON por
// linha. Variáveis de ambiente simulam falhas, atrasos e morte do processo.

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

function makeWav(samples = 1600) {
  const sampleRate = 16000;
  const channels = 1;
  const bits = 16;
  const blockAlign = (channels * bits) / 8;
  const byteRate = sampleRate * blockAlign;
  const data = Buffer.alloc(samples * blockAlign);

  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(byteRate, 8);
  fmt.writeUInt16LE(blockAlign, 12);
  fmt.writeUInt16LE(bits, 14);

  const header = Buffer.alloc(12);
  header.write('RIFF', 0);
  header.writeUInt32LE(4 + 8 + fmt.length + 8 + data.length, 4);
  header.write('WAVE', 8);

  const fh = Buffer.alloc(8);
  fh.write('fmt ', 0);
  fh.writeUInt32LE(fmt.length, 4);

  const dh = Buffer.alloc(8);
  dh.write('data', 0);
  dh.writeUInt32LE(data.length, 4);

  return Buffer.concat([header, fh, fmt, dh, data]);
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

const engines = process.env.FAKE_WORKER_ENGINES
  ? JSON.parse(process.env.FAKE_WORKER_ENGINES)
  : { chatterbox: true, qwen: true, kokoro: false };

const rl = readline.createInterface({ input: process.stdin });

let loadCount = 0;
let sayCount = 0;

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const started = Date.now();

  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    send({ ok: false, error: 'JSON inválido.' });
    return;
  }

  if (process.env.FAKE_WORKER_JUNK) {
    process.stdout.write('linha de log fora do protocolo\n');
  }

  const cmd = req && req.cmd;
  if (cmd === 'probe') {
    send({ ok: true, engines });
    return;
  }
  if (cmd === 'quit') {
    send({ ok: true });
    process.exit(0);
  }
  if (cmd === 'load') {
    loadCount += 1;
    if (process.env.FAKE_WORKER_FAIL_SECOND_LOAD && loadCount === 2) {
      send({ ok: false, error: 'Segundo load não deveria ter sido enviado.' });
      return;
    }
    if (process.env.FAKE_WORKER_FAIL_LOAD || req.engine === 'falha') {
      send({ ok: false, error: 'Falha simulada no load.' });
      return;
    }
    setTimeout(() => send({ ok: true }), Number(process.env.FAKE_WORKER_LOAD_MS || 0));
    return;
  }
  if (cmd === 'say') {
    sayCount += 1;
    if (process.env.FAKE_WORKER_FAIL_FIRST_SAY && sayCount === 1) {
      send({ ok: false, error: 'Falha simulada na primeira geração.' });
      return;
    }
    if (process.env.FAKE_WORKER_DIE_ON_SAY) {
      console.error('ERRO_SIMULADO: tensor inválido no PyTorch');
      process.exit(1);
    }
    if (process.env.FAKE_WORKER_FAIL_SAY) {
      send({ ok: false, error: 'Falha simulada na geração.' });
      return;
    }
    setTimeout(() => {
      try {
        fs.mkdirSync(path.dirname(req.out), { recursive: true });
        const samples = 1600;
        fs.writeFileSync(req.out, makeWav(samples));
        send({
          ok: true,
          audio_sec: samples / 16000,
          elapsed_sec: (Date.now() - started) / 1000,
        });
      } catch (err) {
        send({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }, Number(process.env.FAKE_WORKER_SAY_MS || 0));
    return;
  }
  send({ ok: false, error: `Comando desconhecido: ${cmd}` });
});
