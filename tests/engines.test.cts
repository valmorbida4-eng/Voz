'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ENGINES, listVoices, defaultPython, isEngineId, offersOwnVoice } = require('../build/engines');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-engines-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('ENGINES descreve recurso, clonagem e voz própria', () => {
  assert.deepStrictEqual(
    Object.keys(ENGINES).sort(),
    ['chatterbox', 'higgs', 'kokoro', 'qwen'],
  );

  assert.strictEqual(ENGINES.higgs.resource, 'gpu');
  assert.strictEqual(ENGINES.higgs.clones, true);
  assert.strictEqual(ENGINES.higgs.ownVoice, false);

  for (const id of ['chatterbox', 'qwen', 'kokoro']) {
    assert.strictEqual(ENGINES[id].resource, 'cpu', `${id} deve ser cpu`);
    assert.ok(typeof ENGINES[id].label === 'string' && ENGINES[id].label.length > 0);
  }

  assert.strictEqual(ENGINES.chatterbox.clones, true);
  assert.strictEqual(ENGINES.chatterbox.ownVoice, true);
  assert.strictEqual(ENGINES.qwen.clones, true);
  assert.strictEqual(ENGINES.qwen.ownVoice, false);
  assert.strictEqual(ENGINES.kokoro.clones, false);
});

test('isEngineId reconhece só motores conhecidos', () => {
  assert.strictEqual(isEngineId('chatterbox'), true);
  assert.strictEqual(isEngineId('kokoro'), true);
  assert.strictEqual(isEngineId('banana'), false);
  assert.strictEqual(isEngineId(2), false);
});

test('offersOwnVoice só com o Chatterbox sozinho', () => {
  assert.strictEqual(offersOwnVoice(['chatterbox']), true);
  assert.strictEqual(offersOwnVoice([]), false);
  assert.strictEqual(offersOwnVoice(['higgs']), false);
  assert.strictEqual(offersOwnVoice(['kokoro']), false);
  assert.strictEqual(offersOwnVoice(['chatterbox', 'higgs']), false);
});

test('defaultPython segue a plataforma', () => {
  assert.strictEqual(defaultPython('win32'), 'C:\\tts-teste\\venv\\Scripts\\python.exe');
  assert.strictEqual(defaultPython('linux'), '');
  assert.strictEqual(defaultPython('darwin'), '');
});

test('listVoices lista padrão, alternativa e extras com transcrição', (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'voz-padrao.wav'), 'x');
  fs.writeFileSync(path.join(dir, 'voz-alternativa.wav'), 'x');
  fs.mkdirSync(path.join(dir, 'extras'));
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-ana.wav'), 'x');
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-ana.txt'), '  Olá, esta é a ana.  ');
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-bruno.wav'), 'x');
  fs.writeFileSync(path.join(dir, 'extras', 'ignorado.wav'), 'x');
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-ana.txt.bak'), 'x');

  const voices = listVoices(dir);

  assert.deepStrictEqual(
    voices.map((v) => v.id),
    ['padrao', 'alternativa', 'extra:ref-cv-ana', 'extra:ref-cv-bruno'],
  );
  assert.strictEqual(voices[0].wav, path.join(dir, 'voz-padrao.wav'));
  assert.strictEqual(voices[0].refText, null);
  assert.strictEqual(voices[1].wav, path.join(dir, 'voz-alternativa.wav'));
  assert.strictEqual(voices[2].wav, path.join(dir, 'extras', 'ref-cv-ana.wav'));
  assert.strictEqual(voices[2].refText, 'Olá, esta é a ana.');
  assert.strictEqual(voices[3].refText, null, 'extra sem .txt deve ter refText null');
  for (const voice of voices) {
    assert.ok(typeof voice.label === 'string' && voice.label.length > 0);
  }
});

test('listVoices com pasta vazia ou ausente devolve lista vazia', (t) => {
  const dir = tempDir(t);
  assert.deepStrictEqual(listVoices(dir), []);
  assert.deepStrictEqual(listVoices(path.join(dir, 'nao-existe')), []);
});

test('listVoices ignora extra cujo .txt está vazio', (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'extras'));
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-vazia.wav'), 'x');
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-vazia.txt'), '   ');

  const voices = listVoices(dir);
  assert.strictEqual(voices.length, 1);
  assert.strictEqual(voices[0].refText, null);
});

test('listVoices usa o fsApi recebido em vez do fs real', () => {
  const dir = path.resolve('vozes-fake');
  const extras = path.join(dir, 'extras');
  const padrao = path.join(dir, 'voz-padrao.wav');
  const ana = path.join(extras, 'ref-cv-ana.wav');
  const anaTxt = path.join(extras, 'ref-cv-ana.txt');
  const calls: any[] = [];
  const fsApi = {
    existsSync(p) {
      calls.push(['exists', p]);
      return p === padrao || p === ana || p === anaTxt;
    },
    readdirSync(p) {
      calls.push(['readdir', p]);
      if (p === extras) return ['ref-cv-ana.wav', 'ref-cv-ana.txt'];
      throw new Error('ENOENT');
    },
    readFileSync(p) {
      calls.push(['read', p]);
      if (p === anaTxt) return 'texto da ana';
      throw new Error('ENOENT');
    },
  };

  const voices = listVoices(dir, fsApi);

  assert.deepStrictEqual(voices.map((v) => v.id), ['padrao', 'extra:ref-cv-ana']);
  assert.strictEqual(voices[1].refText, 'texto da ana');
  assert.ok(calls.length > 0, 'deve chamar o fsApi injetado');
});
