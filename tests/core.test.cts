'use strict';

// O núcleo (core.ts) roda sem Electron: recebe um Host e devolve os handlers.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-core-'));
fs.writeFileSync(
  path.join(directory, 'config.json'),
  JSON.stringify({ python: '', updateCheck: false, setupSeen: true }),
);

function fakeHost(sent: any[]) {
  return {
    isServer: true,
    dataDir: () => directory,
    documentsDir: () => directory,
    appRoot: () => path.join(__dirname, '..'),
    send: (channel: string, payload: unknown) => sent.push([channel, payload]),
    chooseFile: async () => null,
    reveal: () => undefined,
    openFolder: () => undefined,
  };
}

test('core não depende do Electron', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'build', 'core.js'), 'utf8');
  assert.ok(!/require\("electron"\)/.test(source));
});

test('createCore devolve handlers dentro da lista de canais', async () => {
  const { createCore } = require('../build/core.js');
  const { CHANNELS } = require('../build/channels.js');
  const core = createCore(fakeHost([]));
  try {
    const state: any = await core.handlers['state']({});
    assert.ok(Array.isArray(state.engines));
    assert.equal(typeof state.config, 'object');
    for (const channel of Object.keys(core.handlers)) {
      assert.ok(CHANNELS.includes(channel), `canal fora da lista: ${channel}`);
    }
  } finally {
    await core.dispose();
  }
});

test('preload compilado não importa arquivos locais (sandbox)', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'build', 'preload.js'), 'utf8');
  assert.ok(!/require\("\.\//.test(source));
  const { CHANNELS } = require('../build/channels.js');
  for (const channel of CHANNELS) assert.ok(source.includes(JSON.stringify(channel)));
});
