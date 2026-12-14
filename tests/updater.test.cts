'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const { rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { setTimeout: wait } = require('node:timers/promises');

const { checksum, downloadDeadline, selectRelease, stallGuard, updateAsset, version } = require('../build/updates');

// --- seleção de release e asset -------------------------------------------

const SHA = 'a'.repeat(64);
const assetName = 'Voz-Setup-0.2.0-win-x64.exe';

function release(tag, assets: any[] = []) {
  return { tag_name: tag, draft: false, prerelease: false, assets, published_at: '2026-12-06' };
}

function installer(name = assetName, overrides: any = {}) {
  return { name, state: 'uploaded', size: 1_000_000, digest: 'sha256:' + SHA, ...overrides };
}

test('updateAsset só tem instalador para o Windows x64', () => {
  assert.equal(updateAsset('0.2.0', 'win32', 'x64'), assetName);
  assert.equal(updateAsset('0.2.0', 'win32', 'arm64'), undefined);
  assert.equal(updateAsset('0.2.0', 'linux', 'x64'), undefined);
  assert.equal(updateAsset('0.2.0', 'darwin', 'x64'), undefined);
  assert.equal(updateAsset('x.y.z', 'win32', 'x64'), undefined);
});

test('selectRelease descreve a versão mais nova e o instalador verificado', () => {
  const assets = [installer(), installer(assetName + '.sha256', { size: 90, digest: undefined })];
  const info = selectRelease([release('v0.2.0', assets)], '0.1.0', 'win32', 'x64');
  assert.equal(info.status, 'available');
  assert.equal(info.version, '0.2.0');
  assert.equal(info.asset, assetName);
  assert.equal(info.sha256, SHA);
  assert.equal(info.size, 1_000_000);
  assert.ok(info.url.includes('/tag/v0.2.0'));
});

test('selectRelease sem release nova devolve current', () => {
  const info = selectRelease([release('v0.1.0')], '0.1.0', 'win32', 'x64');
  assert.equal(info.status, 'current');
});

test('selectRelease no Linux avisa que a atualização é manual (unsupported)', () => {
  const info = selectRelease([release('v0.2.0')], '0.1.0', 'linux', 'x64');
  assert.equal(info.status, 'unsupported');
  assert.equal(info.version, '0.2.0');
});

test('selectRelease sem .sha256 na release devolve asset_unavailable', () => {
  const info = selectRelease([release('v0.2.0', [installer()])], '0.1.0', 'win32', 'x64');
  assert.equal(info.status, 'asset_unavailable');
});

test('selectRelease ignora rascunhos e pré-releases', () => {
  const draft = { ...release('v0.3.0', [installer('Voz-Setup-0.3.0-win-x64.exe')]), draft: true };
  const info = selectRelease([draft, release('v0.2.0')], '0.1.0', 'win32', 'x64');
  assert.equal(info.version, '0.2.0');
});

test('checksum confere o arquivo certo e recusa divergência', () => {
  assert.doesNotThrow(() => checksum(`${SHA}  ${assetName}\n`, assetName, SHA));
  assert.doesNotThrow(() => checksum(`${SHA.toUpperCase()} *${assetName}\r\n`, assetName, SHA));
  assert.throws(() => checksum(`${SHA}  outro.exe\n`, assetName, SHA), /diverge/i);
  assert.throws(() => checksum('', assetName, SHA), /diverge/i);
});

// --- prazo do download -----------------------------------------------------

test('downloadDeadline mantém 3 minutos para arquivo pequeno', () => {
  assert.equal(downloadDeadline(8192), 180_000);
  assert.equal(downloadDeadline(0), 180_000);
});

test('downloadDeadline dá tempo ao instalador grande em conexão de 2 Mbit/s', () => {
  // O instalador do Windows passou de 600 MiB na 0.4.2; com o prazo fixo de
  // 3 minutos a atualização só terminava acima de ~27 Mbit/s.
  const size = 610 * 1024 ** 2;
  const secondsAt2Mbit = size / (2_000_000 / 8);
  assert.ok(downloadDeadline(size) >= secondsAt2Mbit * 1000, String(downloadDeadline(size)));
  // E não fica sem teto: o maior instalador aceito (1024 MiB) cabe em 3 horas.
  assert.ok(downloadDeadline(1024 * 1024 ** 2) <= 3 * 3600 * 1000);
});

test('stallGuard aborta quando o download para de receber dados', async () => {
  const guard = stallGuard(80);
  try {
    await wait(40);
    guard.touch();
    await wait(60);
    assert.equal(guard.signal.aborted, false, 'dado recente adia o corte');
    await wait(120);
    assert.equal(guard.signal.aborted, true, 'sem dados pelo intervalo inteiro, corta');
  } finally {
    guard.clear();
  }
});

test('stallGuard liberado não aborta depois', async () => {
  const guard = stallGuard(30);
  guard.clear();
  await wait(80);
  assert.equal(guard.signal.aborted, false);
});

test('a versão instalada vem do package.json', () => {
  const pkg = require('../package.json');
  assert.equal(version, pkg.version);
});

// --- auxiliar de instalação no Windows ------------------------------------

test('o auxiliar de atualização sobrevive ao processo e registra o resultado',
  { skip: process.platform !== 'win32', timeout: 110_000 }, async (t) => {
    const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    if (!existsSync(compiler)) return t.skip('O compilador de fixture do .NET não está disponível.');
    const temp = mkdtempSync(join(tmpdir(), 'voz-installer-test-'));
    t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
    const source = join(temp, 'fixture.cs');
    const exe = join(temp, 'fixture.exe');
    writeFileSync(source, `
      using System;
      class Fixture {
        public static int Main(string[] args) {
          if (Array.IndexOf(args, "/currentuser") < 0 || Array.IndexOf(args, "/S") < 0) return 42;
          return Environment.GetEnvironmentVariable("VOZ_FIXTURE_FAIL") == "1" ? 7 : 0;
        }
      }
    `);
    const compiled = spawnSync(compiler, ['/nologo', '/target:winexe', '/out:' + exe, source], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(compiled.status, 0, compiled.stderr || compiled.stdout);
    const digest = createHash('sha256').update(readFileSync(exe)).digest('hex');
    const updateModule = resolve(__dirname, '../build/updates.js');
    const launch = 'const [p,e,d,dir]=process.argv.slice(1); require(p).launchVerifiedUpdate(e,e,d,"9.0.0",dir,false).catch(error=>{console.error(error);process.exitCode=1;});';
    for (const fail of [true, false]) {
      const profile = join(temp, fail ? 'failure' : 'success');
      // O diretório é passado explicitamente e difere do padrão (`<perfil>/updates`):
      // o resultado precisa sair no mesmo lugar que o processo principal consulta.
      const updatesDir = join(profile, 'updates-explicit');
      const child = spawn(process.execPath, ['-e', launch, updateModule, exe, digest, updatesDir], {
        stdio: 'inherit',
        env: { ...process.env, VOZ_DATA_DIR: profile, VOZ_FIXTURE_FAIL: fail ? '1' : '0' },
      });
      const code = await new Promise((done, reject) => {
        child.once('error', reject);
        child.once('close', done);
      });
      assert.equal(code, 0);
      let result;
      const deadline = Date.now() + 40_000;
      while (Date.now() < deadline) {
        await wait(100);
        try {
          result = JSON.parse(
            readFileSync(join(updatesDir, 'last-update.json'), 'utf8').replace(/^\uFEFF/, ''),
          );
        } catch {
          continue;
        }
        if (['failed', 'complete'].includes(result.phase)) break;
      }
      assert.equal(result?.phase, fail ? 'failed' : 'complete', JSON.stringify(result));
      assert.equal(result.exit_code, fail ? 7 : 0, JSON.stringify(result));
      if (fail) assert.equal(result.reason, 'installer');
      assert.equal(existsSync(join(profile, 'updates', 'last-update.json')), false,
        'não deve gravar no diretório padrão quando outro é informado');
    }
  });
