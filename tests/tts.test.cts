'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const tts = require('../build/tts');

// --- helpers -------------------------------------------------------------

function makeWav(samples, { sampleRate = 16000, channels = 1, bits = 16 } = {}) {
  const blockAlign = (channels * bits) / 8;
  const byteRate = sampleRate * blockAlign;
  const data = Buffer.alloc(samples * blockAlign);

  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0); // PCM
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(byteRate, 8);
  fmt.writeUInt16LE(blockAlign, 12);
  fmt.writeUInt16LE(bits, 14);

  const header = Buffer.alloc(12);
  header.write('RIFF', 0);
  header.writeUInt32LE(4 + 8 + fmt.length + 8 + data.length, 4);
  header.write('WAVE', 8);

  const fh = Buffer.alloc(8);
  fh.write('fmt ', 0);
  fh.writeUInt32LE(fmt.length, 4);

  const dh = Buffer.alloc(8);
  dh.write('data', 0);
  dh.writeUInt32LE(data.length, 4);

  return Buffer.concat([header, fh, fmt, dh, data]);
}

// --- splitText -----------------------------------------------------------

test('splitText remove BOM, separa parágrafos por linha em branco e agrupa frases', () => {
  const got = tts.splitText('\uFEFFA b.\r\n  \r\nC d? E f!');
  assert.deepStrictEqual(got, [['A b.'], ['C d? E f!']]);
});

test('splitText divide 60 palavras sem vírgula em trechos de até 25 e reconstitui o texto', () => {
  const words = Array.from({ length: 60 }, (_, i) => 'w' + (i + 1));
  const text = words.join(' ');
  const chunks = tts.splitText(text).flat();
  assert.ok(chunks.length > 1, 'deveria dividir em mais de um trecho');
  assert.ok(chunks.every((c) => c.split(/\s+/).length <= 25), 'cada trecho deve ter até 25 palavras');
  assert.strictEqual(chunks.join(' '), text);
});

test('splitText divide frase longa com vírgulas respeitando o limite', () => {
  const words = Array.from({ length: 60 }, (_, i) => 'w' + (i + 1));
  words[19] = words[19] + ',';
  words[39] = words[39] + ',';
  const text = words.join(' ');
  const chunks = tts.splitText(text).flat();
  assert.ok(chunks.every((c) => c.split(/\s+/).length <= 25));
  assert.strictEqual(chunks.join(' '), text);
});

// --- buildArgs -----------------------------------------------------------

test('buildArgs monta os argumentos do higgs_cli na ordem exata', () => {
  const got = tts.buildArgs({ model: 'm', tokenizer: 't' }, 'r.wav', 'oi', 'o.wav');
  assert.deepStrictEqual(got, [
    '--model', 'm',
    '--tokenizer', 't',
    '--ref-wav', 'r.wav',
    '--text', 'oi',
    '--out', 'o.wav',
  ]);
});

test('buildArgs nunca inclui --temperature', () => {
  const got = tts.buildArgs({ model: 'm', tokenizer: 't' }, 'r.wav', 'oi', 'o.wav');
  assert.strictEqual(got.includes('--temperature'), false);
});

// --- parseOutput ---------------------------------------------------------

test('parseOutput lê RTF com vírgula e o caminho salvo', () => {
  assert.deepStrictEqual(tts.parseOutput('RTF: 1,6\nSaved: a.wav'), { rtf: 1.6, saved: 'a.wav' });
});

test('parseOutput devolve null quando não encontra os campos', () => {
  assert.deepStrictEqual(tts.parseOutput('nada aqui'), { rtf: null, saved: null });
});

// --- readWav -------------------------------------------------------------

test('readWav ignora chunk LIST com tamanho ímpar e acha fmt/data', () => {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(16000, 4);
  fmt.writeUInt32LE(32000, 8);
  fmt.writeUInt16LE(2, 12);
  fmt.writeUInt16LE(16, 14);

  const listPayload = Buffer.from('abc');
  const list = Buffer.alloc(8 + listPayload.length + 1); // +1 byte de padding
  list.write('LIST', 0);
  list.writeUInt32LE(listPayload.length, 4); // tamanho ímpar
  listPayload.copy(list, 8);

  const data = Buffer.from([1, 2, 3, 4]);

  const header = Buffer.alloc(12);
  header.write('RIFF', 0);
  header.writeUInt32LE(4 + 8 + fmt.length + list.length + 8 + data.length, 4);
  header.write('WAVE', 8);

  const fh = Buffer.alloc(8);
  fh.write('fmt ', 0);
  fh.writeUInt32LE(fmt.length, 4);

  const dh = Buffer.alloc(8);
  dh.write('data', 0);
  dh.writeUInt32LE(data.length, 4);

  const wav = Buffer.concat([header, fh, fmt, list, dh, data]);
  const r = tts.readWav(wav);

  assert.deepStrictEqual(r.fmt, fmt);
  assert.deepStrictEqual(r.data, data);
});

// --- joinWavs ------------------------------------------------------------

test('joinWavs insere 19.200 bytes de silêncio entre parágrafos e monta o cabeçalho', () => {
  const p1 = makeWav(10); // 10 amostras * 2 bytes = 20 bytes de dados
  const p2 = makeWav(5);  // 10 bytes de dados
  const out = tts.joinWavs([[p1], [p2]], 0.6);
  const r = tts.readWav(out);

  const silence = 19200; // 16000 Hz * 2 bytes * 0,6 s
  assert.strictEqual(r.data.length, 20 + silence + 10);

  const gap = r.data.subarray(20, 20 + silence);
  assert.ok(gap.every((b) => b === 0), 'o intervalo deve ser silêncio (zeros)');

  assert.strictEqual(out.toString('ascii', 0, 4), 'RIFF');
  assert.strictEqual(out.toString('ascii', 8, 12), 'WAVE');
  assert.strictEqual(out.readUInt32LE(4), 4 + 8 + r.fmt.length + 8 + r.data.length);
});

test('joinWavs junta os trechos dentro de um parágrafo sem silêncio', () => {
  const a = makeWav(4);
  const b = makeWav(6);
  const out = tts.joinWavs([[a, b]]);
  const r = tts.readWav(out);
  assert.strictEqual(r.data.length, 8 + 12);
});

// --- estimate ------------------------------------------------------------

test('estimate para 250 palavras devolve 100/110/200', () => {
  const text = Array.from({ length: 250 }, (_, i) => 'p' + i).join(' ');
  assert.deepStrictEqual(tts.estimate(text), { audioSec: 100, minSec: 110, maxSec: 200 });
});

// --- cacheKey ------------------------------------------------------------

test('cacheKey é sha1 determinístico e muda com a entrada', () => {
  const k = tts.cacheKey('texto', 'ref.wav', 'modelo', 'higgs');
  assert.match(k, /^[0-9a-f]{40}$/);
  assert.strictEqual(k, tts.cacheKey('texto', 'ref.wav', 'modelo', 'higgs'));
  assert.notStrictEqual(k, tts.cacheKey('texto', 'ref.wav', 'outro-modelo', 'higgs'));
  assert.notStrictEqual(k, tts.cacheKey('texto', 'ref.wav', 'modelo', 'qwen'));
});

test('cacheKey muda com a transcrição de referência (Qwen)', () => {
  const a = tts.cacheKey('texto', 'ref.wav', 'modelo', 'qwen', 'Fala A.');
  assert.strictEqual(a, tts.cacheKey('texto', 'ref.wav', 'modelo', 'qwen', 'Fala A.'));
  assert.notStrictEqual(a, tts.cacheKey('texto', 'ref.wav', 'modelo', 'qwen', 'Fala B.'));
  assert.notStrictEqual(a, tts.cacheKey('texto', 'ref.wav', 'modelo', 'qwen'));
});

// --- defaultPaths --------------------------------------------------------

test('defaultPaths linux começa vazio', () => {
  const p = tts.defaultPaths('linux');
  assert.strictEqual(p.exe, '');
  assert.strictEqual(p.model, '');
  assert.strictEqual(p.tokenizer, '');
  assert.deepStrictEqual(p.voices, { padrao: '', alternativa: '' });
});

test('defaultPaths win32 usa os padrões do spec', () => {
  const p = tts.defaultPaths('win32');
  assert.strictEqual(p.exe, 'C:\\higgs\\HiggsTTS.cpp\\build-vk\\bin\\higgs_cli.exe');
  assert.strictEqual(p.model, 'C:\\models\\HiggsTTS3\\higgs-v3-tts-q8_0.gguf');
  assert.strictEqual(p.tokenizer, 'C:\\models\\HiggsTTS3\\higgs_tts_v3_tokenizer.json');
  assert.strictEqual(p.voices.padrao, 'C:\\higgs\\vozes\\voz-padrao.wav');
  assert.strictEqual(p.voices.alternativa, 'C:\\higgs\\vozes\\voz-alternativa.wav');
});

// --- constante -----------------------------------------------------------

test('MAX_CHARS é 10.000', () => {
  assert.strictEqual(tts.MAX_CHARS, 10000);
});

test('defaultPaths: pacote do Common Voice por sistema', () => {
  assert.strictEqual(
    tts.defaultPaths('win32').commonVoiceArchive,
    'C:\\higgs\\vozes\\1784654835483-pt-BR.tar.gz',
  );
  assert.strictEqual(tts.defaultPaths('linux').commonVoiceArchive, '');
});
