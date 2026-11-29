import { Injectable, NotFoundException } from '@nestjs/common';
import type { Insight } from '@prisma/client';
import { GameAccessService } from '../../common/access/game-access.service';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import { formatScore } from '../../common/utils/money';
import { average, ratio, sum } from '../../common/utils/numbers';
import type { InsightTone, PluginDetection, PluginReport } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import type { PluginReportQueryDto } from './dto/reports-query.dto';
import { jsonList } from '../../common/json';
import { minutos, naoEncontrado, toReportInsight } from './report-format';

/** Relatório do plug-in de telemetria (Tela 13): gatilhos, mapas e o que a Unity enviou. */
@Injectable()
export class ReportsPluginService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GameAccessService,
  ) {}

  /** Relatório do Orbit Plug-in — Figma `427:3376`. */
  async getPluginReport(user: RequestUser, testId: string, escolha: PluginReportQueryDto = {}): Promise<PluginReport> {
    await this.access.assertForTest(user, testId, 'VIEW_REPORTS');
    const teste = await this.prisma.playtest.findFirst({
      where: { id: testId },
      include: {
        build: true,
        insights: { orderBy: { createdAt: 'asc' } },
        participations: {
          where: { session: { isNot: null }, status: { not: 'REJECTED' } },
          include: { events: { where: { type: { in: ['TRIGGER', 'POSITION'] } }, select: { type: true, label: true, atSecond: true } } },
        },
      },
    });
    if (!teste) throw naoEncontrado();
    if (!teste.plugin) throw new NotFoundException({ message: 'Este teste não usa o Orbit Plug-in.' });

    const gatilhos = jsonList<PluginDetection>(teste.build?.pluginTriggers).filter((g) => g.enabled);
    const mapas = jsonList<PluginDetection>(teste.build?.pluginHeatmaps).filter((m) => m.enabled);
    const doBloco = (scope: Insight['scope'], kind: Insight['kind']) =>
      teste.insights.filter((i) => i.scope === scope && i.kind === kind).map(toReportInsight);

    const total = teste.participations.length;
    const selecionado = gatilhos.find((g) => g.name === escolha.trigger) ?? gatilhos[0];
    const ativacoes = teste.participations.map((p) =>
      p.events.filter((e) => e.type === 'TRIGGER' && e.label === selecionado?.name),
    );
    const primeiras = ativacoes.filter((a) => a.length).map((a) => Math.min(...a.map((e) => e.atSecond)));
    const quantas = sum(ativacoes.map((a) => a.length));
    const mapaSelecionado = (mapas.find((m) => m.name === escolha.map) ?? mapas[0])?.name ?? '';
    const imagens = teste.heatmapImages as Record<string, string>;

    return {
      testId: teste.id,
      gameId: teste.gameId,
      testName: teste.title,
      testKind: teste.kind,
      geral: {
        sessions: teste.participations.filter((p) => p.events.length > 0).length,
        heatmaps: mapas.length,
        activeTriggers: gatilhos.length,
        findings: teste.insights.filter((i) => i.scope !== 'REPORT' && i.kind === 'FINDING').length,
        suggestions: teste.insights.filter((i) => i.scope !== 'REPORT' && i.kind === 'SUGGESTION').length,
      },
      heatmap: {
        registered: mapas.length,
        suggestions: doBloco('HEATMAP', 'SUGGESTION').length,
        selected: mapaSelecionado,
        findings: doBloco('HEATMAP', 'FINDING'),
        aiSuggestions: doBloco('HEATMAP', 'SUGGESTION'),
        maps: mapas.map((m) => m.name),
        imageUrl: imagens[mapaSelecionado] ?? '',
      },
      triggers: {
        registered: gatilhos.length,
        suggestions: doBloco('TRIGGER', 'SUGGESTION').length,
        selected: selecionado?.name ?? '',
        findings: doBloco('TRIGGER', 'FINDING'),
        aiSuggestions: doBloco('TRIGGER', 'SUGGESTION'),
        names: gatilhos.map((g) => g.name),
        detail: {
          name: selecionado?.name ?? '-',
          type: selecionado?.varType ?? '-',
          typeTone: tomDoTipo(selecionado?.varType),
          presence: `${Math.round(ratio(primeiras.length, total) * 100)}%`,
          activations: `${quantas} ativações`,
          averageRate: `${formatScore(ratio(quantas, total))} por sessão`,
          averageTime: minutos(average(primeiras)),
        },
      },
      insights: teste.insights.filter((i) => i.kind === 'INSIGHT' && i.scope === 'REPORT' && !i.sessionId).map(toReportInsight),
    };
  }
}

function tomDoTipo(varType: string | undefined): InsightTone {
  if (!varType) return 'jade';
  if (varType.startsWith('Vector3')) return 'amethyst';
  if (varType.startsWith('Time')) return 'sapphire';
  return 'jade';
}
