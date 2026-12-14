'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');

const { SessionLock, Transcriber } = require('../build/transcriber');

const fixture = path.join(__dirname, 'fixtures', 'fake-whisper.cts');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-transcriber-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function touch(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  return file;
}

/**
 * Cria um link sem alvo no caminho indicado. No Windows usa junction, que não
 * exige privilégio; nos demais sistemas, um link simbólico comum.
 */
function danglingLink(linkPath) {
  const target = path.join(path.dirname(linkPath), 'alvo-inexistente');
  if (process.platform === 'win32') fs.symlinkSync(target, linkPath, 'junction');
  else fs.symlinkSync(target, linkPath);
}

/** Spawn que roda a fixture no lugar do `whisper-cli`, com o env indicado. */
function fakeSpawn(env = {}) {
  return (exe, args, options = {}) =>
    spawn(process.execPath, [fixture, ...args], {
      ...options,
      env: { ...process.env, ...env },
    });
}

/** Spawn que troca o env a cada chamada (para dar falha/atraso a um item). */
function fakeSpawnPerCall(envs) {
  let call = 0;
  return (exe, args, options: any = {}) => {
    const env = envs[call++] || {};
    return spawn(process.execPath, [fixture, ...args], {
      ...options,
      env: { ...process.env, ...env, ...(options.env || {}) },
    });
  };
}

/**
 * Spawn falso que emite blocos crus de saída (para reproduzir uma linha do
 * `-pp` dividida entre dois eventos `data`) e grava a saída como a fixture.
 */
function fragmentedSpawn(chunks, options: any = {}) {
  const text = options.text === undefined ? 'Olá mundo.' : options.text;
  const code = options.code === undefined ? 0 : options.code;
  return (exe, args, spawnOptions = {}) => {
    const out = args[args.indexOf('-of') + 1];
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr.setEncoding = () => {};
    child.killed = false;
    child.exitCode = null;
    child.pid = undefined;
    child.kill = () => {
      child.killed = true;
      return true;
    };
    setImmediate(() => {
      for (const chunk of chunks) child.stdout.emit('data', chunk);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out + '.txt', text);
      if (args.includes('-osrt')) fs.writeFileSync(out + '.srt', 'legenda');
      child.exitCode = code;
      child.emit('close', code, null);
    });
    return child;
  };
}

function makeTranscriber(dir, options: any = {}) {
  return new Transcriber({
    exe: 'whisper-cli-falso',
    model: 'modelo.bin',
    lang: options.lang || 'pt',
    srt: options.srt === undefined ? true : options.srt,
    outDir: options.outDir || path.join(dir, 'saida'),
    ffmpeg: options.ffmpeg === undefined ? null : options.ffmpeg,
    spawn: options.spawn || fakeSpawn(options.env),
  });
}

test('transcreve gerando .txt e .srt e reporta o progresso', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'audio.wav'));
  const transcriber = makeTranscriber(dir);
  const progress: any[] = [];

  const results = await transcriber.run([{ file: source }], (p) => progress.push(p));

  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].file, source);
  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.ok(!results[0].error);
  assert.ok(results[0].txt.endsWith('audio.txt'));
  assert.ok(results[0].srt.endsWith('audio.srt'));
  assert.ok(fs.existsSync(results[0].txt));
  assert.ok(fs.existsSync(results[0].srt));

  assert.deepStrictEqual(
    progress.map((p) => p.percent),
    [50, 100],
  );
  assert.strictEqual(progress[0].fileIndex, 1);
  assert.strictEqual(progress[0].files, 1);
  assert.strictEqual(progress[0].name, 'audio.wav');
  assert.ok(progress.every((p) => p.elapsedSec >= 0));
  assert.strictEqual(transcriber.busy, false);
});

test('sem .srt quando a opção está desligada', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'audio.wav'));
  const transcriber = makeTranscriber(dir, { srt: false });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.strictEqual(results[0].srt, undefined);
  assert.strictEqual(fs.existsSync(path.join(dir, 'saida', 'audio.srt')), false);
  assert.ok(fs.existsSync(results[0].txt));
});

test('não sobrescreve: saída existente vira "r (2).txt"', async (t) => {
  const dir = tempDir(t);
  const outDir = path.join(dir, 'saida');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'r.txt'), 'antigo');
  const source = touch(path.join(dir, 'r.wav'));
  const transcriber = makeTranscriber(dir, { outDir });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.ok(results[0].txt.endsWith('r (2).txt'));
  assert.strictEqual(fs.readFileSync(path.join(outDir, 'r.txt'), 'utf8'), 'antigo');
});

test('erro do whisper-cli preenche error e a fila segue para o próximo', async (t) => {
  const dir = tempDir(t);
  const first = touch(path.join(dir, 'a.wav'));
  const second = touch(path.join(dir, 'b.wav'));
  const transcriber = makeTranscriber(dir, {
    spawn: fakeSpawnPerCall([{ FAKE_WHISPER_FAIL: '1' }, {}]),
  });

  const results = await transcriber.run([{ file: first }, { file: second }], () => {});

  assert.strictEqual(results.length, 2);
  assert.ok(results[0].error);
  assert.ok(!results[0].text);
  assert.strictEqual(results[1].text, 'Olá mundo.');
});

test('transcrição vazia marca empty sem error', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'silencio.wav'));
  const transcriber = makeTranscriber(dir, { env: { FAKE_WHISPER_TEXT: '' } });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].empty, true);
  assert.strictEqual(results[0].error, undefined);
  assert.ok(!results[0].text);
  assert.ok(fs.existsSync(results[0].txt));
});

test('.m4a sem ffmpeg devolve o aviso e não chama o whisper-cli', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'gravacao.m4a'));
  const transcriber = makeTranscriber(dir, { ffmpeg: null });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].error, 'Formato não suportado sem o ffmpeg');
  assert.strictEqual(fs.existsSync(path.join(dir, 'saida', 'gravacao.txt')), false);
});

/** Primeira página de um Ogg com o codec indicado ("OpusHead" ou "\x01vorbis"). */
function oggHead(codec) {
  const page = Buffer.alloc(27 + 1 + 19);
  page.write('OggS', 0, 'latin1');
  page[26] = 1; // um segmento
  page[27] = 19; // tamanho do segmento
  page.write(codec, 28, 'latin1');
  return page;
}

test('.ogg com Opus (WhatsApp) sem ffmpeg devolve o aviso e não chama o whisper-cli', async (t) => {
  const dir = tempDir(t);
  const source = path.join(dir, 'WhatsApp Ptt.ogg');
  fs.writeFileSync(source, oggHead('OpusHead'));
  const transcriber = makeTranscriber(dir, { ffmpeg: null });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].error, 'Formato não suportado sem o ffmpeg');
  assert.strictEqual(fs.existsSync(path.join(dir, 'saida', 'WhatsApp Ptt.txt')), false);
});

test('.ogg com Vorbis continua indo direto ao whisper-cli', async (t) => {
  const dir = tempDir(t);
  const source = path.join(dir, 'musica.ogg');
  fs.writeFileSync(source, oggHead('\x01vorbis'));
  const transcriber = makeTranscriber(dir, { ffmpeg: null });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].error, undefined);
  assert.ok(results[0].text);
});

test('áudio já convertido pelo app vai ao whisper-cli como WAV temporário', async (t) => {
  const dir = tempDir(t);
  const source = path.join(dir, 'WhatsApp Ptt.ogg');
  fs.writeFileSync(source, oggHead('OpusHead'));
  const wav = new Uint8Array(Buffer.from('RIFF....WAVEfmt conteudo'));
  let seen: any = null;
  const spy = (exe, args, options) => {
    const input = args[args.indexOf('-f') + 1];
    seen = { input, bytes: fs.readFileSync(input) };
    return fakeSpawn()(exe, args, options);
  };
  const transcriber = makeTranscriber(dir, { ffmpeg: null, spawn: spy });

  const results = await transcriber.run([{ file: source, wav }], () => {});

  assert.strictEqual(results[0].error, undefined);
  assert.notStrictEqual(seen.input, source);
  assert.match(seen.input, /\.wav$/);
  assert.deepStrictEqual(new Uint8Array(seen.bytes), wav);
  // O temporário some e a saída leva o nome do áudio de origem.
  assert.strictEqual(fs.existsSync(seen.input), false);
  assert.strictEqual(results[0].file, source);
  assert.strictEqual(path.basename(results[0].txt), 'WhatsApp Ptt.txt');
});

test('formato não suportado devolve erro', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'notas.txt'));
  const transcriber = makeTranscriber(dir);

  const results = await transcriber.run([{ file: source }], () => {});

  assert.ok(results[0].error);
  assert.ok(!results[0].text);
});

test('cancelar mata o processo em curso e mantém somente os prontos', async (t) => {
  const dir = tempDir(t);
  const first = touch(path.join(dir, 'a.wav'));
  const second = touch(path.join(dir, 'b.wav'));
  const children: any[] = [];
  // O atraso é do helper, no segundo item: assim o primeiro termina e o
  // segundo fica "processando" até o cancelamento encerrá-lo.
  const base = fakeSpawnPerCall([{}, { FAKE_WHISPER_MS: '5000' }]);
  const spawnFn = (exe, args, options: any = {}) => {
    const child = base(exe, args, options);
    children.push(child);
    return child;
  };
  const transcriber = makeTranscriber(dir, { spawn: spawnFn });

  let notifySecond;
  const secondStarted = new Promise((resolve) => {
    notifySecond = resolve;
  });
  const running = transcriber.run([{ file: first }, { file: second }], (p) => {
    if (p.fileIndex === 2 && p.percent === 50) notifySecond();
  });

  await secondStarted;
  assert.strictEqual(children.length, 2, 'o segundo item já deve ter começado');
  const secondChild = children[1];

  const cancelStart = Date.now();
  await transcriber.cancel();
  const results = await running;
  const cancelMs = Date.now() - cancelStart;

  assert.strictEqual(results.length, 1, 'só o primeiro item deve estar pronto');
  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.strictEqual(transcriber.busy, false);
  // O filho foi encerrado antes do atraso de 5 s, e não apenas esperado.
  assert.ok(
    secondChild.exitCode !== null || secondChild.signalCode !== null,
    'o processo em curso deve ter sido encerrado',
  );
  assert.ok(cancelMs < 4000, `o cancelamento deveria encerrar o filho rápido (levou ${cancelMs} ms)`);
});

test('progresso sobrevive a uma linha dividida entre eventos data', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'audio.wav'));
  const transcriber = makeTranscriber(dir, {
    spawn: fragmentedSpawn(['whisper_print_progress_callback: progress = ', '50%\n']),
  });
  const progress: any[] = [];

  const results = await transcriber.run([{ file: source }], (p) => progress.push(p));

  assert.deepStrictEqual(progress.map((p) => p.percent), [50]);
  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.ok(fs.existsSync(results[0].txt));
});

test('cancelar não deixa .txt/.srt parciais na pasta de saída', async (t) => {
  const dir = tempDir(t);
  const outDir = path.join(dir, 'saida');
  const source = touch(path.join(dir, 'audio.wav'));
  let notifySpawn;
  const spawned = new Promise((resolve) => {
    notifySpawn = resolve;
  });
  // Escreve a saída e então fica vivo: simula um parcial deixado no disco.
  const spawnFn = (exe, args, options: any = {}) => {
    const out = args[args.indexOf('-of') + 1];
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out + '.txt', 'parcial');
    if (args.includes('-osrt')) fs.writeFileSync(out + '.srt', 'parcial');
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...options });
    notifySpawn();
    return child;
  };
  const transcriber = makeTranscriber(dir, { outDir, spawn: spawnFn });

  const running = transcriber.run([{ file: source }], () => {});
  await spawned;
  await transcriber.cancel();
  const results = await running;

  assert.strictEqual(results.length, 0, 'nada pronto após cancelar');
  assert.deepStrictEqual(
    fs.readdirSync(outDir).filter((n) => /\.(txt|srt)$/.test(n)),
    [],
    'não pode sobrar .txt/.srt na pasta final',
  );
  assert.deepStrictEqual(
    fs.readdirSync(outDir).filter((n) => n.startsWith('.voz-')),
    [],
    'os temporários devem ser apagados',
  );
});

test('a trava de sessão bloqueia a outra operação durante toda a geração', () => {
  const lock = new SessionLock();
  // A geração segura a trava antes de carregar o motor…
  assert.strictEqual(lock.acquire('gerar'), true);
  assert.strictEqual(lock.busy, true);
  // …e a transcrição é recusada tanto na carga quanto no encerramento…
  assert.strictEqual(lock.acquire('transcrever'), false);
  assert.strictEqual(lock.owner, 'gerar');
  assert.strictEqual(lock.acquire('gerar'), false);
  // …até a geração sair, quando a transcrição pode entrar.
  lock.release('gerar');
  assert.strictEqual(lock.busy, false);
  assert.strictEqual(lock.acquire('transcrever'), true);
  assert.strictEqual(lock.acquire('gerar'), false);
  lock.release('transcrever');
  assert.strictEqual(lock.owner, null);
});

test('caminho com espaço e acento funciona e cria a pasta de saída', async (t) => {
  const dir = tempDir(t);
  const source = touch(path.join(dir, 'Áudios da reunião', 'reunião 1.mp3'));
  const outDir = path.join(dir, 'saida nova');
  const transcriber = makeTranscriber(dir, { outDir });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.ok(fs.existsSync(outDir));
  assert.ok(results[0].txt.startsWith(outDir));
  assert.ok(fs.existsSync(results[0].txt));
});

test('nome-base inseguro é normalizado e não grava fora da pasta de saída', async (t) => {
  const dir = tempDir(t);
  const outDir = path.join(dir, 'saida');
  // "...wav" tem nome-base "..": sem normalizar, a saída escaparia da pasta.
  const source = touch(path.join(dir, '...wav'));
  const transcriber = makeTranscriber(dir, { outDir });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.ok(results[0].txt, 'deve publicar o .txt');
  const resolved = path.resolve(results[0].txt);
  assert.ok(
    resolved.startsWith(path.resolve(outDir) + path.sep),
    `o destino ${resolved} deve ficar dentro de ${outDir}`,
  );
  assert.ok(fs.existsSync(results[0].txt));
  // Nenhum arquivo pode ter sido criado fora da pasta de saída.
  assert.strictEqual(
    fs.readdirSync(dir).filter((n) => /\.(txt|srt)$/.test(n)).length,
    0,
    'nada de .txt/.srt fora da pasta de saída',
  );
});

test('destino que surge durante a transcrição não é sobrescrito', async (t) => {
  const dir = tempDir(t);
  const outDir = path.join(dir, 'saida');
  const source = touch(path.join(dir, 'r.wav'));
  // O whisper-cli falso grava o temporário e então cria o destino final, que
  // aparece depois de o nome ser escolhido e antes de publicar (concorrência).
  const spawnFn = (exe, args, options: any = {}) => {
    const out = args[args.indexOf('-of') + 1];
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out + '.txt', 'novo');
    if (args.includes('-osrt')) fs.writeFileSync(out + '.srt', 'legenda nova');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'r.txt'), 'antigo');
    return spawn(process.execPath, ['-e', 'process.exit(0)'], { ...options });
  };
  const transcriber = makeTranscriber(dir, { outDir, spawn: spawnFn });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.ok(
    results[0].txt.endsWith('r (2).txt'),
    `esperava publicar em "r (2).txt", veio ${results[0].txt}`,
  );
  assert.strictEqual(fs.readFileSync(path.join(outDir, 'r.txt'), 'utf8'), 'antigo');
  assert.strictEqual(fs.readFileSync(results[0].txt, 'utf8'), 'novo');
});

test('cancelar durante a leitura do .txt não publica o item atual', async (t) => {
  const dir = tempDir(t);
  const outDir = path.join(dir, 'saida');
  const source = touch(path.join(dir, 'audio.wav'));

  // Segura a leitura do temporário para cancelar com a leitura pendente.
  const fsPromises = fs.promises;
  const originalReadFile = fsPromises.readFile;
  let releaseRead: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseRead = () => resolve();
  });
  let notifyRead: () => void = () => {};
  const readStarted = new Promise<void>((resolve) => {
    notifyRead = () => resolve();
  });
  fsPromises.readFile = async (target: any, enc?: any) => {
    if (typeof target === 'string' && target.includes('.voz-') && target.endsWith('.txt')) {
      notifyRead();
      await gate;
    }
    return originalReadFile(target, enc);
  };
  t.after(() => {
    fsPromises.readFile = originalReadFile;
  });

  const transcriber = makeTranscriber(dir, { outDir });
  const running = transcriber.run([{ file: source }], () => {});
  await readStarted;
  await transcriber.cancel();
  releaseRead();
  const results = await running;

  assert.strictEqual(results.length, 0, 'o item em leitura não deve ser publicado');
  assert.deepStrictEqual(
    fs.readdirSync(outDir).filter((n) => /\.(txt|srt)$/.test(n)),
    [],
    'nada publicado na pasta final',
  );
  assert.deepStrictEqual(
    fs.readdirSync(outDir).filter((n) => n.startsWith('.voz-')),
    [],
    'os temporários devem ser apagados',
  );
});

test('cancelar durante a publicação desfaz os arquivos do item', { timeout: 10000 }, async (t) => {
  const dir = tempDir(t);
  const outDir = path.join(dir, 'saida');
  const source = touch(path.join(dir, 'audio.wav'));

  // Segura o link do .txt para cancelar com a publicação em curso.
  const fsPromises = fs.promises;
  const originalLink = fsPromises.link;
  let releaseLink = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseLink = () => resolve();
  });
  let notifyLink = () => {};
  const linkStarted = new Promise<void>((resolve) => {
    notifyLink = () => resolve();
  });
  fsPromises.link = async (src, dest) => {
    notifyLink();
    await gate;
    return originalLink(src, dest);
  };
  t.after(() => {
    fsPromises.link = originalLink;
  });

  const transcriber = makeTranscriber(dir, { outDir });
  const running = transcriber.run([{ file: source }], () => {});
  await linkStarted;
  await transcriber.cancel();
  releaseLink();
  const results = await running;

  assert.strictEqual(results.length, 0, 'o item em publicação não deve ser publicado');
  assert.deepStrictEqual(
    fs.readdirSync(outDir).filter((n) => /\.(txt|srt)$/.test(n)),
    [],
    'nada publicado na pasta final',
  );
  assert.deepStrictEqual(
    fs.readdirSync(outDir).filter((n) => n.startsWith('.voz-')),
    [],
    'os temporários devem ser apagados',
  );
});

test('destino que é link sem alvo avança o sufixo em vez de travar', { timeout: 10000 }, async (t) => {
  const dir = tempDir(t);
  const outDir = path.join(dir, 'saida');
  fs.mkdirSync(outDir, { recursive: true });
  const linkPath = path.join(outDir, 'audio.txt');
  // `existsSync` segue o link e não o vê, mas o destino continua ocupado.
  danglingLink(linkPath);
  assert.strictEqual(fs.existsSync(linkPath), false, 'o link sem alvo não aparece em existsSync');
  const source = touch(path.join(dir, 'audio.wav'));
  const transcriber = makeTranscriber(dir, { outDir });

  const results = await transcriber.run([{ file: source }], () => {});

  assert.ok(
    results[0].txt.endsWith('audio (2).txt'),
    `esperava publicar em "audio (2).txt", veio ${results[0].txt}`,
  );
  assert.strictEqual(results[0].text, 'Olá mundo.');
  assert.strictEqual(fs.readFileSync(results[0].txt, 'utf8'), 'Olá mundo.');
  // O link original deve continuar onde estava, intacto.
  assert.ok(fs.lstatSync(linkPath).isSymbolicLink());
});
