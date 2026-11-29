import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { average, ratio, round, sum } from '../../common/utils/numbers';
import type { AgeRating, DevelopmentStage, Game, GameEngine, GameMode, GameSpecs, GameStats, Genre, Platform } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { jsonObject } from '../../common/json';

/** O jogo com o nome do estúdio, como toda lista e detalhe de jogo o carrega. */
export const comEstudio = { studio: { select: { name: true } } } satisfies Prisma.GameInclude;
export type GameRow = Prisma.GameGetPayload<{ include: typeof comEstudio }>;

/**
 * Jogos no formato do contrato, com as estatísticas (Tela 03, RN-03): saem dos testes, das participações
 * e das sessões de cada jogo — poucas consultas para a lista inteira, não uma por jogo.
 */
@Injectable()
export class GameStatsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Jogos no formato do contrato. As estatísticas saem dos testes, das
   * participações e das sessões de cada jogo (Tela 03, RN-03) — três consultas
   * para a lista inteira, não três por jogo.
   */
  async toGames(rows: GameRow[]): Promise<Game[]> {
    if (!rows.length) return [];
    const ids = rows.map((row) => row.id);

    const [testes, participacoes, sessoes] = await Promise.all([
      this.prisma.playtest.findMany({
        where: { gameId: { in: ids } },
        select: {
          gameId: true,
          status: true,
          slots: true,
          untilDisabled: true,
          currentParticipants: true,
          rewardPerSessionCents: true,
          estimatedMinutes: true,
          expiresAt: true,
        },
      }),
      this.prisma.participation.findMany({
        where: { playtest: { gameId: { in: ids } } },
        select: { status: true, rewardStatus: true, playtest: { select: { gameId: true } } },
      }),
      this.prisma.session.findMany({
        where: { participation: { playtest: { gameId: { in: ids } } } },
        select: { overallRating: true, bugsFound: true, participation: { select: { playtest: { select: { gameId: true } } } } },
      }),
    ]);

    return rows.map((row) => {
      const doJogo = testes.filter((teste) => teste.gameId === row.id);
      const abertos = doJogo.filter((teste) => teste.status === 'ACTIVE' || teste.status === 'FULL');
      const suasParticipacoes = participacoes.filter((p) => p.playtest.gameId === row.id);
      const suasSessoes = sessoes.filter((s) => s.participation.playtest.gameId === row.id);
      const recompensas = abertos.map((teste) => teste.rewardPerSessionCents);
      const prazos = abertos.flatMap((teste) => (teste.expiresAt ? [teste.expiresAt.getTime()] : []));

      const stats: GameStats = {
        activeTests: abertos.length,
        completedTests: doJogo.filter((teste) => teste.status === 'FINISHED').length,
        totalPlayers: sum(doJogo.map((teste) => teste.currentParticipants)),
        averageRating: round(average(suasSessoes.flatMap((s) => (s.overallRating === null ? [] : [s.overallRating])))),
        bugsReported: sum(suasSessoes.map((s) => s.bugsFound)),
        pendingRewards: suasParticipacoes.filter((p) => p.status === 'PENDING_REVIEW' && p.rewardStatus === 'PENDING').length,
        remainingRewardCents: sum(
          abertos
            .filter((teste) => !teste.untilDisabled)
            .map((teste) => Math.max(teste.slots - teste.currentParticipants, 0) * teste.rewardPerSessionCents),
        ),
        playingNow: suasParticipacoes.filter((p) => p.status === 'IN_PROGRESS').length,
        campaignProgress: round(
          ratio(sum(abertos.map((teste) => teste.currentParticipants)), sum(abertos.map((teste) => teste.slots))),
          2,
        ),
      };

      return {
        id: row.id,
        studioId: row.studioId,
        studioName: row.studio.name,
        name: row.name,
        tagline: row.tagline,
        description: row.description,
        shortDescription: row.shortDescription,
        bannerUrl: row.bannerUrl,
        thumbnailUrl: row.thumbnailUrl,
        logoUrl: row.logoUrl,
        trailerUrl: row.trailerUrl,
        status: row.status,
        genres: row.genres as Genre[],
        subGenres: row.subGenres,
        platforms: row.platforms as Platform[],
        gameModes: row.gameModes as GameMode[],
        engine: row.engine as GameEngine | null,
        developmentStage: row.developmentStage as DevelopmentStage | null,
        ageRating: row.ageRating as AgeRating | null,
        languages: row.languages,
        setupCompleted: row.setupCompletedAt !== null,
        buildVersion: row.buildVersion,
        minRewardCents: recompensas.length ? Math.min(...recompensas) : 0,
        maxRewardCents: recompensas.length ? Math.max(...recompensas) : 0,
        estimatedMinutes: row.estimatedMinutes || Math.round(average(abertos.map((teste) => teste.estimatedMinutes))),
        stats,
        endsAt: prazos.length ? new Date(Math.max(...prazos)).toISOString() : null,
        isNew: row.isNew,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        specs: jsonObject<GameSpecs>(row.specs, 'Game.specs'),
      };
    });
  }
}
