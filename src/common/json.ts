import type { Prisma } from '@prisma/client';

/**
 * Colunas JSON do Prisma chegam como `JsonValue`, sem forma garantida. Estes helpers
 * checam o formato na leitura, para um dado inconsistente falhar perto da origem e
 * não longe, dentro de uma conta qualquer (auditoria I-02).
 */

const ehObjeto = (valor: unknown): valor is Record<string, unknown> =>
  typeof valor === 'object' && valor !== null && !Array.isArray(valor);

/** Valor da API → coluna JSON. O único ponto onde o tipo do Prisma é afirmado na escrita. */
export function toJson(valor: unknown): Prisma.InputJsonValue {
  return valor as Prisma.InputJsonValue;
}

/** Coluna JSON que guarda uma lista de objetos. Vazia ou ausente vira `[]`; itens que não são objeto saem. */
export function jsonList<T>(valor: unknown): T[] {
  return Array.isArray(valor) ? (valor.filter(ehObjeto) as T[]) : [];
}

/** Coluna JSON que guarda um objeto. Qualquer outra forma é erro de dado, com o nome da coluna. */
export function jsonObject<T>(valor: unknown, coluna: string): T {
  if (!ehObjeto(valor)) throw new Error(`Coluna JSON "${coluna}" com formato inesperado: esperava um objeto.`);
  return valor as T;
}

/** Como `jsonObject`, para coluna que pode estar vazia (`null`). */
export function jsonObjectOrNull<T>(valor: unknown, coluna: string): T | null {
  return valor === null || valor === undefined ? null : jsonObject<T>(valor, coluna);
}
