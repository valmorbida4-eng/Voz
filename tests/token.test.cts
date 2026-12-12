'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadToken } = require('../build/token.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-token-'));

test('VOZ_TOKEN tem prioridade', () => {
  assert.equal(loadToken({ VOZ_TOKEN: 'abc' }, path.join(dir, 'x', 'token'), false), 'abc');
});

test('sem a variável, cria, reaproveita e renova o arquivo', () => {
  const file = path.join(dir, 'config', 'token');
  const first = loadToken({}, file, false);
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(loadToken({}, file, false), first);
  const renewed = loadToken({}, file, true);
  assert.match(renewed, /^[0-9a-f]{64}$/);
  assert.notEqual(renewed, first);
  assert.equal(loadToken({}, file, false), renewed);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
});
