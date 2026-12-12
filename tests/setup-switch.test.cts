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
