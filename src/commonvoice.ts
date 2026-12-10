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
    const cell = (i: number): string => (i >= 0 ? (cells[i] ?? '') : '');
    const clientId = cell(iId).trim();
    const clipPath = cell(iPath).trim();
    if (!clientId || !clipPath) continue;
    const id = clientId.slice(0, 12);
    let speaker = byId.get(id);
    if (!speaker) {
      speaker = { id, gender: '', accent: '', age: '', clips: [] };
      byId.set(id, speaker);
    }
    // Primeiro valor não vazio entre as linhas do locutor.
    speaker.gender ||= cell(iGender).trim();
    speaker.age ||= cell(iAge).trim();
    speaker.accent ||= pickAccent(cell(iAccents));
    speaker.clips.push({ path: clipPath, sentence: cell(iSentence) });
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
export function ensureExtracted(
  archive: string,
  cacheDir: string,
  run: Runner = defaultRunner,
): Promise<string> {
  // Chamadas simultâneas para o mesmo destino compartilham a mesma promessa.
  const key = path.resolve(cacheDir);
  const running = inFlight.get(key);
  if (running) return running;
  const promise = doEnsureExtracted(archive, cacheDir, run).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

const inFlight = new Map<string, Promise<string>>();

/** Recusa (sem apagar nada) pastas de cache que não sejam seguras para limpar. */
function assertSafeCacheDir(archive: string, cacheDir: string): void {
  const bad = (motivo: string): Error =>
    new Error(`Pasta de cache do Common Voice insegura (${motivo}): "${cacheDir}"`);
  if (!cacheDir || !path.isAbsolute(cacheDir)) throw bad('precisa ser um caminho absoluto');
  const resolved = path.resolve(cacheDir);
  if (resolved === path.parse(resolved).root) throw bad('é a raiz do volume');
  const rel = path.relative(resolved, path.dirname(path.resolve(archive)));
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw bad('contém a pasta do arquivo do Common Voice');
  }
  if (fs.existsSync(resolved)) {
    const entries = fs.readdirSync(resolved);
    if (entries.length > 0 && !entries.includes('.origem.json')) {
      throw bad('a pasta não está vazia e não foi criada pelo Voz');
    }
  }
}

async function doEnsureExtracted(archive: string, cacheDir: string, run: Runner): Promise<string> {
  assertSafeCacheDir(archive, cacheDir);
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
    if (dir && fs.existsSync(path.join(dir, 'clips'))) return dir;
  }

  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  // Marca provisória: extração interrompida continua sendo uma pasta do Voz.
  fs.writeFileSync(markFile, '{}');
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
