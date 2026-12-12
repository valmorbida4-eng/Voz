'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const { parseSetupArgs } = require('../build/setup-cli');

test('parseSetupArgs lê motores e pasta padrão', () => {
  const r = parseSetupArgs(['--motores', 'kokoro,qwen']);
  assert.deepStrictEqual(r.engines, ['kokoro', 'qwen']);
  assert.strictEqual(r.yes, false);
  assert.strictEqual(r.root, path.join(os.homedir(), '.voz'));
});

test('parseSetupArgs: --sim e --pasta', () => {
  const r = parseSetupArgs(['--motores', 'chatterbox', '--sim', '--pasta', 'C:\\x y\\é']);
  assert.strictEqual(r.yes, true);
  assert.strictEqual(r.root, 'C:\\x y\\é');
  assert.deepStrictEqual(r.engines, ['chatterbox']);
});

test('parseSetupArgs recusa motor desconhecido', () => {
  assert.throws(() => parseSetupArgs(['--motores', 'kokoro,x']), /Motor desconhecido: x/);
});

test('parseSetupArgs exige --motores', () => {
  assert.throws(() => parseSetupArgs([]), /Informe --motores/);
  assert.throws(() => parseSetupArgs(['--sim']), /Informe --motores/);
  assert.throws(() => parseSetupArgs(['--motores']), /Informe --motores/);
});

test('parseSetupArgs recusa argumento desconhecido e duplicatas somem', () => {
  assert.throws(() => parseSetupArgs(['--motores', 'kokoro', '--foo']), /Argumento desconhecido: --foo/);
  assert.deepStrictEqual(parseSetupArgs(['--motores', 'kokoro,kokoro']).engines, ['kokoro']);
});
