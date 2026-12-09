'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const {
  GIB,
  ENGINE_NEEDS,
  WHISPER_NEED,
  RAM_RESERVE,
  VRAM_RESERVE,
  gb,
  readRam,
  parseWindowsVram,
  parseLinuxVram,
  readVram,
  neededFor,
  checkResources,
  checkWhisper,
} = require('../build/resources');

test('ENGINE_NEEDS cobre todos os motores com valores aproximados', () => {
  assert.deepStrictEqual(Object.keys(ENGINE_NEEDS).sort(), ['chatterbox', 'higgs', 'kokoro', 'qwen']);
  assert.strictEqual(ENGINE_NEEDS.chatterbox.ram, 4 * GIB);
  assert.strictEqual(ENGINE_NEEDS.qwen.ram, 4 * GIB);
  assert.strictEqual(ENGINE_NEEDS.kokoro.ram, 1 * GIB);
  assert.strictEqual(ENGINE_NEEDS.higgs.vram, 3.5 * GIB);
  assert.strictEqual(ENGINE_NEEDS.higgs.ram, 1 * GIB);
  for (const id of ['chatterbox', 'qwen', 'kokoro']) {
    assert.strictEqual(ENGINE_NEEDS[id].vram, 0, `${id} não usa VRAM`);
  }
});

test('gb formata em pt-BR com uma casa decimal', () => {
  assert.strictEqual(gb(0), '0,0 GB');
  assert.strictEqual(gb(0.6 * GIB), '0,6 GB');
  assert.strictEqual(gb(3.5 * GIB), '3,5 GB');
  assert.strictEqual(gb(32 * GIB), '32,0 GB');
});

test('readRam devolve total/free e limita free ao total', () => {
  const osApi = { totalmem: () => 32 * GIB, freemem: () => 12 * GIB };
  assert.deepStrictEqual(readRam(osApi), { total: 32 * GIB, free: 12 * GIB });

  const absurd = { totalmem: () => 16 * GIB, freemem: () => 99 * GIB };
  assert.deepStrictEqual(readRam(absurd), { total: 16 * GIB, free: 16 * GIB });
});

test('readRam devolve null quando o sistema não informa', () => {
  assert.strictEqual(readRam({ totalmem: () => 0, freemem: () => 0 }), null);
  assert.strictEqual(readRam({ totalmem: () => NaN, freemem: () => 1 }), null);
  assert.strictEqual(readRam({ totalmem: () => 100, freemem: () => -1 }), null);
});

test('parseWindowsVram calcula o livre e trata uso zero', () => {
  assert.deepStrictEqual(parseWindowsVram('{"total":8589934592,"used":1073741824}'), {
    total: 8 * GIB,
    free: 7 * GIB,
  });
  assert.deepStrictEqual(parseWindowsVram('{"total":8589934592,"used":0}'), {
    total: 8 * GIB,
    free: 8 * GIB,
  });
});

test('parseWindowsVram devolve null sem dado ou com texto inválido', () => {
  assert.strictEqual(parseWindowsVram(''), null);
  assert.strictEqual(parseWindowsVram('não é json'), null);
  assert.strictEqual(parseWindowsVram('{"total":null,"used":null}'), null);
});

test('parseWindowsVram com total conhecido e uso ausente deixa free null', () => {
  assert.deepStrictEqual(parseWindowsVram('{"total":8589934592,"used":null}'), {
    total: 8 * GIB,
    free: null,
  });
});

test('readVram no Windows usa o executor injetado', async () => {
  const calls: any[] = [];
  const run = async (script) => {
    calls.push(script);
    return '{"total":8589934592,"used":4294967296}';
  };
  const got = await readVram({ platform: 'win32', run });
  assert.deepStrictEqual(got, { total: 8 * GIB, free: 4 * GIB });
  assert.strictEqual(calls.length, 1);
  assert.ok(calls[0].includes('HardwareInformation.qwMemorySize'));
  assert.ok(calls[0].includes('GPUAdapterMemory'));
});

test('readVram no Windows com falha do PowerShell devolve null', async () => {
  const got = await readVram({ platform: 'win32', run: async () => { throw new Error('sem powershell'); } });
  assert.strictEqual(got, null);
});

test('parseLinuxVram escolhe a placa com maior total (dedicada)', () => {
  const values = {
    '/sys/class/drm/card0/device/mem_info_vram_total': '4294967296',
    '/sys/class/drm/card0/device/mem_info_vram_used': '2147483648',
    '/sys/class/drm/card1/device/mem_info_vram_total': '17179869184',
    '/sys/class/drm/card1/device/mem_info_vram_used': '1073741824',
  };
  const readFileText = (file) => {
    if (file in values) return values[file];
    throw new Error('ENOENT');
  };
  const readdirNames = () => ['card0', 'card1', 'card0-DP-1', 'renderD128', 'version'];
  const got = parseLinuxVram(readFileText, readdirNames);
  assert.deepStrictEqual(got, { total: 16 * GIB, free: 15 * GIB });
});

test('parseLinuxVram devolve null sem placas ou sem leitura', () => {
  assert.strictEqual(parseLinuxVram(() => { throw new Error('x'); }, () => ['card0']), null);
  assert.strictEqual(parseLinuxVram(() => '0', () => ['card0']), null);
  assert.strictEqual(parseLinuxVram(() => '1', () => { throw new Error('sem dir'); }), null);
});

test('readVram no Linux usa readFile/readdir injetados', async () => {
  const got = await readVram({
    platform: 'linux',
    readdirNames: () => ['card0'],
    readFileText: (file) => (file.endsWith('mem_info_vram_total') ? '8589934592' : '8589934592'),
    linuxRoot: '/sys/class/drm',
  });
  assert.deepStrictEqual(got, { total: 8 * GIB, free: 0 });
});

test('readVram em outra plataforma devolve null (desconhecido)', async () => {
  assert.strictEqual(await readVram({ platform: 'darwin' }), null);
});

test('neededFor soma só os motores marcados', () => {
  assert.deepStrictEqual(neededFor([]), { ram: 0, vram: 0 });
  assert.deepStrictEqual(neededFor(['kokoro']), { ram: 1 * GIB, vram: 0 });
  assert.deepStrictEqual(neededFor(['higgs']), { ram: 1 * GIB, vram: 3.5 * GIB });
  assert.deepStrictEqual(neededFor(['chatterbox', 'kokoro', 'higgs']), {
    ram: 6 * GIB,
    vram: 3.5 * GIB,
  });
});

test('checkResources: ok quando sobra memória', () => {
  const got = checkResources(['higgs'], { free: 8 * GIB, total: 32 * GIB }, { free: 8 * GIB, total: 8 * GIB });
  assert.strictEqual(got.level, 'ok');
  assert.deepStrictEqual(got.mensagens, []);
});

test('checkResources: VRAM insuficiente avisa e cita o Higgs', () => {
  const ram = { free: 16 * GIB, total: 32 * GIB };
  const vram = { free: 0.6 * GIB, total: 8 * GIB };
  const got = checkResources(['higgs'], ram, vram);
  assert.strictEqual(got.level, 'insuficiente');
  assert.strictEqual(got.mensagens.length, 1);
  const text = got.mensagens[0];
  assert.ok(text.includes('GPU'), text);
  assert.ok(text.includes('0,6 GB'), text);
  assert.ok(text.includes('Higgs'), text);
  assert.ok(text.includes('3,5 GB'), text);
  assert.ok(/Feche o que usa a GPU/.test(text), text);
});

test('checkResources: RAM insuficiente avisa', () => {
  const got = checkResources(['chatterbox'], { free: 1 * GIB, total: 16 * GIB }, null);
  assert.strictEqual(got.level, 'insuficiente');
  assert.strictEqual(got.mensagens.length, 1);
  assert.ok(got.mensagens[0].includes('RAM'));
  assert.ok(got.mensagens[0].includes('4,0 GB'));
});

test('checkResources: atencao quando cabe no limite', () => {
  const tight = checkResources(['kokoro'], { free: (1 * GIB) + (RAM_RESERVE / 2), total: 16 * GIB }, null);
  assert.strictEqual(tight.level, 'atencao');

  const tightVram = checkResources(
    ['higgs'],
    { free: 16 * GIB, total: 32 * GIB },
    { free: (3.5 * GIB) + (VRAM_RESERVE / 2), total: 8 * GIB },
  );
  assert.strictEqual(tightVram.level, 'atencao');
});

test('checkResources: sem medição ou sem motores nunca avisa', () => {
  assert.deepStrictEqual(checkResources([], null, null), { level: 'ok', mensagens: [] });
  assert.deepStrictEqual(checkResources(['chatterbox', 'higgs'], null, null), { level: 'ok', mensagens: [] });
  // VRAM medida apenas no total (free null): sem uso, não avisa.
  assert.strictEqual(
    checkResources(['higgs'], { free: 8 * GIB, total: 32 * GIB }, { free: null, total: 8 * GIB }).level,
    'ok',
  );
});

test('WHISPER_NEED estima 2 GB de VRAM e 1 GB de RAM', () => {
  assert.deepStrictEqual(WHISPER_NEED, { ram: 1 * GIB, vram: 2 * GIB });
});

test('checkWhisper: VRAM insuficiente avisa citando o Whisper', () => {
  const got = checkWhisper({ free: 8 * GIB, total: 32 * GIB }, { free: 1 * GIB, total: 8 * GIB });
  assert.strictEqual(got.level, 'insuficiente');
  assert.strictEqual(got.mensagens.length, 1);
  const text = got.mensagens[0];
  assert.ok(text.includes('GPU'), text);
  assert.ok(text.includes('Whisper precisa de cerca de 2 GB'), text);
  assert.ok(text.includes('1 GB'), text);
});

test('checkWhisper: RAM insuficiente avisa citando o Whisper', () => {
  const got = checkWhisper({ free: 0.5 * GIB, total: 16 * GIB }, null);
  assert.strictEqual(got.level, 'insuficiente');
  assert.strictEqual(got.mensagens.length, 1);
  const text = got.mensagens[0];
  assert.ok(text.includes('RAM'), text);
  assert.ok(text.includes('Whisper precisa de cerca de 1 GB'), text);
});

test('checkWhisper: atencao quando cabe no limite', () => {
  const got = checkWhisper(
    { free: 16 * GIB, total: 32 * GIB },
    { free: (2 * GIB) + (VRAM_RESERVE / 2), total: 8 * GIB },
  );
  assert.strictEqual(got.level, 'atencao');
});

test('checkWhisper: ok quando sobra memória e nunca avisa sem medição', () => {
  assert.deepStrictEqual(
    checkWhisper({ free: 16 * GIB, total: 32 * GIB }, { free: 8 * GIB, total: 8 * GIB }),
    { level: 'ok', mensagens: [] },
  );
  assert.deepStrictEqual(checkWhisper(null, null), { level: 'ok', mensagens: [] });
  // VRAM medida apenas no total (free null): sem uso, não avisa.
  assert.strictEqual(checkWhisper(null, { free: null, total: 8 * GIB }).level, 'ok');
});
