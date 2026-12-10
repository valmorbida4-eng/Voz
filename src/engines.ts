import * as fs from 'fs';
import * as path from 'path';

/** Motores de fala suportados pelo Voz. */
export type EngineId = 'chatterbox' | 'higgs' | 'qwen' | 'kokoro';

export interface EngineMeta {
  label: string;
  resource: 'gpu' | 'cpu';
  clones: boolean;
  ownVoice: boolean;
}

/**
 * Metadados de cada motor: recurso usado, se clona voz por WAV de referência
 * e se oferece voz própria do modelo (sem referência).
 *
 * A geração só gera: a Voz não controla o launcher (decisão do usuário em
 * 2026-12-06).
 */
export const ENGINES: Record<EngineId, EngineMeta> = {
  chatterbox: {
    label: 'Chatterbox',
    resource: 'cpu',
    clones: true,
    ownVoice: true,
  },
  higgs: {
    label: 'Higgs',
    resource: 'gpu',
    clones: true,
    ownVoice: false,
  },
  qwen: {
    label: 'Qwen3-TTS',
    resource: 'cpu',
    clones: true,
    ownVoice: false,
  },
  kokoro: {
    label: 'Kokoro',
    resource: 'cpu',
    clones: false,
    ownVoice: true,
  },
};

/** `true` se `value` é um id de motor conhecido. */
export function isEngineId(value: unknown): value is EngineId {
  return typeof value === 'string' && (Object.keys(ENGINES) as string[]).includes(value);
}

/**
 * "Voz própria do modelo" só é oferecida quando o único motor marcado é o
 * Chatterbox: existe uma única voz global e a validação rejeita essa voz com
 * outros motores.
 */
export function offersOwnVoice(engineIds: readonly EngineId[]): boolean {
  return engineIds.length === 1 && engineIds[0] === 'chatterbox' && ENGINES.chatterbox.ownVoice;
}

export interface Voice {
  id: string;
  label: string;
  wav: string;
  refText: string | null;
}

/**
 * Faixa típica de RTF por motor (mín./máx.) nesta máquina, usada só na
 * estimativa da tela. O RTF real é medido durante a geração.
 */
export const TYPICAL_RTF: Record<EngineId, { min: number; max: number }> = {
  chatterbox: { min: 5, max: 7.5 },
  higgs: { min: 1.1, max: 2 },
  qwen: { min: 7, max: 11 },
  kokoro: { min: 1, max: 3 },
};/** Subconjunto de `fs` usado por `listVoices`, injetável nos testes. */
export interface VoicesFs {
  existsSync(target: string): boolean;
  readdirSync(target: string): string[];
  readFileSync(target: string, encoding: 'utf8'): string;
}

const realFs: VoicesFs = {
  existsSync: (target) => fs.existsSync(target),
  readdirSync: (target) => fs.readdirSync(target),
  readFileSync: (target, encoding) => fs.readFileSync(target, encoding),
};

const EXTRA_WAV = /^ref-cv-.+\.wav$/i;

function readRefText(fsApi: VoicesFs, wav: string): string | null {
  const txt = wav.replace(/\.wav$/i, '.txt');
  try {
    if (!fsApi.existsSync(txt)) return null;
    const text = fsApi.readFileSync(txt, 'utf8').trim();
    return text || null;
  } catch {
    return null;
  }
}

function readJsonLabel(fsApi: VoicesFs, wav: string): string | null {
  const json = wav.replace(/\.wav$/i, '.json');
  try {
    if (!fsApi.existsSync(json)) return null;
    const data: unknown = JSON.parse(fsApi.readFileSync(json, 'utf8'));
    const label = (data as { label?: unknown } | null)?.label;
    return typeof label === 'string' && label.trim() ? label.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Rótulo legível de uma voz a partir de gênero e sotaque. `taken` lista
 * rótulos já usados; repetidos ganham sufixo numérico (2, 3, ...).
 */
export function voiceLabel(
  meta: { gender?: string; accent?: string },
  taken: string[],
): string {
  const g = (meta.gender ?? '').toLowerCase();
  const person =
    g === 'male_masculine' || g === 'male'
      ? 'Homem'
      : g === 'female_feminine' || g === 'female'
        ? 'Mulher'
        : 'Pessoa';
  const base = `${person} · ${meta.accent?.trim() || 'sem sotaque'}`;
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/**
 * Vozes disponíveis na pasta de vozes: padrão e alternativa (se os WAVs
 * existirem) e extras `extras/ref-cv-*.wav`, cada uma com a transcrição do
 * `.txt` de mesmo nome (null quando ausente ou vazia) e o rótulo do `.json`
 * de mesmo nome (`{label}`), com o nome do arquivo como alternativa.
 */
export function listVoices(dir: string, fsApi: VoicesFs = realFs): Voice[] {
  const voices: Voice[] = [];

  const builtins: Array<[string, string, string]> = [
    ['padrao', 'Padrão', 'voz-padrao.wav'],
    ['alternativa', 'Alternativa', 'voz-alternativa.wav'],
  ];
  for (const [id, label, file] of builtins) {
    const wav = path.join(dir, file);
    try {
      if (fsApi.existsSync(wav)) voices.push({ id, label, wav, refText: null });
    } catch {
      // Pasta inacessível: segue sem a voz.
    }
  }

  const extrasDir = path.join(dir, 'extras');
  let names: string[] = [];
  try {
    names = fsApi.readdirSync(extrasDir);
  } catch {
    names = [];
  }
  for (const name of names.filter((n) => EXTRA_WAV.test(n)).sort()) {
    const wav = path.join(extrasDir, name);
    const stem = name.replace(/\.wav$/i, '');
    voices.push({
      id: 'extra:' + stem,
      label: readJsonLabel(fsApi, wav) ?? stem.replace(/^ref-cv-/i, '').replace(/[-_]+/g, ' '),
      wav,
      refText: readRefText(fsApi, wav),
    });
  }

  return voices;
}

/** Python padrão por plataforma: venv de teste no Windows; vazio nos demais. */
export function defaultPython(platform: string): string {
  return platform === 'win32' ? 'C:\\tts-teste\\venv\\Scripts\\python.exe' : '';
}
