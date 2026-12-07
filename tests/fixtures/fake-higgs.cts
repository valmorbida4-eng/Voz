'use strict';

const fs = require('node:fs');
const path = require('node:path');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeWav(samples = 1600) {
  const sampleRate = 16000;
  const channels = 1;
  const bits = 16;
  const blockAlign = (channels * bits) / 8;
  const byteRate = sampleRate * blockAlign;
  const data = Buffer.alloc(samples * blockAlign);

  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(byteRate, 8);
  fmt.writeUInt16LE(blockAlign, 12);
  fmt.writeUInt16LE(bits, 14);

  const header = Buffer.alloc(12);
  header.write('RIFF', 0);
  header.writeUInt32LE(4 + 8 + fmt.length + 8 + data.length, 4);
  header.write('WAVE', 8);

  const fh = Buffer.alloc(8);
  fh.write('fmt ', 0);
  fh.writeUInt32LE(fmt.length, 4);

  const dh = Buffer.alloc(8);
  dh.write('data', 0);
  dh.writeUInt32LE(data.length, 4);

  return Buffer.concat([header, fh, fmt, dh, data]);
}

async function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  if (outIndex < 0 || !args[outIndex + 1]) {
    console.error('Argumento --out ausente.');
    process.exitCode = 2;
    return;
  }

  const out = args[outIndex + 1];
  const delayMs = Number(process.env.FAKE_HIGGS_DELAY_MS || 0);

  if (!process.env.FAKE_HIGGS_NO_FILE) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, makeWav());
    console.log('RTF: 1,2');
    console.log(`Saved: ${out}`);
  } else {
    console.log('RTF: 1,2');
    console.log('FIM_DA_SAIDA_SEM_ARQUIVO');
  }

  if (delayMs > 0) await sleep(delayMs);
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exitCode = 1;
});