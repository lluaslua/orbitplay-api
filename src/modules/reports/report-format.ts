import { NotFoundException } from '@nestjs/common';
import type { Insight } from '@prisma/client';
import { clock } from '../../common/utils/dates';
import type { InsightTone, ReportInsight } from '../../contracts';

/** "P01", "P02"...: o número da pergunta nos relatórios e na exportação. */
export function numero(indice: number): string {
  return String(indice + 1).padStart(2, '0');
}

export function toReportInsight(insight: Insight): ReportInsight {
  return {
    id: insight.id,
    title: insight.title,
    category: insight.category,
    categoryTone: insight.categoryTone as InsightTone,
    text: insight.text,
    sessionId: insight.sessionId,
    at: insight.atSecond === null ? null : clock(insight.atSecond),
  };
}

/** "05m42s". */
export function minutos(segundos: number): string {
  const total = Math.round(segundos);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}m${String(total % 60).padStart(2, '0')}s`;
}

export function naoEncontrado() {
  return new NotFoundException({ message: 'Relatório não encontrado.' });
}
