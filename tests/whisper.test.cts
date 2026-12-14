'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const {
  buildWhisperArgs,
  parseProgress,
  needsFfmpeg,
  isSupportedAudio,
  uniqueOutBase,
  defaultWhisperPaths,
  whisperUnavailableReason,
} = require('../build/whisper');

const base = {
  exe: 'w',
  model: 'm.bin',
  input: 'a.wav',
  outBase: 'o/a',
  lang: 'pt',
  srt: true,
};

test('buildWhisperArgs monta os argumentos na ordem esperada', () => {
  assert.deepStrictEqual(
    buildWhisperArgs({ ...base }),
    ['-m', 'm.bin', '-f', 'a.wav', '-l', 'pt', '-otxt', '-osrt', '-of', 'o/a', '-pp', '-np'],
  );
});

test('buildWhisperArgs omite -osrt quando srt é falso', () => {
  assert.ok(!buildWhisperArgs({ ...base, srt: false }).includes('-osrt'));
  assert.ok(buildWhisperArgs({ ...base, srt: false }).includes('-otxt'));
});

test('buildWhisperArgs aceita idioma auto', () => {
  const args = buildWhisperArgs({ ...base, lang: 'auto' });
  assert.strictEqual(args[args.indexOf('-l') + 1], 'auto');
});

test('parseProgress lê a porcentagem da linha do -pp', () => {
  assert.strictEqual(parseProgress('whisper_print_progress_callback: progress =  43%'), 43);
  assert.strictEqual(parseProgress('progress = 100%'), 100);
  assert.strictEqual(parseProgress('progress = 0%'), 0);
});

test('parseProgress devolve null fora do formato', () => {
  assert.strictEqual(parseProgress('qualquer coisa'), null);
  assert.strictEqual(parseProgress(''), null);
});

test('needsFfmpeg reconhece formatos que exigem conversão', () => {
  assert.strictEqual(needsFfmpeg('x.M4A'), true);
  assert.strictEqual(needsFfmpeg('x.mp3'), false);
  assert.strictEqual(needsFfmpeg('x.wav'), false);
  assert.strictEqual(needsFfmpeg('x.opus'), true);
});

test('isSupportedAudio recusa o que não é áudio conhecido', () => {
  assert.strictEqual(isSupportedAudio('x.txt'), false);
  assert.strictEqual(isSupportedAudio('x.wav'), true);
  assert.strictEqual(isSupportedAudio('x.m4a'), true);
});

test('uniqueOutBase evita sobrescrever quando o .txt já existe', () => {
  const ex = new Set([path.join('d', 'r.txt')]);
  assert.strictEqual(uniqueOutBase('d', 'r', (p) => ex.has(p)), path.join('d', 'r (2)'));
});

test('uniqueOutBase também considera conflito só no .srt', () => {
  const ex = new Set([path.join('d', 'r.srt')]);
  assert.strictEqual(uniqueOutBase('d', 'r', (p) => ex.has(p)), path.join('d', 'r (2)'));
});

test('uniqueOutBase mantém o nome quando nada existe', () => {
  assert.strictEqual(uniqueOutBase('d', 'r', () => false), path.join('d', 'r'));
});

test('defaultWhisperPaths traz os padrões do Windows e vazio no Linux', () => {
  assert.deepStrictEqual(defaultWhisperPaths('win32'), {
    exe: 'C:\\whisper\\whisper.cpp\\build-vk\\bin\\Release\\whisper-cli.exe',
    model: 'C:\\models\\whisper\\ggml-large-v3-turbo.bin',
  });
  assert.deepStrictEqual(defaultWhisperPaths('linux'), { exe: '', model: '' });
});

test('whisperUnavailableReason orienta configurar quando faltam caminhos', () => {
  assert.strictEqual(
    whisperUnavailableReason('', '', () => false),
    'Configure o whisper-cli e o modelo em Configurações.',
  );
  assert.strictEqual(
    whisperUnavailableReason('w', '', () => false),
    'Configure o modelo do Whisper em Configurações.',
  );
  assert.strictEqual(
    whisperUnavailableReason('', 'm', () => false),
    'Configure o whisper-cli em Configurações.',
  );
});

test('whisperUnavailableReason acusa caminho preenchido mas inexistente', () => {
  assert.strictEqual(
    whisperUnavailableReason('w', 'm', () => false),
    'whisper-cli não encontrado no caminho configurado.',
  );
  assert.strictEqual(
    whisperUnavailableReason('w', 'm', (file) => file === 'w'),
    'Modelo do Whisper não encontrado no caminho configurado.',
  );
});

test('whisperUnavailableReason devolve null quando o executável e o modelo existem', () => {
  assert.strictEqual(whisperUnavailableReason('w', 'm', () => true), null);
});

test('dictationMissing aponta o whisper-server ou o modelo que falta', () => {
  const { dictationMissing, WHISPER_DOWNLOADS } = require('../build/whisper.js');
  const has = (set: string[]) => (f: string) => set.includes(f);
  assert.equal(dictationMissing('S', 'M', has(['S', 'M'])), null);
  assert.equal(dictationMissing('S', 'M', has(['M'])).item, 'server');
  assert.match(dictationMissing('S', 'M', has(['M'])).message, /whisper-server não encontrado: S/);
  assert.equal(dictationMissing('S', 'M', has(['S'])).item, 'model');
  assert.match(dictationMissing('S', 'M', has(['S'])).message, /Modelo do Whisper não encontrado: M/);
  assert.equal(dictationMissing('', 'M', has(['M'])).item, 'server');
  assert.equal(dictationMissing('S', '', has(['S'])).item, 'model');
  assert.match(WHISPER_DOWNLOADS.server, /^https:\/\/github\.com\/ggml-org\/whisper\.cpp\/releases$/);
  assert.match(WHISPER_DOWNLOADS.model, /^https:\/\/huggingface\.co\/ggerganov\/whisper\.cpp/);
});

test('withBundledWhisper usa o embutido e preserva caminhos válidos', () => {
  const { withBundledWhisper, bundledWhisperPaths } = require('../build/whisper.js');
  const b = bundledWhisperPaths('R');
  assert.ok(b.server.endsWith(require('node:path').join('whisper', 'whisper-server.exe')));
  assert.match(b.model, /ggml-large-v3-turbo-q5_0\.bin$/);
  const has = (set: string[]) => (f: string) => set.includes(f);
  const all = [b.exe, b.server, b.model];
  const fresh = { whisperExe: '', whisperServer: 'C:/velho/s.exe', whisperModel: 'C:/meu/m.bin' };
  const got = withBundledWhisper(fresh, b, has([...all, 'C:/meu/m.bin']));
  assert.equal(got.whisperExe, b.exe);
  assert.equal(got.whisperServer, b.server, 'caminho que sumiu vira o embutido');
  assert.equal(got.whisperModel, 'C:/meu/m.bin', 'caminho personalizado válido fica');
  assert.deepEqual(withBundledWhisper(fresh, null, has(all)), fresh);
  assert.deepEqual(withBundledWhisper(fresh, b, has([b.exe])), fresh, 'embutido incompleto não é usado');
});

test('isOggOpus reconhece o Ogg com Opus (WhatsApp) pelo conteúdo', () => {
  const { isOggOpus } = require('../build/whisper');
  const page = (codec: string, segments = 1) => {
    const buf = Buffer.alloc(27 + segments + 19);
    buf.write('OggS', 0, 'latin1');
    buf[26] = segments;
    buf.write(codec, 27 + segments, 'latin1');
    return new Uint8Array(buf);
  };
  assert.strictEqual(isOggOpus(page('OpusHead')), true);
  // A tabela de segmentos desloca o pacote: a posição vem do byte 26.
  assert.strictEqual(isOggOpus(page('OpusHead', 3)), true);
  assert.strictEqual(isOggOpus(page('\x01vorbis')), false);
  assert.strictEqual(isOggOpus(new Uint8Array(Buffer.from('RIFF....WAVEfmt OpusHead....'))), false);
  assert.strictEqual(isOggOpus(new Uint8Array(0)), false);
});
