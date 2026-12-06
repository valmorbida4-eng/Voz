import * as path from 'path';
import { type DefaultPaths } from './tts';
import { validateApiUrl, type AfterChoice } from './launcher';

export type VoiceKind = 'padrao' | 'alternativa' | 'outro';

/** Configuração persistida em `config.json` no perfil do usuário. */
export interface Config {
  exe: string;
  model: string;
  tokenizer: string;
  launcherExe: string;
  apiUrl: string;
  token: string;
  tokenFile: string;
  outDir: string;
  voice: VoiceKind;
  voiceOutro: string;
  after: AfterChoice;
}

export const DEFAULT_API = 'http://127.0.0.1:8787';

/**
 * Campos de caminho: só o processo principal os define, a partir de diálogos
 * nativos. Nunca são aceitos por valor vindo do renderizador.
 */
export const PATH_FIELDS = [
  'exe',
  'model',
  'tokenizer',
  'launcherExe',
  'tokenFile',
  'outDir',
  'voiceOutro',
] as const;

export type PathField = (typeof PATH_FIELDS)[number];

const PATH_FIELD_SET = new Set<string>(PATH_FIELDS);
const VOICES = new Set<VoiceKind>(['padrao', 'alternativa', 'outro']);

export function trimmed(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

/** Valida a escolha de fim vinda da interface. */
export function readAfter(raw: unknown): AfterChoice | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const input = raw as Record<string, unknown>;
  const mode = trimmed(input.mode);
  if (mode !== 'stop' && mode !== 'same' && mode !== 'other') return undefined;
  const model = trimmed(input.model);
  return mode === 'other' && model ? { mode, model } : { mode };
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
export function defaultConfig(defaults: DefaultPaths, documentsDir: string): Config {
  return {
    exe: defaults.exe,
    model: defaults.model,
    tokenizer: defaults.tokenizer,
    launcherExe: defaults.launcherExe,
    apiUrl: DEFAULT_API,
    token: '',
    tokenFile: defaults.tokenFile,
    outDir: path.join(documentsDir, 'Voz'),
    voice: 'padrao',
    voiceOutro: '',
    after: { mode: 'stop' },
  };
}

/**
 * Lê a configuração gravada no disco: valida cada caminho (absoluto; a pasta
 * de saída não pode ser raiz de volume) e o endereço da API (loopback). Valor
 * inválido volta ao padrão, em vez de ser aceito.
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

  const token = trimmed(input.token);
  if (token !== undefined) cfg.token = token;

  const voice = trimmed(input.voice);
  if (voice && VOICES.has(voice as VoiceKind)) cfg.voice = voice as VoiceKind;

  const after = readAfter(input.after);
  if (after) cfg.after = after;

  const api = trimmed(input.apiUrl);
  if (api === undefined) {
    cfg.apiUrl = DEFAULT_API;
  } else {
    try {
      cfg.apiUrl = validateApiUrl(api);
    } catch {
      cfg.apiUrl = DEFAULT_API;
    }
  }
  return cfg;
}

/**
 * Aplica apenas os campos comuns vindos do renderizador (`save-config`):
 * voz escolhida, modo/modelo de fim, `apiUrl` validada e token colado. Campos
 * de caminho são ignorados de propósito — só o processo principal os define.
 * `apiUrl` inválida lança `Error`.
 */
export function applyCommon(base: Config, raw: unknown): Config {
  if (!raw || typeof raw !== 'object') return base;
  const input = raw as Record<string, unknown>;
  const cfg: Config = { ...base };

  const api = trimmed(input.apiUrl);
  if (api !== undefined) cfg.apiUrl = validateApiUrl(api);

  if (typeof input.token === 'string') cfg.token = input.token.trim();

  const voice = trimmed(input.voice);
  if (voice && VOICES.has(voice as VoiceKind)) cfg.voice = voice as VoiceKind;

  const after = readAfter(input.after);
  if (after) cfg.after = after;

  return cfg;
}
