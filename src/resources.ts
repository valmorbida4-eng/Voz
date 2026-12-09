import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { ENGINES, type EngineId } from './engines';
import type { WhisperDevice } from './whisper';

/** Um gibibyte, unidade usada nas mensagens e nas necessidades por motor. */
export const GIB = 1024 ** 3;

/** Memória física do sistema (bytes). */
export interface RamInfo {
  free: number;
  total: number;
}

/**
 * Memória da GPU (bytes). `free`/`total` ficam `null` quando o dado não pôde
 * ser lido — sem medição o Voz nunca bloqueia, apenas não avisa.
 */
export interface VramInfo {
  free: number | null;
  total: number | null;
}

export interface EngineNeed {
  ram: number;
  vram: number;
}

/**
 * Necessidade estimada de memória de cada motor, em bytes (aproximada;
 * ajustável num só lugar). Os motores de CPU rodam no worker Python; o Higgs
 * ocupa VRAM na GPU e uma parcela menor de RAM.
 */
export const ENGINE_NEEDS: Record<EngineId, EngineNeed> = {
  chatterbox: { ram: 4 * GIB, vram: 0 },
  qwen: { ram: 4 * GIB, vram: 0 },
  kokoro: { ram: 1 * GIB, vram: 0 },
  higgs: { ram: 1 * GIB, vram: 3.5 * GIB },
};

/**
 * Necessidade estimada do Whisper (modelo turbo) para transcrever, em bytes.
 * O `whisper-cli` não é um motor de fala: entra no aviso de memória da aba
 * Transcrever, nunca em `ENGINE_NEEDS`.
 */
export const WHISPER_NEED: EngineNeed = { ram: 1 * GIB, vram: 2 * GIB };

/**
 * Necessidade estimada do Whisper rodando na **CPU**: sem GPU, os pesos do
 * modelo vão todos para a RAM (cerca de 2 GB), e não há VRAM.
 */
export const WHISPER_CPU_NEED: EngineNeed = { ram: 2 * GIB, vram: 0 };

export type ResourceLevel = 'ok' | 'atencao' | 'insuficiente';

export interface ResourceCheck {
  level: ResourceLevel;
  mensagens: string[];
}

/** Reservas mínimas que o sistema e a GPU devem manter livres. */
export const RAM_RESERVE = GIB;
export const VRAM_RESERVE = 0.5 * GIB;

/** "3,5 GB": valor em bytes com uma casa decimal no formato pt-BR. */
export function gb(bytes: number): string {
  return (Math.max(0, bytes) / GIB).toFixed(1).replace('.', ',') + ' GB';
}

/**
 * "2 GB" / "0,5 GB": como `gb`, mas sem casa decimal quando o valor é inteiro
 * (usado nas necessidades redondas do Whisper, ex.: 2 GB de VRAM).
 */
export function gbCurto(bytes: number): string {
  const value = Math.max(0, bytes) / GIB;
  return Number.isInteger(value) ? `${value} GB` : gb(bytes);
}

/**
 * RAM total e livre do sistema. `null` quando o sistema não informa (nunca
 * bloqueia). `osApi` é injetável nos testes.
 */
export function readRam(osApi: Pick<typeof os, 'totalmem' | 'freemem'> = os): RamInfo | null {
  const total = Number(osApi.totalmem());
  const free = Number(osApi.freemem());
  if (!Number.isFinite(total) || total <= 0) return null;
  if (!Number.isFinite(free) || free < 0) return null;
  return { total, free: Math.min(free, total) };
}

/**
 * Script do Windows: total pelo registro (maior placa = dedicada) e uso pelo
 * contador `\GPU Adapter Memory(*)\Dedicated Usage` (maior instância). Tudo em
 * uma passada; saída em JSON. Só leitura, sem elevação.
 */
export function vramProbeScript(): string {
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    "$base='HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'",
    "$sizes=@(Get-ChildItem $base -ErrorAction SilentlyContinue | ForEach-Object { $p=Get-ItemProperty $_.PSPath -Name 'HardwareInformation.qwMemorySize' -ErrorAction SilentlyContinue; if($p.'HardwareInformation.qwMemorySize'){ [double]$p.'HardwareInformation.qwMemorySize' } })",
    "$used=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -ErrorAction SilentlyContinue | ForEach-Object { [double]$_.DedicatedUsage })",
    "$total=if($sizes.Count){ ($sizes | Measure-Object -Maximum).Maximum } else { $null }",
    "$use=if($used.Count){ ($used | Measure-Object -Maximum).Maximum } else { $null }",
    "[pscustomobject]@{total=$total;used=$use} | ConvertTo-Json -Compress",
  ].join(';');
}

/**
 * Interpreta a saída JSON do script do Windows: `free` só existe quando total
 * e uso foram lidos; caso contrário fica `null` (desconhecido).
 */
export function parseWindowsVram(text: string): VramInfo | null {
  let data: { total?: unknown; used?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const toFinite = (value: unknown): number =>
    typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
      ? Number(value)
      : NaN;
  const total = toFinite(data.total);
  const used = toFinite(data.used);
  const hasTotal = Number.isFinite(total) && total > 0;
  const hasUsed = Number.isFinite(used) && used >= 0;
  if (!hasTotal && !hasUsed) return null;
  return {
    total: hasTotal ? total : null,
    free: hasTotal && hasUsed ? Math.max(0, total - used) : null,
  };
}

function readBytes(read: (file: string) => string, file: string): number | null {
  try {
    const text = read(file).trim();
    if (!/^\d+$/.test(text)) return null;
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * VRAM pelo sysfs do Linux (amdgpu): `mem_info_vram_total`/`mem_info_vram_used`
 * de cada `card*`; vale a placa com o maior total (dedicada). Sem leitura,
 * `null`.
 */
export function parseLinuxVram(
  readFileText: (file: string) => string,
  readdirNames: (dir: string) => string[],
  root = '/sys/class/drm',
): VramInfo | null {
  let cards: string[];
  try {
    cards = readdirNames(root).filter((name) => /^card\d+$/.test(name));
  } catch {
    return null;
  }
  let best: VramInfo | null = null;
  for (const card of cards) {
    const base = `${root}/${card}/device`;
    const total = readBytes(readFileText, `${base}/mem_info_vram_total`);
    if (total === null || total <= 0) continue;
    if (best && total <= (best.total ?? 0)) continue;
    const used = readBytes(readFileText, `${base}/mem_info_vram_used`);
    best = { total, free: used === null ? null : Math.max(0, total - used) };
  }
  return best;
}

export interface VramDeps {
  platform?: NodeJS.Platform;
  readFileText?: (file: string) => string;
  readdirNames?: (dir: string) => string[];
  run?: (script: string) => Promise<string>;
  linuxRoot?: string;
}

/**
 * Executa o PowerShell em modo oculto, sem perfil, com prazo de 5 s. É só
 * leitura; qualquer falha vira `null` em `readVram`.
 */
export function runPowerShell(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
    );
  });
}

/**
 * VRAM total e livre: registro + contador no Windows, sysfs no Linux; `null`
 * (desconhecido) nas demais plataformas ou quando a leitura falha. Nunca lança.
 */
export async function readVram(deps: VramDeps = {}): Promise<VramInfo | null> {
  const platform = deps.platform ?? process.platform;
  try {
    if (platform === 'win32') {
      const run = deps.run ?? runPowerShell;
      return parseWindowsVram(await run(vramProbeScript()));
    }
    if (platform === 'linux') {
      const readFileText = deps.readFileText ?? ((file: string) => fs.readFileSync(file, 'utf8'));
      const readdirNames = deps.readdirNames ?? ((dir: string) => fs.readdirSync(dir));
      return parseLinuxVram(readFileText, readdirNames, deps.linuxRoot ?? '/sys/class/drm');
    }
  } catch {
    return null;
  }
  return null;
}

/** Soma das necessidades dos motores marcados (bytes). */
export function neededFor(engines: readonly EngineId[]): EngineNeed {
  const need: EngineNeed = { ram: 0, vram: 0 };
  for (const id of engines) {
    const item = ENGINE_NEEDS[id];
    if (!item) continue;
    need.ram += item.ram;
    need.vram += item.vram;
  }
  return need;
}

/**
 * Compara os motores marcados com a RAM/VRAM medidas. Devolve `ok`, `atencao`
 * (cabe no limite) ou `insuficiente`, com mensagens em pt-BR. Nunca bloqueia a
 * geração: é só aviso. Sem medição (RAM/VRAM `null`) o recurso é ignorado.
 */
export function checkResources(
  engines: readonly EngineId[],
  ram: RamInfo | null,
  vram: VramInfo | null,
): ResourceCheck {
  const need = neededFor(engines);
  const insuficiente: string[] = [];
  const atencao: string[] = [];

  if (need.vram > 0 && vram && vram.free !== null) {
    const labels = engines
      .filter((id) => (ENGINE_NEEDS[id]?.vram ?? 0) > 0)
      .map((id) => ENGINES[id].label);
    const quem = labels.length === 1 ? `o ${labels[0]}` : 'os motores marcados';
    const desmarque = labels.length === 1 ? `desmarque o ${labels[0]}` : 'desmarque um motor';
    if (vram.free < need.vram) {
      insuficiente.push(
        `A GPU tem ${gb(vram.free)} livres e ${quem} precisa de cerca de ${gb(need.vram)}. ` +
          `Feche o que usa a GPU ou ${desmarque}.`,
      );
    } else if (vram.free < need.vram + VRAM_RESERVE) {
      atencao.push(
        `A GPU tem ${gb(vram.free)} livres e ${quem} precisa de cerca de ${gb(need.vram)}; ` +
          `é pouco, mas deve caber.`,
      );
    }
  }

  if (need.ram > 0 && ram) {
    if (ram.free < need.ram) {
      insuficiente.push(
        `A RAM tem ${gb(ram.free)} livres e os motores marcados precisam de cerca de ${gb(need.ram)}. ` +
          `Feche outros programas ou desmarque um motor.`,
      );
    } else if (ram.free < need.ram + RAM_RESERVE) {
      atencao.push(
        `A RAM tem ${gb(ram.free)} livres e os motores marcados precisam de cerca de ${gb(need.ram)}; ` +
          `é pouco, mas deve caber.`,
      );
    }
  }

  if (insuficiente.length) return { level: 'insuficiente', mensagens: insuficiente };
  if (atencao.length) return { level: 'atencao', mensagens: atencao };
  return { level: 'ok', mensagens: [] };
}

/**
 * Compara a memória livre com a necessidade do Whisper (transcrição). Mesmo
 * formato de aviso dos motores de voz, mas o Whisper não se "desmarca": a
 * orientação é fechar o que usa o recurso. É só aviso; transcrever continua
 * liberado. Sem medição (`ram`/`vram` nulos ou `free` desconhecido), ignora.
 * Na CPU, os pesos vão para a RAM: a VRAM é ignorada e a necessidade é de RAM.
 */
export function checkWhisper(
  ram: RamInfo | null,
  vram: VramInfo | null,
  device: WhisperDevice = 'gpu',
): ResourceCheck {
  const need = device === 'cpu' ? WHISPER_CPU_NEED : WHISPER_NEED;
  const insuficiente: string[] = [];
  const atencao: string[] = [];

  if (need.vram > 0 && vram && vram.free !== null) {
    if (vram.free < need.vram) {
      insuficiente.push(
        `A GPU tem ${gbCurto(vram.free)} livres e o Whisper precisa de cerca de ` +
          `${gbCurto(need.vram)}. Feche o que usa a GPU.`,
      );
    } else if (vram.free < need.vram + VRAM_RESERVE) {
      atencao.push(
        `A GPU tem ${gbCurto(vram.free)} livres e o Whisper precisa de cerca de ` +
          `${gbCurto(need.vram)}; é pouco, mas deve caber.`,
      );
    }
  }

  if (need.ram > 0 && ram) {
    if (ram.free < need.ram) {
      insuficiente.push(
        `A RAM tem ${gbCurto(ram.free)} livres e o Whisper precisa de cerca de ` +
          `${gbCurto(need.ram)}. Feche outros programas.`,
      );
    } else if (ram.free < need.ram + RAM_RESERVE) {
      atencao.push(
        `A RAM tem ${gbCurto(ram.free)} livres e o Whisper precisa de cerca de ` +
          `${gbCurto(need.ram)}; é pouco, mas deve caber.`,
      );
    }
  }

  if (insuficiente.length) return { level: 'insuficiente', mensagens: insuficiente };
  if (atencao.length) return { level: 'atencao', mensagens: atencao };
  return { level: 'ok', mensagens: [] };
}
