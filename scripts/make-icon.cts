'use strict';

// Gera build/icon.png (512px) e build/icon.ico a partir de src/assets/logo.svg.
// Requer o Inkscape no PATH (inkscape.com no Windows; inkscape no Linux).
// Uso: npm run icons

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const logo = path.join(root, 'src', 'assets', 'logo.svg');
const buildDir = path.join(root, 'build');
fs.mkdirSync(buildDir, { recursive: true });

function exportPng(target, size) {
  const exe = process.platform === 'win32' ? 'inkscape.com' : 'inkscape';
  execFileSync(
    exe,
    [`--export-filename=${target}`, `--export-width=${size}`, `--export-height=${size}`, logo],
    { stdio: 'inherit' },
  );
}

// Brinde da barra / Linux: uma imagem quadrada de 512px.
exportPng(path.join(buildDir, 'icon.png'), 512);

// Windows: ICO com várias resoluções, cada uma como PNG embutido (Vista+).
const sizes = [16, 24, 32, 48, 64, 128, 256];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-icon-'));
const images = sizes.map((size) => {
  const file = path.join(tmp, `${size}.png`);
  exportPng(file, size);
  return { size, data: fs.readFileSync(file) };
});

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reservado
header.writeUInt16LE(1, 2); // tipo 1 = ícone
header.writeUInt16LE(images.length, 4);

const entries: any[] = [];
let offset = 6 + images.length * 16;
for (const { size, data } of images) {
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size >= 256 ? 0 : size, 0); // largura (0 = 256)
  entry.writeUInt8(size >= 256 ? 0 : size, 1); // altura (0 = 256)
  entry.writeUInt8(0, 2); // paleta de cores
  entry.writeUInt8(0, 3); // reservado
  entry.writeUInt16LE(1, 4); // planos
  entry.writeUInt16LE(32, 6); // bits por pixel
  entry.writeUInt32LE(data.length, 8);
  entry.writeUInt32LE(offset, 12);
  entries.push(entry);
  offset += data.length;
}

fs.writeFileSync(
  path.join(buildDir, 'icon.ico'),
  Buffer.concat([header, ...entries, ...images.map((image) => image.data)]),
);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`Ícones gerados em build/: icon.png (512) e icon.ico (${sizes.join(', ')}).`);
