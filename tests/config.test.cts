'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const { defaultPaths } = require('../build/tts');
const {
  applyCommon,
  defaultConfig,
  isPathField,
  isVolumeRoot,
  loadConfig,
  outDirOk,
  pathFieldOk,
  readEngines,
  readVoice,
} = require('../build/config');

const platform = process.platform === 'win32' ? 'win32' : 'linux';
const base = defaultConfig(
  defaultPaths(platform),
  path.join(os.tmpdir(), 'voz-docs'),
);

const absoluteRoot = path.parse(path.resolve(process.cwd())).root;

// --- applyCommon (save-config) --------------------------------------------

test('applyCommon ignora qualquer caminho enviado pelo renderizador', () => {
  const out = applyCommon(base, {
    exe: path.join(os.tmpdir(), 'evil.exe'),
    model: path.join(os.tmpdir(), 'evil.gguf'),
    tokenizer: path.join(os.tmpdir(), 'evil.json'),
    outDir: path.join(os.tmpdir(), 'evil-out'),
    voiceOutro: path.join(os.tmpdir(), 'evil.wav'),
    voice: 'alternativa',
  });
  assert.strictEqual(out.exe, base.exe);
  assert.strictEqual(out.model, base.model);
  assert.strictEqual(out.tokenizer, base.tokenizer);
  assert.strictEqual(out.outDir, base.outDir);
  assert.strictEqual(out.voiceOutro, base.voiceOutro);
  assert.strictEqual(out.voice, 'alternativa');
});

// --- loadConfig (disco) ----------------------------------------------------

test('loadConfig aceita caminhos absolutos', () => {
  const absExe = path.join(os.tmpdir(), 'higgs', 'cli.exe');
  const absOut = path.join(os.tmpdir(), 'saida');
  const cfg = loadConfig(base, { exe: absExe, outDir: absOut });
  assert.strictEqual(cfg.exe, absExe);
  assert.strictEqual(cfg.outDir, absOut);
});

test('loadConfig rejeita caminho relativo e raiz de volume', () => {
  const cfg = loadConfig(base, { exe: 'relativo.exe', outDir: absoluteRoot });
  assert.strictEqual(cfg.exe, base.exe);
  assert.strictEqual(cfg.outDir, base.outDir);
});

test('loadConfig ignora campos antigos do launcher (launcherExe, apiUrl, token, tokenFile)', () => {
  const cfg = loadConfig(base, {
    launcherExe: 'C:\\launcher.exe',
    apiUrl: 'http://127.0.0.1:8787',
    token: 'segredo',
    tokenFile: 'C:\\token.txt',
    voice: 'alternativa',
  });
  assert.strictEqual(cfg.voice, 'alternativa');
  for (const key of ['launcherExe', 'apiUrl', 'token', 'tokenFile']) {
    assert.strictEqual(key in cfg, false, `não deve sobrar o campo ${key}`);
  }
});

// --- auxiliares ------------------------------------------------------------

test('isVolumeRoot identifica a raiz do volume', () => {
  assert.strictEqual(isVolumeRoot(absoluteRoot), true);
  assert.strictEqual(isVolumeRoot(path.join(os.tmpdir(), 'x')), false);
});

test('pathFieldOk e outDirOk separam arquivo de pasta de saída', () => {
  assert.strictEqual(pathFieldOk(''), true);
  assert.strictEqual(pathFieldOk('relativo.exe'), false);
  assert.strictEqual(outDirOk(''), false);
  assert.strictEqual(outDirOk(path.join(os.tmpdir(), 'saida')), true);
  assert.strictEqual(outDirOk(absoluteRoot), false);
});

test('isPathField reconhece só campos de caminho', () => {
  assert.strictEqual(isPathField('exe'), true);
  assert.strictEqual(isPathField('outDir'), true);
  assert.strictEqual(isPathField('voiceOutro'), true);
  assert.strictEqual(isPathField('launcherExe'), false);
  assert.strictEqual(isPathField('tokenFile'), false);
});

// --- motores e vozes -------------------------------------------------------

test('readEngines aceita só motores conhecidos, sem repetição', () => {
  assert.deepStrictEqual(readEngines(['higgs', 'qwen']), ['higgs', 'qwen']);
  assert.deepStrictEqual(readEngines(['chatterbox', 'chatterbox', 'x', 2]), ['chatterbox']);
  assert.deepStrictEqual(readEngines([]), []);
  assert.strictEqual(readEngines('higgs'), undefined);
});

test('readVoice aceita ids seguros e recusa caminhos', () => {
  assert.strictEqual(readVoice('padrao'), 'padrao');
  assert.strictEqual(readVoice('extra:ref-cv-ana'), 'extra:ref-cv-ana');
  assert.strictEqual(readVoice('own'), 'own');
  assert.strictEqual(readVoice('C:\\vozes\\x.wav'), undefined);
  assert.strictEqual(readVoice('  '), undefined);
});

test('loadConfig aplica engines, python e updateCheck', () => {
  const cfg = loadConfig(base, {
    engines: ['higgs', 'qwen', 'higgs'],
    python: path.join(os.tmpdir(), 'python.exe'),
    updateCheck: false,
  });
  assert.deepStrictEqual(cfg.engines, ['higgs', 'qwen']);
  assert.strictEqual(cfg.python, path.join(os.tmpdir(), 'python.exe'));
  assert.strictEqual(cfg.updateCheck, false);
});

test('applyCommon ignora caminho de Python vindo do renderizador', () => {
  const out = applyCommon(base, { python: path.join(os.tmpdir(), 'evil.exe') });
  assert.strictEqual(out.python, base.python);
});

// --- Whisper (Transcrição) -------------------------------------------------

test('defaultConfig no Windows traz os caminhos e opções do Whisper', () => {
  const cfg = defaultConfig(
    defaultPaths('win32'),
    path.join(os.tmpdir(), 'voz-docs'),
    'win32',
  );
  assert.strictEqual(
    cfg.whisperExe,
    'C:\\whisper\\whisper.cpp\\build-vk\\bin\\Release\\whisper-cli.exe',
  );
  assert.strictEqual(cfg.whisperModel, 'C:\\models\\whisper\\ggml-large-v3-turbo.bin');
  assert.strictEqual(cfg.whisperLang, 'pt');
  assert.strictEqual(cfg.whisperSrt, true);
});

test('defaultConfig fora do Windows deixa os caminhos do Whisper vazios', () => {
  const cfg = defaultConfig(
    defaultPaths('linux'),
    path.join(os.tmpdir(), 'voz-docs'),
    'linux',
  );
  assert.strictEqual(cfg.whisperExe, '');
  assert.strictEqual(cfg.whisperModel, '');
});

test('loadConfig aceita os caminhos absolutos do Whisper', () => {
  const absExe = path.join(os.tmpdir(), 'whisper', 'whisper-cli.exe');
  const absModel = path.join(os.tmpdir(), 'whisper', 'ggml-large-v3-turbo.bin');
  const cfg = loadConfig(base, { whisperExe: absExe, whisperModel: absModel });
  assert.strictEqual(cfg.whisperExe, absExe);
  assert.strictEqual(cfg.whisperModel, absModel);
});

test('loadConfig com idioma inválido cai em pt e srt ausente fica true', () => {
  const cfg = loadConfig(base, { whisperLang: 'xx' });
  assert.strictEqual(cfg.whisperLang, 'pt');
  assert.strictEqual(cfg.whisperSrt, true);
});

test('loadConfig aceita idioma auto e srt desligado', () => {
  const cfg = loadConfig(base, { whisperLang: 'auto', whisperSrt: false });
  assert.strictEqual(cfg.whisperLang, 'auto');
  assert.strictEqual(cfg.whisperSrt, false);
});

test('loadConfig de config antiga sem campos do Whisper carrega sem erro', () => {
  const cfg = loadConfig(base, { exe: base.exe, voice: 'padrao' });
  assert.strictEqual(cfg.whisperLang, 'pt');
  assert.strictEqual(cfg.whisperSrt, true);
});

test('applyCommon aceita idioma e srt, mas ignora os caminhos do Whisper', () => {
  const out = applyCommon(base, {
    whisperExe: path.join(os.tmpdir(), 'evil.exe'),
    whisperModel: path.join(os.tmpdir(), 'evil.bin'),
    whisperLang: 'auto',
    whisperSrt: false,
  });
  assert.strictEqual(out.whisperExe, base.whisperExe);
  assert.strictEqual(out.whisperModel, base.whisperModel);
  assert.strictEqual(out.whisperLang, 'auto');
  assert.strictEqual(out.whisperSrt, false);
});

test('isPathField reconhece os caminhos do Whisper', () => {
  assert.strictEqual(isPathField('whisperExe'), true);
  assert.strictEqual(isPathField('whisperModel'), true);
});

test('commonVoiceArchive é campo de caminho com validação', () => {
  assert.strictEqual(isPathField('commonVoiceArchive'), true);
  assert.strictEqual(base.commonVoiceArchive, defaultPaths(platform).commonVoiceArchive);
  const abs = path.join(os.tmpdir(), 'cv.tar.gz');
  assert.strictEqual(loadConfig(base, { commonVoiceArchive: abs }).commonVoiceArchive, abs);
  assert.strictEqual(
    loadConfig(base, { commonVoiceArchive: 'relativo/cv.tar.gz' }).commonVoiceArchive,
    base.commonVoiceArchive,
  );
  assert.strictEqual(
    applyCommon(base, { commonVoiceArchive: abs }).commonVoiceArchive,
    base.commonVoiceArchive,
  );
});

// --- setupSeen ---------------------------------------------------------------

test('config antiga sem setupSeen carrega com setupSeen false', () => {
  const out = loadConfig(base, { voice: 'padrao' });
  assert.strictEqual(out.setupSeen, false);
});

test('setupSeen true gravado é preservado', () => {
  const out = loadConfig(base, { setupSeen: true });
  assert.strictEqual(out.setupSeen, true);
});
