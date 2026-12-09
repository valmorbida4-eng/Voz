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
