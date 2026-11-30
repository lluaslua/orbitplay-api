import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, type TestQuestion } from '@prisma/client';
import { ELITE_TIER } from '../../common/constants/domain.constants';
import { ErrorCode } from '../../common/constants/error-codes';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import { DEFAULT_PLAY_RULES } from '../../common/settings/settings.defaults';
import { SettingsService } from '../../common/settings/settings.service';
import { AnswerFilesService } from '../../common/storage/answer-files.service';
import { StorageService } from '../../common/storage/storage.service';
import { runsOn } from '../../common/utils/platform';
import type { Participation, Platform, SessionResult } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { AnalysisService } from '../analysis/analysis.service';
import { blocksForm, playStatus } from '../gameplay/play-status';
import { NotificationsService } from '../notifications/notifications.service';
import { AchievementsService } from './achievements.service';
import type { SubmitSessionDto } from './dto/submit-session.dto';
import { tierFor, type AnswerValue } from './feedback-score';
import { advanceProgress } from './progression';
import { RewardService } from './reward.service';
import { ratingFrom, requiredAnswers } from './session-answers';
import { buildSessionResult } from './session-result';
import { participationInclude, toParticipation } from './participation.mapper';
import { toJson, jsonObject } from '../../common/json';

/** Começar e enviar um teste — as duas escritas do jogador que mexem em vaga, XP e dinheiro. */
@Injectable()
export class ParticipationService {
  private readonly logger = new Logger(ParticipationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly achievements: AchievementsService,
    private readonly analysis: AnalysisService,
    private readonly settings: SettingsService,
    private readonly rewards: RewardService,
    private readonly notifications: NotificationsService,
    private readonly storage: StorageService,
    private readonly answerFiles: AnswerFilesService,
  ) {}

  /**
   * Reserva a vaga (Tela 16). Chamar de novo com a participação em andamento
   * devolve a mesma, sem ocupar outra vaga (Tela 14, RN-02).
   */
  async start(user: RequestUser, testId: string, platform: Platform | null = null): Promise<Participation> {
    const chave = { playtestId_playerId: { playtestId: testId, playerId: user.id } };
    const existente = await this.prisma.participation.findUnique({ where: chave, include: participationInclude });
    if (existente) {
      if (existente.status === 'IN_PROGRESS') return toParticipation(existente);
      throw indisponivel('Você já participou deste teste.');
    }

    const [teste, perfil] = await Promise.all([
      this.prisma.playtest.findUnique({
        where: { id: testId },
        include: {
          game: { select: { studio: { select: { balanceCents: true } } } },
          build: { select: { platforms: true } },
          retestInvites: { where: { playerId: user.id }, select: { id: true } },
        },
      }),
      this.prisma.playerProfile.findUnique({ where: { userId: user.id } }),
    ]);
    if (!teste || teste.status === 'DRAFT') throw new NotFoundException({ message: 'Teste não encontrado.' });
    if (!perfil) throw new ForbiddenException({ message: 'Esta conta não tem perfil de jogador.' });
    if (teste.status === 'FULL') throw semVagas();
    if (teste.status !== 'ACTIVE' || (teste.expiresAt && teste.expiresAt < new Date())) {
      throw indisponivel('Este teste não está disponível.');
    }
    // Convidado pelo "Solicitar novo teste" entra mesmo sendo ELITE-only.
    const convidado = teste.retestInvites.length > 0;
    if (teste.eliteOnly && perfil.tier !== ELITE_TIER && !convidado) {
      throw new ForbiddenException({ message: 'Este teste é exclusivo para testers ELITE.', code: ErrorCode.ELITE_ONLY });
    }
    if (!runsOn(teste.build?.platforms, platform)) {
      throw new ConflictException({ message: 'Indisponível para seu dispositivo.', code: ErrorCode.DEVICE_INCOMPATIBLE });
    }
    if (teste.untilDisabled && teste.game.studio.balanceCents < teste.pricePerTestCents) {
      throw indisponivel('Este teste não está disponível.');
    }

    try {
      const criada = await this.prisma.$transaction(async (tx) => {
        // Reserva atômica: dois jogadores na última vaga não entram os dois.
        const reservou = await tx.$executeRaw`
            UPDATE "Playtest" SET "currentParticipants" = "currentParticipants" + 1
            WHERE "id" = ${testId} AND "status" = 'ACTIVE' AND ("untilDisabled" OR "currentParticipants" < "slots")`;
        if (reservou === 0) throw semVagas();

        await tx.$executeRaw`
            UPDATE "Playtest" SET "status" = 'FULL'
            WHERE "id" = ${testId} AND NOT "untilDisabled" AND "currentParticipants" >= "slots"`;

        if (convidado) {
          await tx.retestInvite.updateMany({ where: { playtestId: testId, playerId: user.id }, data: { acceptedAt: new Date() } });
        }
        return tx.participation.create({
          data: { playtestId: testId, playerId: user.id, rewardCents: teste.rewardPerSessionCents },
          include: participationInclude,
        });
      });
      return toParticipation(criada);
    } catch (erro) {
      if (erro instanceof Prisma.PrismaClientKnownRequestError && erro.code === 'P2002') {
        return toParticipation(await this.prisma.participation.findUniqueOrThrow({ where: chave, include: participationInclude }));
      }
      throw erro;
    }
  }

  /**
   * Envia a sessão (Tela 18 → 19). Tudo numa transação: nota, XP, nível,
   * recompensa no saldo e conquistas saem juntos ou nenhum sai. Um segundo
   * envio devolve o resultado do primeiro (Tela 18 RN-03, Tela 19 RN-03).
   */
  async submit(user: RequestUser, testId: string, dto: SubmitSessionDto): Promise<SessionResult> {
    const participacao = await this.prisma.participation.findUnique({
      where: { playtestId_playerId: { playtestId: testId, playerId: user.id } },
      include: {
        session: { select: { result: true } },
        playtest: {
          include: {
            questions: { orderBy: { position: 'asc' } },
            game: { select: { id: true, name: true, studioId: true, developmentStage: true } },
          },
        },
      },
    });
    if (!participacao || participacao.id !== dto.participationId) {
      throw new NotFoundException({ message: 'Participação não encontrada.' });
    }
    if (participacao.session) return jsonObject<SessionResult>(participacao.session.result, 'Session.result');
    if (participacao.status !== 'IN_PROGRESS') {
      throw new ConflictException({ message: 'Esta participação não está em andamento.', code: ErrorCode.NOT_IN_PROGRESS });
    }

    const teste = participacao.playtest;
    // Teste com build: a avaliação só vale depois de jogar, e o tempo é o que a API somou, não o do app (Tela 17).
    const jogo = teste.buildId
      ? playStatus(participacao, teste.estimatedMinutes, await this.settings.get('playRules', DEFAULT_PLAY_RULES))
      : null;
    if (jogo && blocksForm(jogo)) {
      throw new ConflictException({
        message:
          jogo.outcome === 'NOT_OPENED'
            ? 'Abra o jogo pelo app OrbitPlay antes de avaliar.'
            : `Jogue pelo menos ${Math.ceil(jogo.minSeconds / 60)} min antes de avaliar.`,
        code: ErrorCode.PLAY_TOO_SHORT,
      });
    }
    const duracao = jogo ? jogo.activeSeconds : dto.durationSeconds;
    await this.assertPlausibleSubmission(participacao.id, participacao.startedAt, dto, !jogo);

    const respostas = await this.storeFiles(participacao.id, teste.questions, requiredAnswers(teste.questions, dto.answers));
    // Bug que o jogo ou o plug-in registraram paga o bônus na hora; o que só o tester informou espera o estúdio (M-06).
    const bugsConfirmados =
      dto.bugsReported > 0
        ? (await this.prisma.sessionEvent.findMany({ where: { participationId: participacao.id, type: 'BUG', source: { in: ['SYSTEM', 'PLUGIN'] } }, distinct: ['label'], select: { id: true } })).length
        : 0;
    const bonusDeBugRetido = dto.bugsReported > 0 && bugsConfirmados === 0;
    const { feedback, xp, credito, recompensa, maiorTexto, regrasTier } = await this.rewards.evaluate({
      perguntas: teste.questions,
      respostas,
      bugsReported: dto.bugsReported,
      bugsConfirmados,
      rewardPerSessionCents: teste.rewardPerSessionCents,
      jogo,
    });

    let resultado: SessionResult;
    let sessionId: string;
    try {
      ({ resultado, sessionId } = await this.prisma.$transaction(async (tx) => {
        const perfil = await tx.playerProfile.findUniqueOrThrow({ where: { userId: user.id } });
        const { newXp, newLevel, leveledUp: subiu, proximoNivel, novaNota } = advanceProgress(perfil, xp.total, feedback.total);

        await tx.playerProfile.update({
          where: { userId: user.id },
          data: {
            xp: newXp,
            level: newLevel,
            xpToNextLevel: proximoNivel,
            completedSessions: { increment: 1 },
            secondsPlayed: { increment: duracao },
            // A recompensa cai direto no saldo do tester ao concluir o teste.
            balanceCents: { increment: recompensa },
            rating: novaNota,
            tier: tierFor(perfil.tier, newLevel, novaNota, regrasTier),
          },
        });

        await tx.participation.update({
          where: { id: participacao.id },
          data: {
            status: 'PENDING_REVIEW',
            rewardStatus: 'PENDING',
            rewardCents: recompensa,
            bugBonusWithheld: bonusDeBugRetido,
            xpEarned: xp.total,
            finishedAt: new Date(),
            durationSeconds: duracao,
            progress: 1,
          },
        });

        // A recompensa entra disponível na hora. Se o estúdio recusar a sessão
        // depois, a validação estorna este lançamento (ver SessionsService.validate).
        if (recompensa > 0) {
          await tx.ledgerEntry.create({
            data: {
              playerId: user.id,
              type: 'REWARD',
              status: 'AVAILABLE',
              amountCents: recompensa,
              description: `${teste.game.name} — ${teste.title}`,
              participationId: participacao.id,
            },
          });
        }

        await this.chargeStudioSession(tx, teste);

        const conquistas = await this.achievements.unlockAfterSession(tx, user.id, teste.game.id, {
          longestText: maiorTexto,
          developmentStage: teste.game.developmentStage,
        });
        const { resultado, outcome } = buildSessionResult({
          participationId: participacao.id,
          game: teste.game,
          perfilLevel: perfil.level,
          newXp,
          newLevel,
          leveledUp: subiu,
          proximoNivel,
          xp,
          credito,
          recompensa,
          feedback,
          conquistas,
        });

        const sessao = await tx.session.create({
          data: {
            participationId: participacao.id,
            durationSeconds: duracao,
            bugsFound: dto.bugsReported,
            feedbackQuality: feedback.total,
            overallRating: ratingFrom(teste.questions, respostas),
            formSeconds: dto.formSeconds,
            answers: respostas as Prisma.InputJsonValue,
            outcome: toJson(outcome),
            result: toJson(resultado),
          },
        });

        // O sino: conquista para o jogador, sessão nova para quem vê os relatórios.
        const liberadas = [...conquistas.game.map((c) => c.title), ...conquistas.global.map((c) => c.name)];
        if (liberadas.length) {
          await this.notifications.notify(
            user.id,
            {
              type: 'ACHIEVEMENT_UNLOCKED',
              title: liberadas.length > 1 ? 'Novas conquistas!' : 'Nova conquista!',
              body: liberadas.join(', '),
              link: `/player/games/${teste.game.id}`,
              data: { gameId: teste.game.id },
            },
            tx,
          );
        }
        await this.notifications.notifyGameTeam(
          teste.game.id,
          'VIEW_REPORTS',
          {
            type: 'SESSION_SUBMITTED',
            title: 'Nova sessão para validar',
            body: `Um tester enviou "${teste.title}" de ${teste.game.name}.`,
            link: `/studio/reports/${teste.id}/sessions/${sessao.id}`,
            data: { testId: teste.id, sessionId: sessao.id },
          },
          tx,
        );

        return { resultado, sessionId: sessao.id };
      }));
    } catch (erro) {
      // Dois envios ao mesmo tempo: o segundo cai na chave única e recebe o do primeiro.
      if (erro instanceof Prisma.PrismaClientKnownRequestError && erro.code === 'P2002') {
        const sessao = await this.prisma.session.findUnique({ where: { participationId: participacao.id } });
        if (sessao) return jsonObject<SessionResult>(sessao.result, 'Session.result');
      }
      throw erro;
    }

    // A análise roda depois do commit e não atrasa a resposta.
    void this.analysis.analyzeSession(sessionId).catch((erro) => this.logger.error(erro));
    return resultado;
  }

  /**
   * Sem limite de quantidade ("até desativar"), cada sessão sai do saldo do estúdio; sem saldo, o teste pausa.
   * Débito condicional e atômico: vários envios em paralelo não levam o saldo do estúdio abaixo de zero.
   */
  private async chargeStudioSession(
    tx: Prisma.TransactionClient,
    teste: { id: string; untilDisabled: boolean; pricePerTestCents: number; game: { studioId: string } },
  ): Promise<void> {
    if (!teste.untilDisabled) return;
    const { count } = await tx.studio.updateMany({
      where: { id: teste.game.studioId, balanceCents: { gte: teste.pricePerTestCents } },
      data: { balanceCents: { decrement: teste.pricePerTestCents } },
    });
    const estudio = await tx.studio.findUniqueOrThrow({ where: { id: teste.game.studioId }, select: { balanceCents: true } });
    if (count === 0 || estudio.balanceCents < teste.pricePerTestCents) {
      await tx.playtest.update({ where: { id: teste.id }, data: { status: 'PAUSED' } });
    }
  }

  /**
   * O cliente do tester informa duração, bugs e respostas — nada disso é confiável.
   * A API só aceita o que cabe no tempo da participação, no que foi registrado
   * em eventos e em tamanhos razoáveis (bônus de bug e XP dependem desses números).
   */
  private async assertPlausibleSubmission(
    participationId: string,
    startedAt: Date,
    dto: SubmitSessionDto,
    conferirDuracao: boolean,
  ): Promise<void> {
    const decorridos = Math.floor((Date.now() - startedAt.getTime()) / 1000);
    if (conferirDuracao && dto.durationSeconds > decorridos + 120) {
      throw new UnprocessableEntityException({ message: 'A duração informada passa do tempo da sessão.', code: ErrorCode.TELEMETRY_REJECTED });
    }
    if (dto.bugsReported > 0) {
      // Bug repetido com o mesmo título conta uma vez só: 20 eventos iguais não viram 20 bugs.
      const registrados = (await this.prisma.sessionEvent.findMany({ where: { participationId, type: 'BUG' }, distinct: ['label'], select: { id: true } })).length;
      if (dto.bugsReported > registrados) {
        throw new UnprocessableEntityException({ message: 'Há mais bugs informados do que registrados na sessão.', code: ErrorCode.TELEMETRY_REJECTED });
      }
    }
    for (const valor of Object.values(dto.answers)) {
      const texto = typeof valor === 'string' ? valor : Array.isArray(valor) ? valor.join('') : '';
      const imagem = typeof valor === 'string' && valor.startsWith('data:image/');
      if (texto.length > (imagem ? 7_500_000 : 10_000)) {
        throw new BadRequestException({ message: 'Uma das respostas é grande demais.', code: ErrorCode.VALIDATION_ERROR });
      }
    }
  }

  /**
   * "Desistir do teste" (Tela 17): a participação fecha sem avaliação e a vaga
   * volta para o teste — o que estava cheio reabre. O mesmo teste não recomeça.
   */
  async abandon(user: RequestUser, testId: string): Promise<Participation> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.participation.updateMany({
        where: { playtestId: testId, playerId: user.id, status: 'IN_PROGRESS' },
        data: { status: 'ABANDONED', finishedAt: new Date(), lastHeartbeatAt: null },
      });
      if (count === 0) {
        throw new ConflictException({ message: 'Esta participação não está em andamento.', code: ErrorCode.NOT_IN_PROGRESS });
      }
      await tx.$executeRaw`
        UPDATE "Playtest" SET
          "currentParticipants" = GREATEST("currentParticipants" - 1, 0),
          "status" = CASE WHEN "status" = 'FULL' AND "currentParticipants" - 1 < "slots" THEN 'ACTIVE' ELSE "status" END
        WHERE "id" = ${testId}`;
    });
    return toParticipation(
      await this.prisma.participation.findUniqueOrThrow({
        where: { playtestId_playerId: { playtestId: testId, playerId: user.id } },
        include: participationInclude,
      }),
    );
  }

  /**
   * "Envio de arquivo": o app manda a imagem em data URL; ela vira arquivo em
   * `private/respostas/<participação>/` e a resposta guarda a URL.
   */
  private async storeFiles(
    participationId: string,
    perguntas: TestQuestion[],
    respostas: Record<string, AnswerValue>,
  ): Promise<Record<string, AnswerValue>> {
    const gravadas = { ...respostas };
    for (const pergunta of perguntas) {
      const valor = gravadas[pergunta.id];
      if (pergunta.type !== 'FILE_UPLOAD' || typeof valor !== 'string' || !valor.startsWith('data:')) continue;
      // Arquivo privado: o estúdio o abre por um link temporário (`AnswerFilesService`), não por URL pública.
      const key = await this.storage.storeDataUrl(valor, `respostas/${participationId}/${pergunta.id}`, 'private');
      gravadas[pergunta.id] = this.answerFiles.reference(key);
    }
    return gravadas;
  }
}

function semVagas() {
  return new ConflictException({ message: 'Este teste não tem mais vagas.', code: ErrorCode.NO_SLOTS });
}

function indisponivel(mensagem: string) {
  return new ConflictException({ message: mensagem, code: ErrorCode.TEST_UNAVAILABLE });
}