import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

/**
 * Onde baixar o Common Voice (o Voz não distribui as gravações). Páginas
 * oficiais da Mozilla; o download é feito pela pessoa, no navegador.
 */
export const COMMON_VOICE_DOWNLOADS = {
  /** Pacote só de português do Brasil (~120 MB, CC0): o indicado para o Voz. */
  ptBR: 'https://mozilladatacollective.com/datasets/cmruxo9ew00d3md07veethj6k',
  /** Todos os conjuntos do Common Voice (inclui o corpus completo, ~5 GB). */
  all: 'https://commonvoice.mozilla.org/pt/datasets',
} as const;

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

/** Até quantas pastas abaixo do cache o `train.tsv` é procurado. */
const DATA_DIR_DEPTH = 3;

/**
 * Acha a pasta que contém o `train.tsv`. O pacote pequeno traz `pt-BR/`; o
 * corpus completo da Mozilla traz `cv-corpus-<versão>/<idioma>/`, dois níveis
 * abaixo. Procura em largura: a pasta mais rasa ganha.
 */
function findDataDir(cacheDir: string): string | undefined {
  const preferred = path.join(cacheDir, 'pt-BR');
  if (fs.existsSync(path.join(preferred, 'train.tsv'))) return preferred;
  let level = [cacheDir];
  for (let depth = 1; depth <= DATA_DIR_DEPTH; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const sub = path.join(dir, entry.name);
        if (fs.existsSync(path.join(sub, 'train.tsv'))) return sub;
        // A pasta dos trechos pode ter centenas de milhares de arquivos.
        if (entry.name !== 'clips') next.push(sub);
      }
    }
    level = next;
  }
  return undefined;
}

/** Maior membro que a extração seletiva guarda na memória (o `train.tsv` tem poucos MB). */
const MAX_MEMBER_BYTES = 256 * 1024 ** 2;

/** Texto de um campo do cabeçalho tar (termina no primeiro NUL). */
function tarText(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? field.length : end).toString('utf8');
}

/** Caminho do membro dentro de `destDir`, ou `undefined` se tentar sair dele. */
function safeMemberPath(destDir: string, name: string): string | undefined {
  const parts = name.split('/').filter((part) => part !== '' && part !== '.');
  if (!parts.length || name.startsWith('/')) return undefined;
  if (parts.some((part) => part === '..' || /[\\:]/.test(part))) return undefined;
  const target = path.resolve(destDir, ...parts);
  const rel = path.relative(path.resolve(destDir), target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return target;
}

/**
 * Lê um `.tar.gz` em fluxo e grava em `destDir` só os arquivos comuns aceitos
 * por `want` (que recebe o nome do membro com `/` e sem `./` na frente).
 * Devolve quantos gravou. Para em `stopAfter` arquivos, se informado.
 *
 * Existe porque o corpus completo do Common Voice tem ~200 mil arquivos e
 * mais de 5 GB: extrair tudo com o `tar` do sistema demora e ocupa o disco à
 * toa, e pedir ao `tar` uma lista de 23 mil nomes leva mais de 10 minutos.
 */
export async function extractSelected(
  archive: string,
  destDir: string,
  want: (name: string) => boolean,
  stopAfter: number = Infinity,
): Promise<number> {
  const source = fs.createReadStream(archive);
  const gunzip = zlib.createGunzip();
  source.on('error', (err) => gunzip.destroy(err));
  source.pipe(gunzip);

  let pending: Buffer = Buffer.alloc(0);
  let longName = '';
  let written = 0;
  // Membro em leitura: quanto falta (dados + preenchimento até 512) e o que fazer com ele.
  let member: { left: number; data: number; keep: Buffer[] | null; kind: 'file' | 'long' | 'pax' | 'skip'; target?: string } | null = null;

  const finish = async (): Promise<void> => {
    if (!member || !member.keep) return;
    const body = Buffer.concat(member.keep).subarray(0, member.data);
    if (member.kind === 'long') {
      longName = tarText(body, 0, body.length);
    } else if (member.kind === 'pax') {
      // Registros "<tamanho> chave=valor\n"; só o caminho interessa.
      const match = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
      if (match) longName = match[1];
    } else if (member.target) {
      await fs.promises.mkdir(path.dirname(member.target), { recursive: true });
      await fs.promises.writeFile(member.target, body);
      written++;
    }
  };

  try {
    for await (const chunk of gunzip) {
      pending = pending.length ? Buffer.concat([pending, chunk as Buffer]) : (chunk as Buffer);
      for (;;) {
        if (member) {
          if (!pending.length) break;
          const take = Math.min(member.left, pending.length);
          if (member.keep) member.keep.push(pending.subarray(0, take));
          pending = pending.subarray(take);
          member.left -= take;
          if (member.left > 0) break;
          await finish();
          member = null;
          if (written >= stopAfter) return written;
          continue;
        }
        if (pending.length < 512) break;
        const header = pending.subarray(0, 512);
        pending = pending.subarray(512);
        if (header.every((byte) => byte === 0)) continue; // blocos finais do tar
        if (header[124] & 0x80) throw new Error('Arquivo tar com tamanho em formato não suportado.');
        const size = parseInt(tarText(header, 124, 12).trim() || '0', 8);
        if (!Number.isFinite(size) || size < 0) throw new Error('Cabeçalho tar inválido.');
        const type = String.fromCharCode(header[156] || 48);
        const prefix = tarText(header, 345, 155);
        const rawName = longName || (prefix ? prefix + '/' : '') + tarText(header, 0, 100);
        const padded = Math.ceil(size / 512) * 512;
        if (type === 'L' || type === 'x') {
          if (size > 1024 ** 2) throw new Error('Cabeçalho tar estendido grande demais.');
          member = { left: padded, data: size, keep: [], kind: type === 'L' ? 'long' : 'pax' };
          continue;
        }
        longName = '';
        const name = rawName.replace(/^(\.\/)+/, '');
        const target = type === '0' && size <= MAX_MEMBER_BYTES && want(name)
          ? safeMemberPath(destDir, name)
          : undefined;
        member = { left: padded, data: size, keep: target ? [] : null, kind: target ? 'file' : 'skip', target };
        if (padded === 0) {
          await finish();
          member = null;
          if (written >= stopAfter) return written;
        }
      }
    }
    return written;
  } finally {
    source.destroy();
    gunzip.destroy();
  }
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
  selectiveFrom: number = SELECTIVE_FROM_BYTES,
): Promise<string> {
  // Chamadas simultâneas para o mesmo destino compartilham a mesma promessa.
  const key = path.resolve(cacheDir);
  const running = inFlight.get(key);
  if (running) return running;
  const promise = doEnsureExtracted(archive, cacheDir, run, selectiveFrom).finally(() => {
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

/**
 * A partir deste tamanho o arquivo é tratado como corpus completo e só o
 * `train.tsv` e os trechos listados nele são extraídos (1 GiB).
 */
const SELECTIVE_FROM_BYTES = 1024 ** 3;

/**
 * Extração seletiva: 1ª passada pega o primeiro `train.tsv`; 2ª passada pega
 * só os trechos que ele lista. Devolve a pasta de dados, ou `undefined` se o
 * arquivo não tiver `train.tsv`.
 */
async function extractTrainOnly(archive: string, cacheDir: string): Promise<string | undefined> {
  const isTrain = (name: string): boolean => name === 'train.tsv' || name.endsWith('/train.tsv');
  if ((await extractSelected(archive, cacheDir, isTrain, 1)) === 0) return undefined;
  const dir = findDataDir(cacheDir);
  if (!dir) return undefined;
  const prefix = path.relative(cacheDir, dir).split(path.sep).join('/');
  const wanted = new Set<string>();
  for (const speaker of parseTrainTsv(fs.readFileSync(path.join(dir, 'train.tsv'), 'utf8'))) {
    for (const clip of speaker.clips) wanted.add(`${prefix}/clips/${clip.path}`);
  }
  fs.mkdirSync(path.join(dir, 'clips'), { recursive: true });
  if (wanted.size) await extractSelected(archive, cacheDir, (name) => wanted.has(name), wanted.size);
  return dir;
}

async function doEnsureExtracted(
  archive: string,
  cacheDir: string,
  run: Runner,
  selectiveFrom: number,
): Promise<string> {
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
  let dir: string | undefined;
  if (stat.size >= selectiveFrom) {
    try {
      dir = await extractTrainOnly(archive, cacheDir);
    } catch {
      // Formato que o leitor próprio não entende: recomeça com o tar do sistema.
      dir = undefined;
      fs.rmSync(cacheDir, { recursive: true, force: true });
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(markFile, '{}');
    }
  }
  if (!dir) {
    await run(tarCommand(), ['-xzf', archive, '-C', cacheDir]);
    dir = findDataDir(cacheDir);
  }
  if (!dir) {
    throw new Error(
      `O arquivo do Common Voice não contém train.tsv após a extração: ${archive}`,
    );
  }
  fs.writeFileSync(markFile, JSON.stringify({ archive, size: stat.size, mtimeMs: stat.mtimeMs }));
  return dir;
}
