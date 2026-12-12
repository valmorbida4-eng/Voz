// Baixa e executa o uv (astral-sh/uv), sem shell e com argumentos em array.

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const UV_BASE = 'https://github.com/astral-sh/uv/releases/latest/download/';

/** URL do binário do uv para a plataforma. */
export function uvAssetUrl(platform: NodeJS.Platform, arch: string): string {
  if (platform === 'win32' && arch === 'x64') return UV_BASE + 'uv-x86_64-pc-windows-msvc.zip';
  if (platform === 'linux' && arch === 'x64') return UV_BASE + 'uv-x86_64-unknown-linux-gnu.tar.gz';
  if (platform === 'linux' && arch === 'arm64') return UV_BASE + 'uv-aarch64-unknown-linux-gnu.tar.gz';
  throw new Error(`Plataforma sem uv: ${platform} ${arch}.`);
}

/** Executor de processo: sem shell, args como array, stdout+stderr por linha. */
export type ProcRunner = (
  cmd: string,
  args: string[],
  onLine?: (line: string) => void,
  signal?: AbortSignal,
) => Promise<{ code: number; stdout: string }>;

/** Encerra a árvore do processo: taskkill /T no Windows, grupo (-pid) no Linux. */
export function killTree(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  spawnFn: typeof spawn = spawn,
  killFn: (pid: number, sig: NodeJS.Signals) => void = process.kill,
): void {
  if (platform === 'win32') {
    const k = spawnFn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    k.on('error', () => undefined);
    return;
  }
  try {
    killFn(-pid, 'SIGKILL');
  } catch {
    try {
      killFn(pid, 'SIGKILL');
    } catch {
      /* já saiu */
    }
  }
}

export const runProcess: ProcRunner = (cmd, args, onLine, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Instalação cancelada.'));
      return;
    }
    // No Linux, detached cria um grupo próprio para matar a árvore com -pid.
    const child = spawn(cmd, args, { shell: false, windowsHide: true, detached: process.platform !== 'win32' });
    const onAbort = (): void => {
      if (typeof child.pid === 'number') killTree(child.pid);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('close', () => signal?.removeEventListener('abort', onAbort));
    let stdout = '';
    const bufs: Record<string, string> = { out: '', err: '' };
    const feed = (key: string, chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      if (key === 'out') stdout += text;
      bufs[key] += text;
      const lines = bufs[key].split(/\r?\n/);
      bufs[key] = lines.pop() || '';
      for (const l of lines) onLine?.(l);
    };
    child.stdout?.on('data', (c: Buffer) => feed('out', c));
    child.stderr?.on('data', (c: Buffer) => feed('err', c));
    child.on('error', (err) => reject(signal?.aborted ? new Error('Instalação cancelada.') : err));
    child.on('close', (code) => {
      for (const k of ['out', 'err']) if (bufs[k]) onLine?.(bufs[k]);
      if (signal?.aborted) reject(new Error('Instalação cancelada.'));
      else resolve({ code: code ?? -1, stdout });
    });
  });

/**
 * Baixa `url` em `dest + '.part'` e renomeia no fim. Em erro ou cancelamento
 * o `.part` é apagado.
 */
export async function downloadFile(
  url: string,
  dest: string,
  onBytes: (done: number, total: number | null) => void,
  signal: AbortSignal,
): Promise<void> {
  const part = dest + '.part';
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let out: fs.WriteStream | null = null;
  try {
    const res = await fetch(url, { signal });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length'));
    const total = Number.isFinite(len) && len > 0 ? len : null;
    out = fs.createWriteStream(part);
    const stream = out;
    let done = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      done += value.length;
      if (!stream.write(value)) await new Promise<void>((r) => stream.once('drain', () => r()));
      onBytes(done, total);
    }
    await new Promise<void>((resolve, reject) => stream.end((err?: Error | null) => (err ? reject(err) : resolve())));
    out = null;
    fs.renameSync(part, dest);
  } catch (err) {
    const s = out;
    if (s && !s.closed) {
      await new Promise<void>((r) => {
        s.once('close', () => r());
        s.destroy();
      });
    }
    fs.rmSync(part, { force: true });
    if (signal.aborted) throw new Error('Instalação cancelada.');
    throw new Error(`Falha ao baixar ${url}: ${(err as Error).message}`);
  }
}

/** Comando tar: o do System32 no Windows (descompacta zip), `tar` no Linux. */
export function tarCommand(platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return 'tar';
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
}

/** Soma de `siblings[].size` do repositório no Hugging Face; null se falhar. */
export async function hfRepoBytes(
  repo: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 10000,
): Promise<number | null> {
  try {
    const t = AbortSignal.timeout(timeoutMs);
    const res = await fetchFn(`https://huggingface.co/api/models/${repo}?blobs=true`, {
      signal: signal ? AbortSignal.any([signal, t]) : t,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { siblings?: { size?: number }[] };
    if (!Array.isArray(data.siblings)) return null;
    let sum = 0;
    for (const s of data.siblings) if (typeof s.size === 'number') sum += s.size;
    return sum > 0 ? sum : null;
  } catch {
    return null;
  }
}
