import * as fs from 'fs';
import * as path from 'path';
import { isEngineId, type EngineId } from './engines';

export interface ParsedArgs {
  /** Motores conhecidos pedidos em `--engine`, na ordem e sem repetição. */
  engines: EngineId[];
  /** Ids de `--engine` que não existem. */
  unknown: string[];
  /** Caminho absoluto de `.gguf` existente pedido em `--model` (senão null). */
  model: string | null;
  /** Avisos legíveis para a tela. */
  warnings: string[];
}

/** Subconjunto de `fs` usado por `parseArgs`, injetável nos testes. */
export interface ArgsFs {
  existsSync(target: string): boolean;
}

const realFs: ArgsFs = { existsSync: (target) => fs.existsSync(target) };

/**
 * Interpreta os argumentos de linha de comando do Voz (contrato combinado com
 * o launcher): `--engine=<ids separados por vírgula>` (chatterbox|higgs|qwen|
 * kokoro) e `--model=<caminho absoluto de .gguf>`. Só lê `argv` e o sistema de
 * arquivos injetado — nada é aplicado aqui.
 */
export function parseArgs(argv: readonly string[], fsApi: ArgsFs = realFs): ParsedArgs {
  const engines: EngineId[] = [];
  const unknown: string[] = [];
  const warnings: string[] = [];
  let model: string | null = null;

  for (const arg of argv) {
    if (arg.startsWith('--engine=')) {
      const ids = arg
        .slice('--engine='.length)
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      for (const id of ids) {
        if (isEngineId(id)) {
          if (!engines.includes(id)) engines.push(id);
        } else if (!unknown.includes(id)) {
          unknown.push(id);
          warnings.push(`Motor desconhecido: ${id}.`);
        }
      }
    } else if (arg.startsWith('--model=')) {
      const value = arg.slice('--model='.length).trim();
      if (!value) {
        warnings.push('O argumento --model ficou sem caminho.');
      } else if (!path.isAbsolute(value)) {
        warnings.push(`O caminho do modelo precisa ser absoluto: ${value}.`);
      } else if (path.extname(value).toLowerCase() !== '.gguf') {
        warnings.push(`O modelo precisa ser um arquivo .gguf: ${value}.`);
      } else if (!fsApi.existsSync(value)) {
        warnings.push(`O arquivo do modelo não existe: ${value}.`);
      } else {
        model = value;
      }
    }
  }

  return { engines, unknown, model, warnings };
}
