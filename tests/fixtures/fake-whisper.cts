'use strict';

// `whisper-cli` falso para os testes: lê `-f`/`-of`/`-osrt`, imprime o
// progresso (`-pp`), grava `<of>.txt` (e `.srt` quando pedido) e permite
// simular falha, texto vazio e atraso por variável de ambiente.

const fs = require('node:fs');
const path = require('node:path');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function flag(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const out = flag(args, '-of');
  if (!out) {
    console.error('Argumento -of ausente.');
    process.exitCode = 2;
    return;
  }
  const hasSrt = args.includes('-osrt');

  console.log('whisper_print_progress_callback: progress =  50%');

  const delayMs = Number(process.env.FAKE_WHISPER_MS || 0);
  if (delayMs > 0) await sleep(delayMs);

  if (process.env.FAKE_WHISPER_FAIL === '1') {
    console.error('falha simulada do whisper-cli');
    process.exitCode = 3;
    return;
  }

  console.log('whisper_print_progress_callback: progress = 100%');

  const text = process.env.FAKE_WHISPER_TEXT ?? 'Olá mundo.';
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out + '.txt', text);
  if (hasSrt) {
    fs.writeFileSync(out + '.srt', '1\n00:00:00,000 --> 00:00:02,000\n' + text + '\n');
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exitCode = 1;
});
