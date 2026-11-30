import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '../../common/constants/error-codes';
import type { PrismaService } from '../../prisma/prisma.service';

/** O estúdio escolhido para a conta ou para o ajuste: sem id é erro de campo, e id que não existe é 404. */
export async function studioOrFail(prisma: PrismaService, studioId: string | undefined) {
  if (!studioId) {
    throw new BadRequestException({
      message: 'Confira os campos destacados.',
      code: ErrorCode.VALIDATION_ERROR,
      fields: { studioId: 'Escolha o estúdio da conta.' },
    });
  }
  const estudio = await prisma.studio.findUnique({ where: { id: studioId } });
  if (!estudio) throw new NotFoundException({ message: 'Estúdio não encontrado.' });
  return estudio;
}
