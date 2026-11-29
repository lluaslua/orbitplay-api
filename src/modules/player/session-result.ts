import { clamp, ratio, round } from '../../common/utils/numbers';
import type { SessionOutcome, SessionResult } from '../../contracts';
import type { scoreFeedback, xpFor, rewardFor } from './feedback-score';

interface ConquistaGlobal {
  id: string;
  name: string;
  description: string;
  icon: string;
  xp: number;
}
interface ConquistaDoJogo {
  id: string;
  title: string;
  description: string;
}

/**
 * Monta o que o tester vê ao enviar a sessão: o resultado curto (`SessionResult`, que o segundo envio devolve
 * igual) e o detalhamento da tela de conclusão (`SessionOutcome`). Pura: só organiza o que o envio já calculou.
 */
export function buildSessionResult(entrada: {
  participationId: string;
  game: { id: string; name: string };
  perfilLevel: number;
  newXp: number;
  newLevel: number;
  leveledUp: boolean;
  proximoNivel: number;
  xp: ReturnType<typeof xpFor>;
  credito: ReturnType<typeof rewardFor>;
  recompensa: number;
  feedback: ReturnType<typeof scoreFeedback>;
  conquistas: { global: ConquistaGlobal[]; game: ConquistaDoJogo[] };
}): { resultado: SessionResult; outcome: SessionOutcome } {
  const { participationId, game, perfilLevel, newXp, newLevel, leveledUp, proximoNivel, xp, credito, recompensa, feedback, conquistas } = entrada;
  const agora = new Date().toISOString();

  const resultado: SessionResult = {
    participationId,
    xpEarned: xp.total,
    newXp,
    newLevel,
    leveledUp,
    rewardCents: recompensa,
    rewardStatus: 'PENDING',
    unlockedAchievements: conquistas.global.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      icon: c.icon,
      xp: c.xp,
      unlockedAt: agora,
    })),
    feedbackQuality: feedback.total,
  };

  const outcome: SessionOutcome = {
    gameId: game.id,
    gameName: game.name,
    achievements: [
      ...conquistas.game.map((c) => ({ id: c.id, name: c.title, description: c.description })),
      ...conquistas.global.map((c) => ({ id: c.id, name: c.name, description: c.description })),
    ],
    feedbackQuality: { total: feedback.total, lines: feedback.lines },
    level: {
      from: perfilLevel,
      to: newLevel,
      gainedXp: xp.total,
      progress: round(clamp(ratio(newXp, proximoNivel), 0, 1), 2),
      lines: xp.lines,
    },
    reward: { totalCents: recompensa, lines: credito.lines },
  };
  return { resultado, outcome };
}
