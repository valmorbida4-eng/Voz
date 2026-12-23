/** Zoom da interface: degraus fixos entre 50% e 200%, como nos navegadores. */
const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const MIN = STEPS[0];
const MAX = STEPS[STEPS.length - 1];

export type ZoomDirection = 'in' | 'out' | 'reset';

/** Valor fora da faixa vai para o limite mais próximo; inválido vira 100%. */
export function clampZoom(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(MAX, Math.max(MIN, Math.round(n * 100) / 100));
}

/** Próximo degrau, mesmo que o valor atual esteja entre dois degraus. */
export function stepZoom(current: unknown, direction: ZoomDirection): number {
  if (direction === 'reset') return 1;
  const now = clampZoom(current);
  if (direction === 'in') return STEPS.find((step) => step > now) ?? MAX;
  return [...STEPS].reverse().find((step) => step < now) ?? MIN;
}

export function isZoomDirection(value: unknown): value is ZoomDirection {
  return value === 'in' || value === 'out' || value === 'reset';
}

interface KeyInput {
  type?: string;
  key?: string;
  code?: string;
  control?: boolean;
  alt?: boolean;
}

/** Atalhos Ctrl com +, - e 0, inclusive no teclado numérico. */
export function zoomKey(input: KeyInput): ZoomDirection | null {
  if (input.type !== 'keyDown' || !input.control || input.alt) return null;
  if (input.key === '+' || input.key === '=' || input.code === 'NumpadAdd') return 'in';
  if (input.key === '-' || input.key === '_' || input.code === 'NumpadSubtract') return 'out';
  if (input.key === '0' || input.code === 'Numpad0') return 'reset';
  return null;
}
