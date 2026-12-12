'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

const { parseSetupArgs, askConfirm } = require('../build/setup-cli');

test('parseSetupArgs lê motores e pasta padrão', () => {
  const r = parseSetupArgs(['--motores', 'kokoro,qwen']);
  assert.deepStrictEqual(r.engines, ['kokoro', 'qwen']);
  assert.strictEqual(r.yes, false);
  assert.strictEqual(r.root, path.join(os.homedir(), '.voz'));
});

test('parseSetupArgs: --sim e --pasta', () => {
  const r = parseSetupArgs(['--motores', 'chatterbox', '--sim', '--pasta', 'C:\\x y\\é']);
  assert.strictEqual(r.yes, true);
  assert.strictEqual(r.root, 'C:\\x y\\é');
  assert.deepStrictEqual(r.engines, ['chatterbox']);
});

test('parseSetupArgs recusa motor desconhecido', () => {
  assert.throws(() => parseSetupArgs(['--motores', 'kokoro,x']), /Motor desconhecido: x/);
});

test('parseSetupArgs exige --motores', () => {
  assert.throws(() => parseSetupArgs([]), /Informe --motores/);
  assert.throws(() => parseSetupArgs(['--sim']), /Informe --motores/);
  assert.throws(() => parseSetupArgs(['--motores']), /Informe --motores/);
});

test('parseSetupArgs recusa argumento desconhecido e duplicatas somem', () => {
  assert.throws(() => parseSetupArgs(['--motores', 'kokoro', '--foo']), /Argumento desconhecido: --foo/);
  assert.deepStrictEqual(parseSetupArgs(['--motores', 'kokoro,kokoro']).engines, ['kokoro']);
});

test('parseSetupArgs: --motores sem valor ou seguido de flag', () => {
  assert.throws(() => parseSetupArgs(['--motores', '--sim']), /Informe --motores/);
});

const ITEM = { kind: 'weights', name: 'Kokoro', origin: 'https://huggingface.co/x', bytes: null };

test('askConfirm: resposta vazia é não; s e sim confirmam', async () => {
  const mk = (a: string | null) => ({ yes: false, print() {}, question: async () => a });
  assert.strictEqual(await askConfirm(ITEM, mk('')), false);
  assert.strictEqual(await askConfirm(ITEM, mk('n')), false);
  assert.strictEqual(await askConfirm(ITEM, mk('S')), true);
  assert.strictEqual(await askConfirm(ITEM, mk(' sim ')), true);
});

test('askConfirm: entrada fechada cancela', async () => {
  const io = { yes: false, print() {}, question: async () => null };
  await assert.rejects(() => askConfirm(ITEM, io), /Instalação cancelada/);
});

test('askConfirm: --sim confirma, imprime o item e não pergunta', async () => {
  const lines: string[] = [];
  const io = { yes: true, print: (l: string) => lines.push(l), question: async () => { throw new Error('não deveria perguntar'); } };
  assert.strictEqual(await askConfirm(ITEM, io), true);
  assert.match(lines[0], /Kokoro.*huggingface.*tamanho desconhecido/);
});
