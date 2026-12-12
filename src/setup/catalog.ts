// Catálogo dos motores Python que o assistente de instalação sabe preparar.

export type PyEngine = 'chatterbox' | 'qwen' | 'kokoro';

export interface EngineRecipe {
  id: PyEngine;
  /** Pacotes passados ao `uv pip install`. */
  pip: string[];
  /** Argumentos extras do pip. */
  pipArgs: string[];
  /** Repositório dos pesos no Hugging Face. */
  hfRepo: string;
  /** Estimativa fixa, em bytes, do download dos pacotes (inclui o torch). */
  approxBytes: number;
}

export const RECIPES: Record<PyEngine, EngineRecipe> = {
  chatterbox: {
    id: 'chatterbox',
    pip: ['chatterbox-tts', 'soundfile'],
    pipArgs: [],
    hfRepo: 'ResembleAI/chatterbox',
    // torch (~2,5 GB com CUDA) + dependências do chatterbox: estimativa.
    approxBytes: 3.2e9,
  },
  qwen: {
    id: 'qwen',
    pip: ['qwen-tts', 'soundfile'],
    pipArgs: [],
    hfRepo: 'Qwen/Qwen3-TTS-12Hz-0.6B-Base',
    // torch (~2,5 GB com CUDA) + transformers e afins: estimativa.
    approxBytes: 3e9,
  },
  kokoro: {
    id: 'kokoro',
    pip: ['kokoro', 'espeakng-loader', 'soundfile'],
    pipArgs: ['--only-binary', 'spacy,thinc'],
    hfRepo: 'hexgrad/Kokoro-82M',
    // torch (~2,5 GB com CUDA) + spacy e afins: estimativa.
    approxBytes: 2.8e9,
  },
};
