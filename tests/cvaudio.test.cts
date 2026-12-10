'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

// Scripts clássicos: as funções ficam em `globalThis`.
require('../build/wav16');
require('../build/cvaudio');
const { pickClips, joinPcm, encodeWav16 } = globalThis as any;

test('pickClips escolhe os mais longos até somar o alvo', () => {
  const clips = [
    { path: 'a', seconds: 3 },
    { path: 'b', seconds: 8 },
    { path: 'c', seconds: 5 },
    { path: 'd', seconds: 1 },
  ];
  assert.deepStrictEqual(pickClips(clips), ['b', 'c']);
});

test('pickClips respeita o máximo de trechos e aceita soma abaixo do alvo', () => {
  const clips = [1, 2, 3, 4, 5].map((s) => ({ path: 'p' + s, seconds: s / 10 }));
  assert.deepStrictEqual(pickClips(clips), ['p5', 'p4', 'p3', 'p2']);
  assert.deepStrictEqual(pickClips([]), []);
});

test('joinPcm insere silêncio só entre trechos', () => {
  const a = new Float32Array([1, 1]);
  const b = new Float32Array([2]);
  const out = joinPcm([a, b], 10, 0.3); // 3 amostras de pausa
  assert.strictEqual(out.length, 2 + 3 + 1);
  assert.deepStrictEqual(Array.from(out), [1, 1, 0, 0, 0, 2]);
  assert.strictEqual(joinPcm([a], 10, 0.3).length, 2);
  assert.strictEqual(joinPcm([]).length, 0);
});

test('encodeWav16 gera WAV mono 16 bits na taxa pedida, com clamp', () => {
  const buf = Buffer.from(encodeWav16(new Float32Array([0, 2, -2]), 24000));
  assert.strictEqual(buf.toString('ascii', 0, 4), 'RIFF');
  assert.strictEqual(buf.toString('ascii', 8, 12), 'WAVE');
  assert.strictEqual(buf.readUInt16LE(22), 1);
  assert.strictEqual(buf.readUInt32LE(24), 24000);
  assert.strictEqual(buf.readUInt16LE(34), 16);
  assert.strictEqual(buf.readUInt32LE(40), 6);
  assert.strictEqual(buf.length, 50);
  assert.strictEqual(buf.readInt16LE(46), 32767);
  assert.strictEqual(buf.readInt16LE(48), -32767);
});
