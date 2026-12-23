'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'build', 'web-bridge.js'), 'utf8');

function load(fetch: any, existing?: any) {
  const window: any = { fetch, location: { origin: 'http://x' } };
  if (existing) window.voz = existing;
  const ctx = vm.createContext({ window, URL, Uint8Array, Blob: globalThis.Blob });
  vm.runInContext(source, ctx);
  return window;
}

function reply(body: any) {
  return async (url: string, init: any) => {
    reply.calls.push({ url, init });
    return { ok: true, status: 200, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) };
  };
}
reply.calls = [] as any[];

test('o output é script clássico (sem exports/require)', () => {
  assert.doesNotMatch(source, /\bexports\b|\brequire\(|^\s*(import|export)\s/m);
});

test('não substitui um window.voz existente (Electron)', () => {
  const existing = { invoke() {} };
  assert.equal(load(reply({})).voz.isServer, true);
  assert.equal(load(reply({}), existing).voz, existing);
});

test('{ok:false,message} vira rejeição com Error(message)', async () => {
  const w = load(reply({ ok: false, message: 'm' }));
  await assert.rejects(w.voz.invoke('state'), (err: any) => err.constructor.name === 'Error' && err.message === 'm');
});

test('{ok:true} resolve com o mesmo formato e posta JSON no canal', async () => {
  reply.calls.length = 0;
  const w = load(reply({ ok: true, data: { a: 1 } }));
  assert.deepEqual(await w.voz.invoke('state', { x: 2 }), { ok: true, data: { a: 1 } });
  assert.equal(reply.calls[0].url, '/api/state');
  assert.equal(reply.calls[0].init.method, 'POST');
  assert.equal(reply.calls[0].init.headers['content-type'], 'application/json');
  assert.equal(reply.calls[0].init.body, JSON.stringify({ x: 2 }));
});

test('Buffer serializado em JSON volta como Uint8Array (cv-clip)', async () => {
  const w = load(reply({ ok: true, data: { type: 'Buffer', data: [1, 2] } }));
  const r = await w.voz.invoke('cv-clip', {});
  assert.deepEqual(Array.from(r.data), [1, 2]);
});

test('listeners do desktop existem e não fazem nada', () => {
  const w = load(reply({}));
  for (const k of ['onProgress', 'onTranscribeProgress', 'onWarning', 'onEngines', 'onResources', 'onUpdate', 'onZoom', 'onArgs', 'onSetup', 'onDictateToggle', 'onDictateShortcut']) {
    assert.equal(typeof w.voz[k], 'function', k);
    w.voz[k](() => {});
  }
});
