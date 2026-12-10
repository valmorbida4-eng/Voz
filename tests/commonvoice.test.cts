'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseTrainTsv, ensureExtracted } = require('../build/commonvoice');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'cv-train.tsv'), 'utf8');

// --- parseTrainTsv ---------------------------------------------------------

test('parseTrainTsv agrupa por locutor e ordena por nº de trechos', () => {
  const out = parseTrainTsv(fixture);
  assert.deepStrictEqual(
    out.map((s) => [s.id, s.clips.length]),
    [
      ['a1b2c3d4e5f6', 3],
      ['bbbbbbbbbbbb', 2],
      ['cc0011ccdd22', 1],
    ],
  );
  assert.deepStrictEqual(out[0].clips[0], { path: 'common_voice_pt_1.mp3', sentence: 'Olá mundo' });
});

test('parseTrainTsv lê gênero, idade e sotaque (ignora termos genéricos)', () => {
  const [a, b, c] = parseTrainTsv(fixture);
  assert.strictEqual(a.gender, 'male_masculine');
  assert.strictEqual(a.age, 'twenties');
  assert.strictEqual(a.accent, 'sulista');
  assert.strictEqual(c.accent, 'paulista');
  assert.strictEqual(c.gender, 'female_feminine');
  assert.strictEqual(b.gender, '');
  assert.strictEqual(b.age, '');
  assert.strictEqual(b.accent, '');
});

test('parseTrainTsv trata aspas como texto; linhas curtas valem, sem client_id não', () => {
  const out = parseTrainTsv(fixture);
  const b = out.find((s) => s.id === 'bbbbbbbbbbbb');
  assert.deepStrictEqual(b.clips, [
    { path: 'common_voice_pt_2.mp3', sentence: 'Ele disse "oi' },
    { path: 'common_voice_pt_4.mp3', sentence: 'Boa noite' },
  ]);
  const paths = out.flatMap((s) => s.clips.map((c) => c.path));
  assert.ok(!paths.includes('common_voice_pt_5.mp3'));
});

test('parseTrainTsv acha colunas pelo nome, em qualquer ordem, aceitando LF', () => {
  const text = 'sentence\tpath\tgender\tclient_id\naa\tx.mp3\tfemale_feminine\t' + 'f'.repeat(128) + '\n';
  const out = parseTrainTsv(text);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].id, 'ffffffffffff');
  assert.strictEqual(out[0].gender, 'female_feminine');
  assert.strictEqual(out[0].accent, '');
  assert.deepStrictEqual(out[0].clips, [{ path: 'x.mp3', sentence: 'aa' }]);
});

test('parseTrainTsv: vazio ou sem cabeçalho esperado devolve lista vazia', () => {
  assert.deepStrictEqual(parseTrainTsv(''), []);
  assert.deepStrictEqual(parseTrainTsv('foo\tbar\n1\t2\n'), []);
});

// --- ensureExtracted -------------------------------------------------------

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voz-cv-'));
}

function fakeRun(calls, sub = 'pt-BR') {
  return async (cmd, args) => {
    calls.push({ cmd, args });
    const dest = args[args.indexOf('-C') + 1];
    fs.mkdirSync(path.join(dest, sub, 'clips'), { recursive: true });
    fs.writeFileSync(path.join(dest, sub, 'train.tsv'), 'x');
  };
}

test('ensureExtracted extrai uma vez e reaproveita quando a marca bate', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, 'dados');
    const cache = path.join(dir, 'cache');
    const calls: { cmd: string; args: string[] }[] = [];
    const r1 = await ensureExtracted(archive, cache, fakeRun(calls));
    assert.strictEqual(r1, path.join(cache, 'pt-BR'));
    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0].args.includes(archive));
    const mark = JSON.parse(fs.readFileSync(path.join(cache, '.origem.json'), 'utf8'));
    assert.strictEqual(mark.archive, archive);
    assert.strictEqual(mark.size, 5);

    const r2 = await ensureExtracted(archive, cache, fakeRun(calls));
    assert.strictEqual(r2, r1);
    assert.strictEqual(calls.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureExtracted reextrai quando o arquivo mudou', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, 'dados');
    const cache = path.join(dir, 'cache');
    const calls: { cmd: string; args: string[] }[] = [];
    await ensureExtracted(archive, cache, fakeRun(calls));
    fs.writeFileSync(archive, 'dados maiores');
    await ensureExtracted(archive, cache, fakeRun(calls));
    assert.strictEqual(calls.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureExtracted usa o primeiro subdiretório com train.tsv', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, 'dados');
    const cache = path.join(dir, 'cache');
    const r = await ensureExtracted(archive, cache, fakeRun([], 'outro'));
    assert.strictEqual(r, path.join(cache, 'outro'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseTrainTsv usa o primeiro valor não vazio de gênero/idade/sotaque do locutor', () => {
  const T = String.fromCharCode(9);
  const id = 'd'.repeat(128);
  const rows = [
    ['client_id', 'path', 'sentence', 'age', 'gender', 'accents'].join(T),
    [id, 'a.mp3', 'x', '', '', ''].join(T),
    [id, 'b.mp3', 'y', 'fifties', 'male_masculine', 'Brasileiro|Mineiro'].join(T),
    [id, 'c.mp3', 'z', 'teens', 'female_feminine', 'Gaucho'].join(T),
  ];
  const [s] = parseTrainTsv(rows.join(String.fromCharCode(10)));
  assert.strictEqual(s.age, 'fifties');
  assert.strictEqual(s.gender, 'male_masculine');
  assert.strictEqual(s.accent, 'mineiro');
  assert.strictEqual(s.clips.length, 3);
});

test('ensureExtracted recusa cacheDir inseguro sem apagar nada', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, 'dados');
    const calls: { cmd: string; args: string[] }[] = [];
    const run = fakeRun(calls);
    const root = path.parse(dir).root;
    const cheia = path.join(dir, 'cheia');
    fs.mkdirSync(cheia);
    fs.writeFileSync(path.join(cheia, 'importante.txt'), 'não apague');
    for (const bad of ['', '.', 'relativo', root, dir, path.dirname(dir), cheia]) {
      await assert.rejects(ensureExtracted(archive, bad, run), /insegura/, JSON.stringify(bad));
    }
    assert.strictEqual(calls.length, 0);
    assert.ok(fs.existsSync(archive));
    assert.ok(fs.existsSync(path.join(cheia, 'importante.txt')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureExtracted aceita pasta vazia e reextrai pasta com marca (extração interrompida)', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, 'dados');
    const vazia = path.join(dir, 'vazia');
    fs.mkdirSync(vazia);
    const calls: { cmd: string; args: string[] }[] = [];
    await ensureExtracted(archive, vazia, fakeRun(calls));
    assert.strictEqual(calls.length, 1);

    const quebrada = path.join(dir, 'quebrada');
    await assert.rejects(
      ensureExtracted(archive, quebrada, async () => {
        throw new Error('interrompido');
      }),
      /interrompido/,
    );
    await ensureExtracted(archive, quebrada, fakeRun(calls));
    assert.strictEqual(calls.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureExtracted reextrai quando a marca bate mas clips/ sumiu', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, 'dados');
    const cache = path.join(dir, 'cache');
    const calls: { cmd: string; args: string[] }[] = [];
    await ensureExtracted(archive, cache, fakeRun(calls));
    fs.rmSync(path.join(cache, 'pt-BR', 'clips'), { recursive: true });
    await ensureExtracted(archive, cache, fakeRun(calls));
    assert.strictEqual(calls.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureExtracted: chamadas simultâneas compartilham a mesma extração', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, 'dados');
    const cache = path.join(dir, 'cache');
    const calls: { cmd: string; args: string[] }[] = [];
    const inner = fakeRun(calls);
    const slow = async (cmd, args) => {
      await new Promise((r) => setTimeout(r, 30));
      await inner(cmd, args);
    };
    const [a, b] = await Promise.all([
      ensureExtracted(archive, cache, slow),
      ensureExtracted(archive, cache, slow),
    ]);
    assert.strictEqual(a, b);
    assert.strictEqual(calls.length, 1);
    await ensureExtracted(archive, cache, slow);
    assert.strictEqual(calls.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureExtracted falha em pt-BR sem train.tsv, sem arquivo ou com erro do tar', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, 'dados');
    await assert.rejects(
      ensureExtracted(archive, path.join(dir, 'c1'), async () => {}),
      /train\.tsv/,
    );
    await assert.rejects(
      ensureExtracted(path.join(dir, 'nao-existe.tar.gz'), path.join(dir, 'c2'), async () => {}),
      /não encontrado|nao-existe/,
    );
    await assert.rejects(
      ensureExtracted(archive, path.join(dir, 'c3'), async () => {
        throw new Error('tar falhou');
      }),
      /tar falhou/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
