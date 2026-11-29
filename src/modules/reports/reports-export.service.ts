import { Injectable, NotFoundException } from '@nestjs/common';
import { GameAccessService } from '../../common/access/game-access.service';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import { isAnswerFile } from '../../common/storage/answer-files.service';
import type { HeatmapExport } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import type { HeatmapExportQueryDto } from './dto/reports-query.dto';
import { HeatmapBuilder } from './heatmap';
import { numero } from './report-format';

/** Sessões lidas por vez na exportação. */
const LOTE_DO_EXPORT = 200;

/** Aspas quando precisa, e sem deixar o Excel executar fórmula. */
export function celulaCsv(valor: unknown): string {
  let texto = String(valor ?? '');
  if (typeof valor === 'string' && /^\s*[=+\-@\t\r]/.test(texto)) texto = `'${texto}`;
  return /[",\r\n;]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
}

/**
 * Exportações de um teste: o CSV dos relatórios e o mapa de calor do plug-in. Separadas do `ReportsService`
 * porque as duas leem muito dado e por isso saem em lotes ou agregadas no banco, nunca inteiras na memória.
 */
@Injectable()
export class ReportsExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GameAccessService,
  ) {}

  /**
   * Botões de exportar: uma linha por sessão válida, com as respostas em colunas.
   * As sessões vêm em lotes de `LOTE_DO_EXPORT` e saem aos poucos: um teste com
   * milhares de sessões não vira uma string gigante na memória.
   */
  async exportCsv(user: RequestUser, testId: string): Promise<{ fileName: string; chunks: AsyncGenerator<string> }> {
    await this.access.assertForTest(user, testId, 'VIEW_REPORTS');
    const teste = await this.prisma.playtest.findUniqueOrThrow({
      where: { id: testId },
      select: { questions: { orderBy: { position: 'asc' } } },
    });

    const cabecalho = [
      'sessao', 'data', 'tester', 'tipo_de_jogador', 'arquetipo', 'duracao_s', 'formulario_s',
      'nota_ia', 'nota_geral', 'bugs', 'recompensa_centavos', 'status_recompensa',
      ...teste.questions.map((q, i) => `P${numero(i)} ${q.label}`),
    ];
    const prisma = this.prisma;
    async function* gerar(): AsyncGenerator<string> {
      // BOM: o Excel em português abre o UTF-8 com acentos certos.
      yield `﻿${cabecalho.map(celulaCsv).join(',')}\r\n`;
      let cursor: string | undefined;
      for (;;) {
        const lote = await prisma.participation.findMany({
          where: { playtestId: testId, session: { isNot: null }, status: { not: 'REJECTED' } },
          include: { player: { select: { name: true, player: { select: { playerType: true, archetype: true } } } }, session: true },
          orderBy: [{ session: { submittedAt: 'asc' } }, { id: 'asc' }],
          take: LOTE_DO_EXPORT,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        if (!lote.length) return;
        yield lote
          .map((p) => {
            const s = p.session!;
            const respostas = s.answers as Record<string, unknown>;
            return [
              s.id, s.submittedAt.toISOString(), p.player.name, p.player.player?.playerType ?? '', p.player.player?.archetype ?? '',
              s.durationSeconds, s.formSeconds ?? '', s.feedbackQuality, s.overallRating ?? '', s.bugsFound, p.rewardCents, p.rewardStatus,
              ...teste.questions.map((q) => {
                const valor = respostas[q.id];
                if (isAnswerFile(valor)) return '(arquivo enviado)';
                return Array.isArray(valor) ? valor.join('; ') : (valor ?? '');
              }),
            ]
              .map(celulaCsv)
              .join(',');
          })
          .join('\r\n') + '\r\n';
        if (lote.length < LOTE_DO_EXPORT) return;
        cursor = lote[lote.length - 1].id;
      }
    }
    return { fileName: `relatorio-${testId}.csv`, chunks: gerar() };
  }

  /**
   * Mapa de calor de um mapa do plug-in, montado dos eventos POSITION e DEATH
   * enviados pelo jogo. `format=obj` é o "Baixar mapa .OBJ" / "Exportar para unity".
   */
  async heatmapExport(user: RequestUser, testId: string, map: string, query: HeatmapExportQueryDto): Promise<HeatmapExport> {
    await this.access.assertForTest(user, testId, 'VIEW_REPORTS');
    // A grade é agregada no banco (`GROUP BY` das células): nenhum evento sai dele, qualquer que seja o tamanho do teste (B-14).
    const cell = query.cell ?? 1;
    const [linhas, [contagem]] = await Promise.all([
      this.prisma.$queryRaw<{ i: number; j: number; k: number; samples: bigint; deaths: bigint }[]>`
        SELECT FLOOR((e."payload"->>'x')::float8 / ${cell})::int8 AS i,
               FLOOR((e."payload"->>'y')::float8 / ${cell})::int8 AS j,
               FLOOR(COALESCE(CASE WHEN jsonb_typeof(e."payload"->'z') = 'number' AND abs((e."payload"->>'z')::float8) < 1e12
                                   THEN (e."payload"->>'z')::float8 END, 0) / ${cell})::int8 AS k,
               COUNT(*) FILTER (WHERE e."type" <> 'DEATH') AS samples,
               COUNT(*) FILTER (WHERE e."type" = 'DEATH') AS deaths
        FROM "SessionEvent" e
        JOIN "Participation" p ON p."id" = e."participationId"
        JOIN "Session" s ON s."participationId" = p."id"
        WHERE p."playtestId" = ${testId} AND p."status" <> 'REJECTED'
          AND e."type" IN ('POSITION', 'DEATH') AND e."label" = ${map}
          AND jsonb_typeof(e."payload") = 'object'
          AND jsonb_typeof(e."payload"->'x') = 'number' AND abs((e."payload"->>'x')::float8) < 1e12
          AND jsonb_typeof(e."payload"->'y') = 'number' AND abs((e."payload"->>'y')::float8) < 1e12
        GROUP BY 1, 2, 3`,
      // Sessões do mapa: participações com algum evento dele (como antes, tenha ele posição válida ou não).
      this.prisma.$queryRaw<{ total: bigint }[]>`
        SELECT COUNT(DISTINCT e."participationId") AS total
        FROM "SessionEvent" e
        JOIN "Participation" p ON p."id" = e."participationId"
        JOIN "Session" s ON s."participationId" = p."id"
        WHERE p."playtestId" = ${testId} AND p."status" <> 'REJECTED'
          AND e."type" IN ('POSITION', 'DEATH') AND e."label" = ${map}`,
    ]);
    const comEventos = Number(contagem?.total ?? 0);
    if (!comEventos) throw new NotFoundException({ message: `Nenhuma posição registrada no mapa "${map}".` });

    const builder = new HeatmapBuilder(map, cell);
    builder.addCells(linhas.map((l) => ({ i: Number(l.i), j: Number(l.j), k: Number(l.k), samples: Number(l.samples), deaths: Number(l.deaths) })));
    return builder.build(comEventos);
  }
}
