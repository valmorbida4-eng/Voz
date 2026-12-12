// Monta a lista de downloads que o assistente vai pedir para confirmar.

import { RECIPES, type PyEngine } from './catalog';

export interface DownloadItem {
  kind: 'uv' | 'python' | 'pip' | 'weights';
  name: string;
  origin: string;
  /** Tamanho em bytes, ou null quando desconhecido (nunca 0). */
  bytes: number | null;
}

export interface PlanHave {
  uv: boolean;
  venv: boolean;
  weights: Partial<Record<PyEngine, boolean>>;
}

export interface PlanSizes {
  uv: number | null;
  weights: Partial<Record<PyEngine, number | null>>;
}

const UV_ORIGIN = 'https://github.com/astral-sh/uv/releases/latest';
const PYTHON_ORIGIN = 'https://github.com/astral-sh/python-build-standalone/releases';
const PYPI_ORIGIN = 'https://pypi.org/';

export function buildPlan(engines: PyEngine[], have: PlanHave, sizes: PlanSizes): DownloadItem[] {
  const items: DownloadItem[] = [];
  if (!have.uv) {
    items.push({ kind: 'uv', name: 'uv', origin: UV_ORIGIN, bytes: sizes.uv ?? null });
  }
  if (!have.venv) {
    // O uv baixa o Python 3.11; o tamanho não é consultado de antemão.
    items.push({ kind: 'python', name: 'Python 3.11', origin: PYTHON_ORIGIN, bytes: null });
  }
  for (const id of engines) {
    const r = RECIPES[id];
    items.push({ kind: 'pip', name: r.pip.join(' '), origin: PYPI_ORIGIN, bytes: r.approxBytes });
  }
  for (const id of engines) {
    if (have.weights[id]) continue;
    const r = RECIPES[id];
    items.push({
      kind: 'weights',
      name: r.hfRepo,
      origin: `https://huggingface.co/${r.hfRepo}`,
      bytes: sizes.weights[id] ?? null,
    });
  }
  return items;
}
