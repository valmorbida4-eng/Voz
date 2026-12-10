import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/** Um locutor do Common Voice com seus trechos. */
export interface CvSpeaker {
  /** 12 primeiros caracteres hex do `client_id`. */
  id: string;
  gender: string;
  accent: string;
  age: string;
  clips: { path: string; sentence: string }[];
}

/** Executa um comando externo; rejeita se falhar. */
export type Runner = (cmd: string, args: string[]) => Promise<void>;

const GENERIC_ACCENTS = new Set(['brasileiro', 'brasil', 'portugues do brasil', 'portugues brasileiro']);

function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function pickAccent(raw: string): string {
  for (const part of raw.split('|')) {
    const term = part.trim();
    if (term && !GENERIC_ACCENTS.has(fold(term))) return term.toLowerCase();
  }
  return '';
}

/**
 * Lê o `train.tsv` do Common Voice (separador TAB, aspas são texto literal).
 * Colunas são achadas pelo nome; linhas curtas ou sem client_id/path são
 * ignoradas. Devolve os locutores ordenados por nº de trechos (desc).
 */
export function parseTrainTsv(text: string): CvSpeaker[] {
  const lines = text.split(/\r?\n/);
  const header = (lines[0] ?? '').replace(/^\uFEFF/, '').split('\t');
  const col = (name: string): number => header.indexOf(name);
  const iId = col('client_id');
  const iPath = col('path');
  if (iId < 0 || iPath < 0) return [];
  const iSentence = col('sentence');
  const iGender = col('gender');
  const iAccents = col('accents');
  const iAge = col('age');

  const byId = new Map<string, CvSpeaker>();
  for (let n = 1; n < lines.length; n++) {
    const cells = lines[n].split('\t');
    if (cells.length < header.length) continue;
    const clientId = cells[iId].trim();
    const clipPath = cells[iPath].trim();
    if (!clientId || !clipPath) continue;
    const id = clientId.slice(0, 12);
    let speaker = byId.get(id);
    if (!speaker) {
      speaker = {
        id,
        gender: iGender >= 0 ? cells[iGender].trim() : '',
        accent: iAccents >= 0 ? pickAccent(cells[iAccents]) : '',
        age: iAge >= 0 ? cells[iAge].trim() : '',
        clips: [],
      };
      byId.set(id, speaker);
    }
    speaker.clips.push({ path: clipPath, sentence: iSentence >= 0 ? cells[iSentence] : '' });
  }
  return [...byId.values()].sort((a, b) => b.clips.length - a.clips.length);
}

const defaultRunner: Runner = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err) =>
      err ? reject(err) : resolve(),
    );
  });

function tarCommand(): string {
  if (process.platform !== 'win32') return 'tar';
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
}

function findDataDir(cacheDir: string): string | undefined {
  const preferred = path.join(cacheDir, 'pt-BR');
  if (fs.existsSync(path.join(preferred, 'train.tsv'))) return preferred;
  for (const entry of fs.readdirSync(cacheDir, { withFileTypes: true })) {
    if (entry.isDirectory() && fs.existsSync(path.join(cacheDir, entry.name, 'train.tsv'))) {
      return path.join(cacheDir, entry.name);
    }
  }
  return undefined;
}

function readMark(file: string): { archive?: string; size?: number; mtimeMs?: number } | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Garante o conjunto extraído em `cacheDir` e devolve a pasta que contém
 * `train.tsv` e `clips/`. Só reextrai se o arquivo mudou (tamanho/mtime).
 */
export async function ensureExtracted(
  archive: string,
  cacheDir: string,
  run: Runner = defaultRunner,
): Promise<string> {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(archive);
  } catch {
    throw new Error(`Arquivo do Common Voice não encontrado: ${archive}`);
  }
  const markFile = path.join(cacheDir, '.origem.json');
  const mark = readMark(markFile);
  if (mark && mark.archive === archive && mark.size === stat.size && mark.mtimeMs === stat.mtimeMs) {
    const dir = fs.existsSync(cacheDir) ? findDataDir(cacheDir) : undefined;
    if (dir) return dir;
  }

  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  await run(tarCommand(), ['-xzf', archive, '-C', cacheDir]);
  const dir = findDataDir(cacheDir);
  if (!dir) {
    throw new Error(
      `O arquivo do Common Voice não contém train.tsv após a extração: ${archive}`,
    );
  }
  fs.writeFileSync(markFile, JSON.stringify({ archive, size: stat.size, mtimeMs: stat.mtimeMs }));
  return dir;
}
