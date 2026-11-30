import type { PrismaClient } from '@prisma/client';
import {
  PERGUNTAS_PADRAO,
  budgetOf,
  diasAtras,
  emBreve,
  questionsOf,
} from '../definicoes';
import type { Dados, Base, Testes, Horizon } from '../contexto';

/** Um teste aberto por jogo de terceiros, para o catálogo. */
export async function semearCatalogo(prisma: PrismaClient, dados: Dados, base: Base, testes: Testes, horizon: Horizon) {
  const { games } = dados;
  const { estudioDe, buildComArquivo } = base;
  const { pagar } = testes;
  const { hcId, publico } = horizon;

  // --- Um teste aberto por jogo de terceiros, para o catálogo ----------------
  for (const game of games.filter((g) => g.studioId !== 'studio-001' && g.id !== hcId && g.status === 'ACTIVE')) {
    const id = `seed-test-${game.id}`;
    const vagas = Math.max(100, game.stats.totalPlayers + 40);
    const orcamento = budgetOf('FREE_EXPLORATION', vagas, game.maxRewardCents || 250);
    const build = await buildComArquivo(
      { gameId: game.id, uploadedById: 'owner-001', version: '1.0.0', status: 'VALID', platforms: [], createdAt: diasAtras(5) },
      'exe',
    );
    await prisma.playtest.create({
      data: {
        id,
        gameId: game.id,
        buildId: build.id,
        buildFileName: build.fileName,
        buildSizeMb: build.sizeMb,
        title: `${game.name} — Demo aberta`,
        model: 'FREE_EXPLORATION',
        status: 'ACTIVE',
        kind: 'DEMO ABERTA',
        // "Exclusivos ELITE": o que mais paga fica só para o tier ELITE.
        eliteOnly: game.id === 'game-105',
        ...publico,
        ...orcamento,
        currentParticipants: game.stats.totalPlayers,
        estimatedMinutes: game.estimatedMinutes || 20,
        createdAt: diasAtras(5),
        startsAt: diasAtras(5),
        expiresAt: emBreve(),
        questions: { create: questionsOf(PERGUNTAS_PADRAO) },
      },
    });
    await pagar(id, estudioDe(game), orcamento.totalCents, diasAtras(5));
  }
}
