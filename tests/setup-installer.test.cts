'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { installEngines } = require('../build/setup/installer');
const { uvAssetUrl, downloadFile, hfRepoBytes } = require('../build/setup/uv');

const ROOT = 'C:\\x\\App e Projetos\\é';

function fakes(opts: { numpy?: string[]; refuse?: string } = {}) {
  const calls: { cmd: string; args: string[] }[] = [];
  const numpy = [...(opts.numpy || ['1.26.4', '1.26.4'])];
  const confirmed: string[] = [];
  const deps = {
    platform: 'win32',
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
    worker: () => ({
      load: async (e: string) => calls.push({ cmd: 'worker', args: ['load', e] }),
      say: async () => calls.push({ cmd: 'worker', args: ['say'] }),
      kill: async () => {},
    }),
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
    .filter((c) => !c.cmd.toLowerCase().endsWith('tar.exe'))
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
    'download:uv-x86_64-pc-windows-msvc.zip',
    'venv',
    'numpy',
    'pip:--only-binary spacy,thinc kokoro espeakng-loader',
    'numpy',
    'snapshot',
    'worker:load',
    'worker:say',
  ]);
  assert.ok(f.calls[1].cmd.toLowerCase().endsWith('tar.exe'), 'extrai o uv logo após o download');
  assert.strictEqual(res.tested.kokoro, true);
  assert.strictEqual(res.numpyChanged, null);
  assert.strictEqual(res.python, path.win32.join(ROOT, 'python-env', 'Scripts', 'python.exe'));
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
  assert.deepStrictEqual(venv.args, ['venv', '--python', '3.11', path.win32.join(ROOT, 'python-env')]);
  const pip = f.calls.find((c) => c.args[0] === 'pip')!;
  assert.strictEqual(pip.args[3], path.win32.join(ROOT, 'python-env', 'Scripts', 'python.exe'));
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
  assert.strictEqual(await hfRepoBytes('a/b', ok), 15);
  assert.strictEqual(await hfRepoBytes('a/b', async () => ({ ok: false })), null);
  assert.strictEqual(await hfRepoBytes('a/b', async () => { throw new Error('x'); }), null);
});
