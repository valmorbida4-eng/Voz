import * as crypto from 'crypto';

/** Limite de caracteres por texto. */
export const MAX_CHARS = 10000;

/** Velocidade média de fala usada na estimativa (palavras por segundo). */
const WORDS_PER_SEC = 2.5;

export interface TtsPaths {
  model: string;
  tokenizer: string;
}

export interface OutputInfo {
  rtf: number | null;
  saved: string | null;
}

export interface DefaultPaths {
  exe: string;
  model: string;
  tokenizer: string;
  voices: { padrao: string; alternativa: string };
  /** Pacote `.tar.gz` do Common Voice (navegador de vozes). */
  commonVoiceArchive: string;
}

function wordCount(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

/** Divide um pedaço longo em grupos de no máximo `maxWords` palavras. */
function splitLongPiece(piece: string, maxWords: number): string[] {
  const words = piece.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) {
    return [words.join(' ')];
  }
  const out: string[] = [];
  for (let i = 0; i < words.length; i += maxWords) {
    out.push(words.slice(i, i + maxWords).join(' '));
  }
  return out;
}

/** Divide um parágrafo em frases e agrupa em trechos de até `maxWords` palavras. */
function splitParagraph(paragraph: string, maxWords: number): string[] {
  const sentences = (paragraph.match(/[^.?!:;]+[.?!:;]*/g) || [])
    .map((s) => s.trim())
    .filter(Boolean);

  const pieces: string[] = [];
  for (const sentence of sentences) {
    if (wordCount(sentence) <= maxWords) {
      pieces.push(sentence);
      continue;
    }
    const byComma = sentence
      .split(/(?<=,)\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of byComma) {
      pieces.push(...splitLongPiece(part, maxWords));
    }
  }

  const chunks: string[] = [];
  let cur = '';
  for (const piece of pieces) {
    if (cur && wordCount(cur + ' ' + piece) > maxWords) {
      chunks.push(cur);
      cur = piece;
    } else {
      cur = cur ? cur + ' ' + piece : piece;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

/**
 * Divide o texto em parágrafos (linhas em branco) e cada parágrafo em
 * trechos de até `maxWords` palavras. Remove BOM e normaliza espaços.
 */
export function splitText(text: string, maxWords = 25): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const paragraphs = clean
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 0);
  return paragraphs.map((p) => splitParagraph(p, maxWords));
}

/** Monta os argumentos de linha de comando do `higgs_cli`. */
export function buildArgs(paths: TtsPaths, ref: string, text: string, out: string): string[] {
  return [
    '--model', paths.model,
    '--tokenizer', paths.tokenizer,
    '--ref-wav', ref,
    '--text', text,
    '--out', out,
  ];
}

function parseNumber(raw: string): number | null {
  let t = raw.trim();
  if (!t) return null;
  if (t.includes(',')) {
    // pt-BR: '.' é separador de milhar, ',' é decimal.
    t = t.replace(/\./g, '').replace(',', '.');
  }
  const n = parseFloat(t);
  return Number.isFinite(n) ? n : null;
}

/** Lê `RTF:` e `Saved:` da saída do `higgs_cli`. */
export function parseOutput(s: string): OutputInfo {
  const rtfMatch = s.match(/RTF:\s*([\d.,]+)/i);
  const savedMatch = s.match(/Saved:\s*(.+)/i);
  return {
    rtf: rtfMatch ? parseNumber(rtfMatch[1]) : null,
    saved: savedMatch ? savedMatch[1].trim() : null,
  };
}

/** Extrai os chunks `fmt ` e `data` de um WAV, respeitando o padding de tamanho ímpar. */
export function readWav(buf: Buffer): { fmt: Buffer; data: Buffer } {
  let fmt: Buffer | null = null;
  let data: Buffer | null = null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && !fmt) fmt = buf.subarray(body, body + size);
    if (id === 'data' && !data) data = buf.subarray(body, body + size);
    offset = body + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('WAV inválido.');
  return { fmt, data };
}

function emptyFmt(): Buffer {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(16000, 4);
  fmt.writeUInt32LE(32000, 8);
  fmt.writeUInt16LE(2, 12);
  fmt.writeUInt16LE(16, 14);
  return fmt;
}

/**
 * Junta parágrafos de trechos (cada trecho é um WAV completo) em um único WAV,
 * inserindo `pauseSec` de silêncio entre parágrafos.
 */
export function joinWavs(paragraphs: Buffer[][], pauseSec = 0.6): Buffer {
  const groups = paragraphs.filter((p) => p && p.length > 0);
  let fmt: Buffer | null = null;
  const parts: Buffer[] = [];

  for (let i = 0; i < groups.length; i++) {
    for (const wav of groups[i]) {
      const r = readWav(wav);
      if (!fmt) fmt = r.fmt;
      parts.push(r.data);
    }
    if (i < groups.length - 1 && fmt) {
      const byteRate = fmt.readUInt32LE(8);
      const blockAlign = fmt.readUInt16LE(12);
      const bytes = Math.round((byteRate * pauseSec) / blockAlign) * blockAlign;
      parts.push(Buffer.alloc(bytes));
    }
  }

  if (!fmt) fmt = emptyFmt();

  const data = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0);
  header.writeUInt32LE(4 + 8 + fmt.length + 8 + data.length, 4);
  header.write('WAVE', 8);

  const fh = Buffer.alloc(8);
  fh.write('fmt ', 0);
  fh.writeUInt32LE(fmt.length, 4);

  const dh = Buffer.alloc(8);
  dh.write('data', 0);
  dh.writeUInt32LE(data.length, 4);

  return Buffer.concat([header, fh, fmt, dh, data]);
}

/** Estimativa de duração: áudio (2,5 palavras/s) e tempo real com RTF 1,1 e 2. */
export function estimate(text: string): { audioSec: number; minSec: number; maxSec: number } {
  const audioSec = wordCount(text) / WORDS_PER_SEC;
  return {
    audioSec: Math.round(audioSec),
    minSec: Math.round(audioSec * 1.1),
    maxSec: Math.round(audioSec * 2),
  };
}

/**
 * Chave de cache (sha1) para um trecho: o texto, a voz de referência, o modelo,
 * o motor e a transcrição de referência. O motor entra na chave para o mesmo
 * texto/voz não colidir entre motores diferentes; a transcrição entra porque o
 * Qwen muda a síntese conforme o `ref_text` do `.txt`.
 */
export function cacheKey(
  text: string,
  ref: string,
  model: string,
  engine: string,
  refText = '',
): string {
  return crypto
    .createHash('sha1')
    .update(text)
    .update('\u0000')
    .update(ref)
    .update('\u0000')
    .update(model)
    .update('\u0000')
    .update(engine)
    .update('\u0000')
    .update(refText)
    .digest('hex');
}

/**
 * Caminhos padrão por sistema operacional. No Windows apontam para a instalação
 * habitual do Higgs; no Linux começam vazios (o usuário compila o HiggsTTS.cpp
 * e aponta o `higgs_cli` nas Configurações).
 */
export function defaultPaths(platform: string): DefaultPaths {
  if (platform === 'win32') {
    return {
      exe: 'C:\\higgs\\HiggsTTS.cpp\\build-vk\\bin\\higgs_cli.exe',
      model: 'C:\\models\\HiggsTTS3\\higgs-v3-tts-q8_0.gguf',
      tokenizer: 'C:\\models\\HiggsTTS3\\higgs_tts_v3_tokenizer.json',
      voices: {
        padrao: 'C:\\higgs\\vozes\\voz-padrao.wav',
        alternativa: 'C:\\higgs\\vozes\\voz-alternativa.wav',
      },
      commonVoiceArchive: 'C:\\higgs\\vozes\\1784654835483-pt-BR.tar.gz',
    };
  }
  return {
    exe: '',
    model: '',
    tokenizer: '',
    voices: { padrao: '', alternativa: '' },
    commonVoiceArchive: '',
  };
}
