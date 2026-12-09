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
 * Área de transferência falsa (API assíncrona do Electron 45): `read()` devolve
 * os itens (texto/HTML/imagem) e cada escrita é registrada com o instante, para
 * provar o que foi colado e o que foi restaurado.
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
      writes.push({ kind: 'write', items, at: Date.now() });
      state.items = items;
    },
  };
}

/** Itens que representam a área de transferência antes do ditado. */
function savedItems() {
  return [
    { types: ['text/plain'], getType: async () => 'antes' },
    { types: ['text/html'], getType: async () => '<b>antes</b>' },
    { types: ['image/png'], getType: async () => 'blob-da-imagem' },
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

  const status = await pasteText('texto ditado', {
    platform: 'win32',
    clipboard,
    execFile,
    which: () => null,
    delayMs: 30,
  });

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
  assert.strictEqual(restored.items, items, 'restaura os mesmos itens lidos (texto, HTML e imagem de uma vez)');
  assert.deepStrictEqual(
    restored.items.map((item: any) => item.types[0]),
    ['text/plain', 'text/html', 'image/png'],
  );

  // A restauração só acontece depois da espera de `delayMs` (não antes do Ctrl+V).
  assert.ok(
    restored.at - call.at >= 20,
    'a restauração precisa respeitar a espera antes de reescrever a área de transferência',
  );
});

test('Windows devolve "copied" quando o powershell falha e mantém o texto copiado', async () => {
  const clipboard = fakeClipboard({ text: 'antes', items: savedItems() });
  const calls: any[] = [];
  const execFile = fakeExecFile(calls, () => Promise.reject(new Error('sem powershell')));

  const status = await pasteText('texto ditado', {
    platform: 'win32',
    clipboard,
    execFile,
    which: () => null,
    delayMs: 5,
  });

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

  const status = await pasteText('texto ditado', {
    platform: 'linux',
    clipboard,
    execFile,
    which,
    delayMs: 5,
  });

  assert.strictEqual(status, 'pasted');
  assert.deepStrictEqual(calls.map((call: any) => call.file), ['wtype']);
  assert.deepStrictEqual(calls[0].args, ['-M', 'ctrl', 'v', '-m', 'ctrl']);
  assert.strictEqual(clipboard.state.items, items, 'restaura depois de colar');
});

test('Linux cai no xdotool quando não há wtype', async () => {
  const clipboard = fakeClipboard({ text: 'antes', items: savedItems() });
  const calls: any[] = [];
  const execFile = fakeExecFile(calls);
  const which = (command: string) => (command === 'xdotool' ? '/usr/bin/xdotool' : null);

  const status = await pasteText('texto ditado', {
    platform: 'linux',
    clipboard,
    execFile,
    which,
    delayMs: 5,
  });

  assert.strictEqual(status, 'pasted');
  assert.deepStrictEqual(calls.map((call: any) => call.file), ['xdotool']);
  assert.deepStrictEqual(calls[0].args, ['key', 'ctrl+v']);
});

test('Linux sem wtype nem xdotool devolve "copied" sem chamar nada e mantém o texto', async () => {
  const clipboard = fakeClipboard({ text: 'antes', items: savedItems() });
  const calls: any[] = [];
  const execFile = fakeExecFile(calls);

  const status = await pasteText('texto ditado', {
    platform: 'linux',
    clipboard,
    execFile,
    which: () => null,
    delayMs: 5,
  });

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

  const status = await pasteText('texto ditado', {
    platform: 'linux',
    clipboard,
    execFile,
    which,
    delayMs: 5,
  });

  assert.strictEqual(status, 'pasted');
  assert.deepStrictEqual(calls.map((call: any) => call.file), ['wtype'], 'wtype tem preferência sobre xdotool');
});
