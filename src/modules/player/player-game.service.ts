import { Injectable } from '@nestjs/common';
import type { GameAchievement, Platform, PlayerGameHistory, PlayerGameTest } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { achievementProgress } from './achievements.service';
import { KIND_TONE } from './participation.mapper';
import { PlayerService } from './player.service';

/** O que o jogador vê dentro de um jogo: testes, conquistas e histórico (abas do detalhe do jogo). */
@Injectable()
export class PlayerGameService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly player: PlayerService,
  ) {}

  /**
   * Tabela "Testes disponíveis" do jogo (Figma `199:1291`). "Baixando build" é
   * estado do app do tester — a API só sabe que ele começou (CONTINUE).
   */
  async listGameTests(playerId: string, gameId: string, platform: Platform | null = null): Promise<PlayerGameTest[]> {
    const cards = await this.player.getCatalog(playerId, gameId, platform);
    const testes = await this.prisma.playtest.findMany({
      where: { id: { in: cards.map((card) => card.testId) } },
      include: { participations: { where: { playerId }, select: { progress: true } } },
    });

    return cards.map((card) => {
      const teste = testes.find((t) => t.id === card.testId)!;
      const action: PlayerGameTest['action'] =
        card.status === 'AVAILABLE'
          ? 'START'
          : card.status === 'IN_PROGRESS'
            ? 'CONTINUE'
            : card.status === 'UNAVAILABLE' || card.status === 'ABANDONED'
              ? 'UNAVAILABLE'
              : 'REVIEW';
      return {
        id: teste.id,
        name: teste.title,
        kind: teste.kind,
        kindTone: KIND_TONE[teste.model],
        expiresAt: card.expiresAt,
        estimatedMinutes: teste.estimatedMinutes,
        slotsTaken: teste.currentParticipants,
        slotsTotal: teste.slots,
        progress: teste.participations[0]?.progress ?? 0,
        rewardCents: teste.rewardPerSessionCents,
        boosted: teste.boostCents > 0,
        action,
        eliteOnly: teste.eliteOnly,
        requiresController: teste.requiresController,
        ...(card.unavailableReason ? { unavailableReason: card.unavailableReason } : {}),
      };
    });
  }

  /** Aba "Conquistas" do jogo (Figma `224:6222`): as do jogo e as que valem para todos. */
  async listGameAchievements(playerId: string, gameId: string): Promise<GameAchievement[]> {
    const [conquistas, sessoesNoJogo] = await Promise.all([
      this.prisma.gameAchievement.findMany({
        where: { OR: [{ gameId }, { gameId: null }] },
        include: { players: { where: { playerId, gameId }, select: { unlockedAt: true } } },
        orderBy: { position: 'asc' },
      }),
      this.prisma.session.count({ where: { participation: { playerId, playtest: { gameId } } } }),
    ]);
    return conquistas.map((c) => {
      const progresso = achievementProgress(c.rule, sessoesNoJogo);
      return {
        id: c.id,
        title: c.title,
        description: c.description,
        icon: c.icon,
        locked: c.players.length === 0,
        ...(progresso ? { progress: progresso } : {}),
      };
    });
  }

  /** Aba "Meus testes" do jogo (Figma `224:5627`): o que já foi entregue. */
  async listGameHistory(playerId: string, gameId: string): Promise<PlayerGameHistory[]> {
    const participacoes = await this.prisma.participation.findMany({
      where: { playerId, status: { notIn: ['IN_PROGRESS', 'ABANDONED'] }, playtest: { gameId } },
      include: { playtest: true },
      orderBy: { finishedAt: 'desc' },
    });
    const agora = new Date();

    return participacoes.map((p) => ({
      id: p.id,
      testId: p.playtestId,
      name: p.playtest.title,
      kind: p.playtest.kind,
      kindTone: KIND_TONE[p.playtest.model],
      expiresAt: p.playtest.expiresAt && p.playtest.expiresAt > agora ? p.playtest.expiresAt.toISOString() : null,
      estimatedMinutes: p.playtest.estimatedMinutes,
      slotsTaken: p.playtest.currentParticipants,
      slotsTotal: p.playtest.slots,
      progress: 1,
      rewardCents: p.rewardCents,
      status: p.status === 'REJECTED' ? 'Recusado' : p.status === 'PENDING_REVIEW' ? 'Completo! (Em análise)' : 'Completo!',
    }));
  }
}
