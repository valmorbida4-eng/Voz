/**
 * Preparo de áudio de referência para clonagem de voz, sem `import`/`export`
 * (script clássico, como `wav16.ts`): o renderizador carrega `cvaudio.js` e os
 * testes leem as funções publicadas em `globalThis`.
 */

/** Taxa de amostragem da referência de voz (Hz). */
const CLONE_SAMPLE_RATE = 24000;

/**
 * Escolhe trechos do mais longo para o mais curto até somar ao menos `target`
 * segundos, com no máximo `max` trechos. Devolve os caminhos na ordem escolhida.
 */
function pickClips(
  clips: { path: string; seconds: number }[],
  target = 10,
  max = 4,
): string[] {
  const sorted = [...clips].sort((a, b) => b.seconds - a.seconds);
  const chosen: string[] = [];
  let total = 0;
  for (const clip of sorted) {
    if (chosen.length >= max || total >= target) break;
    chosen.push(clip.path);
    total += clip.seconds;
  }
  return chosen;
}

/** Concatena trechos PCM com `gapSeconds` de silêncio entre eles (não nas pontas). */
function joinPcm(chunks: Float32Array[], rate = CLONE_SAMPLE_RATE, gapSeconds = 0.3): Float32Array {
  const gap = Math.round(rate * gapSeconds);
  const total = chunks.reduce((sum, c) => sum + c.length, 0) + gap * Math.max(0, chunks.length - 1);
  const out = new Float32Array(total);
  let offset = 0;
  chunks.forEach((chunk, index) => {
    if (index > 0) offset += gap;
    out.set(chunk, offset);
    offset += chunk.length;
  });
  return out;
}

/** Codifica PCM mono como WAV 16 bits na taxa dada (reaproveita `wav16.ts`). */
function encodeWav16(pcm: Float32Array, rate: number): ArrayBuffer {
  const wav = (globalThis as any).encodeWavPcm16(pcm, rate) as Uint8Array;
  return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer;
}

/**
 * Decodifica um arquivo de áudio qualquer (o que o Chromium entende: MP3, Ogg
 * Vorbis/Opus, M4A/AAC, WEBM, FLAC, WAV) para PCM mono na taxa pedida.
 */
async function decodeToMono(buf: ArrayBuffer, rate: number): Promise<Float32Array> {
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    const length = Math.max(1, Math.ceil(decoded.duration * rate));
    const offline = new OfflineAudioContext(1, length, rate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0).slice();
  } finally {
    void ctx.close();
  }
}

/** Decodifica um arquivo de áudio qualquer para PCM mono a 24 kHz. */
function decodeToMono24k(buf: ArrayBuffer): Promise<Float32Array> {
  return decodeToMono(buf, CLONE_SAMPLE_RATE);
}

Object.assign(globalThis, { pickClips, joinPcm, encodeWav16, decodeToMono, decodeToMono24k, CLONE_SAMPLE_RATE });
