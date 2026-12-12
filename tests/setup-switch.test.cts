'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { shouldSwitchPython } = require('../build/setup/switch');

const none = { chatterbox: false, qwen: false, kokoro: false };

test('sem resultado do probe do Python atual não troca', () => {
  assert.strictEqual(shouldSwitchPython(null, { ...none, kokoro: true }), false);
});

test('troca se um motor passou e o Python atual não o tinha', () => {
  assert.strictEqual(shouldSwitchPython({ ...none }, { ...none, kokoro: true }), true);
});

test('não troca se o Python atual já tinha o motor que passou', () => {
  assert.strictEqual(shouldSwitchPython({ ...none, kokoro: true }, { ...none, kokoro: true }), false);
});

test('não troca se nenhum motor passou no teste', () => {
  assert.strictEqual(shouldSwitchPython({ ...none }, { ...none }), false);
});

const { probeBefore } = require('../build/setup/switch');

test('usuário sem Python e motor testado ok: troca', () => {
  const before = probeBefore({ python: '', engines: null, error: 'Python não configurado.' }, '');
  assert.deepStrictEqual(before, {});
  assert.strictEqual(shouldSwitchPython(before, { ...none, kokoro: true }), true);
});

test('probe concluído com erro conta como nenhum motor', () => {
  assert.deepStrictEqual(probeBefore({ python: 'C:/py.exe', engines: null, error: 'não iniciou' }, 'C:/py.exe'), {});
});

test('probe pendente ou de outro Python fica null', () => {
  assert.strictEqual(probeBefore(undefined, 'C:/py.exe'), null);
  assert.strictEqual(probeBefore({ python: 'C:/outro.exe', engines: { ...none }, error: null }, 'C:/py.exe'), null);
});

test('probe ok devolve os motores do Python atual', () => {
  assert.deepStrictEqual(probeBefore({ python: 'C:/py.exe', engines: { ...none, qwen: true }, error: null }, 'C:/py.exe'), { ...none, qwen: true });
});
