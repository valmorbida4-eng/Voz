import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { defaultPaths, estimate, MAX_CHARS, type DefaultPaths } from './tts';
import { Runner, pruneCache, type RunnerJob, type RunnerProgress, type RunnerResult } from './runner';
import {
  LauncherClient,
  ensureLauncher,
  spawnDetached,
  withGpuFree,
  readToken,
} from './launcher';
import {
  applyCommon,
  defaultConfig,
  isPathField,
  loadConfig as mergeStoredConfig,
  outDirOk,
  pathFieldOk,
  trimmed,
  type Config,
} from './config';

type Input = Record<string, unknown>;

const CONFIG_FILE = 'config.json';
const CACHE_DIR = 'tts-cache';
const LAUNCH_TIMEOUT_MS = 60000;

let win: BrowserWindow | undefined;
let config: Config;
let runner: Runner | undefined;
let generationClient: LauncherClient | undefined;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function configFile(): string {
  return path.join(app.getPath('userData'), CONFIG_FILE);
}

function cacheDir(): string {
  return path.join(app.getPath('userData'), CACHE_DIR);
}

function baseDefaults(): DefaultPaths {
  return defaultPaths(process.platform, os.homedir(), app.getPath('appData'));
}

function currentDefaults(): Config {
  return defaultConfig(baseDefaults(), app.getPath('documents'));
}

/** Lê a config do disco validando caminhos e o endereço loopback da API. */
function readConfig(): Config {
  const base = currentDefaults();
  try {
    return mergeStoredConfig(base, JSON.parse(fs.readFileSync(configFile(), 'utf8')));
  } catch {
    return base;
  }
}

function persistConfig(): void {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(config, null, 2), 'utf8');
}

function resolveRef(): string {
  const d = baseDefaults();
  if (config.voice === 'outro') return config.voiceOutro;
  return config.voice === 'alternativa' ? d.voices.alternativa : d.voices.padrao;
}

function makeClient(): LauncherClient {
  const token = readToken(process.env, config.tokenFile) || config.token;
  if (!token) {
    throw new Error(
      'Token de controle ausente. Informe-o nas Configurações ou ligue a API de controle no card 08 do launcher.',
    );
  }
  return new LauncherClient({ baseUrl: config.apiUrl, token });
}

function safeName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/[\u0000-\u001f]/g, '')
    .trim();
  return cleaned || 'audio';
}

function isInside(root: string, target: string): boolean {
  const base = path.resolve(root);
  const full = path.resolve(target);
  return full === base || full.startsWith(base + path.sep);
}

function realRoot(root: string): string {
  try {
    return fs.realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}

/**
 * Só permite arquivos dentro do cache ou da pasta de saída. Compara caminhos
 * reais (`realpathSync`) e recusa quando o alvo é um link simbólico.
 */
function allowedPath(value: unknown): string {
  const full = path.resolve(String(value ?? ''));
  const roots = [cacheDir(), config.outDir];
  if (!roots.some((root) => isInside(root, full))) {
    throw new Error('Arquivo fora das pastas permitidas.');
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(full);
  } catch {
    // Ainda não existe: segue o caminho resolvido (o uso é que decide).
    return full;
  }
  if (stat.isSymbolicLink()) {
    throw new Error('Arquivo é um link simbólico; operação recusada.');
  }
  const realFull = fs.realpathSync(full);
  if (!roots.some((root) => isInside(realRoot(root), realFull))) {
    throw new Error('Arquivo fora das pastas permitidas.');
  }
  return realFull;
}

function normalizeJobs(input: Input): { name: string; text: string }[] {
  const list = Array.isArray(input.jobs) ? input.jobs : [];
  const jobs: { name: string; text: string }[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const job = item as Input;
    const text = typeof job.text === 'string' ? job.text : '';
    if (!text.trim()) continue;
    jobs.push({ name: trimmed(job.name) || 'audio', text });
  }
  return jobs;
}

async function appState() {
  let launcher: unknown;
  try {
    launcher = await makeClient().state();
  } catch (err) {
    launcher = { error: message(err) };
  }
  return {
    config,
    defaults: baseDefaults(),
    launcher,
    busy: Boolean(runner?.busy),
    platform: process.platform,
    maxChars: MAX_CHARS,
  };
}

/** `save-config` só aceita campos comuns; caminhos são ignorados. */
function saveConfig(input: Input): Config {
  config = applyCommon(config, input);
  persistConfig();
  return config;
}

/**
 * Diálogo nativo de arquivo. O caminho escolhido é gravado pelo processo
 * principal no campo indicado por `target` (`exe`, `model`, `tokenizer`,
 * `launcherExe`, `tokenFile` ou `voiceOutro`); o renderizador nunca envia o
 * valor do caminho, apenas o destino.
 */
async function chooseFile(input: Input): Promise<string | null> {
  if (!win) throw new Error('Janela indisponível.');
  const kind = trimmed(input.kind) ?? 'any';
  const target = trimmed(input.target) ?? '';
  if (!isPathField(target) || target === 'outDir') {
    throw new Error('Destino de configuração inválido.');
  }
  const filters: Record<string, Electron.FileFilter[]> = {
    wav: [{ name: 'Áudio WAV', extensions: ['wav'] }],
    json: [{ name: 'Arquivos JSON', extensions: ['json'] }],
    txt: [{ name: 'Textos', extensions: ['txt'] }],
    exe: process.platform === 'win32' ? [{ name: 'Executável Windows', extensions: ['exe'] }] : [],
    any: [],
  };
  const filter = filters[kind] ?? [];
  const result = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    ...(filter.length ? { filters: filter } : {}),
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const picked = result.filePaths[0];
  if (!pathFieldOk(picked) || !path.isAbsolute(picked)) {
    throw new Error('Caminho inválido.');
  }
  config = { ...config, [target]: picked };
  persistConfig();
  return picked;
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
  config = { ...config, outDir: picked };
  persistConfig();
  return picked;
}

async function serverStart(input: Input) {
  const model = trimmed(input.model);
  if (!model) throw new Error('Escolha um modelo para iniciar.');
  const client = makeClient();
  await ensureLauncher(client, config.launcherExe, spawnDetached, LAUNCH_TIMEOUT_MS);
  await client.start(model);
  return client.state();
}

async function serverStop() {
  const client = makeClient();
  await ensureLauncher(client, config.launcherExe, spawnDetached, LAUNCH_TIMEOUT_MS);
  await client.stop();
  return client.state();
}

async function generate(input: Input): Promise<RunnerResult[]> {
  if (runner?.busy) throw new Error('Já existe uma geração em andamento.');
  const ref = resolveRef();
  if (!ref) throw new Error('Escolha a voz de referência nas Configurações.');
  if (!config.exe || !config.model || !config.tokenizer) {
    throw new Error('Configure o higgs_cli, o modelo e o tokenizador nas Configurações.');
  }
  if (!config.outDir) throw new Error('Escolha a pasta de saída.');

  const jobs = normalizeJobs(input);
  if (jobs.length === 0) throw new Error('Nada para gerar.');

  const used = new Set<string>();
  const runnerJobs: RunnerJob[] = [];
  for (const job of jobs) {
    const base = safeName(job.name);
    let out = path.join(config.outDir, base + '.wav');
    let n = 2;
    while (used.has(out.toLowerCase())) {
      out = path.join(config.outDir, `${base}-${n++}.wav`);
    }
    used.add(out.toLowerCase());
    runnerJobs.push({ name: job.name, text: job.text, ref, out });
  }

  const active = new Runner({
    exe: config.exe,
    model: config.model,
    tokenizer: config.tokenizer,
    cacheDir: cacheDir(),
  });
  runner = active;

  const client = makeClient();
  generationClient = client;
  try {
    await ensureLauncher(client, config.launcherExe, spawnDetached, LAUNCH_TIMEOUT_MS);
    return await withGpuFree(
      client,
      () =>
        active.run(runnerJobs, (progress: RunnerProgress) => {
          if (win && !win.isDestroyed()) win.webContents.send('progress', progress);
        }),
      config.after,
    );
  } finally {
    if (generationClient === client) generationClient = undefined;
    if (runner === active) runner = undefined;
  }
}

function cancel(): { busy: boolean } {
  runner?.cancel();
  generationClient?.abort();
  return { busy: Boolean(runner?.busy) };
}

function readAudio(input: Input): { data: Buffer; mime: string } {
  const file = allowedPath(input.path);
  if (path.extname(file).toLowerCase() !== '.wav') {
    throw new Error('Apenas arquivos WAV são aceitos.');
  }
  return { data: fs.readFileSync(file), mime: 'audio/wav' };
}

async function saveWav(input: Input): Promise<string | null> {
  if (!win) throw new Error('Janela indisponível.');
  const source = allowedPath(input.path);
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

function handlers(): Record<string, (input: Input) => unknown> {
  return {
    state: () => appState(),
    'save-config': (input) => saveConfig(input),
    estimate: (input) => estimate(typeof input.text === 'string' ? input.text : ''),
    'choose-file': (input) => chooseFile(input),
    'choose-texts': () => chooseTexts(),
    'choose-out-dir': () => chooseOutDir(),
    'server-start': (input) => serverStart(input),
    'server-stop': () => serverStop(),
    generate: (input) => generate(input),
    cancel: () => cancel(),
    'read-audio': (input) => readAudio(input),
    'save-wav': (input) => saveWav(input),
  };
}

function isMainWindow(event: Electron.IpcMainInvokeEvent): boolean {
  if (!win || win.isDestroyed()) return false;
  const contents = win.webContents;
  return event.sender === contents && event.senderFrame === contents.mainFrame;
}

function registerHandlers(): void {
  for (const [channel, handle] of Object.entries(handlers())) {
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

function createWindow(): void {
  win = new BrowserWindow({
    width: 980,
    height: 840,
    minWidth: 720,
    minHeight: 560,
    title: 'Voz',
    autoHideMenuBar: true,
    backgroundColor: '#0e151a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  win.on('closed', () => {
    win = undefined;
  });
  void win.loadFile(path.join(__dirname, 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  void app.whenReady().then(() => {
    config = readConfig();
    try {
      pruneCache(cacheDir(), 7);
    } catch {
      /* cache inacessível: ignora */
    }
    registerHandlers();
    createWindow();
    app.on('activate', () => {
      if (!win) createWindow();
    });
  });
}
