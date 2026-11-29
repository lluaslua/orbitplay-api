import type { PrismaClient } from '@prisma/client';
import {
  GATILHOS,
  MAPAS,
  PERGUNTAS_COMPLETAS,
  budgetOf,
  diasAtras,
  emBreve,
  json,
  questionsOf,
} from '../definicoes';
import type { Dados, Base } from '../contexto';

/** Os testes do estúdio de demonstração, com formulário, pedido e pagamento. */
export async function semearTestes(prisma: PrismaClient, dados: Dados, base: Base) {
  const { tests } = dados;
  const { contaEstudio, buildComArquivo } = base;

  // --- Testes do estúdio de demonstração ------------------------------------
  let recibo = 1;
  const pagar = async (playtestId: string, studioId: string, total: number, quando: Date) => {
    await prisma.order.create({
      data: {
        studioId,
        playtestId,
        createdById: contaEstudio.id,
        method: 'PIX',
        status: 'PAID',
        amountCents: total,
        breakdown: json([{ label: 'Pedido importado das fixtures', amountCents: total }]),
        provider: 'sandbox',
        providerRef: `seed_${playtestId}`,
        receiptNumber: `OP-SEED-${String(recibo++).padStart(4, '0')}`,
        createdAt: quando,
        paidAt: quando,
      },
    });
  };

  for (const teste of tests) {
    const ativo = teste.status === 'ACTIVE' || teste.status === 'FULL';
    const build = await buildComArquivo(
      {
        gameId: teste.gameId,
        uploadedById: contaEstudio.id,
        version: teste.buildFileName.replace(/^.*?-(\d.*)\.zip$/, '$1'),
        status: 'VALID',
        pluginDetected: teste.plugin,
        pluginEnabled: teste.plugin,
        pluginSdkVersion: teste.plugin ? '1.0.0' : null,
        pluginTriggers: json(teste.plugin ? GATILHOS : []),
        pluginHeatmaps: json(teste.plugin ? MAPAS : []),
        // Só Windows: o e2e "build só para Windows" depende disto.
        platforms: ['PC'],
        createdAt: new Date(teste.createdAt),
      },
      teste.plugin ? 'plugin' : 'exe',
    );

    await prisma.playtest.create({
      data: {
        id: teste.id,
        gameId: teste.gameId,
        buildId: build.id,
        createdById: contaEstudio.id,
        title: teste.title,
        model: teste.model,
        status: teste.status,
        kind: teste.kind,
        plugin: teste.plugin,
        instructions: teste.instructions,
        requiresRecording: teste.requiresRecording,
        requiresMicrophone: teste.requiresMicrophone,
        requiresWebcam: teste.requiresWebcam,
        ...teste.audience,
        ...teste.budget,
        currentParticipants: teste.currentParticipants,
        estimatedMinutes: teste.estimatedMinutes,
        buildFileName: teste.buildFileName,
        buildSizeMb: teste.buildSizeMb,
        heatmapImages: json(teste.id === 'test-001' ? { 'Fase_01_São Paulo': './images/plugin/heatmap-player-fase-01.webp' } : {}),
        createdAt: new Date(teste.createdAt),
        startsAt: new Date(teste.createdAt),
        // Aberto ganha o prazo do Figma; fechado fica com o da fixture, que já passou.
        expiresAt: ativo ? emBreve() : new Date(teste.expiresAt),
        endedAt: teste.status === 'FINISHED' ? new Date(teste.expiresAt) : null,
        questions: { create: questionsOf(teste.questions) },
      },
    });
    await pagar(teste.id, 'studio-001', teste.budget.totalCents, new Date(teste.createdAt));
  }

  // O teste com o formulário completo: aberto, pago, com build real e sem
  // ninguém ainda — o jogador de demonstração vê "Começar!" e passa por todos
  // os tipos de pergunta na avaliação.
  {
    const build = await buildComArquivo(
      { gameId: 'game-001', uploadedById: contaEstudio.id, version: '1.3.0', status: 'VALID', platforms: ['PC'], createdAt: diasAtras(2) },
      'exe',
    );
    const orcamento = budgetOf('FREE_EXPLORATION', 50, 300);
    await prisma.playtest.create({
      data: {
        id: 'test-006',
        gameId: 'game-001',
        buildId: build.id,
        createdById: contaEstudio.id,
        title: 'Pista Noturna — avaliação completa',
        model: 'FREE_EXPLORATION',
        status: 'ACTIVE',
        kind: 'DEMO ABERTA',
        plugin: false,
        instructions: 'Jogue a Pista Noturna do começo ao fim e conte para a gente o que achou.',
        requiresRecording: false,
        requiresMicrophone: false,
        requiresWebcam: false,
        locations: ['GLOBAL'],
        playerType: 'ALL',
        archetype: 'ALL',
        minAge: 16,
        maxAge: 99,
        ...orcamento,
        currentParticipants: 0,
        estimatedMinutes: 15,
        buildFileName: build.fileName,
        buildSizeMb: build.sizeMb,
        createdAt: diasAtras(2),
        startsAt: diasAtras(2),
        expiresAt: emBreve(),
        questions: { create: questionsOf(PERGUNTAS_COMPLETAS) },
      },
    });
    await pagar('test-006', 'studio-001', orcamento.totalCents, diasAtras(2));
  }
  return { pagar };
}
