'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { parseArgs } = require('../build/args');

// `exists` falso: só o caminho informado existe.
const existsOnly = (value) => ({ existsSync: (target) => target === value });

test('parseArgs sem argumentos devolve tudo vazio', () => {
  assert.deepStrictEqual(parseArgs(['electron', '.']), {
    engines: [],
    unknown: [],
    model: null,
    warnings: [],
  });
});

test('parseArgs lê --engine com vários ids, na ordem e sem repetição', () => {
  const got = parseArgs(['--engine=higgs,qwen,higgs']);
  assert.deepStrictEqual(got.engines, ['higgs', 'qwen']);
  assert.deepStrictEqual(got.unknown, []);
  assert.deepStrictEqual(got.warnings, []);
});

test('parseArgs junta vários --engine e ignora espaços', () => {
  const got = parseArgs(['--engine=chatterbox, kokoro', '--engine=kokoro']);
  assert.deepStrictEqual(got.engines, ['chatterbox', 'kokoro']);
});

test('parseArgs avisa sobre id desconhecido e não o inclui', () => {
  const got = parseArgs(['--engine=higgs,banana']);
  assert.deepStrictEqual(got.engines, ['higgs']);
  assert.deepStrictEqual(got.unknown, ['banana']);
  assert.ok(got.warnings.some((w) => w.includes('banana')));
});

test('parseArgs aceita --model absoluto .gguf existente', () => {
  const model = path.join(path.sep, 'modelos', 'voz.gguf');
  const got = parseArgs([`--model=${model}`], existsOnly(model));
  assert.strictEqual(got.model, model);
  assert.deepStrictEqual(got.warnings, []);
});

test('parseArgs recusa --model relativo, sem .gguf ou inexistente', () => {
  const relative = parseArgs(['--model=voz.gguf'], existsOnly('voz.gguf'));
  assert.strictEqual(relative.model, null);
  assert.ok(relative.warnings.some((w) => /absoluto/i.test(w)));

  const wrongExt = path.join(path.sep, 'modelos', 'voz.bin');
  const ext = parseArgs([`--model=${wrongExt}`], existsOnly(wrongExt));
  assert.strictEqual(ext.model, null);
  assert.ok(ext.warnings.some((w) => /gguf/i.test(w)));

  const missing = path.join(path.sep, 'modelos', 'ausente.gguf');
  const absent = parseArgs([`--model=${missing}`], existsOnly('outro'));
  assert.strictEqual(absent.model, null);
  assert.ok(absent.warnings.some((w) => /não existe/i.test(w)));

  const empty = parseArgs(['--model='], existsOnly(''));
  assert.strictEqual(empty.model, null);
  assert.ok(empty.warnings.some((w) => /sem caminho/i.test(w)));
});

test('parseArgs ignora argumentos que não são do contrato', () => {
  const got = parseArgs(['--inspect', '--engine=higgs', '--model', 'x', '--', 'extra']);
  assert.deepStrictEqual(got.engines, ['higgs']);
  assert.strictEqual(got.model, null);
});
