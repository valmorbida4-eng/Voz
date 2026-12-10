import * as path from 'node:path';

/** Limite de tamanho do WAV recebido do navegador de vozes. */
export const MAX_WAV_BYTES = 20 * 1024 * 1024;

const EXTRA_ID = /^extra:(ref-cv-[a-z0-9-]{1,64})$/;

/** Arquivos de uma voz extra do Common Voice; null para ids inválidos ou não-extras. */
export function extraFiles(
  dir: string,
  voiceId: string,
): { wav: string; txt: string; json: string } | null {
  const match = typeof voiceId === 'string' ? EXTRA_ID.exec(voiceId) : null;
  if (!match) return null;
  const base = path.join(dir, 'extras', match[1]);
  return { wav: base + '.wav', txt: base + '.txt', json: base + '.json' };
}

/** Nome-base livre para o locutor: `ref-cv-<id>`, depois `-2`, `-3`... */
export function freeExtraStem(speakerId: string, exists: (stem: string) => boolean): string {
  const base = `ref-cv-${speakerId}`;
  if (!exists(base)) return base;
  let n = 2;
  while (exists(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** Rótulo sem repetir os já usados (sufixo numérico 2, 3, ...). */
export function uniqueLabel(label: string, taken: string[]): string {
  if (!taken.includes(label)) return label;
  let n = 2;
  while (taken.includes(`${label} ${n}`)) n++;
  return `${label} ${n}`;
}

/** WAV válido: cabeçalho RIFF e até 20 MB. */
export function isWav(buf: Uint8Array): boolean {
  if (buf.length < 12 || buf.length > MAX_WAV_BYTES) return false;
  const head = Buffer.from(buf.subarray(0, 12)).toString('latin1');
  return head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE';
}

/** Teto de tamanho de um trecho mp3 servido ao navegador. */
export const MAX_CLIP_BYTES = 10 * 1024 * 1024;

/** Caminho do trecho dentro de `clipsDir`; null se for absoluto, sair da pasta ou não for .mp3. */
export function safeClipPath(clipsDir: string, rel: string): string | null {
  if (typeof rel !== 'string' || !rel || !/\.mp3$/i.test(rel) || rel.includes(String.fromCharCode(92))) return null;
  if (path.isAbsolute(rel) || path.win32.isAbsolute(rel) || path.posix.isAbsolute(rel)) return null;
  const full = path.resolve(clipsDir, rel);
  const back = path.relative(path.resolve(clipsDir), full);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return null;
  return full;
}

/** Rótulo limpo: sem caracteres de controle, aparado, até 60 caracteres. */
export function cleanLabel(value: unknown): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 60).trim();
}

/** Texto de transcrição: até 2000 caracteres. */
export function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 2000) : '';
}
