import type { PrismaClient } from '@prisma/client';
import {
  PERGUNTAS_PADRAO,
  agora,
  budgetOf,
  diasAtras,
  emBreve,
  json,
  questionsOf,
} from '../definicoes';
import type { FxTest } from '../definicoes';
import type { Dados, Base, Testes } from '../contexto';

/** Horizon Chase 2: as tabelas que o Figma desenha para o jogador. */
export async function semearHorizon(prisma: PrismaClient, dados: Dados, base: Base, testes: Testes) {
  const { games, players } = dados;
  const { estudioDe, buildComArquivo, contaJogador } = base;
  const { pagar } = testes;

  // --- Horizon Chase 2: as tabelas que o Figma desenha para o jogador --------
  const MODELO_DO_TIPO: Record<string, FxTest['model']> = { 'A/B': 'AB_TEST', Qualitativo: 'AB_IMAGES' };
  const hcId = 'game-101';
  const hcEstudio = estudioDe(games.find((g) => g.id === hcId)!);
  const publico = { locations: ['GLOBAL'], playerType: 'ALL', archetype: 'ALL', minAge: 16, maxAge: 99 };

  const sessaoDoJogador = async (
    playtestId: string,
    participationId: string,
    minutos: number,
    reward: number,
    status: 'PENDING' | 'VALIDATED',
    quando: Date,
    outcome?: Record<string, unknown>,
  ) => {
    await prisma.session.create({
      data: {
        participationId,
        durationSeconds: minutos * 60,
        bugsFound: 1,
        feedbackQuality: 9.1,
        overallRating: 5,
        answers: json({
          'q-1': 5,
          'q-2': 9,
          'q-3': 4,
          'q-4': 4,
          'q-5': 'Sim',
          'q-6': 'A curva depois do túnel, dá uma sensação de velocidade absurda.',
          'q-7': 'Achei o salto da rampa pouco intuitivo; demorei para pegar o timing.',
        }),
        analysis: json({
          provider: 'seed',
          classification: { archetype: 'Explorador', archetypeTone: 'emerald', playerType: 'Casual', score: 9.1, funFactor: 10, engagement: 0.9, insights: 0 },
          evaluation: { score: 9.1, criteria: [] },
          telemetry: { triggers: 0, suggestions: 0, total: 0, events: [] },
        }),
        outcome: json(outcome ?? { gameId: hcId, gameName: 'Horizon Chase 2', achievements: [], feedbackQuality: { total: 9.1, lines: [] }, level: { from: 14, to: 14, gainedXp: 60, progress: 0.9, lines: [] }, reward: { totalCents: reward, lines: [] } }),
        result: json({ participationId, xpEarned: 60, newXp: 4500, newLevel: 14, leveledUp: false, rewardCents: reward, rewardStatus: status, unlockedAchievements: [], feedbackQuality: 9.1 }),
        validatedAt: status === 'VALIDATED' ? quando : null,
        submittedAt: quando,
      },
    });
    await prisma.ledgerEntry.create({
      data: {
        playerId: contaJogador.id,
        type: 'REWARD',
        status: status === 'PENDING' ? 'PENDING' : 'AVAILABLE',
        amountCents: reward,
        description: `Horizon Chase 2 — ${playtestId}`,
        participationId,
        createdAt: quando,
      },
    });
  };

  // Uma build com arquivo para todos os testes do Horizon Chase; sem plataforma, roda em qualquer sistema.
  const buildHc = await buildComArquivo(
    { gameId: hcId, uploadedById: 'owner-001', version: '1.3.0', status: 'VALID', platforms: [], createdAt: diasAtras(40) },
    'exe',
  );
  for (const [indice, linha] of players.gameTests[hcId].entries()) {
    const modelo = MODELO_DO_TIPO[linha.kind] ?? 'FREE_EXPLORATION';
    const comBuild = modelo !== 'AB_IMAGES';
    await prisma.playtest.create({
      data: {
        id: linha.id,
        gameId: hcId,
        buildId: comBuild ? buildHc.id : null,
        buildFileName: comBuild ? buildHc.fileName : '',
        buildSizeMb: comBuild ? buildHc.sizeMb : 0,
        title: linha.name,
        model: modelo,
        status: linha.action === 'UNAVAILABLE' ? 'PAUSED' : 'ACTIVE',
        kind: linha.kind,
        ...publico,
        ...budgetOf(modelo, linha.slotsTotal, linha.rewardCents, linha.boosted),
        currentParticipants: linha.slotsTaken,
        estimatedMinutes: linha.estimatedMinutes,
        createdAt: diasAtras(10),
        startsAt: diasAtras(10),
        expiresAt: emBreve(),
        questions: { create: questionsOf(PERGUNTAS_PADRAO) },
      },
    });
    await pagar(linha.id, hcEstudio, budgetOf(modelo, linha.slotsTotal, linha.rewardCents, linha.boosted).totalCents, diasAtras(10));

    if (['REVIEW', 'CONTINUE', 'DOWNLOADING'].includes(linha.action)) {
      const revisao = linha.action === 'REVIEW';
      const participacao = await prisma.participation.create({
        data: {
          playtestId: linha.id,
          playerId: contaJogador.id,
          status: revisao ? 'PENDING_REVIEW' : 'IN_PROGRESS',
          progress: linha.progress,
          rewardCents: linha.rewardCents,
          consentAt: diasAtras(1),
          // A sessão em andamento mais recente é a que o jogador revê (TELA 18).
          transcript: json(linha.action === 'CONTINUE' ? players.sessionReview.transcript : []),
          startedAt: new Date(agora - (indice + 1) * 30 * 60_000),
          finishedAt: revisao ? diasAtras(2) : null,
          durationSeconds: revisao ? linha.estimatedMinutes * 60 : null,
          xpEarned: revisao ? 60 : 0,
        },
      });
      if (revisao) await sessaoDoJogador(linha.id, participacao.id, linha.estimatedMinutes, linha.rewardCents, 'PENDING', diasAtras(2));
    }
  }

  // "Meus testes": o primeiro ainda em análise, os outros já encerrados e pagos.
  for (const [indice, linha] of players.gameMyTests.entries()) {
    const aberto = indice === 0;
    await prisma.playtest.create({
      data: {
        id: linha.id,
        gameId: hcId,
        buildId: buildHc.id,
        buildFileName: buildHc.fileName,
        buildSizeMb: buildHc.sizeMb,
        title: linha.name,
        model: 'FREE_EXPLORATION',
        status: aberto ? 'ACTIVE' : 'FINISHED',
        kind: linha.kind,
        ...publico,
        ...budgetOf('FREE_EXPLORATION', linha.slotsTotal, linha.rewardCents),
        currentParticipants: linha.slotsTaken,
        estimatedMinutes: linha.estimatedMinutes,
        createdAt: diasAtras(40 + indice * 7),
        startsAt: diasAtras(40 + indice * 7),
        expiresAt: aberto ? emBreve() : diasAtras(20 + indice * 7),
        endedAt: aberto ? null : diasAtras(20 + indice * 7),
        questions: { create: questionsOf(PERGUNTAS_PADRAO) },
      },
    });
    await pagar(linha.id, hcEstudio, budgetOf('FREE_EXPLORATION', linha.slotsTotal, linha.rewardCents).totalCents, diasAtras(40 + indice * 7));

    const quando = aberto ? diasAtras(1) : diasAtras(25 + indice * 7);
    const participacao = await prisma.participation.create({
      data: {
        playtestId: linha.id,
        playerId: contaJogador.id,
        status: aberto ? 'PENDING_REVIEW' : 'COMPLETED',
        rewardStatus: aberto ? 'PENDING' : 'VALIDATED',
        progress: 1,
        rewardCents: linha.rewardCents,
        xpEarned: 60,
        consentAt: quando,
        startedAt: new Date(quando.getTime() - linha.estimatedMinutes * 60_000),
        finishedAt: quando,
        durationSeconds: linha.estimatedMinutes * 60,
      },
    });
    // A mais recente carrega o "O que a sessão rendeu" do Figma (TELA 19).
    await sessaoDoJogador(
      linha.id,
      participacao.id,
      linha.estimatedMinutes,
      linha.rewardCents,
      aberto ? 'PENDING' : 'VALIDATED',
      quando,
      aberto ? players.sessionOutcome : undefined,
    );
  }
  return { hcId, publico };
}
