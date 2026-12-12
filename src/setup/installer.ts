// Orquestra a instalação dos motores Python: uv, venv, pacotes, pesos e teste.
// Cada download é confirmado antes; recusar encerra com "Instalação cancelada.".

import * as fs from 'fs';
import * as path from 'path';
import { RECIPES, type PyEngine } from './catalog';
import { buildPlan, type DownloadItem } from './plan';
import { downloadFile, hfRepoBytes, runProcess, tarCommand, uvAssetUrl, type ProcRunner } from './uv';

export interface InstallHooks {
  confirm(item: DownloadItem): Promise<boolean>;
  log(line: string): void;
  progress(p: { step: string; done: number; total: number | null }): void;
  signal: AbortSignal;
}

/** Parte do PyWorker usada no teste do motor. */
export interface TestWorker {
  load(engine: PyEngine): Promise<void>;
  say(req: { text: string; ref: null; ref_text: null; out: string }): Promise<unknown>;
  kill(): Promise<void>;
}

export interface InstallDeps {
  run: ProcRunner;
  download: typeof downloadFile;
  /** Cria o worker de teste para o Python do venv. */
  worker?: (python: string) => TestWorker;
  /** Caminho de `voz_worker.py` (no app instalado fica em resources/python). */
  scriptPath?: string;
  hfBytes?: (repo: string, signal?: AbortSignal) => Promise<number | null>;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Monta o plano; injetável nos testes. */
  buildPlan?: typeof buildPlan;
}

export interface InstallResult {
  python: string;
  numpyChanged: { before: string; after: string } | null;
  tested: Record<PyEngine, boolean>;
}

const CANCELLED = 'Instalação cancelada.';
const TEST_PHRASE = 'Olá, tudo bem?';

/** Script do worker de teste: o recebido do chamador; o do checkout só como último recurso. */
export function workerScriptPath(deps: Pick<InstallDeps, 'scriptPath'>): string {
  return deps.scriptPath ?? path.join(__dirname, '..', '..', 'python', 'voz_worker.py');
}

function defaultWorker(script: string): (python: string) => TestWorker {
  return (python) => {
    // Carregado sob demanda: o installer não depende do worker nos testes.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PyWorker } = require('../py_worker') as typeof import('../py_worker');
    return new PyWorker({ python, script, idleMs: 0 });
  };
}

function findFile(dir: string, name: string): string | null {
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) {
      const f = findFile(p, name);
      if (f) return f;
    }
  }
  return null;
}

export async function installEngines(
  engines: PyEngine[],
  root: string,
  hooks: InstallHooks,
  deps: InstallDeps = { run: runProcess, download: downloadFile },
): Promise<InstallResult> {
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const hfBytes = deps.hfBytes ?? ((repo: string, s?: AbortSignal) => hfRepoBytes(repo, s));
  const makeWorker = deps.worker ?? defaultWorker(workerScriptPath(deps));
  const { signal } = hooks;

  const uvDir = p.join(root, 'uv');
  const uvName = win ? 'uv.exe' : 'uv';
  const envDir = p.join(root, 'python-env');
  const python = win ? p.join(envDir, 'Scripts', 'python.exe') : p.join(envDir, 'bin', 'python');

  const check = (): void => {
    if (signal.aborted) throw new Error(CANCELLED);
  };
  const ask = async (item: DownloadItem | undefined): Promise<void> => {
    check();
    // Sem item no plano não há confirmação: nunca baixar assim.
    if (!item) throw new Error('Item do plano não encontrado; download sem confirmação recusado.');
    if (!(await hooks.confirm(item))) throw new Error(CANCELLED);
  };
  const exec = async (step: string, cmd: string, args: string[]): Promise<string> => {
    check();
    hooks.progress({ step, done: 0, total: null });
    const r = await deps.run(cmd, args, (l) => hooks.log(l), signal);
    check();
    if (r.code !== 0) throw new Error(`Falhou (${r.code}): ${cmd} ${args.join(' ')}`);
    return r.stdout;
  };
  const numpyVersion = async (): Promise<string | null> => {
    check();
    const r = await deps.run(python, ['-c', 'import numpy;print(numpy.__version__)'], undefined, signal);
    return r.code === 0 ? r.stdout.trim() || null : null;
  };

  let uv = findFile(uvDir, uvName);
  const haveVenv = fs.existsSync(python);
  const weightSizes: Partial<Record<PyEngine, number | null>> = {};
  for (const id of engines) weightSizes[id] = await hfBytes(RECIPES[id].hfRepo, signal);
  const plan = (deps.buildPlan ?? buildPlan)(engines, { uv: !!uv, venv: haveVenv, weights: {} }, { uv: null, weights: weightSizes });
  const find = (kind: DownloadItem['kind'], name?: string): DownloadItem | undefined =>
    plan.find((i) => i.kind === kind && (name === undefined || i.name === name));

  // uv
  if (!uv) {
    await ask(find('uv'));
    const url = uvAssetUrl(platform, arch);
    // Extrai numa pasta temporária e só renomeia para <root>/uv se der certo.
    const tmpDir = p.join(root, 'uv.tmp');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    const archive = p.join(tmpDir, url.slice(url.lastIndexOf('/') + 1));
    try {
      await deps.download(url, archive, (done, total) => hooks.progress({ step: 'uv', done, total }), signal);
      await exec('uv', tarCommand(platform), [win ? '-xf' : '-xzf', archive, '-C', tmpDir]);
      fs.rmSync(archive, { force: true });
      fs.rmSync(uvDir, { recursive: true, force: true });
      fs.renameSync(tmpDir, uvDir);
    } catch (err) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      throw err;
    }
    uv = findFile(uvDir, uvName) ?? p.join(uvDir, uvName);
  }
  const uvExe = uv as string;

  // venv (o uv baixa o Python 3.11)
  if (!haveVenv) {
    await ask(find('python'));
    await exec('python', uvExe, ['venv', '--python', '3.11', envDir]);
  }

  let numpyChanged = null as InstallResult['numpyChanged'];
  const tested = { chatterbox: false, qwen: false, kokoro: false } as Record<PyEngine, boolean>;

  for (const id of engines) {
    const r = RECIPES[id];
    await ask(find('pip', r.pip.join(' ')));
    const before = await numpyVersion();
    await exec(`pip:${id}`, uvExe, ['pip', 'install', '--python', python, ...r.pipArgs, ...r.pip]);
    const after = await numpyVersion();
    if (before && after && before !== after) {
      numpyChanged = { before: numpyChanged?.before ?? before, after };
      hooks.log(`Aviso: o numpy mudou de ${before} para ${after}.`);
    }

    await ask(find('weights', r.hfRepo));
    await exec(`pesos:${id}`, python, [
      '-c',
      'import sys; from huggingface_hub import snapshot_download as s; s(sys.argv[1])',
      r.hfRepo,
    ]);

    check();
    hooks.progress({ step: `teste:${id}`, done: 0, total: null });
    const worker = makeWorker(python);
    let onAbort: (() => void) | null = null;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error(CANCELLED));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    aborted.catch(() => undefined);
    try {
      await Promise.race([
        (async () => {
          await worker.load(id);
          await worker.say({ text: TEST_PHRASE, ref: null, ref_text: null, out: p.join(root, `teste-${id}.wav`) });
        })(),
        aborted,
      ]);
      tested[id] = true;
    } catch (err) {
      if (signal.aborted) throw new Error(CANCELLED);
      hooks.log(`Teste do ${id} falhou: ${(err as Error).message}`);
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      await worker.kill();
    }
  }

  return { python, numpyChanged, tested };
}
