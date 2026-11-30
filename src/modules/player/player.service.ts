import { ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ELITE_TIER, MIN_WITHDRAWAL_CENTS, TEST_MODEL_LABELS } from '../../common/constants/domain.constants';
import { SettingsService } from '../../common/settings/settings.service';
import { daysAgo } from '../../common/utils/dates';
import { ratio, sum } from '../../common/utils/numbers';
import { runsOn } from '../../common/utils/platform';
import { genreLabel } from '../../common/utils/vocabulary';
import type { Achievement, AvailableTest, Participation, ParticipationStatus, Platform, PlayerDashboard, UnavailableReason } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import type { UpdatePlayerProfileDto } from './dto/player-profile.dto';
import { participationInclude, toParticipation } from './participation.mapper';
import { PlayerRankingService } from './player-ranking.service';

const testeComJogo = {
  game: { select: { name: true, thumbnailUrl: true, genres: true, studio: { select: { name: true } } } },
} satisfies Prisma.PlaytestInclude;

const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/** Dia da semana em que os saques aprovados são pagos (segunda). */
const DIA_DE_PAGAMENTO = 1;

/** Leituras do jogador. Tudo é filtrado pelo jogador do token (Tela 13, RN-01). */
@Injectable()
export class PlayerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly settings: SettingsService,
    private readonly ranking: PlayerRankingService,
  ) {}

  /** Home do jogador (Figma `197:496`). */
  async getDashboard(playerId: string, platform: Platform | null = null): Promise<PlayerDashboard> {
    const perfil = await this.profileOf(playerId);
    const [participacoes, ganhos, catalogo, ranking] = await Promise.all([
      this.prisma.participation.findMany({
        where: { playerId },
        include: { playtest: { include: testeComJogo } },
        orderBy: { startedAt: 'desc' },
      }),
      this.prisma.ledgerEntry.findMany({
        where: { playerId, type: 'REWARD', status: { not: 'CANCELED' } },
        select: { amountCents: true, createdAt: true },
      }),
      this.getCatalog(playerId, undefined, platform),
      this.ranking.getRanking(playerId, 'week'),
    ]);

    const emAndamento = participacoes.filter((p) => p.status === 'IN_PROGRESS');
    const atual = emAndamento[0];
    const semana = daysAgo(7);
    const hoje = new Date();

    const jogados = new Set(participacoes.map((p) => p.playtest.gameId));
    const destaque = [
      ...new Set(
        catalogo
          .filter((card) => card.status === 'AVAILABLE' && !jogados.has(card.gameId))
          .sort((a, b) => b.rewardCents - a.rewardCents)
          .map((card) => card.gameId),
      ),
    ].slice(0, 4);

    const generos = new Map<string, number>();
    participacoes.forEach((p) => p.playtest.game.genres.forEach((g) => generos.set(g, (generos.get(g) ?? 0) + 1)));
    const totalGeneros = sum([...generos.values()]);

    return {
      ongoing: atual
        ? {
            gameId: atual.playtest.gameId,
            tracks: emAndamento
              .filter((p) => p.playtest.gameId === atual.playtest.gameId)
              .map((p) => ({ id: p.playtestId, name: p.playtest.title, progress: p.progress, rewardCents: p.rewardCents })),
          }
        : null,
      featuredGameIds: destaque,
      earnings: {
        last7DaysCents: sum(ganhos.filter((g) => g.createdAt >= semana).map((g) => g.amountCents)),
        totalCents: sum(ganhos.map((g) => g.amountCents)),
        nextPayoutDays: (DIA_DE_PAGAMENTO - hoje.getDay() + 7) % 7 || 7,
        series: Array.from({ length: 7 }, (_, i) => {
          const dia = daysAgo(6 - i, hoje);
          const doDia = ganhos.filter((g) => g.createdAt.toDateString() === dia.toDateString());
          return { label: DIAS[dia.getDay()], cents: sum(doDia.map((g) => g.amountCents)) };
        }),
      },
      missions: {
        rankPosition: await this.users.rankOf(perfil.level, perfil.xp),
        // Posições ganhas no ranking da semana.
        rankDelta: ranking.delta,
        pending: emAndamento.length,
        nextGoalCents: Math.max(MIN_WITHDRAWAL_CENTS - perfil.balanceCents, 0),
        genres: [...generos.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([genero, n]) => ({ label: genreLabel(genero), value: Math.round(ratio(n, totalGeneros) * 100) })),
      },
      // Teste de que desistiu não conta como feito.
      myTests: participacoes.filter((p) => p.status !== 'ABANDONED').slice(0, 5).map((p) => ({
        id: p.id,
        name: p.playtest.game.name,
        progress: p.status === 'IN_PROGRESS' ? p.progress : 1,
        rewardCents: p.rewardCents,
        gameId: p.playtest.gameId,
        testId: p.playtestId,
        inProgress: p.status === 'IN_PROGRESS',
      })),
    };
  }

  /**
   * Catálogo: testes abertos (qualquer perfil) e os que o
   * jogador já começou, com o estado da participação.
   */
  async getCatalog(playerId: string, gameId?: string, platform: Platform | null = null): Promise<AvailableTest[]> {
    const perfil = await this.profileOf(playerId);
    const testes = await this.prisma.playtest.findMany({
      where: {
        ...(gameId ? { gameId } : {}),
        status: { not: 'DRAFT' },
        OR: [{ status: { in: ['ACTIVE', 'FULL'] } }, { participations: { some: { playerId } } }],
      },
      include: {
        ...testeComJogo,
        build: { select: { platforms: true } },
        participations: { where: { playerId }, select: { status: true, progress: true } },
        retestInvites: { where: { playerId }, select: { id: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const agora = new Date();
    const elite = perfil.tier === ELITE_TIER;
    return testes
      // Todo teste aberto aparece para todos; o público-alvo não restringe. Os exclusivos ELITE aparecem indisponíveis para quem não é, e o convite os abre.
      .map((teste) => {
        const participacao = teste.participations[0];
        const convidado = teste.retestInvites.length > 0;
        const noPrazo = teste.status === 'ACTIVE' && (!teste.expiresAt || teste.expiresAt > agora);
        const comVaga = teste.untilDisabled || teste.currentParticipants < teste.slots;
        const motivo: UnavailableReason | undefined = !noPrazo
          ? teste.status === 'FULL' ? 'NO_SLOTS' : 'CLOSED'
          : !comVaga
            ? 'NO_SLOTS'
            : teste.eliteOnly && !elite && !convidado
              ? 'ELITE_ONLY'
              : !runsOn(teste.build?.platforms, platform)
                ? 'DEVICE_INCOMPATIBLE'
                : undefined;
        const status: ParticipationStatus = participacao?.status ?? (motivo ? 'UNAVAILABLE' : 'AVAILABLE');

        return {
          id: teste.id,
          testId: teste.id,
          gameId: teste.gameId,
          gameName: teste.game.name,
          studioName: teste.game.studio.name,
          thumbnailUrl: teste.game.thumbnailUrl,
          genres: teste.game.genres,
          modelLabel: TEST_MODEL_LABELS[teste.model],
          estimatedMinutes: teste.estimatedMinutes,
          rewardCents: teste.rewardPerSessionCents,
          slotsTotal: teste.slots,
          slotsTaken: teste.currentParticipants,
          expiresAt: (teste.expiresAt ?? agora).toISOString(),
          status,
          requiresRecording: teste.requiresRecording,
          eliteOnly: teste.eliteOnly,
          ...(!participacao && motivo ? { unavailableReason: motivo } : {}),
          ...(participacao?.status === 'ABANDONED' ? { unavailableReason: 'ABANDONED' as const } : {}),
        };
      });
  }

  async listParticipations(playerId: string): Promise<Participation[]> {
    const rows = await this.prisma.participation.findMany({
      where: { playerId },
      include: participationInclude,
      orderBy: { startedAt: 'desc' },
    });
    return rows.map(toParticipation);
  }

  async listAchievements(playerId: string): Promise<Achievement[]> {
    const conquistas = await this.prisma.achievement.findMany({
      include: { players: { where: { playerId }, select: { unlockedAt: true } } },
      orderBy: { id: 'asc' },
    });
    return conquistas.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      icon: c.icon,
      xp: c.xp,
      unlockedAt: c.players[0]?.unlockedAt.toISOString(),
    }));
  }

  /** Localização e data de nascimento — o que decide em que público o jogador cabe. */
  async updateProfile(playerId: string, dto: UpdatePlayerProfileDto): Promise<{ location: string; birthDate: string | null }> {
    await this.profileOf(playerId);
    const perfil = await this.prisma.playerProfile.update({
      where: { userId: playerId },
      data: { location: dto.location, birthDate: dto.birthDate ? new Date(dto.birthDate) : undefined },
    });
    return { location: perfil.location, birthDate: perfil.birthDate?.toISOString() ?? null };
  }

  /** Terminou o tutorial: da próxima vez o modal mostra "Rever tutorial" (Figma `224:7540`). */
  async markTutorialSeen(playerId: string): Promise<{ tutorialSeen: true; seenAt: string }> {
    const perfil = await this.profileOf(playerId);
    const visto = perfil.tutorialSeenAt ?? (await this.prisma.playerProfile.update({
      where: { userId: playerId },
      data: { tutorialSeenAt: new Date() },
    })).tutorialSeenAt!;
    return { tutorialSeen: true, seenAt: visto.toISOString() };
  }

  /** O tester tem participação em algum teste do jogo — a regra de entrada no chat. */
  async hasPlayedGame(playerId: string, gameId: string): Promise<boolean> {
    return (await this.prisma.participation.count({ where: { playerId, playtest: { gameId } } })) > 0;
  }

  private async profileOf(playerId: string) {
    const perfil = await this.prisma.playerProfile.findUnique({ where: { userId: playerId } });
    if (!perfil) throw new ForbiddenException({ message: 'Esta conta não tem perfil de jogador.' });
    return perfil;
  }
}
