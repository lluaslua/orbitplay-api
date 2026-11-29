import { Injectable } from '@nestjs/common';
import { daysAgo } from '../../common/utils/dates';
import type { PlayerRanking, RankingPeriod, RankingRow } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';

/** Janela de cada período do ranking, em dias. `all` compara com a semana passada. */
const DIAS_DO_PERIODO: Record<RankingPeriod, number> = { week: 7, month: 30, all: 7 };

/** O Figma prevê recompensa para o Top 10. */
const TOP_RANKING = 10;

/** Ranking de XP do jogador (Figma `1527:9437`): semana, mês e geral, com a posição de quem pede. */
@Injectable()
export class PlayerRankingService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Ranking pelo XP ganho no período (card "Missões e Ranking", Figma
   * `197:496`). A variação compara com o período anterior do mesmo tamanho.
   */
  async getRanking(playerId: string, period: RankingPeriod): Promise<PlayerRanking> {
    const agora = new Date();
    const dias = DIAS_DO_PERIODO[period];
    const inicio = period === 'all' ? null : daysAgo(dias, agora);
    const atual = await this.xpRanking(inicio, agora);
    // "Geral" compara com o ranking de uma semana atrás; os outros, com a janela anterior.
    const anterior =
      period === 'all' ? await this.xpRanking(null, daysAgo(dias, agora)) : await this.xpRanking(daysAgo(dias * 2, agora), inicio!);

    const posicao = (lista: { playerId: string }[]) => lista.findIndex((linha) => linha.playerId === playerId) + 1;
    const agoraEm = posicao(atual);
    const antesEm = posicao(anterior);

    const ids = [...new Set([...atual.slice(0, TOP_RANKING).map((l) => l.playerId), playerId])];
    const contas = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, avatarUrl: true, player: { select: { tier: true, level: true } } },
    });
    const linha = (dado: { playerId: string; xp: number; sessions: number }, position: number): RankingRow => {
      const conta = contas.find((c) => c.id === dado.playerId);
      return {
        position,
        playerId: dado.playerId,
        name: conta?.name ?? '',
        avatarUrl: conta?.avatarUrl ?? null,
        tier: conta?.player?.tier ?? '',
        level: conta?.player?.level ?? 1,
        xp: dado.xp,
        sessions: dado.sessions,
      };
    };

    return {
      period,
      top: atual.slice(0, TOP_RANKING).map((dado, i) => linha(dado, i + 1)),
      me: agoraEm ? linha(atual[agoraEm - 1], agoraEm) : null,
      delta: agoraEm && antesEm ? antesEm - agoraEm : 0,
      totalPlayers: atual.length,
    };
  }

  /** Jogadores por XP ganho em sessões enviadas na janela — recusada não conta. */
  private async xpRanking(desde: Date | null, ate: Date): Promise<{ playerId: string; xp: number; sessions: number }[]> {
    const grupos = await this.prisma.participation.groupBy({
      by: ['playerId'],
      where: { status: { in: ['PENDING_REVIEW', 'COMPLETED'] }, finishedAt: { ...(desde ? { gte: desde } : {}), lt: ate } },
      _sum: { xpEarned: true },
      _count: { _all: true },
    });
    return grupos
      .map((g) => ({ playerId: g.playerId, xp: g._sum.xpEarned ?? 0, sessions: g._count._all }))
      .filter((g) => g.xp > 0)
      .sort((a, b) => b.xp - a.xp || a.playerId.localeCompare(b.playerId));
  }
}
