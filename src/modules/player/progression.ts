import { round } from '../../common/utils/numbers';

/** O que o perfil do tester guarda da progressão. */
export interface ProgressProfile {
  xp: number;
  level: number;
  xpToNextLevel: number;
  rating: number;
  completedSessions: number;
}

export interface ProgressResult {
  newXp: number;
  newLevel: number;
  leveledUp: boolean;
  /** XP necessário para o nível seguinte: cresce 20% a cada nível. */
  proximoNivel: number;
  /** Nota média de qualidade do feedback, já com esta sessão. */
  novaNota: number;
}

/**
 * Aplica o XP e a nota de uma sessão ao perfil: sobe de nível quando passa do que falta (o excedente
 * fica para o nível seguinte, que pede 20% mais) e recalcula a média ponderada da nota. Pura, sem banco.
 */
export function advanceProgress(perfil: ProgressProfile, xpGanho: number, notaDaSessao: number): ProgressResult {
  const bruto = perfil.xp + xpGanho;
  const subiu = bruto >= perfil.xpToNextLevel;
  return {
    newXp: subiu ? bruto - perfil.xpToNextLevel : bruto,
    newLevel: subiu ? perfil.level + 1 : perfil.level,
    leveledUp: subiu,
    proximoNivel: subiu ? Math.round(perfil.xpToNextLevel * 1.2) : perfil.xpToNextLevel,
    novaNota: round((perfil.rating * perfil.completedSessions + notaDaSessao) / (perfil.completedSessions + 1)),
  };
}
