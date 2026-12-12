// Decide se o Python dos motores passa a ser o venv do assistente.

import type { PyEngine } from './catalog';

/**
 * `before`: motores que o Python atual já tinha (resultado do probe), ou null
 * se não há resultado — aí nunca troca. Só troca se algum motor passou no
 * teste e o Python atual não o tinha.
 */
export function shouldSwitchPython(
  before: Partial<Record<PyEngine, boolean>> | null,
  tested: Partial<Record<PyEngine, boolean>>,
): boolean {
  if (!before) return false;
  return (Object.keys(tested) as PyEngine[]).some((id) => tested[id] === true && before[id] !== true);
}

/** Resultado do probe, como o main o guarda. */
export interface ProbeResult {
  python: string;
  engines: Partial<Record<PyEngine, boolean>> | null;
  error: string | null;
}

/**
 * Motores que o Python atual já tinha. Python vazio ou probe concluído com
 * erro contam como nenhum motor (`{}`); null só se o probe não terminou ou é
 * de outro Python.
 */
export function probeBefore(
  probe: ProbeResult | undefined,
  python: string,
): Partial<Record<PyEngine, boolean>> | null {
  if (!python) return {};
  if (!probe || probe.python !== python) return null;
  if (probe.error) return {};
  return probe.engines ?? {};
}
