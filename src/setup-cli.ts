// Modo sem janela: instala os motores Python pelo terminal.
// Uso: node build/setup-cli.js --motores kokoro,qwen [--sim] [--pasta <dir>]

import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { RECIPES, type PyEngine } from './setup/catalog';
import { installEngines } from './setup/installer';
import type { DownloadItem } from './setup/plan';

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
    else if (a === '--motores') list = argv[++i] ?? null;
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
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  process.on('SIGINT', () => {
    console.error('\nCancelando…');
    ac.abort();
  });

  const ask = (q: string) => new Promise<string>((resolve) => rl.question(q, resolve));
  try {
    const result = await installEngines(args.engines, args.root, {
      signal: ac.signal,
      log: (line) => console.log(line),
      progress: (p) => {
        const pct = p.total ? ` ${Math.floor((p.done / p.total) * 100)}%` : '';
        process.stdout.write(`\r${p.step}${pct}   `);
      },
      confirm: async (item: DownloadItem) => {
        const text = `Baixar ${item.name} de ${item.origin} (${formatBytes(item.bytes)})?`;
        if (args.yes) {
          console.log(`${text} [s/N] s (--sim)`);
          return true;
        }
        const answer = (await ask(`${text} [s/N] `)).trim().toLowerCase();
        return answer === 's' || answer === 'sim';
      },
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
    rl.close();
  }
}

if (require.main === module) {
  void main().then((code) => process.exit(code));
}
