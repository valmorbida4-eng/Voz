const test = require('node:test');
const assert = require('node:assert/strict');
const { clampZoom, stepZoom, zoomKey, isZoomDirection } = require('../build/zoom');
const { defaultConfig, loadConfig } = require('../build/config');

test('zoom fica entre 50% e 200%; valor inválido vira 100%', () => {
  assert.equal(clampZoom(0.1), 0.5);
  assert.equal(clampZoom(5), 2);
  assert.equal(clampZoom('1.25'), 1.25);
  for (const bad of [undefined, null, 'abc', NaN, -1, 0]) assert.equal(clampZoom(bad), 1);
});

test('zoom anda pelos degraus e para nos limites', () => {
  assert.equal(stepZoom(1, 'in'), 1.1);
  assert.equal(stepZoom(1, 'out'), 0.9);
  assert.equal(stepZoom(1.2, 'in'), 1.25);
  assert.equal(stepZoom(1.2, 'out'), 1.1);
  assert.equal(stepZoom(2, 'in'), 2);
  assert.equal(stepZoom(0.5, 'out'), 0.5);
  assert.equal(stepZoom(1.75, 'reset'), 1);
});

test('atalhos Ctrl + +, Ctrl + - e Ctrl + 0; o resto não mexe no zoom', () => {
  const key = (k: string, extra = {}) => zoomKey({ type: 'keyDown', key: k, control: true, ...extra });
  assert.deepEqual(['+', '=', '-', '0'].map((k) => key(k)), ['in', 'in', 'out', 'reset']);
  assert.equal(key('', { code: 'NumpadAdd' }), 'in');
  assert.equal(key('+', { control: false }), null);
  assert.equal(key('+', { alt: true }), null);
  assert.equal(key('+', { type: 'keyUp' }), null);
  assert.equal(key('a'), null);
  assert.equal(isZoomDirection('in'), true);
  assert.equal(isZoomDirection('toString'), false);
});

test('a config guarda o zoom e corrige valor inválido', () => {
  const base = defaultConfig({ exe: '', model: '', tokenizer: '', commonVoiceArchive: '' }, __dirname);
  assert.equal(base.zoom, 1);
  assert.equal(loadConfig(base, { zoom: 1.5 }).zoom, 1.5);
  assert.equal(loadConfig(base, { zoom: 'x' }).zoom, 1);
  assert.equal(loadConfig(base, {}).zoom, 1);
});
