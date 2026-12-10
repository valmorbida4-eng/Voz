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
  return buf.length >= 4 && buf.length <= MAX_WAV_BYTES && Buffer.from(buf.subarray(0, 4)).toString('latin1') === 'RIFF';
}
