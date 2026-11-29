import { BadRequestException } from '@nestjs/common';
import { ErrorCode } from '../../common/constants/error-codes';
import type { PrismaService } from '../../prisma/prisma.service';

export function invalido(campo: string, mensagem: string) {
  return new BadRequestException({ message: 'Confira os campos destacados.', code: ErrorCode.VALIDATION_ERROR, fields: { [campo]: mensagem } });
}

/** Os ids de membro que são mesmo deste estúdio, sem repetidos; qualquer outro é erro de campo. */
export async function membersOf(prisma: PrismaService, studioId: string, ids: string[]): Promise<string[]> {
  const unicos = [...new Set(ids)];
  if (!unicos.length) return [];
  const achados = await prisma.user.count({ where: { id: { in: unicos }, studioId, role: 'STUDIO', status: { not: 'INACTIVE' } } });
  if (achados !== unicos.length) throw invalido('memberIds', 'Há membros que não são deste estúdio.');
  return unicos;
}

/** Os ids de grupo que são mesmo deste estúdio, sem repetidos; qualquer outro é erro de campo. */
export async function groupsOf(prisma: PrismaService, studioId: string, ids: string[]): Promise<string[]> {
  const unicos = [...new Set(ids)];
  if (!unicos.length) return [];
  const achados = await prisma.studioGroup.count({ where: { id: { in: unicos }, studioId } });
  if (achados !== unicos.length) throw invalido('groupIds', 'Há grupos que não são deste estúdio.');
  return unicos;
}
