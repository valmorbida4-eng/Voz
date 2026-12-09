'use strict';

// Testa a orquestração do processo principal (main.ts) sem Electron: o módulo
// `electron` e o `WhisperServer` são substituídos por dublês observáveis. Cobre
// a trava de sessão do ditado e o reinício do servidor ao trocar GPU↔CPU.

const { test } = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// --- perfil isolado --------------------------------------------------------

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-main-'));
const userData = path.join(directory, 'userData');
fs.mkdirSync(userData, { recursive: true });

// Arquivos que só precisam existir para o ditado passar pela checagem de config.
const fakeServerExe = path.join(directory, 'whisper-server.exe');
const fakeModel = path.join(directory, 'ggml-teste.bin');
fs.writeFileSync(fakeServerExe, '');
fs.writeFileSync(fakeModel, '');

// Config inicial: sem Python (não sonda) e sem checagem de atualização (sem rede).
fs.writeFileSync(
  path.join(userData, 'config.json'),
  JSON.stringify({
    python: '',
    updateCheck: false,
    whisperDevice: 'gpu',
    whisperServer: fakeServerExe,
    whisperModel: fakeModel,
  }),
);

// --- dublês do WhisperServer ----------------------------------------------

const serverInstances: any[] = [];
/** Segura a inferência de um ditado até o teste liberar. */
let transcribeGate: any = null;
/** Segura o `stop()` de uma instância até o teste liberar. */
let stopGate: any = null;

class FakeWhisperServer {
  options: any;
  running: boolean;
  stopped: number;
  transcribeCalls: number;
  constructor(options: any) {
    this.options = options;
    this.running = false;
    this.stopped = 0;
    this.transcribeCalls = 0;
    serverInstances.push(this);
  }

  async transcribe() {
    this.transcribeCalls += 1;
    this.running = true;
    if (transcribeGate) {
      transcribeGate.started = true;
      await transcribeGate.promise;
    }
    return { text: 'texto do ditado', elapsedSec: 0.1 };
  }

  async stop() {
    this.stopped += 1;
    this.running = false;
    if (stopGate && stopGate.instance === this) {
      stopGate.started = true;
      await stopGate.promise;
    }
  }
}

const fakeWhisperServerModule = { WhisperServer: FakeWhisperServer };

// --- dublê do Electron -----------------------------------------------------

const handlers: any = {};
let mainWindow: any = null;

/** Dublê da Session: guarda os handlers de permissão para serem exercitados. */
class FakeSession {
  requestHandler: any = null;
  checkHandler: any = null;
  setPermissionRequestHandler(fn: any) {
    this.requestHandler = fn;
  }
  setPermissionCheckHandler(fn: any) {
    this.checkHandler = fn;
  }
}

class FakeWebContents {
  mainFrame: any;
  sent: any[];
  session: FakeSession;
  constructor() {
    this.mainFrame = {};
    this.sent = [];
    this.session = new FakeSession();
  }
  setWindowOpenHandler() {}
  on() {}
  send(channel: string, payload: any) {
    this.sent.push([channel, payload]);
  }
}

class FakeBrowserWindow {
  options: any;
  webContents: any;
  destroyed: boolean;
  closeHandlers: any[];
  constructor(options: any) {
    this.options = options;
    this.webContents = new FakeWebContents();
    this.destroyed = false;
    this.closeHandlers = [];
    mainWindow = this;
  }
  static getAllWindows() {
    return mainWindow ? [mainWindow] : [];
  }
  on(event: string, fn: any) {
    // O main registra 'close' para cancelar e esperar os filhos antes de fechar.
    if (event === 'close') this.closeHandlers.push(fn);
  }
  loadFile() {
    return Promise.resolve();
  }
  isDestroyed() {
    return this.destroyed;
  }
  isMinimized() {
    return false;
  }
  restore() {}
  show() {}
  hide() {}
  setAlwaysOnTop() {}
  moveTop() {}
  focus() {}
  close() {
    // Reproduz o Electron: emite 'close' (que o main intercepta) antes de fechar.
    for (const fn of this.closeHandlers) fn({ preventDefault() {} });
    this.destroyed = true;
  }
  setMinimumSize() {}
  setSize() {}
}

const fakeApp = {
  requestSingleInstanceLock: () => true,
  on: () => {},
  whenReady: () => Promise.resolve(),
  getPath: (name) => {
    if (name === 'userData') return userData;
    if (name === 'documents') return path.join(directory, 'documents');
    return directory;
  },
  getAppPath: () => path.join(__dirname, '..'),
  isPackaged: false,
  quit: () => {},
  getVersion: () => '0.0.0',
  setPath: () => {},
};

const fakeElectron = {
  app: fakeApp,
  BrowserWindow: FakeBrowserWindow,
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
    showMessageBox: async () => ({ response: 0 }),
  },
  ipcMain: {
    handle: (channel, fn) => {
      handlers[channel] = fn;
    },
  },
  shell: { openExternal: () => {}, openPath: () => {}, showItemInFolder: () => {} },
};

// Injeta o dublê do Electron e o do WhisperServer antes de carregar o main.
const whisperServerPath = require.resolve('../build/whisper-server.js');
require.cache[whisperServerPath] = {
  id: whisperServerPath,
  filename: whisperServerPath,
  loaded: true,
  exports: fakeWhisperServerModule,
} as any;

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return originalLoad.call(this, request, parent, isMain);
};

require('../build/main.js');

// Restaura o carregador e libera o módulo falso para não vazar a outros testes.
Module._load = originalLoad;
delete require.cache[whisperServerPath];

/** Evento de IPC válido: vem da janela principal. */
function evt() {
  return { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame };
}

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('tempo esgotado aguardando a condição');
}

/** Invoca um handler de IPC e devolve `{ ok, data }` ou `{ ok: false, message }`. */
function invoke(channel, input) {
  return handlers[channel](evt(), input ?? {});
}

// Aguarda o main registrar os handlers e criar a janela.
test('o main carrega com os dublês', async () => {
  await waitFor(() => handlers['dictate-transcribe'] && handlers['save-config'] && mainWindow);
  assert.ok(mainWindow);
});

test('microfone e escrita na área de transferência são liberados só para a janela do Voz', async () => {
  await waitFor(
    () => mainWindow && mainWindow.webContents.session && mainWindow.webContents.session.requestHandler,
  );
  const ses = mainWindow.webContents.session;
  const allowed = (contents: any, permission: string) =>
    new Promise((resolve) => ses.requestHandler(contents, permission, resolve));

  // Na janela confiável: microfone (ditado) e escrita na área de transferência
  // (Copiar) passam. O Electron 45.4.1 pede `clipboard-read` no writeText; o
  // `clipboard-sanitized-write` de outras versões também é aceito.
  assert.strictEqual(await allowed(mainWindow.webContents, 'media'), true);
  assert.strictEqual(await allowed(mainWindow.webContents, 'clipboard-read'), true);
  assert.strictEqual(await allowed(mainWindow.webContents, 'clipboard-sanitized-write'), true);

  // Qualquer outra origem é negada, mesmo para essas permissões.
  const outraOrigem = {};
  assert.strictEqual(await allowed(outraOrigem, 'media'), false);
  assert.strictEqual(await allowed(outraOrigem, 'clipboard-read'), false);
  assert.strictEqual(await allowed(outraOrigem, 'clipboard-sanitized-write'), false);

  // Permissão não prevista é negada mesmo na janela do Voz.
  assert.strictEqual(await allowed(mainWindow.webContents, 'geolocation'), false);

  // A checagem (navigator.permissions) concorda com o pedido.
  assert.strictEqual(ses.checkHandler(mainWindow.webContents, 'clipboard-read'), true);
  assert.strictEqual(ses.checkHandler(mainWindow.webContents, 'clipboard-sanitized-write'), true);
  assert.strictEqual(ses.checkHandler(outraOrigem, 'clipboard-read'), false);
  assert.strictEqual(ses.checkHandler(outraOrigem, 'clipboard-sanitized-write'), false);
});

test('o ditado adquire a trava de sessão: gerar e transcrever são recusados durante ele', async () => {
  let release;
  transcribeGate = { started: false, promise: new Promise((resolve) => { release = resolve; }) };

  // Dispara o ditado e segura a inferência.
  const dictating = invoke('dictate-transcribe', { wav: new Uint8Array([1, 2, 3]) });
  await waitFor(() => transcribeGate.started);

  // Durante a inferência, gerar e transcrever precisam ser recusados.
  const gen = await invoke('generate', {});
  assert.strictEqual(gen.ok, false, 'gerar não pode começar no meio do ditado');
  assert.match(gen.message, /geração em andamento/);

  const tr = await invoke('transcribe', { files: [] });
  assert.strictEqual(tr.ok, false, 'transcrever não pode começar no meio do ditado');
  assert.match(tr.message, /Aguarde a geração terminar/);

  // Libera a inferência: o ditado conclui e a trava é liberada.
  release();
  const done = await dictating;
  transcribeGate = null;
  assert.strictEqual(done.ok, true);
  assert.strictEqual(done.data.text, 'texto do ditado');

  // Com a trava livre, um novo ditado passa.
  const again = await invoke('dictate-transcribe', { wav: new Uint8Array([1]) });
  assert.strictEqual(again.ok, true);
});

test('trocar GPU→CPU ao salvar encerra o servidor aberto e aguarda antes do próximo', async () => {
  // Garante um servidor GPU aberto (reaproveitado ou criado agora).
  const first = await invoke('dictate-transcribe', { wav: new Uint8Array([1]) });
  assert.strictEqual(first.ok, true);
  const gpuServer = serverInstances[serverInstances.length - 1];
  assert.strictEqual(gpuServer.options.device, 'gpu');
  assert.strictEqual(gpuServer.running, true);
  assert.strictEqual(gpuServer.stopped, 0);

  // Segura o encerramento para provar que o salvamento aguarda o término.
  let releaseStop;
  stopGate = {
    instance: gpuServer,
    started: false,
    promise: new Promise((resolve) => { releaseStop = resolve; }),
  };

  let savedSettled = false;
  const saving = invoke('save-config', { whisperDevice: 'cpu' }).then((res) => {
    savedSettled = true;
    return res;
  });
  await waitFor(() => stopGate.started);
  // Enquanto o servidor antigo não termina, o salvamento não conclui.
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.strictEqual(savedSettled, false, 'salvar precisa aguardar o encerramento do servidor');

  releaseStop();
  const saved = await saving;
  stopGate = null;
  assert.strictEqual(saved.ok, true);
  assert.strictEqual(saved.data.whisperDevice, 'cpu');
  assert.strictEqual(gpuServer.stopped, 1, 'salvar a troca precisa encerrar o servidor GPU');

  // O próximo ditado cria um servidor novo, agora na CPU.
  const second = await invoke('dictate-transcribe', { wav: new Uint8Array([1]) });
  assert.strictEqual(second.ok, true);
  const cpuServer = serverInstances[serverInstances.length - 1];
  assert.notStrictEqual(cpuServer, gpuServer, 'precisa subir um servidor novo');
  assert.strictEqual(cpuServer.options.device, 'cpu');
});

test('ditado iniciado durante o encerramento espera o stop() antes de subir outro', async () => {
  // Garante um servidor aberto e descobre o device atual para trocá-lo.
  const first = await invoke('dictate-transcribe', { wav: new Uint8Array([1]) });
  assert.strictEqual(first.ok, true);
  const oldServer = serverInstances[serverInstances.length - 1];
  assert.strictEqual(oldServer.running, true, 'deve haver um servidor aberto');
  const newDevice = oldServer.options.device === 'gpu' ? 'cpu' : 'gpu';

  // Segura o encerramento do servidor atual.
  let releaseStop;
  stopGate = {
    instance: oldServer,
    started: false,
    promise: new Promise((resolve) => { releaseStop = resolve; }),
  };

  // A troca de device (save-config) dispara o encerramento e fica presa nele.
  const saving = invoke('save-config', { whisperDevice: newDevice });
  await waitFor(() => stopGate.started);

  // Inicia OUTRO ditado ANTES de liberar o stop: ele precisa aguardar o término
  // do servidor antigo, em vez de subir um segundo enquanto o primeiro encerra.
  const countBefore = serverInstances.length;
  let dictationSettled = false;
  const dictating = invoke('dictate-transcribe', { wav: new Uint8Array([1]) }).then((res) => {
    dictationSettled = true;
    return res;
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.strictEqual(
    serverInstances.length,
    countBefore,
    'não pode subir outro servidor durante o encerramento',
  );
  assert.strictEqual(dictationSettled, false, 'o ditado precisa aguardar o encerramento');

  // Libera o stop: o ditado segue e sobe UM servidor novo com o device novo.
  releaseStop();
  stopGate = null;
  const saved = await saving;
  assert.strictEqual(saved.ok, true);
  const done = await dictating;
  assert.strictEqual(done.ok, true);
  assert.strictEqual(serverInstances.length, countBefore + 1, 'deve subir um único servidor novo');
  const newServer = serverInstances[serverInstances.length - 1];
  assert.notStrictEqual(newServer, oldServer);
  assert.strictEqual(newServer.options.device, newDevice);
  assert.strictEqual(oldServer.stopped, 1, 'o servidor antigo precisa ter sido encerrado uma vez');
});

test('fechar o app com um ditado aguardando o stop() anterior não sobe servidor órfão', async () => {
  // Garante um servidor aberto e escolhe um device diferente para a troca.
  const first = await invoke('dictate-transcribe', { wav: new Uint8Array([1]) });
  assert.strictEqual(first.ok, true);
  const oldServer = serverInstances[serverInstances.length - 1];
  assert.strictEqual(oldServer.running, true, 'deve haver um servidor aberto');
  const newDevice = oldServer.options.device === 'gpu' ? 'cpu' : 'gpu';

  // Segura o encerramento do servidor atual (troca de device).
  let releaseStop;
  stopGate = {
    instance: oldServer,
    started: false,
    promise: new Promise((resolve) => { releaseStop = resolve; }),
  };
  const saving = invoke('save-config', { whisperDevice: newDevice });
  await waitFor(() => stopGate.started);

  // Um ditado começa e fica preso esperando o término do servidor antigo.
  const countBefore = serverInstances.length;
  const dictating = invoke('dictate-transcribe', { wav: new Uint8Array([1]) });
  await new Promise((resolve) => setTimeout(resolve, 40));

  // O app fecha enquanto o ditado ainda aguarda: o encerramento começa aqui.
  mainWindow.close();

  // Libera o stop anterior: a espera termina já durante o fechamento.
  releaseStop();
  stopGate = null;
  await saving;

  // Sem a correção, a espera termina criando outro servidor no meio do
  // shutdown — um processo órfão. Com a correção, o ditado falha e nada sobe.
  const done = await dictating;
  assert.strictEqual(done.ok, false, 'o ditado durante o fechamento deve falhar');
  assert.strictEqual(
    serverInstances.length,
    countBefore,
    'não pode subir servidor durante o fechamento',
  );
});
