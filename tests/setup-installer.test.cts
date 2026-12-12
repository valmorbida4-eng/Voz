'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { installEngines, workerScriptPath } = require('../build/setup/installer');
const { uvAssetUrl, downloadFile, hfRepoBytes, killTree } = require('../build/setup/uv');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-inst-'));
const ROOT = path.join(BASE, 'App e Projetos', 'é');
const WIN = process.platform === 'win32';
const PY = WIN ? path.join(ROOT, 'python-env', 'Scripts', 'python.exe') : path.join(ROOT, 'python-env', 'bin', 'python');
const UV_ZIP = WIN ? 'uv-x86_64-pc-windows-msvc.zip' : 'uv-x86_64-unknown-linux-gnu.tar.gz';
process.on('exit', () => fs.rmSync(BASE, { recursive: true, force: true }));

function fakes(opts: { numpy?: string[]; refuse?: string; worker?: any } = {}) {
  const calls: { cmd: string; args: string[] }[] = [];
  const numpy = [...(opts.numpy || ['1.26.4', '1.26.4'])];
  const confirmed: string[] = [];
  const deps = {
    platform: process.platform,
    arch: 'x64',
    hfBytes: async () => 1000,
    download: async (url: string) => {
      calls.push({ cmd: 'download', args: [url] });
    },
    run: async (cmd: string, args: string[]) => {
      calls.push({ cmd, args });
      if (args[1] === 'import numpy;print(numpy.__version__)') return { code: 0, stdout: numpy.shift() + '\n' };
      return { code: 0, stdout: '' };
    },
    worker: opts.worker || (() => ({
      load: async (e: string) => calls.push({ cmd: 'worker', args: ['load', e] }),
      say: async () => calls.push({ cmd: 'worker', args: ['say'] }),
      kill: async () => {},
    })),
  };
  const hooks = {
    signal: new AbortController().signal,
    log: () => {},
    progress: () => {},
    confirm: async (item: { kind: string }) => {
      confirmed.push(item.kind);
      return item.kind !== opts.refuse;
    },
  };
  return { calls, deps, hooks, confirmed };
}

test('recusar o item pip cancela sem chamar uv pip install', async () => {
  const f = fakes({ refuse: 'pip' });
  await assert.rejects(installEngines(['kokoro'], ROOT, f.hooks, f.deps), { message: 'Instalação cancelada.' });
  assert.ok(!f.calls.some((c) => c.args[0] === 'pip' && c.args[1] === 'install'));
  assert.deepStrictEqual(f.confirmed, ['uv', 'python', 'pip']);
});

test('ordem dos comandos para kokoro', async () => {
  const f = fakes();
  const res = await installEngines(['kokoro'], ROOT, f.hooks, f.deps);
  const seq = f.calls
    .filter((c) => !/tar(\.exe)?$/i.test(c.cmd))
    .map((c) => {
      if (c.cmd === 'download') return 'download:' + path.basename(c.args[0]);
      if (c.cmd === 'worker') return 'worker:' + c.args[0];
      if (c.args[0] === 'venv') return 'venv';
      if (c.args[0] === 'pip') return 'pip:' + c.args.slice(4).join(' ');
      if (c.args[1].includes('numpy')) return 'numpy';
      if (c.args[1].includes('snapshot_download')) return 'snapshot';
      return '?';
    });
  assert.deepStrictEqual(seq, [
    'download:' + UV_ZIP,
    'venv',
    'numpy',
    'pip:--only-binary spacy,thinc kokoro espeakng-loader soundfile',
    'numpy',
    'snapshot',
    'worker:load',
    'worker:say',
  ]);
  assert.ok(/tar(\.exe)?$/i.test(f.calls[1].cmd), 'extrai o uv logo após o download');
  assert.ok(fs.existsSync(path.join(ROOT, 'uv')) && !fs.existsSync(path.join(ROOT, 'uv.tmp')));
  assert.strictEqual(res.tested.kokoro, true);
  assert.strictEqual(res.numpyChanged, null);
  assert.strictEqual(res.python, PY);
});

test('numpy 1.26.4 -> 2.1.0 preenche numpyChanged', async () => {
  const f = fakes({ numpy: ['1.26.4', '2.1.0'] });
  const res = await installEngines(['kokoro'], ROOT, f.hooks, f.deps);
  assert.deepStrictEqual(res.numpyChanged, { before: '1.26.4', after: '2.1.0' });
});

test('root com espaços e acentos chega como itens separados, sem aspas', async () => {
  const f = fakes();
  await installEngines(['kokoro'], ROOT, f.hooks, f.deps);
  const venv = f.calls.find((c) => c.args[0] === 'venv')!;
  assert.deepStrictEqual(venv.args, ['venv', '--python', '3.11', path.join(ROOT, 'python-env')]);
  const pip = f.calls.find((c) => c.args[0] === 'pip')!;
  assert.strictEqual(pip.args[3], PY);
  for (const c of f.calls) for (const a of c.args) assert.ok(!a.startsWith('"'), a);
});

test('downloadFile cancelado não deixa .part', async () => {
  const server = http.createServer((_req: unknown, res: any) => {
    res.writeHead(200, { 'content-length': '100000' });
    res.write(Buffer.alloc(1000));
    const t = setInterval(() => res.write(Buffer.alloc(10)), 50);
    res.on('close', () => clearInterval(t));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-dl-'));
  const dest = path.join(dir, 'uv.zip');
  const ac = new AbortController();
  try {
    await assert.rejects(
      downloadFile(`http://127.0.0.1:${port}/uv.zip`, dest, (done: number) => {
        if (done >= 1000) ac.abort();
      }, ac.signal),
      { message: 'Instalação cancelada.' },
    );
    assert.ok(!fs.existsSync(dest + '.part'));
    assert.ok(!fs.existsSync(dest));
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadFile completo renomeia o .part', async () => {
  const server = http.createServer((_req: unknown, res: any) => res.end('abc'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-dl-'));
  const dest = path.join(dir, 'a.bin');
  try {
    await downloadFile(`http://127.0.0.1:${server.address().port}/a`, dest, () => {}, new AbortController().signal);
    assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'abc');
    assert.ok(!fs.existsSync(dest + '.part'));
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uvAssetUrl', () => {
  assert.ok(uvAssetUrl('linux', 'arm64').endsWith('uv-aarch64-unknown-linux-gnu.tar.gz'));
  assert.strictEqual(
    uvAssetUrl('win32', 'x64'),
    'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip',
  );
});

test('hfRepoBytes soma siblings e devolve null em falha (fetch falso)', async () => {
  const ok = async (url: string) => {
    assert.strictEqual(url, 'https://huggingface.co/api/models/a/b?blobs=true');
    return { ok: true, json: async () => ({ siblings: [{ size: 10 }, { size: 5 }, {}] }) };
  };
  assert.strictEqual(await hfRepoBytes('a/b', undefined, ok), 15);
  assert.strictEqual(await hfRepoBytes('a/b', undefined, async () => ({ ok: false })), null);
  assert.strictEqual(await hfRepoBytes('a/b', undefined, async () => { throw new Error('x'); }), null);
});

test('item ausente do plano recusa o download sem confirmação', async () => {
  const f = fakes();
  const deps = { ...f.deps, buildPlan: () => [] };
  await assert.rejects(installEngines(['kokoro'], path.join(BASE, 'vazio'), f.hooks, deps), /não encontrado/);
  assert.deepStrictEqual(f.confirmed, []);
  assert.ok(!f.calls.some((c) => c.cmd === 'download'));
});

test('abort durante o teste do motor mata o worker e cancela', async () => {
  const ac = new AbortController();
  let killed = false;
  const f = fakes({
    worker: () => ({
      load: () => new Promise(() => { setTimeout(() => ac.abort(), 10); }),
      say: async () => {},
      kill: async () => { killed = true; },
    }),
  });
  const hooks = { ...f.hooks, signal: ac.signal };
  await assert.rejects(installEngines(['kokoro'], path.join(BASE, 'abort'), hooks, f.deps), { message: 'Instalação cancelada.' });
  assert.ok(killed);
});

test('snapshot_download recebe o repositório por sys.argv', async () => {
  const f = fakes();
  await installEngines(['kokoro'], path.join(BASE, 'argv'), f.hooks, f.deps);
  const snap = f.calls.find((c) => c.args[1] && c.args[1].includes('snapshot_download'))!;
  assert.ok(snap.args[1].includes('sys.argv[1]') && !snap.args[1].includes('hexgrad'));
  assert.strictEqual(snap.args[2], 'hexgrad/Kokoro-82M');
});

test('falha na extração do uv não deixa uv nem uv.tmp', async () => {
  const f = fakes();
  const root = path.join(BASE, 'tarfail');
  const run = f.deps.run;
  const deps = { ...f.deps, run: async (cmd: string, args: string[]) => (/tar(\.exe)?$/i.test(cmd) ? { code: 1, stdout: '' } : run(cmd, args)) };
  await assert.rejects(installEngines(['kokoro'], root, f.hooks, deps));
  assert.ok(!fs.existsSync(path.join(root, 'uv')) && !fs.existsSync(path.join(root, 'uv.tmp')));
});

test('killTree usa taskkill /T no Windows e -pid no Linux', () => {
  const spawned: any[] = [];
  const fakeSpawn: any = (cmd: string, args: string[]) => { spawned.push([cmd, args]); return { on: () => {} }; };
  killTree(42, 'win32', fakeSpawn);
  assert.deepStrictEqual(spawned, [['taskkill', ['/PID', '42', '/T', '/F']]]);
  const kills: any[] = [];
  killTree(42, 'linux', fakeSpawn, (pid: number, sig: string) => kills.push([pid, sig]));
  assert.deepStrictEqual(kills, [[-42, 'SIGKILL']]);
});

test('hfRepoBytes repassa signal com timeout', async () => {
  let got: any;
  await hfRepoBytes('a/b', new AbortController().signal, async (_u: string, init: any) => { got = init; return { ok: false }; });
  assert.ok(got.signal instanceof AbortSignal);
});

test('worker de teste usa o script recebido, não o __dirname', () => {
  const script = path.join(BASE, 'resources', 'python', 'voz_worker.py');
  assert.strictEqual(workerScriptPath({ scriptPath: script }), script);
});
