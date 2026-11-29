import { Injectable, NotFoundException } from '@nestjs/common';
import { DEFAULT_PLAY_RULES } from '../../common/settings/settings.defaults';
import { SettingsService } from '../../common/settings/settings.service';
import type { PlayerSessionReview, QuestionType, SessionOutcome } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { playStatus } from '../gameplay/play-status';
import { jsonObject } from '../../common/json';

/** A sessão do jogador depois de jogar: o resumo para avaliar (Tela 17) e o resultado do envio (Tela 19). */
@Injectable()
export class PlayerSessionReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /** Sessão para revisar antes do formulário (TELA 18): a do teste pedido, ou a em andamento mais recente. */
  async getSessionReview(playerId: string, testId?: string): Promise<PlayerSessionReview> {
    const participacao = await this.prisma.participation.findFirst({
      where: { playerId, ...(testId ? { playtestId: testId } : { status: 'IN_PROGRESS' }) },
      include: {
        playtest: {
          select: {
            gameId: true,
            title: true,
            kind: true,
            requiresRecording: true,
            requiresMicrophone: true,
            requiresWebcam: true,
            rewardPerSessionCents: true,
            buildId: true,
            estimatedMinutes: true,
            questions: { orderBy: { position: 'asc' } },
          },
        },
      },
      orderBy: { startedAt: 'desc' },
    });
    if (!participacao) throw new NotFoundException({ message: 'Nenhuma sessão para revisar.' });

    const [feitas, regrasDoJogo] = await Promise.all([
      this.prisma.session.count({ where: { participation: { playerId } } }),
      this.settings.get('playRules', DEFAULT_PLAY_RULES),
    ]);
    const transcricao = participacao.transcript as { at: string; text: string }[];
    return {
      id: participacao.id,
      status: participacao.status,
      testId: participacao.playtestId,
      gameId: participacao.playtest.gameId,
      testName: participacao.playtest.title,
      testKind: participacao.playtest.kind,
      requiresRecording: participacao.playtest.requiresRecording,
      requiresMicrophone: participacao.playtest.requiresMicrophone,
      requiresWebcam: participacao.playtest.requiresWebcam,
      rewardCents: participacao.playtest.rewardPerSessionCents,
      testsDone: feitas,
      transcript: transcricao.map(({ at, text }) => ({ at, text })),
      // A imagem da pergunta vai junto: o formulário do jogador mostra a mesma do estúdio.
      questions: participacao.playtest.questions.map((pergunta) => ({
        id: pergunta.id,
        type: pergunta.type as QuestionType,
        label: pergunta.label,
        helperText: pergunta.helperText ?? undefined,
        required: pergunta.required,
        imageUrl: pergunta.imageUrl ?? undefined,
        options: pergunta.options,
        ...(pergunta.columns.length ? { columns: pergunta.columns } : {}),
        scaleMin: pergunta.scaleMin ?? undefined,
        scaleMax: pergunta.scaleMax ?? undefined,
        scaleMinLabel: pergunta.scaleMinLabel ?? undefined,
        scaleMaxLabel: pergunta.scaleMaxLabel ?? undefined,
      })),
      play: participacao.playtest.buildId ? playStatus(participacao, participacao.playtest.estimatedMinutes, regrasDoJogo) : null,
    };
  }

  /** O que a sessão rendeu (TELA 19), como foi calculado no envio. Recarregar não recalcula nada. */
  async getSessionOutcome(playerId: string, testId?: string): Promise<SessionOutcome> {
    const sessao = await this.prisma.session.findFirst({
      where: { participation: { playerId, ...(testId ? { playtestId: testId } : {}) } },
      orderBy: { submittedAt: 'desc' },
      select: { outcome: true },
    });
    if (!sessao) throw new NotFoundException({ message: 'Nenhuma sessão enviada ainda.' });
    return jsonObject<SessionOutcome>(sessao.outcome, 'Session.outcome');
  }
}
