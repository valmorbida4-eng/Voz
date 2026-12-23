/**
 * Vídeos de ajuda. A lista (`docs/help-videos.json`) é lida da branch `main` do
 * repositório e os arquivos ficam em releases próprias, `videos-ajuda-X.Y.Z`,
 * separadas das releases do programa: publicar um vídeo não exige versão nova.
 *
 * O endereço de cada vídeo é montado aqui, nunca vem pronto da lista.
 */
import { repository, version as appVersion } from './updates';

export const VIDEOS_BASE = `https://github.com/${repository}/releases/download/`;
export const VIDEOS_LIST_URL = `https://raw.githubusercontent.com/${repository}/main/docs/help-videos.json`;

const LIST_LIMIT = 256 * 1024;
const LIST_TIMEOUT_MS = 10_000;
const RELEASE = /^videos-ajuda-\d+\.\d+\.\d+(-\d+)?$/;
const FILE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.mp4$/;
const VERSION = /^\d+\.\d+\.\d+$/;

export interface HelpVideo {
  id: string;
  title: string;
  /** Duração em segundos. */
  duration: number;
  /** Versão do Voz mostrada no vídeo. */
  version: string;
  url: string;
  /** `true` quando o vídeo mostra uma versão mais nova que a instalada. */
  newer: boolean;
}

/** Monta o endereço do vídeo, ou `null` se a release ou o arquivo não valem. */
export function videoUrl(release: unknown, file: unknown): string | null {
  if (typeof release !== 'string' || !RELEASE.test(release)) return null;
  if (typeof file !== 'string' || !FILE.test(file)) return null;
  return `${VIDEOS_BASE}${release}/${file}`;
}

/** Só aceita endereços que o próprio Voz montaria (usado ao abrir no navegador). */
export function isVideoUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url.startsWith(VIDEOS_BASE)) return false;
  const [release, file, ...rest] = url.slice(VIDEOS_BASE.length).split('/');
  return rest.length === 0 && videoUrl(release, file) === url;
}

function compareVersions(left: string, right: string): number {
  const a = left.split('-')[0].split('.').map(Number);
  const b = right.split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function readEntry(raw: unknown, installed: string): HelpVideo | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, title, duration, version, release, file } = raw as Record<string, unknown>;
  const url = videoUrl(release, file);
  if (!url || typeof id !== 'string' || !id.trim()) return null;
  if (typeof title !== 'string' || !title.trim()) return null;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return null;
  if (typeof version !== 'string' || !VERSION.test(version)) return null;
  return {
    id: id.trim(),
    title: title.trim(),
    duration: Math.round(duration),
    version,
    url,
    newer: compareVersions(version, installed) > 0,
  };
}

/**
 * Valida a lista e ignora entradas inválidas. De cada `id` fica a maior versão
 * que não passe da instalada; se todas forem mais novas, a mais nova. A ordem
 * é da versão maior para a menor e, na mesma versão, a do arquivo.
 */
export function parseVideos(text: string, installed: string = appVersion): HelpVideo[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Lista de vídeos inválida.');
  }
  const entries = (data as { videos?: unknown } | null)?.videos;
  if (!Array.isArray(entries)) throw new Error('Lista de vídeos inválida.');

  const chosen = new Map<string, HelpVideo>();
  for (const raw of entries) {
    const video = readEntry(raw, installed);
    if (!video) continue;
    const current = chosen.get(video.id);
    const better =
      !current ||
      (current.newer && !video.newer) ||
      (current.newer === video.newer && compareVersions(video.version, current.version) > 0);
    if (better) chosen.set(video.id, video);
  }
  return [...chosen.values()].sort((a, b) => compareVersions(b.version, a.version));
}

/** Baixa a lista do GitHub, com prazo e limite de tamanho. */
export async function fetchVideos(fetchFn: typeof fetch = fetch): Promise<HelpVideo[]> {
  const chunks: Uint8Array[] = [];
  try {
    const response = await fetchFn(VIDEOS_LIST_URL, {
      headers: { 'User-Agent': `Voz/${appVersion}` },
      redirect: 'error',
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > LIST_LIMIT) throw new Error('Lista acima do limite.');
      chunks.push(chunk);
    }
  } catch {
    throw new Error('Não foi possível carregar a lista de vídeos. Verifique a internet.');
  }
  return parseVideos(Buffer.concat(chunks).toString('utf8'));
}
