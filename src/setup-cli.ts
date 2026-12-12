// Modo sem janela: instala os motores Python pelo terminal.
// Uso: node build/setup-cli.js --motores kokoro,qwen [--sim] [--pasta <dir>]

import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { RECIPES, type PyEngine } from './setup/catalog';
import { installEngines } from './setup/installer';
import type { DownloadItem } from './setup/plan';
import { downloadFile, runProcess } from './setup/uv';

export interface SetupArgs {
  engines: PyEngine[];
  yes: boolean;
  root: string;
}

export function parseSetupArgs(argv: string[]): SetupArgs {
  let list: string | null = null;
  let yes = false;
  let root = path.join(os.homedir(), '.voz');
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--sim') yes = true;
    else if (a === '--motores') {
      const v = argv[i + 1];
      if (!v || v.startsWith('--')) throw new Error('Informe --motores');
      list = v;
      i++;
    }
    else if (a === '--pasta') {
      const v = argv[++i];
      if (!v) throw new Error('Informe o caminho depois de --pasta');
      root = v;
    } else throw new Error(`Argumento desconhecido: ${a}`);
  }
  if (!list) throw new Error('Informe --motores');
  const engines: PyEngine[] = [];
  for (const id of list.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!Object.prototype.hasOwnProperty.call(RECIPES, id)) throw new Error(`Motor desconhecido: ${id}`);
    if (!engines.includes(id as PyEngine)) engines.push(id as PyEngine);
  }
  if (engines.length === 0) throw new Error('Informe --motores');
  return { engines, yes, root };
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'tamanho desconhecido';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${u === 0 ? v : v.toFixed(1)} ${units[u]}`;
}

export interface ConfirmIo {
  yes: boolean;
  /** Faz a pergunta; null quando a entrada foi fechada antes da resposta. */
  question(text: string): Promise<string | null>;
  print(line: string): void;
}

/** Confirma um download. Resposta vazia é "não"; entrada fechada cancela. */
export async function askConfirm(item: DownloadItem, io: ConfirmIo): Promise<boolean> {
  const text = `Baixar ${item.name} de ${item.origin} (${formatBytes(item.bytes)})?`;
  if (io.yes) {
    io.print(`${text} [s/N] s (--sim)`);
    return true;
  }
  const answer = await io.question(`${text} [s/N] `);
  if (answer === null) throw new Error('Instalação cancelada.');
  const a = answer.trim().toLowerCase();
  return a === 's' || a === 'sim';
}

async function main(): Promise<number> {
  let args: SetupArgs;
  try {
    args = parseSetupArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${(err as Error).message}`);
    console.error('Uso: node build/setup-cli.js --motores kokoro,qwen [--sim] [--pasta <dir>]');
    return 2;
  }

  const ac = new AbortController();
  process.on('SIGINT', () => {
    console.error('\nCancelando…');
    ac.abort();
  });

  // Com --sim não há pergunta, então não se abre a entrada.
  let rl: readline.Interface | null = null;
  let pending: ((v: string | null) => void) | null = null;
  if (!args.yes) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on('SIGINT', () => {
      ac.abort();
      pending?.(null);
      pending = null;
    });
    rl.on('close', () => {
      // Entrada fechada (EOF ou Ctrl+D) com pergunta pendente = cancelar.
      pending?.(null);
      pending = null;
    });
  }
  const rlRef = rl;
  const io: ConfirmIo = {
    yes: args.yes,
    print: (line) => console.log(line),
    question: (text) =>
      new Promise<string | null>((resolve) => {
        if (!rlRef) return resolve(null);
        pending = resolve;
        rlRef.question(text, (a) => {
          pending = null;
          resolve(a);
        });
      }),
  };

  try {
    const result = await installEngines(args.engines, args.root, {
      signal: ac.signal,
      log: (line) => console.log(line),
      progress: (p) => {
        const pct = p.total ? ` ${Math.floor((p.done / p.total) * 100)}%` : '';
        if (process.stdout.isTTY) process.stdout.write(`\r${p.step}${pct}   `);
      },
      confirm: (item: DownloadItem) => askConfirm(item, io),
    }, {
      run: runProcess,
      download: downloadFile,
      scriptPath: path.join(__dirname, '..', 'python', 'voz_worker.py'),
    });
    console.log('');
    let ok = true;
    for (const id of args.engines) {
      const passed = result.tested[id] === true;
      if (!passed) ok = false;
      console.log(`${id}: ${passed ? 'passou no teste' : 'falhou no teste'}`);
    }
    if (result.numpyChanged) {
      console.log(`Aviso: o numpy mudou de ${result.numpyChanged.before} para ${result.numpyChanged.after}.`);
    }
    console.log(`Python do venv (configure este caminho na Voz): ${result.python}`);
    return ok ? 0 : 1;
  } catch (err) {
    console.error(`\n${(err as Error).message}`);
    return 1;
  } finally {
    rlRef?.close();
  }
}

if (require.main === module) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
