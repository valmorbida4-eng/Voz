'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const { defaultPaths } = require('../build/tts');
const {
  DEFAULT_API,
  applyCommon,
  defaultConfig,
  isPathField,
  isVolumeRoot,
  loadConfig,
  outDirOk,
  pathFieldOk,
  readAfter,
} = require('../build/config');

const platform = process.platform === 'win32' ? 'win32' : 'linux';
const appData = path.join(os.homedir(), 'AppData', 'Roaming');
const base = defaultConfig(
  defaultPaths(platform, os.homedir(), appData),
  path.join(os.tmpdir(), 'voz-docs'),
);

const absoluteRoot = path.parse(path.resolve(process.cwd())).root;

// --- applyCommon (save-config) --------------------------------------------

test('applyCommon ignora qualquer caminho enviado pelo renderizador', () => {
  const out = applyCommon(base, {
    exe: path.join(os.tmpdir(), 'evil.exe'),
    model: path.join(os.tmpdir(), 'evil.gguf'),
    tokenizer: path.join(os.tmpdir(), 'evil.json'),
    launcherExe: path.join(os.tmpdir(), 'evil-launcher.exe'),
    tokenFile: path.join(os.tmpdir(), 'evil-token.txt'),
    outDir: path.join(os.tmpdir(), 'evil-out'),
    voiceOutro: path.join(os.tmpdir(), 'evil.wav'),
    voice: 'alternativa',
    token: 'segredo',
    after: { mode: 'other', model: 'm_x' },
  });
  assert.strictEqual(out.exe, base.exe);
  assert.strictEqual(out.model, base.model);
  assert.strictEqual(out.tokenizer, base.tokenizer);
  assert.strictEqual(out.launcherExe, base.launcherExe);
  assert.strictEqual(out.tokenFile, base.tokenFile);
  assert.strictEqual(out.outDir, base.outDir);
  assert.strictEqual(out.voiceOutro, base.voiceOutro);
  assert.strictEqual(out.voice, 'alternativa');
  assert.strictEqual(out.token, 'segredo');
  assert.deepStrictEqual(out.after, { mode: 'other', model: 'm_x' });
});

test('applyCommon valida o endereço da API (loopback) e mantém o resto', () => {
  assert.strictEqual(applyCommon(base, { apiUrl: 'http://localhost:8787/' }).apiUrl, 'http://localhost:8787');
  assert.throws(() => applyCommon(base, { apiUrl: 'https://127.0.0.1:8787' }), /API|endereço/i);
  assert.throws(() => applyCommon(base, { apiUrl: 'http://10.0.0.5:8787' }), /API|endereço|loopback/i);
});

// --- loadConfig (disco) ----------------------------------------------------

test('loadConfig aceita caminhos absolutos e normaliza a API', () => {
  const absExe = path.join(os.tmpdir(), 'higgs', 'cli.exe');
  const absOut = path.join(os.tmpdir(), 'saida');
  const cfg = loadConfig(base, { exe: absExe, outDir: absOut, apiUrl: 'http://localhost:8787/' });
  assert.strictEqual(cfg.exe, absExe);
  assert.strictEqual(cfg.outDir, absOut);
  assert.strictEqual(cfg.apiUrl, 'http://localhost:8787');
});

test('loadConfig rejeita caminho relativo, raiz de volume e API fora do loopback', () => {
  const cfg = loadConfig(base, { exe: 'relativo.exe', outDir: absoluteRoot, apiUrl: 'https://evil' });
  assert.strictEqual(cfg.exe, base.exe);
  assert.strictEqual(cfg.outDir, base.outDir);
  assert.strictEqual(cfg.apiUrl, DEFAULT_API);
});

test('loadConfig sem apiUrl volta ao endereço padrão', () => {
  assert.strictEqual(loadConfig(base, { voice: 'padrao' }).apiUrl, DEFAULT_API);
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
  assert.strictEqual(isPathField('apiUrl'), false);
  assert.strictEqual(isPathField('token'), false);
});

test('readAfter aceita só stop/same/other', () => {
  assert.deepStrictEqual(readAfter({ mode: 'same' }), { mode: 'same' });
  assert.deepStrictEqual(readAfter({ mode: 'other', model: 'm1' }), { mode: 'other', model: 'm1' });
  assert.strictEqual(readAfter({ mode: 'x' }), undefined);
  assert.strictEqual(readAfter('nada'), undefined);
});
