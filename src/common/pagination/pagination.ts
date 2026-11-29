import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import type { Response } from 'express';

/** `?page=2&pageSize=20`. Sem eles: página 1 com 50 itens. O total vem em `X-Total-Count`. */
export class PaginationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

/** Tamanho de página quando o cliente não pede (auditoria B-14): a lista nunca sai inteira de uma vez. */
const TAMANHO_PADRAO = 50;

export function pageArgs(query: PaginationQueryDto): { skip: number; take: number } {
  const pageSize = query.pageSize ?? TAMANHO_PADRAO;
  const page = query.page ?? 1;
  return { skip: (page - 1) * pageSize, take: pageSize };
}

/**
 * O total vai no cabeçalho `X-Total-Count`, e o corpo continua sendo a lista
 * que o app espera — paginar não quebra quem não pagina (Handoff, Tela 05).
 */
export function setTotal(response: Response, total: number): void {
  response.setHeader('X-Total-Count', String(total));
}
