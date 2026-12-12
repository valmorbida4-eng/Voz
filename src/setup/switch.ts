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
