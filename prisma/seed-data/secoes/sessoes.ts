import type { PrismaClient } from '@prisma/client';
import {
  ARQUETIPOS,
  MAPAS,
  TIPOS,
  TOM_ARQUETIPO,
  TOM_CATEGORIA,
  answersOf,
  json,
} from '../definicoes';
import type { FxCard } from '../definicoes';
import type { Dados, Base } from '../contexto';

/** As sessões dos testers: respostas, eventos, insights e carteira de cada um. */
export async function semearSessoes(prisma: PrismaClient, dados: Dados, base: Base) {
  const { games, tests, sessions, players, reports } = dados;
  const { contaJogador, perfilDe } = base;

  // --- Sessões dos testers ---------------------------------------------------
  const detalhe = reports.sessionDetail;
  const participacaoDaSessao = new Map(
    players.participations.map((part) => [part.testId, part] as const),
  );

  for (const [indice, sessao] of sessions.entries()) {
    const teste = tests.find((t) => t.id === sessao.testId)!;
    // "player-001" nas sessões é a conta de demonstração do jogador.
    const playerId = sessao.playerId;
    const perfil = perfilDe.get(playerId)!;
    const fixtureDoJogador = playerId === contaJogador.id ? participacaoDaSessao.get(sessao.testId) : undefined;
    const quando = new Date(sessao.recordedAt);
    const statusParticipacao = sessao.rewardStatus === 'PENDING' ? 'PENDING_REVIEW' : sessao.rewardStatus === 'REJECTED' ? 'REJECTED' : 'COMPLETED';

    const participacao = await prisma.participation.create({
      data: {
        id: fixtureDoJogador?.id,
        playtestId: teste.id,
        playerId,
        status: statusParticipacao,
        progress: 1,
        rewardCents: sessao.rewardCents,
        rewardStatus: sessao.rewardStatus,
        xpEarned: sessao.xpEarned,
        consentAt: new Date(quando.getTime() - sessao.durationSeconds * 1000),
        transcript: json(indice === 0 ? detalhe.transcript : [{ at: '00:00', text: sessao.transcript }]),
        startedAt: new Date(quando.getTime() - sessao.durationSeconds * 1000),
        finishedAt: quando,
        durationSeconds: sessao.durationSeconds,
      },
    });

    const criada = await prisma.session.create({
      data: {
        id: sessao.id,
        participationId: participacao.id,
        durationSeconds: sessao.durationSeconds,
        bugsFound: sessao.bugsFound,
        feedbackQuality: sessao.feedbackQuality * 2,
        overallRating: sessao.overallRating,
        // "Tempo médio da avaliação: 9m 14s".
        formSeconds: 480 + indice * 25,
        answers: json(answersOf(teste.questions, sessao.answers)),
        analysis: json(
          indice === 0
            ? { provider: 'seed', classification: detalhe.classification, evaluation: detalhe.evaluation, telemetry: detalhe.telemetry }
            : {
                provider: 'seed',
                classification: {
                  archetype: ARQUETIPOS.find((a) => a.id === perfil.archetype)!.name,
                  archetypeTone: TOM_ARQUETIPO[perfil.archetype],
                  playerType: TIPOS.find((t) => t.id === perfil.playerType)!.name,
                  score: sessao.feedbackQuality * 2,
                  funFactor: sessao.overallRating * 2,
                  engagement: Math.min(1, Number((sessao.durationSeconds / (teste.estimatedMinutes * 60)).toFixed(2))),
                  insights: sessao.insights.length,
                },
                evaluation: { score: sessao.feedbackQuality * 2, criteria: [] },
                telemetry: { triggers: 0, suggestions: 0, total: 0, events: [] },
              },
        ),
        outcome: json({
          gameId: teste.gameId,
          gameName: games.find((g) => g.id === teste.gameId)!.name,
          achievements: [],
          feedbackQuality: { total: sessao.feedbackQuality * 2, lines: [] },
          level: { from: 6, to: 6, gainedXp: sessao.xpEarned, progress: 0.6, lines: [] },
          reward: { totalCents: sessao.rewardCents, lines: [] },
        }),
        result: json({
          participationId: participacao.id,
          xpEarned: sessao.xpEarned,
          newXp: 900,
          newLevel: 6,
          leveledUp: false,
          rewardCents: sessao.rewardCents,
          rewardStatus: sessao.rewardStatus,
          unlockedAchievements: [],
          feedbackQuality: sessao.feedbackQuality * 2,
        }),
        validatedAt: sessao.rewardStatus === 'PENDING' ? null : quando,
        submittedAt: quando,
      },
    });

    await prisma.sessionEvent.createMany({
      data: sessao.timeline.map((evento) => ({
        participationId: participacao.id,
        atSecond: evento.atSecond,
        type: evento.type,
        label: evento.label,
        detail: evento.detail,
      })),
    });

    // Gatilhos do plug-in, para o relatório do plug-in ter o que contar.
    if (teste.plugin) {
      const gatilhos = Array.from({ length: 2 + indice * 2 }, (_, i) => ({
        participationId: participacao.id,
        atSecond: 300 + i * 45 + indice * 20,
        type: 'TRIGGER',
        label: i % 3 === 2 ? 'Menu_Loja' : 'BOSS01_Defeat',
        detail: i % 2 ? 'Aumento de voz' : undefined,
        payload: json({ duration: '1s' }),
      }));
      await prisma.sessionEvent.createMany({ data: gatilhos });

      // Posições e mortes no mapa, para o "Baixar mapa .OBJ" ter o que desenhar:
      // um percurso pela pista com um gargalo na rampa (x ≈ 40), como no relatório do Figma.
      const mapa = MAPAS[0].name;
      const posicoes = Array.from({ length: 60 }, (_, i) => {
        const t = i / 59;
        const x = Math.round((t * 80 + Math.sin(i + indice) * 3) * 10) / 10;
        const z = Math.round((Math.sin(t * Math.PI * 2) * 20 + indice * 1.5) * 10) / 10;
        return { participationId: participacao.id, atSecond: 10 + i * 20, type: 'POSITION', label: mapa, payload: json({ x, y: 0, z }) };
      });
      const mortes = Array.from({ length: 2 + (indice % 3) }, (_, i) => ({
        participationId: participacao.id,
        atSecond: 400 + i * 60,
        type: 'DEATH',
        label: mapa,
        detail: i % 2 ? 'Morte por colisão' : 'Morte por código',
        payload: json({ x: 40 + i, y: 0, z: 2 + i, cause: i % 2 ? 'COLLISION' : 'CODE' }),
      }));
      await prisma.sessionEvent.createMany({ data: [...posicoes, ...mortes] });
    }

    await prisma.insight.createMany({
      data: sessao.insights.map((insight) => ({
        playtestId: teste.id,
        sessionId: criada.id,
        title: insight.title,
        category: insight.category,
        categoryTone: TOM_CATEGORIA[insight.category] ?? 'sapphire',
        text: insight.description,
        severity: insight.severity,
        confidence: insight.confidence,
        createdAt: quando,
      })),
    });

    if (sessao.rewardCents > 0) {
      await prisma.ledgerEntry.create({
        data: {
          playerId,
          type: 'REWARD',
          status: sessao.rewardStatus === 'PENDING' ? 'PENDING' : sessao.rewardStatus === 'REJECTED' ? 'CANCELED' : 'AVAILABLE',
          amountCents: sessao.rewardCents,
          description: `${games.find((g) => g.id === teste.gameId)!.name} — ${teste.title}`,
          participationId: participacao.id,
          createdAt: quando,
        },
      });
    }
  }

  // O jogador de demonstração está no meio do test-001 (part-001 da fixture).
  const emAndamento = players.participations.find((part) => part.status === 'IN_PROGRESS');
  if (emAndamento) {
    await prisma.participation.create({
      data: {
        id: emAndamento.id,
        playtestId: emAndamento.testId,
        playerId: contaJogador.id,
        rewardCents: tests.find((t) => t.id === emAndamento.testId)!.budget.rewardPerSessionCents,
        startedAt: new Date(emAndamento.startedAt),
        progress: 0.3,
      },
    });
  }

  // Insights do teste inteiro e os dos dois blocos do plug-in.
  const insightsDo = (cards: FxCard[], kind: 'INSIGHT' | 'FINDING' | 'SUGGESTION', scope: 'REPORT' | 'HEATMAP' | 'TRIGGER') =>
    cards.map((card) => ({
      playtestId: 'test-001',
      kind,
      scope,
      title: card.title ?? '',
      category: card.category ?? '',
      categoryTone: card.categoryTone ?? 'sapphire',
      text: card.text ?? '',
    }));
  await prisma.insight.createMany({
    data: [
      ...insightsDo(reports.testReport.insights, 'INSIGHT', 'REPORT'),
      ...insightsDo(reports.pluginReport.heatmap.findings, 'FINDING', 'HEATMAP'),
      ...insightsDo(reports.pluginReport.heatmap.aiSuggestions, 'SUGGESTION', 'HEATMAP'),
      ...insightsDo(reports.pluginReport.triggers.findings, 'FINDING', 'TRIGGER'),
      ...insightsDo(reports.pluginReport.triggers.aiSuggestions, 'SUGGESTION', 'TRIGGER'),
    ],
  });
}
