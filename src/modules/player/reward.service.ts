import { Injectable } from '@nestjs/common';
import type { TestQuestion } from '@prisma/client';
import { TEXT_QUESTION_TYPES } from '../../common/constants/domain.constants';
import { DEFAULT_REWARD_BONUSES, DEFAULT_TIER_RULES, DEFAULT_XP_RULES, type TierRule } from '../../common/settings/settings.defaults';
import { SettingsService } from '../../common/settings/settings.service';
import type { PlayStatus, QuestionType } from '../../contracts';
import { rewardFor, scoreFeedback, xpFor, type AnswerValue } from './feedback-score';

export interface SessionEvaluation {
  feedback: ReturnType<typeof scoreFeedback>;
  xp: ReturnType<typeof xpFor>;
  credito: ReturnType<typeof rewardFor>;
  /** O valor creditado ao tester, em centavos. */
  recompensa: number;
  /** A maior resposta escrita (em caracteres): alimenta as conquistas de texto. */
  maiorTexto: number;
  regrasTier: TierRule[];
}

/**
 * Quanto vale uma sessão enviada: nota do feedback, XP e recompensa, com as regras de produto lidas da `Setting`
 * (faixas de XP, bônus, tier). Não escreve nada: quem credita é o envio, dentro da transação.
 */
@Injectable()
export class RewardService {
  constructor(private readonly settings: SettingsService) {}

  async evaluate(entrada: {
    perguntas: TestQuestion[];
    respostas: Record<string, AnswerValue>;
    bugsReported: number;
    /** Bugs confirmados pelo jogo ou pelo plug-in. Só eles pagam o bônus de bug na hora; os demais esperam o estúdio (M-06). */
    bugsConfirmados?: number;
    rewardPerSessionCents: number;
    /** Estado da partida (teste com build). `null` no teste sem build. */
    jogo: PlayStatus | null;
  }): Promise<SessionEvaluation> {
    const { perguntas, respostas, bugsReported, rewardPerSessionCents, jogo } = entrada;
    const bugsPagos = entrada.bugsConfirmados ?? bugsReported;
    // Só resposta escrita conta como texto na nota; data, hora, link de arquivo e escolhas contam como preenchidas.
    const paraNota = Object.fromEntries(
      perguntas
        .filter((pergunta) => pergunta.id in respostas)
        .map((pergunta) => [pergunta.id, TEXT_QUESTION_TYPES.includes(pergunta.type as QuestionType) ? respostas[pergunta.id] : true]),
    ) as Record<string, AnswerValue>;
    const feedback = scoreFeedback(paraNota, bugsReported);
    // "Feedback completo": toda pergunta do formulário respondida — e, com build, o tempo do teste jogado.
    const completo = perguntas.every((pergunta) => pergunta.id in respostas) && (!jogo || jogo.outcome === 'COMPLETE');
    const [regrasXp, bonus, regrasTier] = await Promise.all([
      this.settings.get('xpRules', DEFAULT_XP_RULES),
      this.settings.get('rewardBonuses', DEFAULT_REWARD_BONUSES),
      this.settings.get('tierRules', DEFAULT_TIER_RULES),
    ]);
    const xp = xpFor(regrasXp, completo, bugsReported);
    const credito = rewardFor(rewardPerSessionCents, bonus, completo, bugsPagos);
    const maiorTexto = Math.max(0, ...Object.values(paraNota).map((v) => (typeof v === 'string' ? v.trim().length : 0)));
    return { feedback, xp, credito, recompensa: credito.totalCents, maiorTexto, regrasTier };
  }
}
