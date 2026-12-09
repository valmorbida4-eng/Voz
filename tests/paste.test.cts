'use strict';

// Testa a colagem do texto ditado no app em uso (src/paste.ts) sem Electron e
// sem disparar nada de verdade: a área de transferência, o `execFile` e o
// localizador de ferramentas (`which`) são dublês observáveis.

const { test } = require('node:test');
const assert = require('node:assert');

const {
  PASTE_RESTORE_MS,
  WINDOWS_PASTE_SCRIPT,
  pasteText,
} = require('../build/paste');

/**
 * Marca os itens que vieram de `clipboard.read()`. No Electron 45 `write()`
 * recusa esses itens ("construct a new ClipboardItem to write"); o dublê
 * reproduz essa regra para o teste provar que a restauração monta itens novos.
 */
const READ_SIDE = Symbol('readSide');

/** Item do lado leitura: só serve como fonte de `getType()`. */
function readItem(values: Record<string, unknown>) {
  const types = Object.keys(values);
  const item = {
    types,
    getType: async (type: string) => {
      if (!(type in values)) throw new Error(`o tipo '${type}' não existe`);
      return values[type];
    },
  };
  Object.defineProperty(item, READ_SIDE, { value: true });
  return item;
}

/** `ClipboardItem` dublê (lado escrita): guarda o mapa formato → conteúdo. */
class FakeClipboardItem {
  contents: Record<string, unknown>;
  constructor(items: Record<string, unknown>) {
    this.contents = { ...items };
    Object.defineProperty(this, READ_SIDE, { value: false });
  }
  get types(): string[] {
    return Object.keys(this.contents);
  }
  async getType(type: string): Promise<unknown> {
    if (!(type in this.contents)) throw new Error(`o tipo '${type}' não existe`);
    return this.contents[type];
  }
}

/**
 * Área de transferência falsa (API assíncrona do Electron 45): `read()` devolve
 * os itens (texto/HTML/imagem) e cada escrita é registrada com o instante, para
 * provar o que foi colado e o que foi restaurado. `write()` recusa itens de
 * leitura, como o Electron.
 */
function fakeClipboard(initial: any = {}) {
  const state = {
    text: initial.text ?? '',
    items: initial.items ?? [],
  };
  const writes: any[] = [];
  return {
    state,
    writes,
    read: async () => state.items,
    writeText: async (text: string) => {
      writes.push({ kind: 'text', text, at: Date.now() });
      state.text = text;
    },
    write: async (items: any[]) => {
      if (items.some((item: any) => item[READ_SIDE])) {
        throw new TypeError(
          'clipboard.write cannot accept a ClipboardItem returned from clipboard.read() — construct a new ClipboardItem to write.',
        );
      }
      writes.push({ kind: 'write', items, at: Date.now() });
      state.items = items;
    },
  };
}

/** Itens que representam a área de transferência antes do ditado. */
function savedItems() {
  return [
    readItem({ 'text/plain': 'antes' }),
    readItem({ 'text/html': '<b>antes</b>' }),
    readItem({ 'image/png': 'blob-da-imagem' }),
  ];
}

/** `execFile` dublê: registra cada chamada (arquivo, argumentos e opções). */
function fakeExecFile(calls: any[], impl?: (file: string, args: string[], options?: any) => any) {
  return (file: string, args: string[], options?: any) => {
    calls.push({ file, args, options, at: Date.now() });
    if (impl) return impl(file, args, options);
    return Promise.resolve();
  };
}

/** Dependências mínimas de `pasteText` com os dublês deste arquivo. */
function deps(overrides: any = {}) {
  return {
    clipboard: fakeClipboard({ text: 'antes', items: savedItems() }),
    ClipboardItem: FakeClipboardItem,
    execFile: fakeExecFile([]),
    which: () => null,
    delayMs: 5,
    ...overrides,
  };
}

test('Windows cola por powershell -NoProfile e o texto nunca vai na linha de comando', async () => {
  const items = savedItems();
  const clipboard = fakeClipboard({ text: 'antes', items });
  const calls: any[] = [];
  // No instante do Ctrl+V o texto ditado precisa estar na área de transferência.
  const clipboardAtExec: any[] = [];
  const execFile = fakeExecFile(calls, () => {
    clipboardAtExec.push(clipboard.state.text);
    return Promise.resolve();
  });

  const status = await pasteText(
    'texto ditado',
    deps({ platform: 'win32', clipboard, execFile, delayMs: 30 }),
  );

  assert.strictEqual(status, 'pasted');
  assert.strictEqual(calls.length, 1, 'Windows precisa chamar o powershell uma vez');
  const call = calls[0];
  assert.strictEqual(call.file, 'powershell');
  assert.ok(call.args.includes('-NoProfile'), 'precisa passar -NoProfile');
  assert.ok(call.args.includes('-Command'), 'precisa passar -Command');
  assert.strictEqual(
    call.args.some((arg: string) => arg.includes('texto ditado')),
    false,
    'o texto não pode aparecer nos argumentos (só pela área de transferência)',
  );
  assert.strictEqual(call.options.windowsHide, true);
  assert.ok(WINDOWS_PASTE_SCRIPT.includes('SendInput'), 'o script precisa enviar Ctrl+V via SendInput');
  assert.deepStrictEqual(clipboardAtExec, ['texto ditado'], 'o texto precisa estar na área de transferência ao enviar o Ctrl+V');

  // A área de transferência original (texto, HTML e imagem) volta depois da espera.
  const restored: any = clipboard.writes.find((item: any) => item.kind === 'write');
  assert.ok(restored, 'precisa restaurar a área de transferência depois de colar');
  // O Electron recusa itens de leitura em `write()`: a restauração precisa ser
  // de itens novos (lado escrita), com o mesmo conteúdo.
  assert.ok(
    restored.items.every((item: any) => item[READ_SIDE] === false),
    'a restauração precisa montar ClipboardItems novos, não reusar os itens lidos',
  );
  assert.deepStrictEqual(
    restored.items.map((item: any) => item.types),
    [['text/plain'], ['text/html'], ['image/png']],
  );
  assert.strictEqual(await restored.items[0].getType('text/plain'), 'antes');
  assert.strictEqual(await restored.items[1].getType('text/html'), '<b>antes</b>');
  assert.strictEqual(await restored.items[2].getType('image/png'), 'blob-da-imagem');

  // A restauração só acontece depois da espera de `delayMs` (não antes do Ctrl+V).
  assert.ok(
    restored.at - call.at >= 20,
    'a restauração precisa respeitar a espera antes de reescrever a área de transferência',
  );
});

test('o script do Windows exige que os quatro eventos de SendInput sejam enviados', () => {
  // O Electron não devolve o retorno do SendInput: o script precisa conferir e
  // falhar quando o Windows bloqueia a injeção (app elevado). A falha vira
  // 'copied', sem restaurar a área de transferência.
  assert.match(
    WINDOWS_PASTE_SCRIPT,
    /uint\s+sent\s*=\s*SendInput\(\s*4\s*,/,
    'precisa guardar o retorno de SendInput',
  );
  assert.match(
    WINDOWS_PASTE_SCRIPT,
    /if\s*\(\s*sent\s*!=\s*4\s*\)/,
    'precisa exigir os quatro eventos enviados',
  );
});

test('Windows devolve "copied" quando o powershell falha e mantém o texto copiado', async () => {
  const clipboard = fakeClipboard({ text: 'antes', items: savedItems() });
  const calls: any[] = [];
  const execFile = fakeExecFile(calls, () => Promise.reject(new Error('sem powershell')));

  const status = await pasteText(
    'texto ditado',
    deps({ platform: 'win32', clipboard, execFile, delayMs: 5 }),
  );

  assert.strictEqual(status, 'copied');
  // O texto ditado fica na área de transferência para o usuário colar à mão.
  assert.strictEqual(clipboard.state.text, 'texto ditado');
  assert.strictEqual(
    clipboard.writes.some((item: any) => item.kind === 'write'),
    false,
    'sem colar, não há o que restaurar',
  );
});

test('Linux usa wtype quando ele existe', async () => {
  const items = savedItems();
  const clipboard = fakeClipboard({ text: 'antes', items });
  const calls: any[] = [];
  const execFile = fakeExecFile(calls);
  const which = (command: string) => (command === 'wtype' ? '/usr/bin/wtype' : null);

  const status = await pasteText(
    'texto ditado',
    deps({ platform: 'linux', clipboard, execFile, which }),
  );

  assert.strictEqual(status, 'pasted');
  assert.deepStrictEqual(calls.map((call: any) => call.file), ['wtype']);
  assert.deepStrictEqual(calls[0].args, ['-M', 'ctrl', 'v', '-m', 'ctrl']);
  const restored: any = clipboard.writes.find((item: any) => item.kind === 'write');
  assert.ok(restored, 'restaura depois de colar');
  assert.strictEqual(await restored.items[0].getType('text/plain'), 'antes');
});

test('Linux cai no xdotool quando não há wtype', async () => {
  const clipboard = fakeClipboard({ text: 'antes', items: savedItems() });
  const calls: any[] = [];
  const execFile = fakeExecFile(calls);
  const which = (command: string) => (command === 'xdotool' ? '/usr/bin/xdotool' : null);

  const status = await pasteText(
    'texto ditado',
    deps({ platform: 'linux', clipboard, execFile, which }),
  );

  assert.strictEqual(status, 'pasted');
  assert.deepStrictEqual(calls.map((call: any) => call.file), ['xdotool']);
  assert.deepStrictEqual(calls[0].args, ['key', 'ctrl+v']);
});

test('Linux sem wtype nem xdotool devolve "copied" sem chamar nada e mantém o texto', async () => {
  const clipboard = fakeClipboard({ text: 'antes', items: savedItems() });
  const calls: any[] = [];
  const execFile = fakeExecFile(calls);

  const status = await pasteText(
    'texto ditado',
    deps({ platform: 'linux', clipboard, execFile, which: () => null }),
  );

  assert.strictEqual(status, 'copied');
  assert.deepStrictEqual(calls, [], 'sem ferramenta, nenhum processo é chamado');
  assert.strictEqual(clipboard.state.text, 'texto ditado', 'o texto fica copiado para colar à mão');
  assert.strictEqual(
    clipboard.writes.some((item: any) => item.kind === 'write'),
    false,
  );
});

test('a espera padrão antes de restaurar é de 500 ms', () => {
  assert.strictEqual(PASTE_RESTORE_MS, 500);
});

test('Linux prefere wtype ao xdotool quando os dois existem', async () => {
  const clipboard = fakeClipboard({ text: 'antes', items: savedItems() });
  const calls: any[] = [];
  const execFile = fakeExecFile(calls);
  const which = (command: string) => (command === 'wtype' ? '/usr/bin/wtype' : '/usr/bin/xdotool');

  const status = await pasteText(
    'texto ditado',
    deps({ platform: 'linux', clipboard, execFile, which }),
  );

  assert.strictEqual(status, 'pasted');
  assert.deepStrictEqual(calls.map((call: any) => call.file), ['wtype'], 'wtype tem preferência sobre xdotool');
});

test('a leitura da área de transferência falha: não mexe nela e devolve "kept"', async () => {
  // `read()` indisponível: sem captura, colar perderia o que havia. A colagem
  // precisa ser abortada ANTES de escrever, deixando a área de transferência
  // intacta e devolvendo 'kept' (o texto fica no bloco Ditado do Voz).
  const clipboard = fakeClipboard({ text: 'antes', items: savedItems() });
  clipboard.read = async () => {
    throw new Error('área de transferência indisponível');
  };
  const calls: any[] = [];
  const execFile = fakeExecFile(calls);

  const status = await pasteText(
    'texto ditado',
    deps({ platform: 'win32', clipboard, execFile }),
  );

  assert.strictEqual(status, 'kept');
  assert.deepStrictEqual(calls, [], 'sem captura, nada é colado: o powershell não pode ser chamado');
  assert.strictEqual(clipboard.state.text, 'antes', 'a área de transferência original fica intacta');
  assert.strictEqual(clipboard.writes.length, 0, 'nenhuma escrita na área de transferência');
});

test('captura total falha (nenhum formato legível): não mexe nela e devolve "kept"', async () => {
  // `getType()` sempre falha: não há captura nenhuma. Aborta antes do `writeText`.
  const clipboard = fakeClipboard({
    text: 'antes',
    items: [
      { types: ['text/plain'], getType: async () => { throw new Error('ilegível'); } },
    ],
  });
  const calls: any[] = [];
  const execFile = fakeExecFile(calls);

  const status = await pasteText(
    'texto ditado',
    deps({ platform: 'win32', clipboard, execFile }),
  );

  assert.strictEqual(status, 'kept');
  assert.deepStrictEqual(calls, [], 'sem captura, nada é colado');
  assert.strictEqual(clipboard.state.text, 'antes', 'a área de transferência original fica intacta');
  assert.strictEqual(clipboard.writes.length, 0, 'nenhuma escrita na área de transferência');
});

test('captura parcial falha (um formato ilegível): não mexe nela e devolve "kept"', async () => {
  // O item traz texto e HTML, mas o HTML não pode ser lido. Restaurar só o
  // texto perderia o HTML: por isso a colagem é abortada por inteiro.
  const clipboard = fakeClipboard({
    text: 'antes',
    items: [
      readItem({ 'text/plain': 'antes' }),
      {
        types: ['text/html', 'image/png'],
        getType: async (type: string) => {
          if (type === 'text/html') throw new Error('ilegível');
          return 'blob-da-imagem';
        },
      },
    ],
  });
  const calls: any[] = [];
  const execFile = fakeExecFile(calls);

  const status = await pasteText(
    'texto ditado',
    deps({ platform: 'win32', clipboard, execFile }),
  );

  assert.strictEqual(status, 'kept');
  assert.deepStrictEqual(calls, [], 'captura incompleta: nada é colado');
  assert.strictEqual(clipboard.state.text, 'antes', 'a área de transferência original fica intacta');
  assert.strictEqual(clipboard.writes.length, 0, 'nenhuma escrita na área de transferência');
});
