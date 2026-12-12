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
import { defaultPaths, estimate, MAX_CHARS, splitText, type DefaultPaths } from './tts';
import {
  HiggsSynth,
  PySynth,
  Runner,
  pruneCache,
  type RunnerJob,
  type RunnerProgress,
  type RunnerResult,
  type Synth,
} from './runner';
import { PyWorker, type ProbeEngines } from './py_worker';
import { SessionLock, Transcriber, type TranscribeResult } from './transcriber';
import {
  ENGINES,
  TYPICAL_RTF,
  listVoices,
  offersOwnVoice,
  voiceLabel,
  type EngineId,
  type Voice,
} from './engines';
import { ensureExtracted, parseTrainTsv, type CvSpeaker } from './commonvoice';
import {
  MAX_CLIP_BYTES,
  cleanLabel,
  cleanText,
  extraFiles,
  freeExtraStem,
  isWav,
  safeClipPath,
  uniqueLabel,
} from './extras';
import {
  checkResources,
  checkWhisper,
  readRam,
  readVram,
  type RamInfo,
  type ResourceCheck,
  type VramInfo,
} from './resources';
import { parseArgs, type ParsedArgs } from './args';
import { whisperUnavailableReason, dictationMissing, WHISPER_DOWNLOADS, bundledWhisperPaths, withBundledWhisper } from './whisper';
import { WhisperServer } from './whisper-server';
import { pasteText, type ExecFileFn } from './paste';
import { RECIPES, type PyEngine } from './setup/catalog';
import { buildPlan, type DownloadItem } from './setup/plan';
import { downloadFile, hfRepoBytes, runProcess } from './setup/uv';
import { installEngines } from './setup/installer';
import { shouldSwitchPython } from './setup/switch';
import {
  applyCommon,
  defaultConfig,
  isPathField,
  loadConfig as mergeStoredConfig,
  outDirOk,
  pathFieldOk,
  readEngines,
  trimmed,
  type Config,
} from './config';
import {
  checkUpdate,
  fetchUpdate,
  lastInstall,
  launchVerifiedUpdate,
  version as appVersion,
  repository as updateRepository,
  type Update,
} from './updates';

type Input = Record<string, unknown>;

const CONFIG_FILE = 'config.json';
const CACHE_DIR = 'tts-cache';
const PROBE_TIMEOUT_MS = 30000;
const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const ENGINE_ORDER: EngineId[] = ['chatterbox', 'higgs', 'qwen', 'kokoro'];

let win: BrowserWindow | undefined;
let config: Config;
let runner: Runner | undefined;
let transcriber: Transcriber | undefined;
/** Servidor do Whisper sob demanda (ditado), reaproveitado entre ditados. */
let whisperServer: WhisperServer | undefined;
/** Assinatura do config que criou o servidor: mudou → sobe outro. */
let whisperServerKey = '';
/**
 * Encerramento em curso do servidor do Whisper. Enquanto não terminar, um novo
 * ditado espera, para nunca haver dois processos do Whisper ao mesmo tempo.
 */
let whisperServerClosing: Promise<void> | null = null;
/**
 * `true` a partir do início do encerramento do app: nenhuma carga nova do
 * servidor do Whisper pode começar, senão um ditado que esperava o `stop()`
 * anterior subiria outro processo órfão no meio do `shutdown`.
 */
let shuttingDown = false;
/**
 * Trava compartilhada de geração/transcrição: vale durante toda a operação,
 * incluindo a carga do motor e o encerramento (quando `runner.busy` é falso).
 */
const session = new SessionLock();
let generationCancelled = false;
let closeConfirmed = false;
let closeInFlight = false;
let quitReady = false;
let shutdownPromise: Promise<void> | undefined;
/** Modelo do Higgs informado por `--model`: só nesta sessão, sem gravar. */
let sessionModel: string | undefined;
let updateTimer: NodeJS.Timeout | undefined;
let currentUpdate: Update | undefined;
let verifiedAsset: { path: string; version: string; digest: string } | undefined;
/** Caminho do `ffmpeg` no PATH, resolvido uma única vez (`null` = ausente). */
let ffmpegPath: string | null | undefined;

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

interface EngineInfo {
  id: EngineId;
  label: string;
  resource: 'gpu' | 'cpu';
  ownVoice: boolean;
  available: boolean;
  reason: string | null;
  detail: string | null;
}

interface ProbeCache {
  python: string;
  engines: ProbeEngines | null;
  error: string | null;
}

let probeCache: ProbeCache | undefined;
let probeInFlight: Promise<void> | undefined;

/** Última medição de RAM/VRAM, com prazo curto para não repetir o PowerShell. */
const RESOURCES_TTL_MS = 5000;
let resourcesCache: { at: number; ram: RamInfo | null; vram: VramInfo | null } | undefined;
let resourcesInFlight: Promise<{ ram: RamInfo | null; vram: VramInfo | null }> | undefined;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function configFile(): string {
  return path.join(app.getPath('userData'), CONFIG_FILE);
}

function cacheDir(): string {
  return path.join(app.getPath('userData'), CACHE_DIR);
}

function dataDir(): string {
  return app.getPath('userData');
}

/** Extensões oferecidas no diálogo de escolha de áudio. */
const AUDIO_EXTS = ['wav', 'mp3', 'flac', 'ogg', 'm4a', 'mp4', 'opus', 'webm', 'aac'];

/**
 * Procura o `ffmpeg` no PATH (`where` no Windows, `which` nos demais) uma única
 * vez por sessão. Ausente devolve `null`, sem erro.
 */
function findFfmpeg(): string | null {
  if (ffmpegPath !== undefined) return ffmpegPath;
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const out = execFileSync(cmd, ['ffmpeg'], { encoding: 'utf8', windowsHide: true });
    ffmpegPath = out.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? null;
  } catch {
    ffmpegPath = null;
  }
  return ffmpegPath;
}

function baseDefaults(): DefaultPaths {
  return defaultPaths(process.platform);
}

function workerScript(): string {
  const root = app.isPackaged ? process.resourcesPath : app.getAppPath();
  return path.join(root, 'python', 'voz_worker.py');
}

/** Whisper embutido no instalador do Windows (null fora do pacote). */
function bundledWhisper(): { exe: string; server: string; model: string } | null {
  return app.isPackaged && process.platform === 'win32' ? bundledWhisperPaths(process.resourcesPath) : null;
}

function currentDefaults(): Config {
  const defaults = defaultConfig(baseDefaults(), app.getPath('documents'), process.platform);
  // Na primeira abertura, o Whisper embutido é o padrão (os caminhos antigos de
  // desenvolvimento só valem se o usuário os tiver gravado na config).
  const fresh = { ...defaults, whisperExe: '', whisperServer: '', whisperModel: '' };
  const bundled = withBundledWhisper(fresh, bundledWhisper(), fs.existsSync);
  return bundled === fresh ? defaults : bundled;
}

/** Lê a config do disco validando caminhos e o endereço loopback da API. */
function readConfig(): Config {
  const base = currentDefaults();
  try {
    return withBundledWhisper(
      mergeStoredConfig(base, JSON.parse(fs.readFileSync(configFile(), 'utf8'))),
      bundledWhisper(),
      fs.existsSync,
    );
  } catch {
    return base;
  }
}

function persistConfig(): void {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(config, null, 2), 'utf8');
}

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Sonda o Python (importlib) e guarda quais motores estão instalados. */
async function runProbe(python: string): Promise<void> {
  const worker = new PyWorker({ python, script: workerScript() });
  try {
    const engines = await withTimeout(
      worker.probe(),
      PROBE_TIMEOUT_MS,
      'O Python não respondeu no prazo ao verificar os motores.',
    );
    probeCache = { python, engines, error: null };
  } catch (err) {
    probeCache = { python, engines: null, error: message(err) };
  } finally {
    await worker.kill();
  }
  send('engines', engineInfos());
}

/** Inicia (uma vez) a sondagem do Python configurado. */
function ensureProbe(): void {
  if (!config.python) {
    probeCache = { python: '', engines: null, error: 'Python não configurado.' };
    return;
  }
  if (probeCache && probeCache.python === config.python) return;
  if (!probeInFlight) {
    probeInFlight = runProbe(config.python).finally(() => {
      probeInFlight = undefined;
    });
  }
}

/**
 * Disponibilidade de cada motor. `reason` é a razão curta e humana exibida na
 * tela; `detail` guarda o texto técnico (stderr e afins) para "Ver detalhes".
 */
function engineInfos(): EngineInfo[] {
  return ENGINE_ORDER.map((id) => {
    const meta = ENGINES[id];
    const base = {
      id,
      label: meta.label,
      resource: meta.resource,
      ownVoice: meta.ownVoice,
      detail: null as string | null,
    };
    if (id === 'higgs') {
      if (!config.exe || !higgsModel() || !config.tokenizer) {
        return { ...base, available: false, reason: 'Configure o higgs_cli em Configurações' };
      }
      return { ...base, available: true, reason: null };
    }
    if (!config.python) {
      return { ...base, available: false, reason: 'Configure o Python em Configurações' };
    }
    const probe = probeCache;
    if (!probe || probe.python !== config.python) {
      return { ...base, available: false, reason: 'Verificando o Python…' };
    }
    if (probe.error) {
      return { ...base, available: false, reason: 'Python não pôde iniciar o motor', detail: probe.error };
    }
    const ok = Boolean(probe.engines && probe.engines[id as keyof ProbeEngines]);
    return { ...base, available: ok, reason: ok ? null : 'Pacote não instalado no Python' };
  });
}

function availableIds(): EngineId[] {
  return engineInfos().filter((info) => info.available).map((info) => info.id);
}

/** Motores padrão quando nada está marcado: Chatterbox se houver, senão Higgs. */
function defaultEngines(): EngineId[] {
  const available = availableIds();
  if (available.includes('chatterbox')) return ['chatterbox'];
  if (available.includes('higgs')) return ['higgs'];
  return available.slice(0, 1);
}

function effectiveEngines(): EngineId[] {
  return config.engines.length ? config.engines : defaultEngines();
}

function voicesDir(): string {
  const padrao = baseDefaults().voices.padrao;
  return padrao ? path.dirname(padrao) : '';
}

function voiceList() {
  return listVoices(voicesDir());
}

// --- Navegador de vozes (Common Voice) ---

interface CvIndex {
  archive: string;
  folder: string;
  speakers: CvSpeaker[];
}
let cvIndex: { archive: string; promise: Promise<CvIndex> } | null = null;

type CvIndexResult = { ok: true; speakers: CvSpeaker[] } | { ok: false; error: string };

function loadCvIndex(): Promise<CvIndex> {
  const archive = config.commonVoiceArchive;
  if (!archive || !fs.existsSync(archive)) {
    return Promise.reject(
      new Error(
        `Arquivo do Common Voice não encontrado: ${archive || '(vazio)'}. Indique-o nas Configurações.`,
      ),
    );
  }
  if (cvIndex && cvIndex.archive === archive) return cvIndex.promise;
  const promise = (async (): Promise<CvIndex> => {
    const folder = await ensureExtracted(archive, path.join(app.getPath('userData'), 'commonvoice'));
    const speakers = parseTrainTsv(fs.readFileSync(path.join(folder, 'train.tsv'), 'utf8'));
    return { archive, folder, speakers };
  })();
  const entry = { archive, promise };
  cvIndex = entry;
  promise.catch(() => {
    if (cvIndex === entry) cvIndex = null;
  });
  return promise;
}

async function cvIndexHandler(): Promise<CvIndexResult> {
  try {
    const index = await loadCvIndex();
    return { ok: true, speakers: index.speakers };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}

function toBuffer(value: unknown): Buffer | null {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

async function cvClip(input: Input): Promise<Buffer> {
  const index = await loadCvIndex();
  const speaker = index.speakers.find((s) => s.id === input.speakerId);
  const clip = speaker?.clips.find((c) => c.path === input.path);
  if (!clip) throw new Error('Trecho não encontrado no índice.');
  const file = safeClipPath(path.join(index.folder, 'clips'), clip.path);
  if (!file) throw new Error('Caminho de trecho inválido.');
  if (fs.statSync(file).size > MAX_CLIP_BYTES) throw new Error('Trecho grande demais.');
  return fs.readFileSync(file);
}

function writeLabel(jsonFile: string, label: string, extra: Record<string, unknown> = {}): void {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>;
  } catch {
    // Sem json válido: cria um novo.
  }
  fs.writeFileSync(jsonFile, JSON.stringify({ ...data, ...extra, label }, null, 2), 'utf8');
}

async function cvAddVoice(input: Input): Promise<Voice> {
  const speakerId = typeof input.speakerId === 'string' ? input.speakerId : '';
  if (!/^[a-z0-9]{1,12}$/.test(speakerId)) throw new Error('Locutor inválido.');
  const wav = toBuffer(input.wav);
  if (!wav || !isWav(wav)) throw new Error('Áudio inválido: é preciso um WAV de até 20 MB.');
  const text = cleanText(input.text);
  const index = await loadCvIndex();
  const speaker = index.speakers.find((s) => s.id === speakerId);
  if (!speaker) throw new Error('Locutor não encontrado no índice do Common Voice.');

  const dir = voicesDir();
  if (!dir) throw new Error('Pasta de vozes não encontrada.');
  const extrasDir = path.join(dir, 'extras');
  fs.mkdirSync(extrasDir, { recursive: true });
  const stem = freeExtraStem(speakerId, (s) => fs.existsSync(path.join(extrasDir, s + '.wav')));
  const files = extraFiles(dir, 'extra:' + stem);
  if (!files) throw new Error('Nome de voz inválido.');

  const taken = voiceList().map((v) => v.label);
  const wanted = cleanLabel(input.label);
  const label = wanted
    ? uniqueLabel(wanted, taken)
    : voiceLabel({ gender: speaker.gender, accent: speaker.accent }, taken);

  try {
    fs.writeFileSync(files.wav, wav, { flag: 'wx' });
    fs.writeFileSync(files.txt, text, 'utf8');
    writeLabel(files.json, label, {
      client_id: speakerId,
      gender: speaker.gender,
      accent: speaker.accent,
      age: speaker.age,
    });
  } catch (err) {
    for (const file of [files.wav, files.txt, files.json]) fs.rmSync(file, { force: true });
    throw err;
  }
  const voice = voiceList().find((v) => v.id === 'extra:' + stem);
  if (!voice) throw new Error('Não foi possível salvar a voz.');
  return voice;
}

function cvFiles(input: Input): { wav: string; txt: string; json: string } {
  const files = extraFiles(voicesDir(), typeof input.voiceId === 'string' ? input.voiceId : '');
  if (!files) throw new Error('Voz inválida.');
  return files;
}

function cvRenameVoice(input: Input): Voice[] {
  const files = cvFiles(input);
  if (!fs.existsSync(files.wav)) throw new Error('Voz não encontrada.');
  const wanted = cleanLabel(input.label);
  if (!wanted) throw new Error('Informe um nome para a voz.');
  const others = voiceList()
    .filter((v) => v.wav !== files.wav)
    .map((v) => v.label);
  writeLabel(files.json, uniqueLabel(wanted, others));
  return voiceList();
}

function cvRemoveVoice(input: Input): Voice[] {
  const files = cvFiles(input);
  for (const file of [files.wav, files.txt, files.json]) {
    if (fs.existsSync(file)) fs.rmSync(file);
  }
  return voiceList();
}

/** Modelo efetivo do Higgs: o `--model` da sessão tem prioridade sobre a config. */
function higgsModel(): string {
  return sessionModel ?? config.model;
}

/** Referência de voz do motor: WAV + transcrição (o Qwen usa o `.txt`). */
function resolveRef(
  engine: EngineId,
  engines: EngineId[],
): { ref: string | null; refText: string | null } {
  if (engine === 'kokoro') return { ref: null, refText: null };
  if (config.voice === 'own') {
    if (!offersOwnVoice(engines)) {
      throw new Error('A voz própria do modelo só vale quando só o Chatterbox está marcado.');
    }
    return { ref: null, refText: null };
  }
  if (config.voice === 'outro') {
    if (!config.voiceOutro) throw new Error('Escolha o WAV da voz nas Configurações.');
    return { ref: config.voiceOutro, refText: null };
  }
  const found = voiceList().find((voice) => voice.id === config.voice);
  if (!found) throw new Error('A voz escolhida não está mais disponível.');
  return { ref: found.wav, refText: found.refText };
}

function engineModel(engine: EngineId): string {
  return engine === 'higgs' ? higgsModel() : engine;
}

function makeSynth(engine: EngineId): Synth {
  if (engine === 'higgs') {
    return new HiggsSynth({ exe: config.exe, model: higgsModel(), tokenizer: config.tokenizer });
  }
  return new PySynth(new PyWorker({ python: config.python, script: workerScript() }), engine);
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

/**
 * Quantos trechos um job realmente gera: zero quando o texto é vazio ou passa
 * do limite (o `Runner` pula esses casos sem reportar progresso).
 */
function jobChunks(text: string): number {
  if (!text.replace(/^\uFEFF/, '').trim()) return 0;
  if (text.length > MAX_CHARS) return 0;
  return splitText(text).reduce((total, paragraph) => total + paragraph.length, 0);
}

/** Motores marcados: os informados na tela ou, sem eles, os efetivos. */
function selectedEngines(input: Input): EngineId[] {
  const requested = readEngines(input.engines);
  return requested && requested.length ? requested : effectiveEngines();
}

/**
 * Lê RAM e VRAM (com cache de 5 s para não repetir o PowerShell) e compara com
 * os motores marcados. `vram` é assíncrono; a leitura nunca bloqueia a geração.
 */
async function readRawResources(): Promise<{ ram: RamInfo | null; vram: VramInfo | null }> {
  if (resourcesCache && Date.now() - resourcesCache.at < RESOURCES_TTL_MS) {
    return { ram: resourcesCache.ram, vram: resourcesCache.vram };
  }
  if (!resourcesInFlight) {
    resourcesInFlight = (async () => {
      const ram = readRam();
      const vram = await readVram();
      resourcesCache = { at: Date.now(), ram, vram };
      return { ram, vram };
    })().finally(() => {
      resourcesInFlight = undefined;
    });
  }
  return resourcesInFlight;
}

/** Estado de memória para a tela: RAM/VRAM medidos e o diagnóstico dos motores. */
async function resourceState(input: Input) {
  const engines = selectedEngines(input);
  const { ram, vram } = await readRawResources();
  return { ram, vram, engines, check: mergeChecks(checkResources(engines, ram, vram), checkWhisper(ram, vram, config.whisperDevice)) };
}

/** Junta dois diagnósticos num só, mantendo o pior nível e todas as mensagens. */
function mergeChecks(a: ResourceCheck, b: ResourceCheck): ResourceCheck {
  const rank = { ok: 0, atencao: 1, insuficiente: 2 } as const;
  const level = rank[a.level] >= rank[b.level] ? a.level : b.level;
  return { level, mensagens: [...a.mensagens, ...b.mensagens] };
}

/**
 * Razão pela qual a transcrição está indisponível, ou `null` quando o
 * `whisper-cli` e o modelo existem no disco. Vazios ou apontando para arquivo
 * inexistente viram razão curta e humana exibida na tela.
 */
function whisperUnavailable(): string | null {
  return whisperUnavailableReason(config.whisperExe, config.whisperModel, fs.existsSync);
}

/** Assinatura dos campos que definem o servidor: modelo, idioma, exe e device. */
function whisperServerKeyOf(): string {
  return [config.whisperServer, config.whisperModel, config.whisperLang, config.whisperDevice].join(
    '\u0000',
  );
}

/** Motivo devolvido quando uma carga nova é pedida já durante o fechamento. */
const WHISPER_SHUTTING_DOWN = 'O Voz está encerrando.';

/**
 * Devolve o servidor do Whisper, criando-o sob demanda. Se algum campo que o
 * define mudou (ex.: trocar GPU↔CPU, outro modelo), encerra o antigo — e AGUARDA
 * o término — antes de o próximo ditado subir com os argumentos novos.
 */
async function ensureWhisperServer(): Promise<WhisperServer> {
  // Encerramento do app em curso: não subir nada novo, senão nasce um órfão.
  if (shuttingDown) throw new Error(WHISPER_SHUTTING_DOWN);
  // Serializa com um encerramento em curso: se um servidor está sendo fechado
  // (troca de GPU↔CPU, saída), espera ele terminar antes de subir outro — dois
  // processos do Whisper não podem coexistir.
  if (whisperServerClosing) await whisperServerClosing;
  // A espera pode terminar já com o app fechando: confere antes de continuar.
  if (shuttingDown) throw new Error(WHISPER_SHUTTING_DOWN);
  const key = whisperServerKeyOf();
  let server = whisperServer;
  if (server && whisperServerKey !== key) {
    await closeWhisperServer();
    if (shuttingDown) throw new Error(WHISPER_SHUTTING_DOWN);
    server = undefined;
  }
  if (!server) {
    // Um encerramento que começou em paralelo (ex.: salvar a troca de device)
    // precisa ter terminado antes de subir o novo.
    if (whisperServerClosing) await whisperServerClosing;
    if (shuttingDown) throw new Error(WHISPER_SHUTTING_DOWN);
    server = whisperServer;
    if (!server) {
      whisperServerKey = key;
      server = new WhisperServer({
        exe: config.whisperServer,
        model: config.whisperModel,
        lang: config.whisperLang,
        device: config.whisperDevice,
      });
      whisperServer = server;
    }
  }
  return server;
}

/** Encerra o servidor do Whisper, se estiver aberto. */
async function closeWhisperServer(): Promise<void> {
  const server = whisperServer;
  whisperServer = undefined;
  whisperServerKey = '';
  if (!server) {
    // Já há um encerramento em curso: espera ele em vez de dar por encerrado.
    if (whisperServerClosing) await whisperServerClosing;
    return;
  }
  const closing = server.stop();
  whisperServerClosing = closing;
  try {
    await closing;
  } finally {
    if (whisperServerClosing === closing) whisperServerClosing = null;
  }
}

/**
 * Encerra o servidor do Whisper quando a config que o define mudou desde
 * `before` (ex.: trocar GPU↔CPU nas Configurações). Sem isto, o servidor
 * antigo continuaria segurando a VRAM e só seria liberado no próximo ditado.
 */
async function closeWhisperServerIfChanged(before: string): Promise<void> {
  if (whisperServer && whisperServerKeyOf() !== before) await closeWhisperServer();
}

async function appState() {
  ensureProbe();
  const whisperReason = whisperUnavailable();
  return {
    version: appVersion,
    config,
    defaults: baseDefaults(),
    engines: engineInfos(),
    selectedEngines: effectiveEngines(),
    voices: voiceList(),
    resources: await resourceState({}),
    busy: Boolean(runner?.busy),
    platform: process.platform,
    maxChars: MAX_CHARS,
    whisper: { available: whisperReason === null, reason: whisperReason },
    dictate: {
      shortcut: config.dictateShortcut,
      registered: dictateShortcutRegistered,
      paste: config.dictatePaste,
      warning: shortcutWarning(config.dictateShortcut, dictateShortcutRegistered),
    },
  };
}

/** `save-config` só aceita campos comuns; caminhos são ignorados. */
async function saveConfig(input: Input): Promise<Config> {
  const before = whisperServerKeyOf();
  const beforeShortcut = config.dictateShortcut;
  config = applyCommon(config, input);
  persistConfig();
  ensureProbe();
  // Trocar o atalho do ditado re-registra o global (e avisa se estiver em uso).
  if (config.dictateShortcut !== beforeShortcut) applyDictateShortcut();
  // Trocar idioma/device (ou qualquer campo do servidor) com o servidor aberto
  // encerra o antigo e AGUARDA o término, em vez de deixá-lo segurando a VRAM.
  await closeWhisperServerIfChanged(before);
  return config;
}

/**
 * Diálogo nativo de arquivo. O caminho escolhido é gravado pelo processo
 * principal no campo indicado por `target` (`exe`, `model`, `tokenizer`,
 * `python` ou `voiceOutro`); o renderizador nunca envia o valor do caminho,
 * apenas o destino.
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
  const picked = result.filePaths[0];
  if (!pathFieldOk(picked) || !path.isAbsolute(picked)) {
    throw new Error('Caminho inválido.');
  }
  const before = whisperServerKeyOf();
  config = { ...config, [target]: picked };
  persistConfig();
  if (target === 'python') ensureProbe();
  // Trocar o executável/modelo do Whisper pelo diálogo também reinicia o servidor.
  await closeWhisperServerIfChanged(before);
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
  config = { ...config, outDir: picked };
  persistConfig();
  return picked;
}

/**
 * Gera os WAVs para cada motor marcado, em sequência: motor por motor, arquivo
 * por arquivo, trecho por trecho — nunca dois ao mesmo tempo. A parte de um
 * motor Python é descarregada (worker encerrado) antes do próximo.
 */
async function generate(input: Input): Promise<RunnerResult[]> {
  if (transcriber?.busy) throw new Error('Aguarde a transcrição terminar.');
  if (session.busy) throw new Error('Já existe uma geração em andamento.');
  if (!config.outDir) throw new Error('Escolha a pasta de saída.');

  const infos = engineInfos();
  const requested = readEngines(input.engines) ?? config.engines;
  const engines = requested.length ? requested : defaultEngines();
  if (engines.length === 0) {
    throw new Error('Nenhum motor disponível. Configure o Python ou o Higgs nas Configurações.');
  }
  for (const id of engines) {
    const info = infos.find((item) => item.id === id);
    if (!info || !info.available) {
      throw new Error(`Motor ${ENGINES[id].label} indisponível: ${info?.reason ?? 'indisponível'}.`);
    }
  }

  const jobs = normalizeJobs(input);
  if (jobs.length === 0) throw new Error('Nada para gerar.');

  const ignoreCache = input.regenerate === true;

  if (
    JSON.stringify(config.engines) !== JSON.stringify(engines)
  ) {
    config = { ...config, engines };
    persistConfig();
  }

  // Uma voz por motor (o Qwen usa a transcrição do `.txt` como ref_text).
  const refs = new Map<EngineId, { ref: string | null; refText: string | null }>();
  for (const engine of engines) refs.set(engine, resolveRef(engine, engines));

  const multi = engines.length > 1;
  const used = new Set<string>();
  const engineJobs = new Map<EngineId, RunnerJob[]>();
  for (const engine of engines) {
    const list: RunnerJob[] = [];
    for (const job of jobs) {
      const base = safeName(job.name);
      const suffix = multi ? '-' + engine : '';
      let out = path.join(config.outDir, base + suffix + '.wav');
      let n = 2;
      while (used.has(out.toLowerCase())) {
        out = path.join(config.outDir, `${base}${suffix}-${n++}.wav`);
      }
      used.add(out.toLowerCase());
      const voice = refs.get(engine)!;
      list.push({
        name: base + suffix,
        text: job.text,
        ref: voice.ref,
        refText: voice.refText,
        out,
      });
    }
    engineJobs.set(engine, list);
  }

  generationCancelled = false;
  const results: RunnerResult[] = [];

  // Plano da fita de trechos: quantos trechos cada motor gera na sequência.
  const enginePlans = engines.map((engine) =>
    (engineJobs.get(engine) ?? []).map((job) => jobChunks(job.text)),
  );
  const engineChunks = enginePlans.map((counts) => counts.reduce((sum, n) => sum + n, 0));
  const totalChunks = engineChunks.reduce((sum, n) => sum + n, 0);
  send('progress', {
    phase: 'plan',
    engineList: engines,
    engineChunks,
    totalChunks,
  });

  // Libera a GPU antes de gerar (só vale no modo GPU): o servidor do Whisper
  // não pode segurar a VRAM enquanto um motor de voz vai rodar.
  if (config.whisperDevice === 'gpu') await closeWhisperServer();

  // Segura a trava durante toda a operação: carga do motor, geração e
  // encerramento. Sem isso, `runner.busy` fica falso na carga/descarga e a
  // transcrição poderia começar em paralelo.
  if (!session.acquire('gerar')) throw new Error('Já existe uma geração em andamento.');
  try {
    for (let index = 0; index < engines.length; index++) {
      if (generationCancelled) break;
      const engine = engines[index];
      const engineLabel = ENGINES[engine].label;
      const synth = makeSynth(engine);
      const base = engineChunks.slice(0, index).reduce((sum, n) => sum + n, 0);
      // Avisa que o modelo deste motor está sendo carregado (worker Python).
      send('progress', {
        phase: 'loading',
        engine,
        engineLabel,
        engineIndex: index + 1,
        engines: engines.length,
        engineList: engines,
        engineChunks,
        totalChunks,
        doneChunks: base,
      });
      await synth.load?.();
      const active = new Runner({
        synth,
        model: engineModel(engine),
        engine,
        cacheDir: cacheDir(),
        ignoreCache,
      });
      runner = active;
      const fileCounts = enginePlans[index];
      const onProgress = (progress: RunnerProgress) => {
        let within = progress.chunk;
        for (let f = 0; f < progress.file - 1 && f < fileCounts.length; f++) within += fileCounts[f];
        const globalChunk = base + within;
        send('progress', {
          ...progress,
          phase: 'generating',
          engine,
          engineLabel,
          engineIndex: index + 1,
          engines: engines.length,
          engineList: engines,
          engineChunks,
          totalChunks,
          doneChunks: globalChunk - 1,
          currentChunk: globalChunk,
        });
      };
      try {
        results.push(...(await active.run(engineJobs.get(engine)!, onProgress)));
      } finally {
        // Aguarda o descarregamento do motor atual (encerra o worker Python ou
        // o higgs_cli) antes de iniciar o próximo.
        await synth.cancel();
        if (runner === active) runner = undefined;
      }
    }
    return results;
  } finally {
    runner = undefined;
    generationCancelled = false;
    session.release('gerar');
  }
}

/** Pede o cancelamento sem esperar: usado pelo botão Cancelar da tela. */
function cancel(): { busy: boolean } {
  generationCancelled = true;
  void runner?.cancel().catch(() => undefined);
  return { busy: Boolean(runner?.busy) };
}

/** Só arquivos de áudio absolutos e existentes entram na fila. */
function normalizeAudioFiles(input: Input): string[] {
  const list = Array.isArray(input.files) ? input.files : [];
  const files: string[] = [];
  for (const item of list) {
    const value = trimmed(item);
    if (!value || !path.isAbsolute(value)) continue;
    if (!fs.existsSync(value)) continue;
    files.push(value);
  }
  return files;
}

/**
 * Transcreve a fila de áudios com o `whisper-cli`. Nunca roda ao mesmo tempo que
 * a geração: recusa com "Aguarde a geração terminar." enquanto a trava de sessão
 * estiver ocupada (o que cobre a carga do motor e o encerramento). O progresso
 * vai ao renderizador pelo evento `transcribe-progress`.
 */
async function transcribe(input: Input): Promise<TranscribeResult[]> {
  if (session.busy) throw new Error('Aguarde a geração terminar.');
  if (transcriber?.busy) throw new Error('Já existe uma transcrição em andamento.');
  const indisponivel = whisperUnavailable();
  if (indisponivel) throw new Error(indisponivel);
  if (!config.outDir) throw new Error('Escolha a pasta de saída.');

  const files = normalizeAudioFiles(input);
  if (files.length === 0) throw new Error('Nada para transcrever.');

  // Libera a GPU antes de transcrever arquivos (só vale no modo GPU): o
  // servidor do Whisper não pode segurar a VRAM enquanto o `whisper-cli` roda.
  if (config.whisperDevice === 'gpu') await closeWhisperServer();

  if (!session.acquire('transcrever')) throw new Error('Aguarde a geração terminar.');
  const active = new Transcriber({
    exe: config.whisperExe,
    model: config.whisperModel,
    lang: config.whisperLang,
    srt: config.whisperSrt,
    device: config.whisperDevice,
    outDir: config.outDir,
    ffmpeg: findFfmpeg(),
  });
  transcriber = active;
  try {
    return await active.run(
      files.map((file) => ({ file })),
      (p) => send('transcribe-progress', p),
    );
  } finally {
    if (transcriber === active) transcriber = undefined;
    session.release('transcrever');
  }
}

/** Pede o cancelamento da transcrição sem esperar: usado pelo botão Cancelar. */
function transcribeCancel(): { busy: boolean } {
  void transcriber?.cancel().catch(() => undefined);
  return { busy: Boolean(transcriber?.busy) };
}

/**
 * Transcreve um WAV de ditado pelo `whisper-server` sob demanda. Adquire a
 * mesma trava de sessão de gerar/transcrever — e a libera no `finally` — para
 * que gerar ou transcrever arquivos não comece no meio da inferência. O
 * renderizador envia o WAV 16 kHz já pronto; aqui só vai ao servidor.
 */
async function dictateTranscribe(input: Input): Promise<{ text: string; elapsedSec: number }> {
  if (session.busy) throw new Error('Aguarde o término da geração ou transcrição.');
  const wav = input.wav;
  if (!(wav instanceof Uint8Array)) throw new Error('Áudio do ditado inválido.');
  if (!config.whisperServer || !fs.existsSync(config.whisperServer)) {
    throw new Error('Configure o whisper-server em Configurações.');
  }
  if (!config.whisperModel || !fs.existsSync(config.whisperModel)) {
    throw new Error('Configure o modelo do Whisper em Configurações.');
  }
  if (!session.acquire('transcrever')) {
    throw new Error('Aguarde o término da geração ou transcrição.');
  }
  try {
    const server = await ensureWhisperServer();
    return await server.transcribe(Buffer.from(wav));
  } finally {
    session.release('transcrever');
  }
}

/**
 * Cancela a geração e a transcrição e AGUARDA o fim dos processos filhos (worker
 * Python, higgs_cli ou whisper-cli) antes de continuar — inclusive na saída.
 */
async function cancelGeneration(): Promise<void> {
  generationCancelled = true;
  await Promise.all([
    runner ? runner.cancel() : Promise.resolve(),
    transcriber ? transcriber.cancel() : Promise.resolve(),
  ]);
}

/** Centraliza a saída: cancelar a geração e esperar os filhos, uma vez só. */
function shutdown(): Promise<void> {
  if (!shutdownPromise) {
    // Bloqueia novas cargas já aqui (síncrono): um ditado que esperava o stop()
    // anterior não pode subir outro servidor no meio do fechamento.
    shuttingDown = true;
    shutdownPromise = (async () => {
      await cancelGeneration();
      await closeWhisperServer();
      disposeDictate();
    })();
  }
  return shutdownPromise;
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

/**
 * Abre a pasta de saída no gerenciador de arquivos. Com `path`, seleciona o
 * arquivo indicado (quando existe); sem ele, abre a própria pasta.
 */
function openOutDir(input: Input): void {
  const raw = trimmed(input.path);
  if (raw) {
    const file = allowedPath(raw);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      shell.showItemInFolder(file);
      return;
    }
  }
  if (config.outDir) void shell.openPath(config.outDir);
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
  const accelerator = config.dictateShortcut;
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
      humanShortcut(config.dictateShortcut) + ' para parar',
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
  if (!text || !config.dictatePaste) return { status: 'skipped' };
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

// --- Assistente "Preparar motores" -------------------------------------------

const PY_ENGINES: PyEngine[] = ['chatterbox', 'qwen', 'kokoro'];
/** Assistente em curso (plano ou instalação), um por vez; cancelar aborta. */
let setupAbort: AbortController | undefined;
let setupInstalling = false;
/** Confirmações de download esperando resposta da janela, por id. */
const setupPending = new Map<number, (ok: boolean) => void>();
let setupNextId = 1;

function readPyEngines(raw: unknown): PyEngine[] {
  if (!Array.isArray(raw)) return [];
  return PY_ENGINES.filter((id) => raw.includes(id));
}

function setupRoot(): string {
  return app.getPath('userData');
}

function setupVenvPython(): string {
  const env = path.join(setupRoot(), 'python-env');
  return process.platform === 'win32' ? path.join(env, 'Scripts', 'python.exe') : path.join(env, 'bin', 'python');
}

/** Recusa todas as confirmações pendentes (cancelar ou fechar o diálogo). */
function rejectSetupPending(): void {
  for (const resolve of setupPending.values()) resolve(false);
  setupPending.clear();
}

async function setupPlan(input: Input): Promise<DownloadItem[]> {
  const engines = readPyEngines(input.engines);
  if (setupInstalling) throw new Error('Já há uma instalação em curso.');
  // O controlador nasce no plano: cancelar ou fechar já vale nesta fase.
  setupAbort?.abort();
  const abort = new AbortController();
  setupAbort = abort;
  try {
    const weights: Partial<Record<PyEngine, number | null>> = {};
    for (const id of engines) weights[id] = await hfRepoBytes(RECIPES[id].hfRepo, abort.signal);
    if (abort.signal.aborted) throw new Error('Instalação cancelada.');
    const uvDir = path.join(setupRoot(), 'uv');
    const haveUv = fs.existsSync(uvDir) && fs.readdirSync(uvDir).length > 0;
    return buildPlan(engines, { uv: haveUv, venv: fs.existsSync(setupVenvPython()), weights: {} }, { uv: null, weights });
  } catch (err) {
    if (setupAbort === abort) setupAbort = undefined;
    throw err;
  }
}

async function setupInstall(input: Input) {
  const engines = readPyEngines(input.engines);
  if (!engines.length) throw new Error('Marque pelo menos um motor.');
  if (setupInstalling) throw new Error('Já há uma instalação em curso.');
  // Usa o controlador do plano; se foi cancelado nessa fase, não instala.
  const abort = setupAbort ?? new AbortController();
  setupAbort = abort;
  if (abort.signal.aborted) {
    setupAbort = undefined;
    throw new Error('Instalação cancelada.');
  }
  if (session.busy) {
    setupAbort = undefined;
    throw new Error('Espere a geração ou a transcrição terminar.');
  }
  setupInstalling = true;
  try {
    // O que o Python atual já tinha: espera o probe dele terminar.
    ensureProbe();
    if (probeInFlight) await probeInFlight.catch(() => undefined);
    const probe = probeCache;
    const before = probe && probe.python === config.python && !probe.error ? probe.engines : null;
    if (abort.signal.aborted) throw new Error('Instalação cancelada.');
    const result = await installEngines(
      engines,
      setupRoot(),
      {
        signal: abort.signal,
        log: (line) => send('setup', { type: 'log', line }),
        progress: (p) => send('setup', { type: 'progress', ...p }),
        confirm: (item) =>
          new Promise<boolean>((resolve) => {
            if (abort.signal.aborted) return resolve(false);
            const id = setupNextId++;
            setupPending.set(id, resolve);
            send('setup', { type: 'confirm', id, item });
          }),
      },
      {
        run: runProcess,
        download: downloadFile,
        worker: (python) => new PyWorker({ python, script: workerScript(), idleMs: 0 }),
      },
    );
    // Só troca o Python se algum motor passou no teste e o atual não o tinha.
    let switched = false;
    if (shouldSwitchPython(before, result.tested) && config.python !== result.python) {
      config = { ...config, python: result.python };
      persistConfig();
      switched = true;
    }
    probeCache = undefined;
    ensureProbe();
    return { ...result, switched };
  } finally {
    rejectSetupPending();
    setupInstalling = false;
    if (setupAbort === abort) setupAbort = undefined;
  }
}

function setupCancel(): void {
  setupAbort?.abort();
  rejectSetupPending();
}

function setupConfirm(input: Input): void {
  const id = typeof input.id === 'number' ? input.id : -1;
  const resolve = setupPending.get(id);
  if (!resolve) return;
  setupPending.delete(id);
  resolve(input.ok === true);
}

function setupSeen(): void {
  if (config.setupSeen) return;
  config = { ...config, setupSeen: true };
  persistConfig();
}

/** O HiggsTTS.cpp não é público: só passos e links, sem download. */
function setupHiggsHelp(): { steps: string[]; links: string[] } {
  return {
    steps: [
      'O repositório do HiggsTTS.cpp ainda não é público: peça acesso.',
      'Compile o higgs_cli seguindo o README do repositório.',
      'Tenha o modelo .gguf e o tokenizador.',
      'Em Configurações, indique o higgs_cli, o modelo e o tokenizador.',
    ],
    links: ['https://github.com/valmorbida4-eng/HiggsTTS.cpp'],
  };
}

function handlers(): Record<string, (input: Input) => unknown> {
  return {
    state: () => appState(),
    resources: (input) => resourceState(input),
    'save-config': (input) => saveConfig(input),
    estimate: (input) => {
      const text = typeof input.text === 'string' ? input.text : '';
      const base = estimate(text);
      const requested = readEngines(input.engines) ?? [];
      const engines = requested.length ? requested : effectiveEngines();
      let minSec = 0;
      let maxSec = 0;
      for (const id of engines) {
        const range = TYPICAL_RTF[id];
        minSec += base.audioSec * range.min;
        maxSec += base.audioSec * range.max;
      }
      return { audioSec: base.audioSec, minSec: Math.round(minSec), maxSec: Math.round(maxSec) };
    },
    'choose-file': (input) => chooseFile(input),
    'choose-texts': () => chooseTexts(),
    'choose-audio': () => chooseAudio(),
    'choose-out-dir': () => chooseOutDir(),
    generate: (input) => generate(input),
    cancel: () => cancel(),
    transcribe: (input) => transcribe(input),
    'transcribe-cancel': () => transcribeCancel(),
    'dictate-check': () => dictationMissing(config.whisperServer, config.whisperModel, fs.existsSync),
    'open-whisper-download': (input) => {
      const url = input.item === 'model' ? WHISPER_DOWNLOADS.model : WHISPER_DOWNLOADS.server;
      void shell.openExternal(url);
    },
    'dictate-transcribe': (input) => dictateTranscribe(input),
    'dictate-state': (input) => dictateState(input),
    'dictate-result': (input) => dictateResult(input),
    'read-audio': (input) => readAudio(input),
    'save-wav': (input) => saveWav(input),
    'cv-index': () => cvIndexHandler(),
    'cv-clip': (input) => cvClip(input),
    'cv-add-voice': (input) => cvAddVoice(input),
    'cv-rename-voice': (input) => cvRenameVoice(input),
    'cv-remove-voice': (input) => cvRemoveVoice(input),
    'setup-state': () => {
      ensureProbe();
      const python = setupVenvPython();
      return { engines: engineInfos(), venv: fs.existsSync(python) ? python : null };
    },
    'setup-plan': (input) => setupPlan(input),
    'setup-confirm': (input) => setupConfirm(input),
    'setup-install': (input) => setupInstall(input),
    'setup-cancel': () => setupCancel(),
    'setup-seen': () => setupSeen(),
    'setup-higgs-help': () => setupHiggsHelp(),
    'open-out-dir': (input) => openOutDir(input),
    'show-item': (input) => {
      // Só abre no gerenciador de arquivos itens da pasta de saída ou do cache.
      const file = allowedPath(input.path);
      if (!fs.existsSync(file)) throw new Error('Arquivo não encontrado.');
      shell.showItemInFolder(file);
    },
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

/** Verifica atualizações (ao abrir e uma vez por dia) se a opção estiver ligada. */
async function autoCheckUpdate(): Promise<void> {
  if (!config.updateCheck) return;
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

/** "Aberto pelo launcher: Higgs (modelo higgs-v3-tts-q8_0.gguf)" para o aviso da tela. */
function describeLaunchArgs(engines: EngineId[] | null, model: string | null): string | null {
  const labels = (engines ?? []).map((id) => ENGINES[id].label).join(', ');
  const file = model ? path.basename(model) : '';
  let detail: string;
  if (labels && file) detail = `${labels} (modelo ${file})`;
  else if (labels) detail = labels;
  else if (file) detail = `modelo ${file}`;
  else return null;
  return 'Aberto pelo launcher: ' + detail;
}

/**
 * Aplica os argumentos de linha de comando (`--engine`/`--model`) à sessão.
 * Motores conhecidos e disponíveis são marcados na tela; id desconhecido ou
 * indisponível gera aviso e não altera a seleção. O modelo do Higgs vale só
 * nesta sessão (nunca é gravado). Avisa na tela que o Voz foi aberto pelo
 * launcher e traz a janela para frente.
 */
async function applyArgs(parsed: ParsedArgs): Promise<void> {
  if (!config) return;
  const warnings = [...parsed.warnings];
  let engines: EngineId[] | null = null;

  if (parsed.model) {
    sessionModel = parsed.model;
    if (!engineInfos().find((info) => info.id === 'higgs')?.available) {
      warnings.push('O modelo informado (--model) só se aplica ao Higgs, que está indisponível.');
    }
  }

  if (parsed.engines.length || parsed.unknown.length) {
    ensureProbe();
    if (probeInFlight) await probeInFlight.catch(() => undefined);
    const available = new Set(availableIds());
    const unavailable = parsed.engines.filter((id) => !available.has(id));
    if (parsed.unknown.length || unavailable.length) {
      for (const id of unavailable) {
        const info = engineInfos().find((item) => item.id === id);
        warnings.push(`Motor ${ENGINES[id].label} indisponível${info?.reason ? ': ' + info.reason : '.'}`);
      }
    } else if (parsed.engines.length) {
      config = { ...config, engines: parsed.engines };
      engines = parsed.engines;
    }
  }

  const announcement = describeLaunchArgs(engines, parsed.model);
  send('args', { engines, warnings, announcement });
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
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  // Microfone (ditado) e escrita na área de transferência (Copiar) liberados só
  // para a própria janela do Voz; qualquer outra origem ou permissão é negada.
  // No Electron 45.4.1, `navigator.clipboard.writeText` pede `clipboard-read`
  // (além do `clipboard-sanitized-write` de outras versões); liberar os dois
  // nomes mantém o Copiar funcionando sem abrir a permissão a outras origens.
  const permissionAllowed = (contents: Electron.WebContents | null, permission: string): boolean =>
    Boolean(
      win &&
        !win.isDestroyed() &&
        contents === win.webContents &&
        (permission === 'media' ||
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
    config = readConfig();
    try {
      pruneCache(cacheDir(), 7);
    } catch {
      /* cache inacessível: ignora */
    }
    registerHandlers();
    await createWindow();
    applyDictateShortcut();
    ensureProbe();
    scheduleUpdates();
    void applyArgs(parseArgs(process.argv));
    app.on('activate', () => {
      if (!win) void createWindow();
    });
  });
}
