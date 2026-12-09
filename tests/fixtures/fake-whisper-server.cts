'use strict';

// `whisper-server` falso para os testes: sobe um servidor HTTP local em
// `--host`:`--port`, responde `GET /health` e `POST /inference` (multipart) com
// o texto configurado, e permite simular falha na subida, demora, servidor que
// nunca escuta e a queda do processo logo após a primeira resposta.

const http = require('node:http');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function flag(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const host = flag(args, '--host') || '127.0.0.1';
  const port = Number(flag(args, '--port'));
  if (!Number.isInteger(port) || port <= 0) {
    console.error('Argumento --port ausente ou inválido.');
    process.exitCode = 2;
    return;
  }

  if (process.env.FAKE_WHISPER_SERVER_FAIL === '1') {
    console.error('falha simulada ao subir o whisper-server');
    process.exitCode = 3;
    return;
  }

  const startMs = Number(process.env.FAKE_WHISPER_SERVER_START_MS || 0);
  if (startMs > 0) await sleep(startMs);

  // Quantas requisições de saúde responder com 503 antes de ficar saudável.
  let health503 = Number(process.env.FAKE_WHISPER_SERVER_HEALTH_503_COUNT || 0);
  // Demora da inferência (para provar que a ociosidade não a mata no meio).
  const inferenceMs = Number(process.env.FAKE_WHISPER_SERVER_INFERENCE_MS || 0);
  // Falha a primeira inferência com 500 (para provar o timer no `finally`).
  let inferenceFailOnce = process.env.FAKE_WHISPER_SERVER_INFERENCE_FAIL_ONCE === '1';

  // Fica vivo sem nunca escutar: usado no teste de tempo-limite de subida.
  if (process.env.FAKE_WHISPER_SERVER_SILENT === '1') {
    console.log('whisper-server falso em silêncio');
    setInterval(() => {}, 60_000);
    return;
  }

  const server = http.createServer((req, res) => {
    const url = req.url || '';
    if (req.method === 'GET' && url.startsWith('/health')) {
      // Servidor "subindo": ainda indisponível até responder 200.
      if (health503 > 0) {
        health503 -= 1;
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        res.end('indisponível');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
      return;
    }
    if (req.method === 'POST' && url.startsWith('/inference')) {
      const chunks: any[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', async () => {
        const body = Buffer.concat(chunks);
        const hasFile = body.includes(Buffer.from('filename="audio.wav"'));
        const hasWav = body.includes(Buffer.from('RIFF'));
        if (!hasFile || !hasWav) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end('corpo inválido');
          return;
        }
        if (inferenceMs > 0) await sleep(inferenceMs);
        if (inferenceFailOnce) {
          inferenceFailOnce = false;
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('falha simulada na inferência');
          return;
        }
        const text = process.env.FAKE_WHISPER_SERVER_TEXT ?? 'Olá mundo.';
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(text);
        if (process.env.FAKE_WHISPER_SERVER_EXIT_AFTER === '1') {
          setTimeout(() => process.exit(0), 10);
        }
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('não encontrado');
  });

  server.listen(port, host, () => {
    console.log(`whisper-server falso ouvindo em ${host}:${port}`);
  });
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exitCode = 1;
});
