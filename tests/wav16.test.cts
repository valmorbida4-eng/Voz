'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

// `build/wav16.js` é um script clássico (sem import/export): o renderizador o
// carrega direto e os testes leem a função publicada em `globalThis`.
require('../build/wav16');
const { encodeWav16k } = globalThis as any;

/** Cabeçalho WAV que interessa ao teste. */
function readWav(bytes) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    riff: buffer.toString('ascii', 0, 4),
    wave: buffer.toString('ascii', 8, 12),
    channels: buffer.readUInt16LE(22),
    sampleRate: buffer.readUInt32LE(24),
    bits: buffer.readUInt16LE(34),
    dataLength: buffer.readUInt32LE(40),
    byteLength: buffer.length,
  };
}

test('encodeWav16k gera cabeçalho WAV 16 kHz, mono e 16 bits', () => {
  const samples = new Float32Array(48000); // 1 s a 48 kHz
  const wav = encodeWav16k(samples, 48000);
  const header = readWav(wav);
  assert.strictEqual(header.riff, 'RIFF');
  assert.strictEqual(header.wave, 'WAVE');
  assert.strictEqual(header.channels, 1);
  assert.strictEqual(header.sampleRate, 16000);
  assert.strictEqual(header.bits, 16);
  assert.strictEqual(header.byteLength, 44 + header.dataLength, 'tamanho bate com o cabeçalho');
  assert.strictEqual(header.dataLength, 16000 * 2, '1 s a 16 kHz = 16.000 amostras de 2 bytes');
});

test('encodeWav16k preserva a duração (±1 amostra) em várias taxas', () => {
  for (const [rate, count] of [[48000, 48000], [44100, 44100], [16000, 16000], [8000, 8000]]) {
    const wav = encodeWav16k(new Float32Array(count), rate);
    const amostras = readWav(wav).dataLength / 2;
    const esperado = Math.round((count * 16000) / rate);
    assert.ok(
      Math.abs(amostras - esperado) <= 1,
      `${rate} Hz: ${amostras} amostras, esperado ~${esperado}`,
    );
  }
});

test('encodeWav16k converte a amplitude em PCM 16 bits', () => {
  const wav = encodeWav16k(new Float32Array([0, 1, -1, 0.5]), 16000);
  const buffer = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.strictEqual(buffer.readInt16LE(44), 0);
  assert.strictEqual(buffer.readInt16LE(46), 32767);
  assert.strictEqual(buffer.readInt16LE(48), -32767);
  assert.strictEqual(buffer.readInt16LE(50), Math.round(0.5 * 32767));
});

test('encodeWav16k limita amostras fora de [-1, 1]', () => {
  const wav = encodeWav16k(new Float32Array([2, -2]), 16000);
  const buffer = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.strictEqual(buffer.readInt16LE(44), 32767);
  assert.strictEqual(buffer.readInt16LE(46), -32767);
});

test('encodeWav16k sem amostras gera um WAV vazio válido', () => {
  const wav = encodeWav16k(new Float32Array(0), 48000);
  const header = readWav(wav);
  assert.strictEqual(header.byteLength, 44);
  assert.strictEqual(header.dataLength, 0);
});
