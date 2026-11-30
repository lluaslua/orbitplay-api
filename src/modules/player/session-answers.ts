import { BadRequestException } from '@nestjs/common';
import type { TestQuestion } from '@prisma/client';
import { ErrorCode } from '../../common/constants/error-codes';
import { clamp, ratio, round } from '../../common/utils/numbers';
import type { AnswerValue } from './feedback-score';

/**
 * Só ficam as respostas de perguntas do teste; obrigatória em branco recusa o
 * envio, com o erro no campo (Tela 07 RN-04, Tela 18 RN-01).
 */
export function requiredAnswers(perguntas: TestQuestion[], respostas: Record<string, AnswerValue>): Record<string, AnswerValue> {
  const limpas: Record<string, AnswerValue> = {};
  const faltando: Record<string, string> = {};

  for (const pergunta of perguntas) {
    const valor = respostas[pergunta.id];
    const vazia =
      valor === undefined ||
      valor === null ||
      (typeof valor === 'string' && !valor.trim()) ||
      (Array.isArray(valor) && valor.length === 0);
    if (vazia) {
      if (pergunta.required) faltando[`answers.${pergunta.id}`] = 'Resposta obrigatória.';
      continue;
    }
    limpas[pergunta.id] = valor;
  }

  if (Object.keys(faltando).length) {
    throw new BadRequestException({
      message: 'Responda as perguntas obrigatórias.',
      code: ErrorCode.REQUIRED_ANSWERS,
      fields: faltando,
    });
  }
  return limpas;
}

/** A primeira pergunta de escala, levada para 0 a 5 — vira a nota da sessão. */
export function ratingFrom(perguntas: TestQuestion[], respostas: Record<string, AnswerValue>): number | null {
  for (const pergunta of perguntas) {
    if (pergunta.type !== 'LINEAR_SCALE' && pergunta.type !== 'RATING') continue;
    const valor = Number(respostas[pergunta.id]);
    if (!Number.isFinite(valor)) continue;
    const min = pergunta.scaleMin ?? 1;
    const max = pergunta.scaleMax ?? 5;
    return round(clamp(ratio(valor - min, max - min), 0, 1) * 5);
  }
  return null;
}
