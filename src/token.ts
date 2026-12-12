import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Token de acesso do modo servidor: `VOZ_TOKEN` se existir; senão o arquivo
 * (32 bytes aleatórios em hex, modo 0600), criado na primeira vez ou quando
 * `renew` pede um novo.
 */
export function loadToken(env: NodeJS.ProcessEnv, file: string, renew: boolean): string {
  const fromEnv = env.VOZ_TOKEN?.trim();
  if (fromEnv) {
    if (!/^[A-Za-z0-9._~-]{32,}$/.test(fromEnv)) {
      throw new Error('VOZ_TOKEN inválido: use ao menos 32 caracteres entre A-Z, a-z, 0-9, ".", "_", "~" e "-".');
    }
    return fromEnv;
  }
  if (!renew) {
    try {
      const stored = fs.readFileSync(file, 'utf8').trim();
      if (/^[0-9a-f]{64}$/.test(stored)) return stored;
    } catch {
      /* ausente: cria abaixo */
    }
  }
  const token = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, token + '\n', { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return token;
}

/** Compara em tempo constante (o tamanho diferente já recusa). */
export function tokenMatches(expected: string, given: string | undefined | null): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(given, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
