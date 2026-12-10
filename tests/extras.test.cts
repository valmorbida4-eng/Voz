'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { extraFiles, freeExtraStem, uniqueLabel, isWav } = require('../build/extras');

test('extraFiles rejeita ids fora do padrão', () => {
  assert.strictEqual(extraFiles('/v', 'padrao'), null);
  assert.strictEqual(extraFiles('/v', '../x'), null);
  assert.strictEqual(extraFiles('/v', 'extra:../x'), null);
  assert.strictEqual(extraFiles('/v', 'extra:ref-cv-A'), null);
  assert.strictEqual(extraFiles('/v', 'extra:ref-cv-'), null);
  assert.strictEqual(extraFiles('/v', 'extra:ref-cv-a/b'), null);
});

test('extraFiles devolve os 3 caminhos dentro de extras/', () => {
  const out = extraFiles('/v', 'extra:ref-cv-ok-1');
  const base = path.join('/v', 'extras', 'ref-cv-ok-1');
  assert.deepStrictEqual(out, { wav: base + '.wav', txt: base + '.txt', json: base + '.json' });
});

test('freeExtraStem acrescenta sufixo quando já existe', () => {
  assert.strictEqual(freeExtraStem('a1', () => false), 'ref-cv-a1');
  const taken = new Set(['ref-cv-a1', 'ref-cv-a1-2']);
  assert.strictEqual(freeExtraStem('a1', (s) => taken.has(s)), 'ref-cv-a1-3');
});

test('uniqueLabel desambigua rótulos repetidos', () => {
  assert.strictEqual(uniqueLabel('Ana', ['Bia']), 'Ana');
  assert.strictEqual(uniqueLabel('Ana', ['Ana', 'Ana 2']), 'Ana 3');
});

test('isWav confere RIFF e o limite de 20 MB', () => {
  assert.strictEqual(isWav(Buffer.from('RIFFxxxxWAVE')), true);
  assert.strictEqual(isWav(Buffer.from('nope')), false);
  assert.strictEqual(isWav(Buffer.alloc(20 * 1024 * 1024 + 1, 'RIFF')), false);
});
