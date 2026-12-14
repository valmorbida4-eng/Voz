'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const zlib = require('node:zlib');

const { parseTrainTsv, ensureExtracted, extractSelected } = require('../build/commonvoice');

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

// --- corpus completo (pasta mais funda e extração seletiva) ----------------

/** Monta um membro de arquivo tar (cabeçalho ustar de 512 bytes + dados). */
function tarEntry(name, data) {
  const body = Buffer.from(data);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write(body.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([header, body, pad]);
}

function tarGz(entries) {
  const parts = Object.entries(entries).map(([name, data]) => tarEntry(name, data));
  return zlib.gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}

const TAB = String.fromCharCode(9);
const NL = String.fromCharCode(10);
const TRAIN = [
  ['client_id', 'path', 'sentence'].join(TAB),
  ['a'.repeat(128), 'a.mp3', 'frase a'].join(TAB),
  ['b'.repeat(128), 'b.mp3', 'frase b'].join(TAB),
].join(NL) + NL;

function corpusCompleto() {
  return tarGz({
    'corpus-1.0/pt/validated.tsv': 'muito maior que o train',
    'corpus-1.0/pt/clips/a.mp3': 'AAA',
    'corpus-1.0/pt/clips/fora-do-train.mp3': 'XXXX',
    'corpus-1.0/pt/train.tsv': TRAIN,
    'corpus-1.0/pt/clips/b.mp3': 'BB',
  });
}

const tarProibido = async () => {
  throw new Error('o tar não deveria ser chamado');
};

test('ensureExtracted acha o train.tsv dois níveis abaixo (corpus completo)', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, 'dados');
    const cache = path.join(dir, 'cache');
    const r = await ensureExtracted(archive, cache, fakeRun([], path.join('cv-corpus-27.0', 'pt')));
    assert.strictEqual(r, path.join(cache, 'cv-corpus-27.0', 'pt'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('extractSelected grava só os membros pedidos e recusa caminho fora do destino', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, tarGz({
      'x/um.txt': 'um',
      '../fora.txt': 'fora',
      './x/dois.txt': 'dois',
      'x/tres.txt': 'tres',
    }));
    const dest = path.join(dir, 'dest');
    fs.mkdirSync(dest);
    const count = await extractSelected(archive, dest, (name) => !name.endsWith('tres.txt'));
    assert.strictEqual(count, 2);
    assert.strictEqual(fs.readFileSync(path.join(dest, 'x', 'um.txt'), 'utf8'), 'um');
    assert.strictEqual(fs.readFileSync(path.join(dest, 'x', 'dois.txt'), 'utf8'), 'dois');
    assert.ok(!fs.existsSync(path.join(dest, 'x', 'tres.txt')));
    assert.ok(!fs.existsSync(path.join(dir, 'fora.txt')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureExtracted em arquivo grande extrai só o train.tsv e os trechos dele', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, corpusCompleto());
    const cache = path.join(dir, 'cache');
    // Limite 0: trata o arquivo de teste como "grande" (extração seletiva).
    const r = await ensureExtracted(archive, cache, tarProibido, 0);
    assert.strictEqual(r, path.join(cache, 'corpus-1.0', 'pt'));
    assert.strictEqual(fs.readFileSync(path.join(r, 'train.tsv'), 'utf8'), TRAIN);
    assert.deepStrictEqual(fs.readdirSync(path.join(r, 'clips')).sort(), ['a.mp3', 'b.mp3']);
    assert.ok(!fs.existsSync(path.join(r, 'validated.tsv')));
    // Segunda chamada reaproveita o que já foi extraído.
    assert.strictEqual(await ensureExtracted(archive, cache, tarProibido, 0), r);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureExtracted cai na extração completa se a seletiva não conseguir ler o arquivo', async () => {
  const dir = tmp();
  try {
    const archive = path.join(dir, 'a.tar.gz');
    fs.writeFileSync(archive, 'isto não é gzip');
    const cache = path.join(dir, 'cache');
    const calls: { cmd: string; args: string[] }[] = [];
    const r = await ensureExtracted(archive, cache, fakeRun(calls), 0);
    assert.strictEqual(r, path.join(cache, 'pt-BR'));
    assert.strictEqual(calls.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- onde baixar -----------------------------------------------------------

test('os links de download do Common Voice são páginas oficiais da Mozilla (https)', () => {
  const { COMMON_VOICE_DOWNLOADS } = require('../build/commonvoice');
  assert.match(COMMON_VOICE_DOWNLOADS.ptBR, /^https:\/\/mozilladatacollective\.com\/datasets\/[a-z0-9]+$/);
  assert.match(COMMON_VOICE_DOWNLOADS.all, /^https:\/\/commonvoice\.mozilla\.org\/pt\/datasets$/);
  const { CHANNELS, DESKTOP_ONLY_CHANNELS } = require('../build/channels');
  assert.ok(CHANNELS.includes('open-cv-download'));
  assert.ok(DESKTOP_ONLY_CHANNELS.includes('open-cv-download'));
});
