/**
 * Codificação de áudio pura, sem dependência de Node nem de Electron.
 *
 * O arquivo é um script clássico: o renderizador o carrega (`index.html`) e usa
 * `encodeWav16k` do escopo global; os testes no Node carregam o mesmo arquivo e
 * leem a função publicada em `globalThis`. Por isso não há `import`/`export`.
 */

/** Taxa de amostragem de destino do ditado (Hz). */
const TARGET_SAMPLE_RATE = 16000;

/**
 * Reamostra amostras mono (Float32, faixa [-1, 1]) para 16 kHz e devolve um WAV
 * PCM 16 bits little-endian (cabeçalho de 44 bytes + dados). A reamostragem é
 * por interpolação linear e preserva a duração (±1 amostra).
 */
function encodeWav16k(samples: Float32Array, sampleRate: number): Uint8Array {
  const length = Math.max(0, Math.round((samples.length * TARGET_SAMPLE_RATE) / sampleRate));
  const resampled = new Float32Array(length);
  if (samples.length > 0) {
    const ratio = sampleRate / TARGET_SAMPLE_RATE;
    for (let i = 0; i < length; i++) {
      const pos = i * ratio;
      const i0 = Math.min(Math.floor(pos), samples.length - 1);
      const i1 = Math.min(i0 + 1, samples.length - 1);
      const frac = pos - i0;
      resampled[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
    }
  }
  return encodeWavPcm16(resampled, TARGET_SAMPLE_RATE);
}

/**
 * Codifica amostras mono (Float32, faixa [-1, 1]) como WAV PCM 16 bits
 * little-endian na taxa informada, sem reamostrar (cabeçalho de 44 bytes + dados).
 */
function encodeWavPcm16(samples: Float32Array, sampleRate: number): Uint8Array {
  const length = samples.length;
  const out = new Uint8Array(44 + length * 2);
  const view = new DataView(out.buffer);
  writeAscii(out, 0, 'RIFF');
  view.setUint32(4, 36 + length * 2, true); // tamanho depois de "RIFF"
  writeAscii(out, 8, 'WAVE');
  writeAscii(out, 12, 'fmt ');
  view.setUint32(16, 16, true); // tamanho do bloco "fmt "
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // bits por amostra
  writeAscii(out, 36, 'data');
  view.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++) {
    const v = samples[i];
    const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }
  return out;
}

/** Escreve ASCII (RIFF/WAVE/fmt /data) num Uint8Array. */
function writeAscii(out: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i);
}

// Publica no escopo global: o renderizador (script clássico) e os testes usam o
// mesmo arquivo sem transformá-lo em módulo.
Object.assign(globalThis, { encodeWav16k, encodeWavPcm16, TARGET_SAMPLE_RATE });
