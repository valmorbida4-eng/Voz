// Baixa (uma vez, com cache) o whisper.cpp CPU oficial e o modelo multilíngue,
// confere o SHA-256 fixo e monta `vendor/whisper/` para o instalador do Windows.
// Inclui as DLLs do runtime do Visual C++ (implantação local permitida pela
// licença do redistribuível) para rodar num Windows limpo.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const CACHE = path.join(ROOT, '.cache', 'whisper');
const OUT = path.join(ROOT, 'vendor', 'whisper');

const ASSETS = [
  {
    name: 'whisper-bin-x64.zip',
    url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip',
    sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b',
  },
  {
    name: 'ggml-large-v3-turbo-q5_0.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
    sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
  },
];

const KEEP = /^(whisper-server\.exe|whisper-cli\.exe|whisper\.dll|ggml(-[a-z0-9]+)*\.dll)$/i;
const RUNTIME = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'vcomp140.dll'];

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function fetchAsset(asset: { name: string; url: string; sha256: string }): Promise<string> {
  const file = path.join(CACHE, asset.name);
  if (fs.existsSync(file) && sha256(file) === asset.sha256) return file;
  console.log('Baixando ' + asset.url);
  const response = await fetch(asset.url, { redirect: 'follow' });
  if (!response.ok) throw new Error('Falha ao baixar ' + asset.name + ': HTTP ' + response.status);
  const temp = file + '.part';
  fs.writeFileSync(temp, Buffer.from(await response.arrayBuffer()));
  const got = sha256(temp);
  if (got !== asset.sha256) {
    fs.rmSync(temp, { force: true });
    throw new Error('SHA-256 diferente em ' + asset.name + ': ' + got);
  }
  fs.renameSync(temp, file);
  return file;
}

async function main(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('O Whisper embutido é só para o pacote do Windows.');
  fs.mkdirSync(CACHE, { recursive: true });
  const [zip, model] = await Promise.all(ASSETS.map(fetchAsset));
  const unpacked = path.join(CACHE, 'bin');
  fs.rmSync(unpacked, { recursive: true, force: true });
  fs.mkdirSync(unpacked, { recursive: true });
  // tar.exe do Windows (bsdtar) abre .zip; o caminho fixo evita o tar do Git Bash.
  const tar = path.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'tar.exe');
  execFileSync(tar, ['-xf', zip, '-C', unpacked]);
  const release = path.join(unpacked, 'Release');
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  for (const name of fs.readdirSync(release)) {
    if (KEEP.test(name)) fs.copyFileSync(path.join(release, name), path.join(OUT, name));
  }
  const system = path.join(process.env.SystemRoot || 'C:\Windows', 'System32');
  for (const name of RUNTIME) fs.copyFileSync(path.join(system, name), path.join(OUT, name));
  fs.copyFileSync(model, path.join(OUT, path.basename(model)));
  for (const need of ['whisper-server.exe', 'whisper-cli.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu-x64.dll']) {
    if (!fs.existsSync(path.join(OUT, need))) throw new Error('Faltou ' + need + ' no pacote do whisper.cpp.');
  }
  console.log('Whisper embutido pronto em vendor/whisper (' + fs.readdirSync(OUT).length + ' arquivos).');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
