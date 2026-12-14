import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Repositório de onde saem as releases oficiais do Voz. */
export const repository = 'valmorbida4-eng/Voz';
const releases = `https://github.com/${repository}/releases`;

// A versão instalada vem do package.json empacotado ao lado do build.
// eslint-disable-next-line @typescript-eslint/no-var-requires
export const version: string = (require('../package.json') as { version: string }).version;

interface Asset {
  name: string;
  state: string;
  size: number;
  digest?: string;
}

interface Release {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: Asset[];
  body?: string;
  published_at?: string;
}

export type UpdateStatus = 'available' | 'current' | 'asset_unavailable' | 'no_release' | 'unsupported';

export interface Update {
  status: UpdateStatus;
  current: string;
  url: string;
  tag?: string;
  version?: string;
  notes?: string;
  published_at?: string;
  asset?: string;
  sha256?: string;
  size?: number;
}

/** Diretório de dados do Voz (sobrescrito por `VOZ_DATA_DIR` nos testes). */
export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.VOZ_DATA_DIR) return env.VOZ_DATA_DIR;
  const platformData = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32'
      ? env.LOCALAPPDATA
      : env.XDG_DATA_HOME;
  return join(platformData || join(homedir(), '.local', 'share'), 'Voz');
}

export function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function number(value: string): number {
  const matched = /^v?(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.exec(value);
  return matched
    ? Number(matched[1]) * 1e10 + Number(matched[2]) * 1e5 + Number(matched[3])
    : -1;
}

/**
 * Nome do instalador da release para esta plataforma/arquitetura. Só o Windows
 * x64 tem pacote instalável; no Linux a atualização é manual (página da release).
 */
export function updateAsset(
  release: string,
  platform: string = process.platform,
  arch: string = process.arch,
): string | undefined {
  if (arch !== 'x64' || number(release) < 0) return undefined;
  if (platform === 'win32') return `Voz-Setup-${release}-win-x64.exe`;
  return undefined;
}

/** Escolhe a release estável mais nova e descreve a atualização disponível. */
export function selectRelease(
  values: Release[],
  current: string = version,
  platform: string = process.platform,
  arch: string = process.arch,
): Update {
  const release = values
    .filter((item) => !item.draft && !item.prerelease && number(item.tag_name) >= 0)
    .sort((left, right) => number(right.tag_name) - number(left.tag_name))[0];
  if (!release) return { status: 'no_release', current, url: releases };
  const tag = release.tag_name;
  const next = tag.replace(/^v/, '');
  const data = {
    current,
    tag,
    version: next,
    url: `${releases}/tag/${tag}`,
    notes: (release.body || '').slice(0, 5000),
    published_at: release.published_at,
  };
  if (number(tag) <= number(current)) return { ...data, status: 'current' };
  const name = updateAsset(next, platform, arch);
  if (!name) return { ...data, status: 'unsupported' };
  const match = release.assets?.find((item) => item.name === name && item.state === 'uploaded');
  if (
    !match ||
    !/^sha256:[a-f0-9]{64}$/.test(match.digest || '') ||
    !(match.size > 0 && match.size <= 1024 * 1024 ** 2) ||
    !release.assets.some((item) => item.name === name + '.sha256' && item.state === 'uploaded')
  ) {
    return { ...data, status: 'asset_unavailable' };
  }
  return {
    ...data,
    status: 'available',
    asset: name,
    sha256: match.digest!.slice(7),
    size: match.size,
  };
}

/** Consulta as releases públicas do GitHub (sem autenticação). */
export async function checkUpdate(
  current: string = version,
  platform: string = process.platform,
  arch: string = process.arch,
): Promise<Update> {
  const endpoint = `repos/${repository}/releases?per_page=100`;
  const response = await fetch(`https://api.github.com/${endpoint}`, {
    signal: AbortSignal.timeout(10_000),
    headers: {
      'User-Agent': `Voz/${current}`,
      Accept: 'application/vnd.github+json',
    },
  }).catch(() => null);
  if (!response?.ok) throw new Error('Não foi possível consultar as releases do Voz.');
  if (Number(response.headers.get('content-length')) > 8 * 1024 ** 2) {
    throw new Error('Índice de releases acima do limite.');
  }
  return selectRelease((await response.json()) as Release[], current, platform, arch);
}

/** Confere o arquivo `.sha256` publicado contra o digest informado. */
export function checksum(text: string, filename: string, expected: string): void {
  const values = text.split(/\r?\n/).flatMap((line) => {
    const match = /^([a-f0-9]{64})\s+\*?([^\r\n]+)$/i.exec(line.trim());
    return match && match[2] === filename ? [match[1].toLowerCase()] : [];
  });
  if (values.length !== 1 || values[0] !== expected) {
    throw new Error('O SHA-256 publicado diverge do digest do GitHub.');
  }
}

export async function hashFile(file: string): Promise<string> {
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(file)) digest.update(bytes);
  return digest.digest('hex');
}

/** Prazo mínimo de qualquer download (arquivos pequenos, como o `.sha256`). */
const DOWNLOAD_MIN_MS = 180_000;
/** Velocidade mínima considerada no prazo total: 128 KiB/s (cerca de 1 Mbit/s). */
const DOWNLOAD_MIN_RATE = 128 * 1024;
/** Tempo máximo sem receber nenhum dado antes de desistir do download. */
const DOWNLOAD_STALL_MS = 60_000;

/**
 * Prazo total do download, em milissegundos, conforme o tamanho máximo do
 * arquivo. Um prazo fixo de 3 minutos só servia ao instalador grande (mais de
 * 600 MiB) em conexões acima de ~27 Mbit/s; aqui o prazo cresce com o tamanho.
 */
export function downloadDeadline(limit: number): number {
  const bySize = Math.ceil(Math.max(0, limit) / DOWNLOAD_MIN_RATE) * 1000;
  return Math.max(DOWNLOAD_MIN_MS, bySize);
}

export interface StallGuard {
  /** Aborta quando passa o intervalo inteiro sem `touch()`. */
  signal: AbortSignal;
  /** Avisa que chegou dado: reinicia a contagem. */
  touch(): void;
  /** Encerra a vigia (sempre chamar ao terminar). */
  clear(): void;
}

/** Vigia de download parado: corta a conexão que fica `ms` sem receber dados. */
export function stallGuard(ms: number = DOWNLOAD_STALL_MS): StallGuard {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const arm = (): void => {
    timer = setTimeout(() => controller.abort(), ms);
    timer.unref?.();
  };
  arm();
  return {
    signal: controller.signal,
    touch() {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      arm();
    },
    clear() {
      clearTimeout(timer);
    },
  };
}

async function download(url: string, target: string, limit: number): Promise<void> {
  const total = AbortSignal.timeout(downloadDeadline(limit));
  const stall = stallGuard();
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': `Voz/${version}` },
      signal: AbortSignal.any([total, stall.signal]),
    });
    if (!response.ok || !response.body) {
      throw new Error(`Download indisponível (HTTP ${response.status}).`);
    }
    if (new URL(response.url).protocol !== 'https:') {
      throw new Error('Download redirecionado para endereço inseguro.');
    }
    const length = Number(response.headers.get('content-length'));
    if (length > limit) throw new Error('Download acima do limite permitido.');
    const stream = response.body.getReader();
    const file = await open(target, 'wx');
    let size = 0;
    try {
      for (;;) {
        const input = await stream.read();
        if (input.done) break;
        stall.touch();
        size += input.value.length;
        if (size > limit) throw new Error('Download acima do limite permitido.');
        await file.writeFile(input.value);
      }
    } finally {
      await file.close();
      await stream.cancel().catch(() => undefined);
    }
  } catch (error) {
    // As mensagens de aborto do fetch vêm em inglês; aqui vai a causa em pt-BR.
    if (stall.signal.aborted) {
      throw new Error('O download parou de receber dados. Verifique a conexão e tente de novo.');
    }
    if (total.aborted) {
      throw new Error('O download demorou mais que o prazo. Baixe o instalador pela página da release.');
    }
    throw error;
  } finally {
    stall.clear();
  }
}

/**
 * Baixa o instalador e o `.sha256` da release, confere os dois e devolve o
 * caminho do executável verificado.
 */
export async function fetchUpdate(
  info: Update,
  directory: string = join(dataDir(), 'updates'),
): Promise<string> {
  if (
    info.status !== 'available' ||
    !info.asset ||
    !info.sha256 ||
    !info.size ||
    !info.tag ||
    number(info.tag) <= number(version) ||
    info.asset !== updateAsset(info.tag.replace(/^v/, ''))
  ) {
    throw new Error('Não há atualização instalável disponível.');
  }
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, '.download-'));
  const original = join(staging, info.asset);
  const sumPath = original + '.sha256';
  try {
    const url = `${releases}/download/${info.tag}/${info.asset}`;
    await download(url + '.sha256', sumPath, 8192);
    await download(url, original, info.size);
    if ((await stat(sumPath)).size > 8192) throw new Error('Arquivo SHA-256 acima do limite.');
    checksum(await readFile(sumPath, 'utf8'), info.asset, info.sha256);
    if ((await stat(original)).size !== info.size || (await hashFile(original)) !== info.sha256) {
      throw new Error('O SHA-256 do instalador não confere.');
    }
    const binary = join(directory, info.asset);
    await rename(original, binary);
    await rename(sumPath, binary + '.sha256');
    return binary;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export type InstallPhase = 'waiting' | 'installing' | 'complete' | 'failed';
export type InstallReason = 'hash' | 'closing' | 'installer' | 'reopen' | 'helper';

export interface InstallResult {
  phase: InstallPhase;
  version: string;
  reason?: InstallReason;
  exit_code?: number;
}

/** Lê o resultado da última atualização (gravado pelo auxiliar). */
export async function lastInstall(directory: string = join(dataDir(), 'updates')): Promise<InstallResult | null> {
  try {
    return JSON.parse((await readFile(join(directory, 'last-update.json'), 'utf8')).replace(/^\uFEFF/, '')) as InstallResult;
  } catch {
    return null;
  }
}

async function atomicJson(target: string, value: unknown): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const staging = join(dirname(target), '.voz-' + randomUUID());
  try {
    const file = await open(staging, 'wx');
    try {
      await file.writeFile(JSON.stringify(value, null, 2) + '\n');
    } finally {
      await file.close();
    }
    await rename(staging, target);
  } finally {
    await rm(staging, { force: true });
  }
}

/**
 * Inicia o auxiliar do Windows que espera o Voz fechar, confere o SHA-256 do
 * instalador, executa o instalador e grava o resultado. O auxiliar roda
 * desacoplado para sobreviver ao fechamento do Voz.
 */
export async function launchVerifiedUpdate(
  binary: string,
  executable: string,
  expectedDigest: string,
  nextVersion: string,
  directory: string = join(dataDir(), 'updates'),
  interactive = true,
): Promise<void> {
  if (process.platform !== 'win32') throw new Error('A instalação integrada é para Windows.');
  if (number(nextVersion) <= number(version) || !/^[a-f0-9]{64}$/.test(expectedDigest)) {
    throw new Error('Atualização inválida.');
  }
  await access(executable);
  if ((await hashFile(binary)) !== expectedDigest) throw new Error('O instalador foi alterado.');
  // O auxiliar grava no mesmo diretório que o processo principal consulta.
  const root = directory;
  const resultPath = join(root, 'last-update.json');
  await atomicJson(resultPath, { phase: 'waiting', version: nextVersion });

  const script = [
    "$ErrorActionPreference='Stop'",
    "$ProgressPreference='SilentlyContinue'",
    "$stage='closing'",
    '$exitCode=$null',
    'function Record([string]$phase,[string]$reason) {',
    '  $value=@{phase=$phase;version=$env:VOZ_UPDATE_VERSION}',
    '  if ($reason) { $value.reason=$reason }',
    '  if ($null -ne $exitCode) { $value.exit_code=$exitCode }',
    '  $value | ConvertTo-Json -Compress | Set-Content -LiteralPath $env:VOZ_UPDATE_RESULT -Encoding UTF8',
    '}',
    'try {',
    '  $p=Get-Process -Id ([int]$env:VOZ_UPDATE_PID) -ErrorAction SilentlyContinue',
    "  if ($p -and -not $p.WaitForExit(45000)) { throw 'closing' }",
    "  $stage='hash'",
    '  $stream=[System.IO.File]::OpenRead($env:VOZ_UPDATE_ASSET)',
    '  $sha=[System.Security.Cryptography.SHA256]::Create()',
    "  try { $actualHash=[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','') }",
    '  finally { $sha.Dispose(); $stream.Dispose() }',
    "  if ($actualHash -ne $env:VOZ_UPDATE_DIGEST) { throw 'hash' }",
    "  $stage='installer'",
    "  Record 'installing'",
    "  $flags=@('/currentuser')",
    "  if ($env:VOZ_UPDATE_INTERACTIVE -ne '1') { $flags+= '/S' }",
    '  $p=Start-Process -FilePath $env:VOZ_UPDATE_ASSET -ArgumentList $flags -WorkingDirectory $env:VOZ_UPDATE_ROOT -PassThru',
    '  $null=$p.Handle',
    '  $p.WaitForExit()',
    '  $exitCode=$p.ExitCode',
    "  if ($exitCode -ne 0) { throw 'installer' }",
    "  Record 'complete'",
    "} catch { Record 'failed' $stage }",
    "if ($env:VOZ_UPDATE_INTERACTIVE -eq '1' -and $stage -ne 'closing' -and (Test-Path -LiteralPath $env:VOZ_UPDATE_EXE -PathType Leaf)) {",
    '  try { Start-Process -FilePath $env:VOZ_UPDATE_EXE -WorkingDirectory $env:VOZ_UPDATE_ROOT }',
    "  catch { Record 'failed' 'reopen' }",
    '}',
  ].join("\n");

  const powershell = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const bootstrap = [
    "$ErrorActionPreference='Stop';",
    "$ProgressPreference='SilentlyContinue';",
    "Start-Process -FilePath $env:VOZ_UPDATE_POWERSHELL -WindowStyle Hidden -WorkingDirectory $env:VOZ_UPDATE_ROOT",
    "  -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',$env:VOZ_UPDATE_SCRIPT",
  ].join(' ');

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        powershell,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(bootstrap, 'utf16le').toString('base64')],
        {
          cwd: root,
          windowsHide: true,
          env: {
            ...process.env,
            VOZ_UPDATE_PID: String(process.pid),
            VOZ_UPDATE_ASSET: binary,
            VOZ_UPDATE_EXE: executable,
            VOZ_UPDATE_DIGEST: expectedDigest,
            VOZ_UPDATE_VERSION: nextVersion,
            VOZ_UPDATE_RESULT: resultPath,
            VOZ_UPDATE_ROOT: root,
            VOZ_UPDATE_INTERACTIVE: interactive ? '1' : '0',
            VOZ_UPDATE_POWERSHELL: powershell,
            VOZ_UPDATE_SCRIPT: Buffer.from(script, 'utf16le').toString('base64'),
          },
        },
      );
      const timer = setTimeout(() => {
        reject(new Error('O Windows não conseguiu iniciar o auxiliar de atualização.'));
      }, 15_000);
      child.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error('O Windows não conseguiu iniciar o auxiliar de atualização.'));
          return;
        }
        resolve();
      });
    });
  } catch (error) {
    await atomicJson(resultPath, { phase: 'failed', version: nextVersion, reason: 'helper' });
    throw error;
  }
}
