import * as path from 'path';
import { type DefaultPaths } from './tts';
import { defaultPython, isEngineId, type EngineId } from './engines';
import { clampZoom } from './zoom';
import { defaultWhisperPaths, defaultWhisperServerPath, type WhisperDevice, type WhisperLang } from './whisper';

export type VoiceKind = 'padrao' | 'alternativa' | 'outro';

/** Configuração persistida em `config.json` no perfil do usuário. */
export interface Config {
  exe: string;
  model: string;
  tokenizer: string;
  outDir: string;
  /** Python do worker dos motores locais (Chatterbox/Qwen/Kokoro). */
  python: string;
  /** Voz escolhida: id de `listVoices`, `outro` ou `own` (voz própria). */
  voice: string;
  voiceOutro: string;
  /** Motores marcados; vazio = padrão conforme o probe. */
  engines: EngineId[];
  /** Verifica atualizações ao abrir e uma vez por dia. */
  updateCheck: boolean;
  /** Executável `whisper-cli` do whisper.cpp (aba Transcrever). */
  whisperExe: string;
  /** Modelo `ggml-*.bin` do Whisper (aba Transcrever). */
  whisperModel: string;
  /** Executável `whisper-server` do whisper.cpp (ditado). */
  whisperServer: string;
  /** Pacote `.tar.gz` do Common Voice (navegador de vozes). */
  commonVoiceArchive: string;
  /** Idioma da transcrição: português fixo ou detecção automática. */
  whisperLang: WhisperLang;
  /** Gera também o `.srt` além do `.txt`. */
  whisperSrt: boolean;
  /** Onde o Whisper roda: GPU (padrão) ou CPU. */
  whisperDevice: WhisperDevice;
  /** Atalho global que inicia/para o ditado (accelerator do Electron). */
  dictateShortcut: string;
  /** Cola o texto ditado no app em uso quando o Voz não está em foco. */
  dictatePaste: boolean;
  /** O assistente "Preparar motores" já foi aberto e fechado uma vez. */
  setupSeen: boolean;
  /** Zoom da janela no desktop (1 = 100%). */
  zoom: number;
}

/**
 * Campos de caminho: só o processo principal os define, a partir de diálogos
 * nativos. Nunca são aceitos por valor vindo do renderizador.
 */
export const PATH_FIELDS = [
  'exe',
  'model',
  'tokenizer',
  'outDir',
  'voiceOutro',
  'python',
  'whisperExe',
  'whisperModel',
  'whisperServer',
  'commonVoiceArchive',
] as const;

export type PathField = (typeof PATH_FIELDS)[number];

const PATH_FIELD_SET = new Set<string>(PATH_FIELDS);
const VOICE_ID = /^[a-z0-9][a-z0-9:_-]{0,119}$/i;

export function trimmed(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

/** Voz aceitável: um id curto e seguro (nunca um caminho). */
export function readVoice(raw: unknown): string | undefined {
  const value = trimmed(raw);
  if (!value || !VOICE_ID.test(value)) return undefined;
  return value;
}

/** Idioma da transcrição aceitável: `pt` ou `auto`; outra coisa é ignorada. */
export function readWhisperLang(raw: unknown): WhisperLang | undefined {
  const value = trimmed(raw);
  if (value === 'pt' || value === 'auto') return value;
  return undefined;
}

/** Onde o Whisper roda: `gpu` ou `cpu`; outra coisa é ignorada. */
export function readWhisperDevice(raw: unknown): WhisperDevice | undefined {
  const value = trimmed(raw);
  if (value === 'gpu' || value === 'cpu') return value;
  return undefined;
}

/**
 * Atalho do ditado aceitável: um accelerator do Electron com pelo menos um
 * modificador (senão o Voz capturaria a digitação comum, ex.: uma tecla "A").
 * Outra coisa é ignorada e vale o padrão.
 */
const DICTATE_SHORTCUT = /^(?=.*(?:Control|Ctrl|Alt|Shift|Super|Command|Cmd|AltGr))[A-Za-z0-9+]{2,48}$/;

export function readDictateShortcut(raw: unknown): string | undefined {
  const value = trimmed(raw);
  if (!value || !DICTATE_SHORTCUT.test(value)) return undefined;
  return value;
}

/** Lista de motores aceitável: só ids conhecidos, sem repetição. */
export function readEngines(raw: unknown): EngineId[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: EngineId[] = [];
  for (const item of raw) {
    if (isEngineId(item) && !out.includes(item)) out.push(item);
  }
  return out;
}

/** `true` se o caminho é a raiz de um volume (ex.: `C:\` ou `/`). */
export function isVolumeRoot(target: string): boolean {
  const resolved = path.resolve(target);
  return resolved === path.parse(resolved).root;
}

/** Caminho de arquivo aceitável: vazio (não definido) ou absoluto. */
export function pathFieldOk(value: string): boolean {
  return value === '' || path.isAbsolute(value);
}

/** Pasta de saída aceitável: absoluta e que não seja a raiz de um volume. */
export function outDirOk(value: string): boolean {
  return value !== '' && path.isAbsolute(value) && !isVolumeRoot(value);
}

/** `true` se `target` é um campo de caminho conhecido. */
export function isPathField(target: string): target is PathField {
  return PATH_FIELD_SET.has(target);
}

/** Configuração padrão a partir dos caminhos do sistema. */
export function defaultConfig(
  defaults: DefaultPaths,
  documentsDir: string,
  platform: string = process.platform,
): Config {
  const whisper = defaultWhisperPaths(platform);
  return {
    exe: defaults.exe,
    model: defaults.model,
    tokenizer: defaults.tokenizer,
    outDir: path.join(documentsDir, 'Voz'),
    python: defaultPython(platform),
    voice: 'padrao',
    voiceOutro: '',
    engines: [],
    updateCheck: true,
    whisperExe: whisper.exe,
    whisperModel: whisper.model,
    whisperServer: defaultWhisperServerPath(platform),
    commonVoiceArchive: defaults.commonVoiceArchive,
    whisperLang: 'pt',
    whisperSrt: true,
    whisperDevice: 'cpu',
    dictateShortcut: 'Control+Alt+Space',
    dictatePaste: true,
    setupSeen: false,
    zoom: 1,
  };
}

/**
 * Lê a configuração gravada no disco: valida cada caminho (absoluto; a pasta
 * de saída não pode ser raiz de volume). Valor inválido volta ao padrão, em vez
 * de ser aceito. Campos de versões antigas (ex.: `launcherExe`, `apiUrl`,
 * `token`, `tokenFile`) são simplesmente ignorados.
 */
export function loadConfig(base: Config, raw: unknown): Config {
  if (!raw || typeof raw !== 'object') return base;
  const input = raw as Record<string, unknown>;
  const cfg: Config = { ...base };

  for (const key of PATH_FIELDS) {
    const value = trimmed(input[key]);
    if (value === undefined) continue;
    if (key === 'outDir') {
      if (outDirOk(value)) cfg.outDir = value;
    } else if (pathFieldOk(value)) {
      cfg[key] = value;
    }
  }

  const voice = readVoice(input.voice);
  if (voice) cfg.voice = voice;

  const engines = readEngines(input.engines);
  if (engines) cfg.engines = engines;

  if (typeof input.updateCheck === 'boolean') cfg.updateCheck = input.updateCheck;

  const whisperLang = readWhisperLang(input.whisperLang);
  if (whisperLang) cfg.whisperLang = whisperLang;

  if (typeof input.whisperSrt === 'boolean') cfg.whisperSrt = input.whisperSrt;

  const whisperDevice = readWhisperDevice(input.whisperDevice);
  if (whisperDevice) cfg.whisperDevice = whisperDevice;

  const dictateShortcut = readDictateShortcut(input.dictateShortcut);
  if (dictateShortcut) cfg.dictateShortcut = dictateShortcut;

  if (typeof input.dictatePaste === 'boolean') cfg.dictatePaste = input.dictatePaste;

  if (typeof input.setupSeen === 'boolean') cfg.setupSeen = input.setupSeen;

  if (input.zoom !== undefined) cfg.zoom = clampZoom(input.zoom);

  return cfg;
}

/**
 * Aplica apenas os campos comuns vindos do renderizador (`save-config`): voz
 * escolhida, motores, a opção de atualização e as opções da transcrição. Campos
 * de caminho são ignorados de propósito — só o processo principal os define.
 */
export function applyCommon(base: Config, raw: unknown): Config {
  if (!raw || typeof raw !== 'object') return base;
  const input = raw as Record<string, unknown>;
  const cfg: Config = { ...base };

  const voice = readVoice(input.voice);
  if (voice) cfg.voice = voice;

  const engines = readEngines(input.engines);
  if (engines) cfg.engines = engines;

  if (typeof input.updateCheck === 'boolean') cfg.updateCheck = input.updateCheck;

  const whisperLang = readWhisperLang(input.whisperLang);
  if (whisperLang) cfg.whisperLang = whisperLang;

  if (typeof input.whisperSrt === 'boolean') cfg.whisperSrt = input.whisperSrt;

  const whisperDevice = readWhisperDevice(input.whisperDevice);
  if (whisperDevice) cfg.whisperDevice = whisperDevice;

  const dictateShortcut = readDictateShortcut(input.dictateShortcut);
  if (dictateShortcut) cfg.dictateShortcut = dictateShortcut;

  if (typeof input.dictatePaste === 'boolean') cfg.dictatePaste = input.dictatePaste;

  return cfg;
}
