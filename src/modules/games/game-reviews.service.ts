import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { GameAccessService } from '../../common/access/game-access.service';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import { pageArgs, type PaginationQueryDto } from '../../common/pagination/pagination';
import { isAnswerFile } from '../../common/storage/answer-files.service';
import type { GameReviewRow } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class GameReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GameAccessService,
  ) {}

  /** Aba "Avaliações" do jogo (Figma `312:7015`): as sessões de todos os testes. */
  async list(user: RequestUser, id: string, query: PaginationQueryDto): Promise<{ items: GameReviewRow[]; total: number }> {
    await this.access.assert(user, id, 'VIEW_REPORTS');
    const where: Prisma.SessionWhereInput = { participation: { playtest: { gameId: id }, status: { not: 'REJECTED' } } };
    const [rows, total] = await Promise.all([
      this.prisma.session.findMany({
        where,
        include: { participation: { select: { playtestId: true, player: { select: { name: true } }, playtest: { select: { title: true } } } } },
        orderBy: { submittedAt: 'desc' },
        ...pageArgs(query),
      }),
      this.prisma.session.count({ where }),
    ]);

    return {
      total,
      items: rows.map((s) => {
        const textos = Object.values(s.answers as Record<string, unknown>).filter((v): v is string => typeof v === 'string' && !!v.trim() && !isAnswerFile(v));
        return {
          sessionId: s.id,
          testId: s.participation.playtestId,
          testTitle: s.participation.playtest.title,
          playerName: s.participation.player.name,
          date: s.submittedAt.toISOString(),
          overallRating: s.overallRating,
          feedbackQuality: s.feedbackQuality,
          bugsFound: s.bugsFound,
          comment: textos.sort((a, b) => b.length - a.length)[0] ?? null,
        };
      }),
    };
  }
}
