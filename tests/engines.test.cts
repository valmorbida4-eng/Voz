'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ENGINES, listVoices, defaultPython, isEngineId, offersOwnVoice, voiceLabel } = require('../build/engines');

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

test('listVoices usa o label do .json ao lado do wav', (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'extras'));
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-ana.wav'), 'x');
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-ana.json'), JSON.stringify({ label: 'Mulher · carioca' }));
  const voices = listVoices(dir);
  assert.strictEqual(voices[0].label, 'Mulher · carioca');
});

test('listVoices cai no nome do arquivo com .json inválido ou label vazio', (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'extras'));
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-a-b.wav'), 'x');
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-a-b.json'), '{nao é json');
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-c.wav'), 'x');
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-c.json'), JSON.stringify({ label: '  ' }));
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-d.wav'), 'x');
  fs.writeFileSync(path.join(dir, 'extras', 'ref-cv-d.json'), JSON.stringify({ label: 5 }));
  const voices = listVoices(dir);
  assert.deepStrictEqual(voices.map((v) => v.label), ['a b', 'c', 'd']);
});

test('voiceLabel monta rótulo por gênero e sotaque', () => {
  assert.strictEqual(voiceLabel({ gender: 'female_feminine', accent: 'carioca' }, []), 'Mulher · carioca');
  assert.strictEqual(voiceLabel({ gender: 'male_masculine', accent: 'sul' }, []), 'Homem · sul');
  assert.strictEqual(voiceLabel({ gender: 'male', accent: 'sul' }, []), 'Homem · sul');
  assert.strictEqual(voiceLabel({ gender: 'female', accent: 'sul' }, []), 'Mulher · sul');
  assert.strictEqual(voiceLabel({}, []), 'Pessoa · sem sotaque');
  assert.strictEqual(voiceLabel({ gender: 'outro', accent: '  ' }, []), 'Pessoa · sem sotaque');
});

test('voiceLabel desambigua rótulos repetidos', () => {
  assert.strictEqual(voiceLabel({ gender: 'female', accent: 'carioca' }, ['Mulher · carioca']), 'Mulher · carioca 2');
  assert.strictEqual(
    voiceLabel({ gender: 'female', accent: 'carioca' }, ['Mulher · carioca', 'Mulher · carioca 2']),
    'Mulher · carioca 3',
  );
});
