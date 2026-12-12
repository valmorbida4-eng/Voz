'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { buildPlan } = require('../build/setup/plan');
const { RECIPES } = require('../build/setup/catalog');

const nada = { uv: false, venv: false, weights: {} };

test('buildPlan completo para o kokoro segue a ordem uv, python, pip, weights', () => {
  const plan = buildPlan(['kokoro'], nada, { uv: 20e6, weights: { kokoro: 330e6 } });
  assert.deepStrictEqual(plan.map((i) => i.kind), ['uv', 'python', 'pip', 'weights']);
  assert.ok(plan[0].origin.startsWith('https://github.com/astral-sh/uv/releases/'));
  assert.strictEqual(plan[0].bytes, 20e6);
  const w = plan[3];
  assert.strictEqual(w.origin, 'https://huggingface.co/hexgrad/Kokoro-82M');
  assert.strictEqual(w.bytes, 330e6);
});

test('buildPlan pula o que já existe', () => {
  const plan = buildPlan(
    ['kokoro'],
    { uv: true, venv: true, weights: { kokoro: true } },
    { uv: 20e6, weights: { kokoro: 330e6 } },
  );
  assert.deepStrictEqual(plan.map((i) => i.kind), ['pip']);
  assert.strictEqual(plan[0].bytes, RECIPES.kokoro.approxBytes);
});

test('tamanho desconhecido continua null, nunca 0', () => {
  const plan = buildPlan(['qwen'], nada, { uv: null, weights: {} });
  assert.strictEqual(plan.find((i) => i.kind === 'uv').bytes, null);
  assert.strictEqual(plan.find((i) => i.kind === 'python').bytes, null);
  assert.strictEqual(plan.find((i) => i.kind === 'weights').bytes, null);
  assert.ok(plan.every((i) => i.bytes !== 0));
});

test('dois motores geram um item pip por motor', () => {
  const plan = buildPlan(['chatterbox', 'qwen'], nada, { uv: 1, weights: {} });
  const pips = plan.filter((i) => i.kind === 'pip');
  assert.strictEqual(pips.length, 2);
  assert.strictEqual(plan.filter((i) => i.kind === 'weights').length, 2);
  assert.deepStrictEqual(plan.map((i) => i.kind), ['uv', 'python', 'pip', 'pip', 'weights', 'weights']);
});

test('receitas do catálogo', () => {
  assert.deepStrictEqual(RECIPES.chatterbox.pip, ['chatterbox-tts', 'soundfile']);
  assert.strictEqual(RECIPES.chatterbox.hfRepo, 'ResembleAI/chatterbox');
  assert.deepStrictEqual(RECIPES.qwen.pip, ['qwen-tts', 'soundfile']);
  assert.strictEqual(RECIPES.qwen.hfRepo, 'Qwen/Qwen3-TTS-12Hz-0.6B-Base');
  assert.deepStrictEqual(RECIPES.kokoro.pip, ['kokoro', 'espeakng-loader', 'soundfile']);
  assert.deepStrictEqual(RECIPES.kokoro.pipArgs, ['--only-binary', 'spacy,thinc']);
  assert.strictEqual(RECIPES.kokoro.hfRepo, 'hexgrad/Kokoro-82M');
});
