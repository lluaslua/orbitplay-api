import type { PrismaClient } from '@prisma/client';
import type { Dados, Base, Horizon } from '../contexto';

/** Conquistas globais e as do jogo, com quem já as desbloqueou. */
export async function semearConquistas(prisma: PrismaClient, dados: Dados, base: Base, horizon: Horizon) {
  const { players } = dados;
  const { contaJogador } = base;
  const { hcId } = horizon;

  // --- Conquistas ------------------------------------------------------------
  const REGRAS: Record<string, string> = { 'ach-001': 'FIRST_SESSION', 'ach-002': 'BUGS_10', 'ach-003': 'HOURS_20', 'ach-004': 'QUALITY_STREAK_5' };
  await prisma.achievement.createMany({
    data: players.achievements.map((a) => ({ id: a.id, name: a.name, description: a.description, icon: a.icon, xp: a.xp, rule: REGRAS[a.id] ?? null })),
  });
  await prisma.playerAchievement.createMany({
    data: players.achievements
      .filter((a) => a.unlockedAt)
      .map((a) => ({ playerId: contaJogador.id, achievementId: a.id, unlockedAt: new Date(a.unlockedAt!) })),
  });

  // "Top 10% da Galáxia" e "Teste Persistente" continuam dadas à mão.
  const REGRAS_DO_JOGO: Record<string, string> = {
    'conq-1': 'GAME_FIRST_TEST',
    'conq-2': 'GAME_TESTS_10',
    'conq-3': 'FEEDBACK_100_CHARS',
    'conq-4': 'BUG_CONFIRMED',
    'conq-5': 'AI_INSIGHT_SOURCE',
    'conq-8': 'EXPERIMENTAL_BUILD',
    'conq-9': 'GAME_FIRST_REWARD',
  };
  for (const [position, card] of players.gameAchievements.entries()) {
    await prisma.gameAchievement.create({
      data: {
        id: card.id,
        gameId: hcId,
        title: card.title ?? '',
        description: card.description ?? '',
        icon: card.icon ?? '',
        rule: REGRAS_DO_JOGO[card.id] ?? null,
        position,
        players: card.locked ? undefined : { create: { playerId: contaJogador.id, gameId: hcId } },
      },
    });
  }
}
