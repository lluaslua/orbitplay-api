import { compare, getRounds, hash } from 'bcryptjs';
import { bcryptCost } from '../../config/env';

/** Custo do bcrypt (ver `config/env.ts`). Hashes mais fracos são refeitos no próximo login. */
export { bcryptCost };

/**
 * Hash de uma senha qualquer, para a comparação levar o mesmo tempo quando o
 * e-mail não existe. Feito uma vez, com o MESMO custo das contas reais: com
 * custo menor a resposta de e-mail inexistente sairia bem mais rápida.
 */
let hashFalso: Promise<string> | null = null;
function falso(): Promise<string> {
  return (hashFalso ??= hash('senha-que-nunca-confere', bcryptCost()));
}

export function hashPassword(senha: string): Promise<string> {
  return hash(senha, bcryptCost());
}

/** Compara mesmo sem conta (ou com convite sem senha): não dá para descobrir e-mails pelo tempo de resposta. */
export async function verifyPassword(senha: string, hashGuardado: string | null | undefined): Promise<boolean> {
  const usavel = hashGuardado && hashGuardado !== UNUSABLE_PASSWORD_HASH ? hashGuardado : null;
  const resultado = await compare(senha, usavel ?? (await falso())).catch(() => false);
  return usavel ? resultado : false;
}

/** Hash feito com custo menor que o atual — vale refazer quando a senha acabou de ser conferida. */
export function needsRehash(hashGuardado: string): boolean {
  try {
    return getRounds(hashGuardado) < bcryptCost();
  } catch {
    return false;
  }
}

/** Senha que nunca confere — conta convidada que ainda não definiu a sua. */
export const UNUSABLE_PASSWORD_HASH = '!';
