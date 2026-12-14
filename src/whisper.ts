import * as path from 'path';

/** Idioma da transcrição: português fixo ou detecção automática. */
export type WhisperLang = 'pt' | 'auto';

/** Onde o Whisper roda: GPU (padrão) ou CPU. */
export type WhisperDevice = 'gpu' | 'cpu';

/** Opções de uma chamada ao `whisper-cli` para um arquivo. */
export interface WhisperOpts {
  /** Caminho do executável `whisper-cli`. */
  exe: string;
  /** Caminho do modelo `ggml-*.bin`. */
  model: string;
  /** Arquivo de áudio de entrada. */
  input: string;
  /** Caminho de saída sem extensão (o `.txt`/`.srt` são acrescentados). */
  outBase: string;
  /** Idioma fixo (`pt`) ou detecção automática (`auto`). */
  lang: WhisperLang;
  /** Gera também o `.srt` além do `.txt`. */
  srt: boolean;
  /** Onde roda: GPU (padrão) ou CPU (acrescenta `-ng`). */
  device: WhisperDevice;
}

/** Extensões que o `whisper-cli` lê direto. */
const DIRECT_EXTS = ['.wav', '.mp3', '.flac', '.ogg'];

/** Extensões que só entram com conversão via `ffmpeg`. */
const FFMPEG_EXTS = ['.m4a', '.mp4', '.opus', '.webm', '.aac'];

function ext(file: string): string {
  return path.extname(file).toLowerCase();
}

/**
 * Monta os argumentos do `whisper-cli`: modelo, arquivo, idioma, saída em
 * texto (e opcionalmente `.srt`), caminho de saída sem extensão, impressão do
 * progresso (`-pp`) e saída enxuta (`-np`).
 */
export function buildWhisperArgs(o: WhisperOpts): string[] {
  const args = [
    '-m', o.model,
    '-f', o.input,
    '-l', o.lang,
    '-otxt',
  ];
  if (o.srt) args.push('-osrt');
  args.push('-of', o.outBase, '-pp', '-np');
  if (o.device === 'cpu') args.push('-ng');
  return args;
}

/**
 * Lê a porcentagem (0–100) de uma linha do callback de progresso do `-pp`.
 * Devolve `null` quando a linha não traz o formato esperado.
 */
export function parseProgress(line: string): number | null {
  const match = /progress\s*=\s*(\d+)\s*%/.exec(line);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

/** `true` quando o arquivo precisa de conversão prévia com `ffmpeg`. */
export function needsFfmpeg(file: string): boolean {
  return FFMPEG_EXTS.includes(ext(file));
}

/**
 * `true` quando o começo do arquivo é um Ogg com codec **Opus** (o formato das
 * mensagens de voz do WhatsApp, que chegam como `.ogg`). O `whisper-cli` só lê
 * Ogg Vorbis: Opus precisa de conversão, mesmo com a extensão `.ogg`.
 *
 * A primeira página do Ogg tem 27 bytes de cabeçalho, a tabela de segmentos
 * (o byte 26 diz quantos) e então o pacote do codec, que no Opus começa com
 * `OpusHead`. Bastam os primeiros 64 bytes do arquivo.
 */
export function isOggOpus(head: Uint8Array): boolean {
  const ascii = (start: number, length: number): string =>
    String.fromCharCode(...head.subarray(start, start + length));
  if (head.length < 28 || ascii(0, 4) !== 'OggS') return false;
  const packet = 27 + head[26];
  return ascii(packet, 8) === 'OpusHead';
}

/** `true` quando a extensão é de áudio conhecido (direto ou via `ffmpeg`). */
export function isSupportedAudio(file: string): boolean {
  const e = ext(file);
  return DIRECT_EXTS.includes(e) || FFMPEG_EXTS.includes(e);
}

/**
 * Devolve um caminho de saída (sem extensão) que não sobrescreve arquivos já
 * existentes: `dir/nome`, `dir/nome (2)`, `dir/nome (3)`… O mesmo número vale
 * para o par `.txt`/`.srt` do arquivo: basta um dos dois existir para o nome
 * avançar. `exists` permite testar o caminho sem tocar no disco.
 */
export function uniqueOutBase(
  dir: string,
  name: string,
  exists: (p: string) => boolean,
): string {
  const base = path.join(dir, name);
  if (!exists(base + '.txt') && !exists(base + '.srt')) return base;
  for (let n = 2; ; n++) {
    const candidate = path.join(dir, `${name} (${n})`);
    if (!exists(candidate + '.txt') && !exists(candidate + '.srt')) return candidate;
  }
}

/**
 * Caminhos padrão do `whisper-cli` e do modelo. Windows traz os caminhos do
 * Global Constraints; nos demais sistemas ficam vazios para o usuário apontar
 * nas Configurações.
 */
export function defaultWhisperPaths(platform: string): { exe: string; model: string } {
  if (platform === 'win32') {
    return {
      exe: 'C:\\whisper\\whisper.cpp\\build-vk\\bin\\Release\\whisper-cli.exe',
      model: 'C:\\models\\whisper\\ggml-large-v3-turbo.bin',
    };
  }
  return { exe: '', model: '' };
}

/**
 * Caminho padrão do `whisper-server` (ditado). Windows traz o caminho ao lado
 * do `whisper-cli`; nos demais sistemas fica vazio para o usuário apontar.
 */
export function defaultWhisperServerPath(platform: string): string {
  if (platform === 'win32') {
    return 'C:\\whisper\\whisper.cpp\\build-vk\\bin\\Release\\whisper-server.exe';
  }
  return '';
}

/**
 * Razão pela qual a transcrição está indisponível, ou `null` quando o
 * `whisper-cli` e o modelo existem no disco. Caminhos vazios ou apontando para
 * arquivo inexistente viram razão curta e humana exibida na tela. `exists`
 * permite testar sem tocar no disco.
 */
/** Modelo multilíngue que vai dentro do instalador do Windows. */
export const BUNDLED_WHISPER_MODEL = 'ggml-large-v3-turbo-q5_0.bin';

/** Caminhos do Whisper embutido (CPU) dentro de `resources/whisper`. */
export function bundledWhisperPaths(resourcesPath: string): { exe: string; server: string; model: string } {
  const dir = path.join(resourcesPath, 'whisper');
  return {
    exe: path.join(dir, 'whisper-cli.exe'),
    server: path.join(dir, 'whisper-server.exe'),
    model: path.join(dir, BUNDLED_WHISPER_MODEL),
  };
}

/**
 * Usa o Whisper embutido quando ele existe: na primeira abertura (padrões) e
 * em atualizações, troca só os caminhos que não existem mais. Caminhos
 * personalizados ainda válidos são preservados.
 */
export function withBundledWhisper<T extends { whisperExe: string; whisperServer: string; whisperModel: string }>(
  cfg: T,
  bundled: { exe: string; server: string; model: string } | null,
  exists: (file: string) => boolean,
): T {
  if (!bundled || !exists(bundled.server) || !exists(bundled.model)) return cfg;
  const pick = (current: string, fallback: string): string => (current && exists(current) ? current : fallback);
  return {
    ...cfg,
    whisperExe: pick(cfg.whisperExe, bundled.exe),
    whisperServer: pick(cfg.whisperServer, bundled.server),
    whisperModel: pick(cfg.whisperModel, bundled.model),
  };
}

/** Onde baixar cada peça do ditado (mostrado quando falta o arquivo). */
export const WHISPER_DOWNLOADS = {
  server: 'https://github.com/ggml-org/whisper.cpp/releases',
  model: 'https://huggingface.co/ggerganov/whisper.cpp/tree/main',
} as const;

/** Arquivo que falta para o ditado: o `whisper-server` ou o modelo `.bin`. */
export interface DictationMissing {
  item: 'server' | 'model';
  path: string;
  message: string;
}

/**
 * Confere, antes de abrir o microfone, se o `whisper-server` e o modelo
 * configurados existem. Devolve o primeiro que falta (servidor antes do modelo).
 */
export function dictationMissing(
  server: string,
  model: string,
  exists: (file: string) => boolean,
): DictationMissing | null {
  if (!server || !exists(server)) {
    return {
      item: 'server',
      path: server,
      message: server
        ? 'whisper-server não encontrado: ' + server
        : 'Configure o servidor do Whisper (whisper-server) em Configurações.',
    };
  }
  if (!model || !exists(model)) {
    return {
      item: 'model',
      path: model,
      message: model
        ? 'Modelo do Whisper não encontrado: ' + model
        : 'Configure o modelo do Whisper (.bin) em Configurações.',
    };
  }
  return null;
}

export function whisperUnavailableReason(
  exe: string,
  model: string,
  exists: (file: string) => boolean,
): string | null {
  if (!exe && !model) return 'Configure o whisper-cli e o modelo em Configurações.';
  if (!exe) return 'Configure o whisper-cli em Configurações.';
  if (!model) return 'Configure o modelo do Whisper em Configurações.';
  if (!exists(exe)) return 'whisper-cli não encontrado no caminho configurado.';
  if (!exists(model)) return 'Modelo do Whisper não encontrado no caminho configurado.';
  return null;
}
