import {
  app,
  BrowserWindow,
  ClipboardItem,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  screen,
  shell,
} from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { createCore, mergeHandlers, type Host, type Input } from './core';
import { parseArgs, type ParsedArgs } from './args';
import { WHISPER_DOWNLOADS } from './whisper';
import { COMMON_VOICE_DOWNLOADS } from './commonvoice';
import { fetchVideos, isVideoUrl } from './videos';
import { isZoomDirection, stepZoom, zoomKey, type ZoomDirection } from './zoom';
import { pasteText, type ExecFileFn } from './paste';
import { outDirOk, trimmed } from './config';
import {
  checkUpdate,
  fetchUpdate,
  lastInstall,
  launchVerifiedUpdate,
  repository as updateRepository,
  type Update,
} from './updates';

const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;

let win: BrowserWindow | undefined;
/** Núcleo do Voz (handlers sem Electron); criado quando o app fica pronto. */
let core: ReturnType<typeof createCore> | undefined;
let closeConfirmed = false;
let closeInFlight = false;
let quitReady = false;
let shutdownPromise: Promise<void> | undefined;
let updateTimer: NodeJS.Timeout | undefined;
let currentUpdate: Update | undefined;
let verifiedAsset: { path: string; version: string; digest: string } | undefined;

/** Janelinha flutuante do ditado (sem foco) quando o Voz está minimizado. */
let miniWin: BrowserWindow | undefined;
/** Relógio da janelinha ("● Gravando 0:07"). */
let miniTimer: NodeJS.Timeout | undefined;
/** Some com a janelinha depois de um erro (3 s). */
let miniErrorTimer: NodeJS.Timeout | undefined;
/** Texto atual da janelinha, reaplicado quando a página termina de carregar. */
let miniText = '';
/** Início da gravação, para o relógio da janelinha. */
let miniStartedAt = 0;
/** `true` se o atalho global configurado está registrado. */
let dictateShortcutRegistered = false;
/** Accelerator registrado, para não mexer no registro à toa. */
let registeredShortcut = '';

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function dataDir(): string {
  return app.getPath('userData');
}

/** Extensões oferecidas no diálogo de escolha de áudio. */
const AUDIO_EXTS = ['wav', 'mp3', 'flac', 'ogg', 'm4a', 'mp4', 'opus', 'webm', 'aac'];

function requireCore(): ReturnType<typeof createCore> {
  if (!core) throw new Error('O Voz ainda não terminou de abrir.');
  return core;
}

/** Config atual, lida do núcleo. */
function cfg() {
  return requireCore().config();
}

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/** Aplica o próximo degrau de zoom na janela, grava e avisa a tela. */
function changeZoom(direction: ZoomDirection): number {
  const zoom = stepZoom(cfg().zoom, direction);
  if (zoom !== cfg().zoom) requireCore().updateConfig({ zoom });
  if (win && !win.isDestroyed()) win.webContents.setZoomFactor(zoom);
  send('zoom', zoom);
  return zoom;
}

/** Diálogo nativo de arquivo para o campo de caminho escolhido na tela. */
async function chooseFileDialog(kind: string): Promise<string | null> {
  if (!win) throw new Error('Janela indisponível.');
  const filters: Record<string, Electron.FileFilter[]> = {
    wav: [{ name: 'Áudio WAV', extensions: ['wav'] }],
    json: [{ name: 'Arquivos JSON', extensions: ['json'] }],
    txt: [{ name: 'Textos', extensions: ['txt'] }],
    tgz: [{ name: 'Arquivo .tar.gz', extensions: ['gz', 'tgz'] }],
    exe: process.platform === 'win32' ? [{ name: 'Executável Windows', extensions: ['exe'] }] : [],
    any: [],
  };
  const filter = filters[kind] ?? [];
  const result = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    ...(filter.length ? { filters: filter } : {}),
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
}

async function chooseTexts(): Promise<{ name: string; path: string; text: string }[]> {
  if (!win) throw new Error('Janela indisponível.');
  const result = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Textos', extensions: ['txt'] }],
  });
  if (result.canceled) return [];
  const items: { name: string; path: string; text: string }[] = [];
  for (const file of result.filePaths) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    } catch (err) {
      throw new Error(`Não foi possível ler ${path.basename(file)}: ${message(err)}`);
    }
    items.push({ name: path.basename(file, path.extname(file)), path: file, text });
  }
  return items;
}

/** Diálogo nativo de escolha de áudios (multi) para a fila da aba Transcrever. */
async function chooseAudio(): Promise<{ file: string; name: string }[]> {
  if (!win) throw new Error('Janela indisponível.');
  const result = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Áudio', extensions: AUDIO_EXTS }],
  });
  if (result.canceled) return [];
  return result.filePaths.map((file) => ({ file, name: path.basename(file) }));
}

async function chooseOutDir(): Promise<string | null> {
  if (!win) throw new Error('Janela indisponível.');
  const result = await dialog.showOpenDialog(win, {
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const picked = result.filePaths[0];
  if (!outDirOk(picked)) {
    throw new Error('A pasta de saída não pode ser a raiz de um volume.');
  }
  requireCore().updateConfig({ outDir: picked });
  return picked;
}

async function saveWav(input: Input): Promise<string | null> {
  if (!win) throw new Error('Janela indisponível.');
  const source = requireCore().allowedPath(input.path);
  if (!fs.existsSync(source)) throw new Error('Áudio não encontrado.');
  const suggested = trimmed(input.name) || path.basename(source);
  const result = await dialog.showSaveDialog(win, {
    title: 'Salvar WAV',
    defaultPath: path.join(
      path.dirname(source),
      suggested.toLowerCase().endsWith('.wav') ? suggested : suggested + '.wav',
    ),
    filters: [{ name: 'Áudio WAV', extensions: ['wav'] }],
  });
  if (result.canceled || !result.filePath) return null;
  await fs.promises.copyFile(source, result.filePath);
  return result.filePath;
}

// --- Ditado: atalho global, janelinha e colar -------------------------------

/** Corpo da janelinha flutuante do ditado (só o texto; sem interação). */
const MINI_HTML =
  '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><style>' +
  'html,body{margin:0;height:100%;overflow:hidden}' +
  'body{display:flex;align-items:center;justify-content:center;background:#1B2230;' +
  'color:#E7ECF3;font:13px system-ui,sans-serif;padding:0 12px;box-sizing:border-box}' +
  '#mini-text{text-align:center;line-height:1.35}' +
  '</style></head><body><div id="mini-text"></div></body></html>';

/** Localiza um comando no PATH (`where` no Windows, `which` nos demais). */
function whichCommand(command: string): string | null {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const out = execFileSync(cmd, [command], { encoding: 'utf8', windowsHide: true });
    return out.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? null;
  } catch {
    return null;
  }
}

/** `execFile` promissificado, sem shell (o texto nunca vai na linha de comando). */
const execFileAsync: ExecFileFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, args, options ?? {}, (err) => (err ? reject(err) : resolve()));
  });

/** Nome humano do atalho ("Control+Alt+Space" → "Ctrl+Alt+Espaço"). */
function humanShortcut(accelerator: string): string {
  const names: Record<string, string> = {
    Control: 'Ctrl',
    Ctrl: 'Ctrl',
    Command: 'Super',
    Cmd: 'Super',
    Meta: 'Super',
    Super: 'Super',
    Space: 'Espaço',
    Spacebar: 'Espaço',
  };
  return accelerator
    .split('+')
    .map((part) => names[part.trim()] ?? part.trim())
    .join('+');
}

/** Aviso curto quando o atalho está em uso (ou `null` quando registrado). */
function shortcutWarning(accelerator: string, registered: boolean): string | null {
  if (registered || !accelerator) return null;
  return `O atalho ${humanShortcut(accelerator)} está em uso por outro programa. Use o botão Gravar.`;
}

/**
 * (Re)registra o atalho global do ditado conforme o config. Se o atalho já
 * estiver em uso por outro programa, avisa nas Configurações (evento
 * `dictate-shortcut`) e o ditado continua pelo botão.
 */
function applyDictateShortcut(): void {
  if (registeredShortcut && globalShortcut) {
    try {
      globalShortcut.unregister(registeredShortcut);
    } catch {
      /* já liberado */
    }
  }
  const accelerator = cfg().dictateShortcut;
  registeredShortcut = accelerator;
  let registered = false;
  if (accelerator && globalShortcut) {
    try {
      registered = globalShortcut.register(accelerator, () => send('dictate-toggle', null));
    } catch {
      registered = false;
    }
  }
  dictateShortcutRegistered = registered;
  const warning = shortcutWarning(accelerator, registered);
  send('dictate-shortcut', { accelerator, registered, warning });
  if (warning) send('warning', warning);
}

/** Cria (uma vez) a janelinha flutuante do ditado, sem foco e sem barra. */
function ensureMiniWindow(): BrowserWindow {
  if (miniWin && !miniWin.isDestroyed()) return miniWin;
  miniWin = new BrowserWindow({
    width: 340,
    height: 76,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    backgroundColor: '#1B2230',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  miniWin.setAlwaysOnTop(true, 'screen-saver');
  // A janelinha nunca recebe cliques: é só um aviso.
  miniWin.setIgnoreMouseEvents(true);
  miniWin.on('closed', () => {
    miniWin = undefined;
  });
  void miniWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(MINI_HTML));
  return miniWin;
}

/** Posiciona a janelinha no canto inferior direito da área útil da tela. */
function positionMini(window: BrowserWindow): void {
  const area = screen.getPrimaryDisplay().workArea;
  const bounds = window.getBounds();
  window.setPosition(
    area.x + area.width - bounds.width - 16,
    area.y + area.height - bounds.height - 16,
  );
}

/** Mostra a janelinha com o texto indicado (sem roubar o foco). */
function showMini(text: string): void {
  const window = ensureMiniWindow();
  miniText = text;
  const apply = (): void => {
    void window.webContents
      .executeJavaScript(
        'document.getElementById("mini-text").textContent = ' + JSON.stringify(miniText),
      )
      .catch(() => undefined);
  };
  if (window.webContents.isLoading()) window.webContents.once('did-finish-load', apply);
  else apply();
  positionMini(window);
  window.setAlwaysOnTop(true, 'screen-saver');
  if (!window.isVisible()) window.showInactive();
}

/** Esconde a janelinha do ditado. */
function hideMini(): void {
  if (miniWin && !miniWin.isDestroyed() && miniWin.isVisible()) miniWin.hide();
}

/**
 * `true` quando a janelinha do ditado deve aparecer: só com o Voz minimizado
 * (aí o botão e o selo da janela não estão à vista). Sem Electron real (testes
 * de unidade), nada aparece.
 */
function miniWanted(): boolean {
  return Boolean(
    win && !win.isDestroyed() && typeof win.isMinimized === 'function' && win.isMinimized(),
  );
}

/** Mostra a janelinha por alguns segundos (usada para erros e avisos). */
function showMiniFor(text: string, ms: number): void {
  showMini(text);
  if (miniErrorTimer) clearTimeout(miniErrorTimer);
  miniErrorTimer = setTimeout(() => {
    miniErrorTimer = undefined;
    hideMini();
  }, ms);
  miniErrorTimer.unref?.();
}

/** Atualiza o relógio da janelinha enquanto a gravação está ativa. */
function updateMiniDictation(): void {
  if (!miniWanted()) {
    hideMini();
    return;
  }
  const elapsed = Math.max(0, Math.floor((Date.now() - miniStartedAt) / 1000));
  const minutes = Math.floor(elapsed / 60);
  const seconds = elapsed % 60;
  showMini(
    '● Gravando ' + minutes + ':' + String(seconds).padStart(2, '0') + ' — ' +
      humanShortcut(cfg().dictateShortcut) + ' para parar',
  );
}

/** Liga/desliga a janelinha conforme o renderizador começa ou para o ditado. */
function dictateState(input: Input): void {
  const active = input.active === true;
  if (miniErrorTimer) {
    clearTimeout(miniErrorTimer);
    miniErrorTimer = undefined;
  }
  if (miniTimer) {
    clearInterval(miniTimer);
    miniTimer = undefined;
  }
  if (!active) {
    hideMini();
    return;
  }
  miniStartedAt = Date.now();
  updateMiniDictation();
  miniTimer = setInterval(updateMiniDictation, 1000);
  miniTimer.unref?.();
}

/**
 * Depois do ditado: cola no app em uso quando o Voz não está em foco e a opção
 * "Colar no app em uso" está ligada; com o Voz em foco, o texto já foi para o
 * bloco Ditado e nada é colado. Erros e avisos do ditado (com o Voz minimizado)
 * saem na janelinha por 3 s. Devolve o que aconteceu, para a tela decidir o
 * aviso.
 */
async function dictateResult(
  input: Input,
): Promise<{ status: 'pasted' | 'copied' | 'kept' | 'skipped' }> {
  const error = trimmed(input.error);
  if (error) {
    if (miniWanted()) showMiniFor(error, 3000);
    return { status: 'skipped' };
  }
  const notice = trimmed(input.notice);
  if (notice && miniWanted()) showMiniFor(notice, 3000);
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text || !cfg().dictatePaste) return { status: 'skipped' };
  // Voz em foco: o texto já está no bloco Ditado; não colar (anti-objetivo).
  if (win && !win.isDestroyed() && typeof win.isFocused === 'function' && win.isFocused()) {
    return { status: 'skipped' };
  }
  let status: 'pasted' | 'copied' | 'kept';
  try {
    status = await pasteText(text, {
      platform: process.platform,
      clipboard,
      ClipboardItem,
      execFile: execFileAsync,
      which: whichCommand,
    });
  } catch (err) {
    if (miniWanted()) showMiniFor('Não foi possível colar o texto.', 3000);
    send('warning', 'Não foi possível colar o texto: ' + message(err));
    return { status: 'skipped' };
  }
  if (status === 'copied' && miniWanted()) {
    showMiniFor('Texto copiado; cole com Ctrl+V', 3000);
  }
  if (status === 'kept' && miniWanted()) {
    showMiniFor('Texto no Voz; não deu para colar sem perder sua área de transferência', 3000);
  }
  return { status };
}

/** Encerra o atalho global e a janelinha (ao sair do Voz). */
function disposeDictate(): void {
  if (miniTimer) {
    clearInterval(miniTimer);
    miniTimer = undefined;
  }
  if (miniErrorTimer) {
    clearTimeout(miniErrorTimer);
    miniErrorTimer = undefined;
  }
  if (miniWin && !miniWin.isDestroyed()) miniWin.destroy();
  miniWin = undefined;
  if (globalShortcut) {
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* já liberado */
    }
  }
  registeredShortcut = '';
}

/** Host do Electron: pastas do app, janela, diálogos e gerenciador de arquivos. */
const electronHost: Host = {
  isServer: false,
  dataDir,
  documentsDir: () => app.getPath('documents'),
  appRoot: () => (app.isPackaged ? process.resourcesPath : app.getAppPath()),
  bundledWhisperRoot: () => (app.isPackaged ? process.resourcesPath : null),
  send,
  chooseFile: (kind) => chooseFileDialog(kind),
  reveal: (file) => shell.showItemInFolder(file),
  openFolder: (folder) => {
    void shell.openPath(folder);
  },
  dictateStatus: () => ({
    registered: dictateShortcutRegistered,
    warning: shortcutWarning(cfg().dictateShortcut, dictateShortcutRegistered),
  }),
  dictateShortcutChanged: () => applyDictateShortcut(),
};

/** Canais que só existem no desktop: diálogos, atalho, colar e atualização. */
function desktopHandlers(): Record<string, (input: Input) => unknown> {
  return {
    'choose-texts': () => chooseTexts(),
    'choose-audio': () => chooseAudio(),
    'choose-out-dir': () => chooseOutDir(),
    'open-whisper-download': (input) => {
      const url = input.item === 'model' ? WHISPER_DOWNLOADS.model : WHISPER_DOWNLOADS.server;
      void shell.openExternal(url);
    },
    'open-cv-download': (input) => {
      const url = input.item === 'all' ? COMMON_VOICE_DOWNLOADS.all : COMMON_VOICE_DOWNLOADS.ptBR;
      void shell.openExternal(url);
    },
    'dictate-state': (input) => dictateState(input),
    'dictate-result': (input) => dictateResult(input),
    'save-wav': (input) => saveWav(input),
    'update-check': async () => {
      currentUpdate = await checkUpdate();
      return currentUpdate;
    },
    'update-download': async () => {
      const update = currentUpdate;
      if (!update?.version || !update.sha256) throw new Error('Consulte as releases primeiro.');
      const assetPath = await fetchUpdate(update, path.join(dataDir(), 'updates'));
      verifiedAsset = { path: assetPath, version: update.version, digest: update.sha256 };
      if (process.platform !== 'win32') shell.showItemInFolder(assetPath);
      return {
        asset: assetPath,
        canInstall: app.isPackaged && process.platform === 'win32',
      };
    },
    'update-install': async () => {
      const asset = verifiedAsset;
      if (!app.isPackaged || !asset || process.platform !== 'win32' || !win) {
        throw new Error('Atualização verificada não disponível.');
      }
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'Atualizar Voz',
        buttons: ['Cancelar', 'Abrir instalador'],
        defaultId: 0,
        cancelId: 0,
        message: 'Salve o trabalho aberto antes de atualizar.',
        detail: 'O Voz fechará e o instalador será exibido.',
      });
      if (!response) return false;
      await launchVerifiedUpdate(
        asset.path,
        process.execPath,
        asset.digest,
        asset.version,
        path.join(dataDir(), 'updates'),
      );
      setImmediate(() => app.quit());
      return true;
    },
    'update-last-install': () => lastInstall(path.join(dataDir(), 'updates')),
    'update-open-release': () => {
      const url = currentUpdate?.url || `https://github.com/${updateRepository}/releases`;
      void shell.openExternal(url);
    },
    'help-videos': () => fetchVideos(),
    'zoom-get': () => cfg().zoom,
    'zoom-step': (input) => {
      if (!isZoomDirection(input.direction)) throw new Error('Zoom inválido.');
      return changeZoom(input.direction);
    },
    'open-help-video': (input) => {
      if (!isVideoUrl(input.url)) throw new Error('Endereço de vídeo inválido.');
      void shell.openExternal(input.url);
    },
  };
}

function isMainWindow(event: Electron.IpcMainInvokeEvent): boolean {
  if (!win || win.isDestroyed()) return false;
  const contents = win.webContents;
  return event.sender === contents && event.senderFrame === contents.mainFrame;
}

function registerHandlers(): void {
  const all = mergeHandlers(requireCore().handlers, desktopHandlers());
  for (const [channel, handle] of Object.entries(all)) {
    ipcMain.handle(channel, async (event, raw) => {
      if (!isMainWindow(event)) throw new Error('Origem do pedido inválida.');
      try {
        const data = await handle((raw ?? {}) as Input);
        return { ok: true, data };
      } catch (err) {
        return { ok: false, message: message(err) };
      }
    });
  }
}

/** Verifica atualizações (ao abrir e uma vez por dia) se a opção estiver ligada. */
async function autoCheckUpdate(): Promise<void> {
  if (!cfg().updateCheck) return;
  try {
    currentUpdate = await checkUpdate();
    send('update', currentUpdate);
  } catch (err) {
    send('update', { status: 'error', current: '', url: '', error: message(err) });
  }
}

function scheduleUpdates(): void {
  void autoCheckUpdate();
  if (updateTimer) clearInterval(updateTimer);
  updateTimer = setInterval(() => {
    void autoCheckUpdate();
  }, UPDATE_INTERVAL_MS);
  updateTimer.unref?.();
}

/** Centraliza a saída: o núcleo cancela e espera os filhos; depois o ditado. */
function shutdown(): Promise<void> {
  if (!shutdownPromise) {
    const closing = core ? core.dispose() : Promise.resolve();
    shutdownPromise = closing.then(() => disposeDictate());
  }
  return shutdownPromise;
}

/**
 * Ao fechar a janela, cancela a geração em andamento e AGUARDA o fim dos
 * processos filhos antes de fechar. Fechamentos já confirmados seguem direto.
 */
async function onWindowClose(event: Electron.Event): Promise<void> {
  if (closeConfirmed) return;
  event.preventDefault();
  if (closeInFlight) return;
  closeInFlight = true;
  try {
    await shutdown();
    closeConfirmed = true;
    win?.close();
  } finally {
    closeInFlight = false;
  }
}

/**
 * Aplica os argumentos de linha de comando (`--engine`/`--model`) à sessão.
 * Motores conhecidos e disponíveis são marcados na tela; id desconhecido ou
 * indisponível gera aviso e não altera a seleção. O modelo do Higgs vale só
 * nesta sessão (nunca é gravado). Avisa na tela que o Voz foi aberto pelo
 * launcher e traz a janela para frente. A parte sem janela fica no núcleo.
 */
async function applyArgs(parsed: ParsedArgs): Promise<void> {
  if (!core) return;
  await core.applyArgs(parsed);
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    // O Windows bloqueia focus() vindo de outro processo; subir a janela por
    // um instante a traz para a frente do launcher.
    win.setAlwaysOnTop(true);
    win.moveTop();
    win.focus();
    setTimeout(() => {
      if (win && !win.isDestroyed()) win.setAlwaysOnTop(false);
    }, 300);
  }
}

async function createWindow(): Promise<void> {
  const iconFile = path.join(__dirname, 'icon.png');
  win = new BrowserWindow({
    width: 960,
    height: 1000,
    minWidth: 720,
    minHeight: 560,
    title: 'Voz',
    // Ícone da janela gerado a partir de src/assets/logo.svg (build/icon.png).
    ...(fs.existsSync(iconFile) ? { icon: iconFile } : {}),
    autoHideMenuBar: true,
    backgroundColor: '#1B2230',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: !app.isPackaged,
      zoomFactor: cfg().zoom,
    },
  });
  // Ctrl com +, - e 0: tratados aqui (e não pelo menu padrão) para o valor ser
  // gravado e o botão do topo mostrar a porcentagem certa.
  win.webContents.on('before-input-event', (event, input) => {
    const direction = zoomKey(input);
    if (!direction) return;
    event.preventDefault();
    changeZoom(direction);
  });
  // Ctrl + roda do mouse: um giro emite vários eventos; vale um degrau a cada 80 ms.
  let lastWheel = 0;
  win.webContents.on('zoom-changed', (_event, direction) => {
    const now = Date.now();
    if (now - lastWheel < 80) return;
    lastWheel = now;
    changeZoom(direction);
  });
  // O Chromium lembra o zoom por origem; ao carregar, vale o da configuração.
  win.webContents.on('did-finish-load', () => win?.webContents.setZoomFactor(cfg().zoom));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  // Microfone (ditado) e escrita na área de transferência (Copiar) liberados só
  // para a própria janela do Voz; qualquer outra origem ou permissão é negada.
  // No Electron 45.4.1, `navigator.clipboard.writeText` pede `clipboard-read`
  // (além do `clipboard-sanitized-write` de outras versões); liberar os dois
  // nomes mantém o Copiar funcionando sem abrir a permissão a outras origens.
  // `fullscreen` serve ao botão de tela cheia do player dos vídeos de ajuda.
  const permissionAllowed = (contents: Electron.WebContents | null, permission: string): boolean =>
    Boolean(
      win &&
        !win.isDestroyed() &&
        contents === win.webContents &&
        (permission === 'media' ||
          permission === 'fullscreen' ||
          permission === 'clipboard-read' ||
          permission === 'clipboard-sanitized-write'),
    );
  // A sessão existe sempre no Electron real; a guarda mantém o teste de unidade
  // do main (dublê sem `session`) funcionando.
  const webSession = win.webContents.session;
  if (webSession) {
    webSession.setPermissionRequestHandler((contents, permission, callback) => {
      callback(permissionAllowed(contents, permission));
    });
    webSession.setPermissionCheckHandler((contents, permission) =>
      permissionAllowed(contents, permission),
    );
  }
  win.on('close', (event) => {
    void onWindowClose(event);
  });
  win.on('closed', () => {
    win = undefined;
  });
  await win.loadFile(path.join(__dirname, 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    void applyArgs(parseArgs(argv));
  });
  app.on('before-quit', (event) => {
    // Saída centralizada (janela, atualização ou app.quit()): cancelar a geração
    // e esperar os processos filhos antes de liberar o fechamento.
    if (quitReady) return;
    event.preventDefault();
    closeConfirmed = true;
    void shutdown().finally(() => {
      quitReady = true;
      app.quit();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  void app.whenReady().then(async () => {
    core = createCore(electronHost);
    registerHandlers();
    await createWindow();
    applyDictateShortcut();
    core.ensureProbe();
    scheduleUpdates();
    void applyArgs(parseArgs(process.argv));
    app.on('activate', () => {
      if (!win) void createWindow();
    });
  });
}