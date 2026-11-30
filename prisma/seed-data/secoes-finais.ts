/**
 * Seções finais do seed: comunidade, equipe do estúdio, plug-in, notificações e carteiras. Cada uma recebe só
 * o que usa (o cliente do banco e as contas já criadas), em vez de morar dentro de um `main` de mil linhas.
 */
import type { PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import { CODIGO_PLUGIN_DEMO, CONFIG_PLUGIN, diasAtras, json, slug, type FxCommunity } from './definicoes';

type Conta = { id: string };

export async function semearComunidade(prisma: PrismaClient, community: FxCommunity): Promise<void> {
  // --- Comunidade ------------------------------------------------------------
  await prisma.communityChannel.createMany({ data: community.channels.map((c, position) => ({ ...c, position })) });
  for (const [gameId, mensagens] of Object.entries(community.messages)) {
    await prisma.chatMessage.createMany({
      data: mensagens.map((m, i) => ({
        id: m.id,
        gameId,
        channelId: m.channelId,
        authorId: m.authorId,
        text: m.text,
        // As fixtures repetem o mesmo minuto; um segundo de diferença mantém a ordem.
        sentAt: new Date(new Date(m.sentAt).getTime() + i * 1000),
      })),
    });
  }

  // Os QA que escrevem no #geral do game-001 testaram o jogo (test-002): o chat
  // só abre para quem participou de algum teste dele.
  for (const [i, playerId] of ['qa-cellbitos', 'qa-jones'].entries()) {
    const quando = diasAtras(12 + i);
    const minutos = 25;
    const participacao = await prisma.participation.create({
      data: {
        playtestId: 'test-002',
        playerId,
        status: 'COMPLETED',
        rewardStatus: 'VALIDATED',
        progress: 1,
        rewardCents: 300,
        xpEarned: 60,
        consentAt: quando,
        startedAt: new Date(quando.getTime() - minutos * 60_000),
        finishedAt: quando,
        durationSeconds: minutos * 60,
      },
    });
    await prisma.session.create({
      data: {
        participationId: participacao.id,
        durationSeconds: minutos * 60,
        bugsFound: 1,
        feedbackQuality: 8,
        overallRating: 4,
        answers: json({}),
        outcome: json({
          gameId: 'game-001',
          gameName: 'Racha de Rua!',
          achievements: [],
          feedbackQuality: { total: 8, lines: [] },
          level: { from: 1, to: 1, gainedXp: 60, progress: 0.5, lines: [] },
          reward: { totalCents: 300, lines: [] },
        }),
        result: json({
          participationId: participacao.id,
          xpEarned: 60,
          newXp: 60,
          newLevel: 1,
          leveledUp: false,
          rewardCents: 300,
          rewardStatus: 'VALIDATED',
          unlockedAchievements: [],
          feedbackQuality: 8,
        }),
        validatedAt: quando,
        submittedAt: quando,
      },
    });
  }
}

export async function semearEquipe(prisma: PrismaClient, { senha, contaEstudio }: { senha: string; contaEstudio: Conta }): Promise<void> {
  // --- Equipe do estúdio (Figma `1187:9418` e `1188:10038`) -------------------
  // `teamPermissions` são as colunas "Criar/Editar usuário" e "Excluir usuário" de Gerenciamento de acessos.
  const equipe = [
    { id: 'studio-hideo', name: 'Hideo Kojima', permission: 'EDIT' as const, teamPermissions: ['MANAGE_USERS'] },
    { id: 'studio-guilherme', name: 'Guilherme Hoffmann', permission: 'EDIT' as const, teamPermissions: [] },
    { id: 'studio-pedro', name: 'Pedro Alves', permission: 'EDIT' as const, teamPermissions: [] },
    { id: 'studio-marina', name: 'Marina Lopes', permission: 'VIEW' as const, teamPermissions: [] },
  ];
  for (const [i, membro] of equipe.entries()) {
    await prisma.user.create({
      data: {
        id: membro.id,
        name: membro.name,
        email: `${slug(membro.name)}@estudio.orbitplay.com`,
        passwordHash: senha,
        role: 'STUDIO',
        studioId: 'studio-001',
        studioPermission: membro.permission,
        teamPermissions: membro.teamPermissions,
        lastLoginAt: diasAtras(i + 1),
      },
    });
  }
  // Um convite ainda não aceito: aparece como pendente na tabela de acessos.
  await prisma.user.create({
    data: {
      id: 'studio-convite',
      name: 'convite',
      email: 'convite@estudio.orbitplay.com',
      passwordHash: '!',
      role: 'STUDIO',
      status: 'PENDING',
      studioId: 'studio-001',
      studioPermission: 'EDIT',
    },
  });
  const grupos = [
    { id: 'group-diretores', name: 'Diretores', membros: [contaEstudio.id, 'studio-hideo'] },
    { id: 'group-qa', name: 'QA', membros: ['studio-guilherme', 'studio-pedro'] },
    { id: 'group-analitics', name: 'Analitics', membros: ['studio-marina'] },
  ];
  for (const grupo of grupos) {
    await prisma.studioGroup.create({
      data: { id: grupo.id, studioId: 'studio-001', name: grupo.name, members: { create: grupo.membros.map((userId) => ({ userId })) } },
    });
  }
  const TODAS = ['MANAGE_ACCESS', 'EDIT_INFO', 'MANAGE_TESTS', 'VIEW_REPORTS'];
  await prisma.gameAccess.createMany({
    data: [
      { gameId: 'game-001', groupId: 'group-diretores', permissions: TODAS },
      { gameId: 'game-001', groupId: 'group-qa', permissions: ['MANAGE_TESTS', 'VIEW_REPORTS'] },
      { gameId: 'game-001', groupId: 'group-analitics', permissions: ['VIEW_REPORTS'] },
      { gameId: 'game-001', userId: 'studio-hideo', permissions: TODAS },
      { gameId: 'game-001', userId: 'studio-guilherme', permissions: ['EDIT_INFO', 'MANAGE_TESTS', 'VIEW_REPORTS'] },
    ],
  });
}

export async function semearPlugin(prisma: PrismaClient, { contaEstudio }: { contaEstudio: Conta }): Promise<void> {
  // --- OrbitPlug-in: código de acesso e o que a Unity enviou ------------------
  await prisma.pluginKey.create({
    data: {
      gameId: 'game-001',
      codeHash: createHash('sha256').update(CODIGO_PLUGIN_DEMO).digest('hex'),
      last4: CODIGO_PLUGIN_DEMO.slice(-4),
      name: 'Unity — máquina do Hideo',
      createdById: contaEstudio.id,
      lastUsedAt: diasAtras(1),
    },
  });
  await prisma.gamePluginConfig.create({
    data: { gameId: 'game-001', sdkVersion: '1.0.0', maps: json(CONFIG_PLUGIN.maps), triggers: json(CONFIG_PLUGIN.triggers) },
  });
}

export async function semearNotificacoes(prisma: PrismaClient, { contaJogador, contaEstudio }: { contaJogador: Conta; contaEstudio: Conta }): Promise<void> {
  // --- Notificações do sino --------------------------------------------------
  await prisma.notification.createMany({
    data: [
      {
        userId: contaJogador.id,
        type: 'REWARD_RELEASED',
        title: 'Recompensa liberada!',
        body: 'R$ 2,50 de Horizon Chase 2 já estão no seu saldo.',
        link: '/player/wallet',
        createdAt: diasAtras(2),
      },
      {
        userId: contaJogador.id,
        type: 'STUDIO_THANKS',
        title: 'Horizon Chase 2 agradeceu seu teste!',
        body: 'Valeu pelo feedback da Pista Terra — o salto da rampa já está na lista de ajustes.',
        link: '/player/games/game-101',
        createdAt: diasAtras(1),
      },
      {
        userId: contaEstudio.id,
        type: 'SESSION_SUBMITTED',
        title: 'Nova sessão para validar',
        body: 'Um tester enviou "Pista Terra v1.3" de Racha de Rua!.',
        link: '/studio/games/game-001',
        createdAt: diasAtras(1),
      },
    ],
  });
}

export async function ajustarCarteiras(prisma: PrismaClient, { contaJogador, testers, saldoFigma }: { contaJogador: Conta; testers: Conta[]; saldoFigma: number }): Promise<void> {
  // --- Carteiras: o saldo é a soma do extrato --------------------------------
  // O jogador de demonstração traz o saldo do Figma como saldo inicial.
  const disponivel = await prisma.ledgerEntry.aggregate({
    where: { playerId: contaJogador.id, status: 'AVAILABLE' },
    _sum: { amountCents: true },
  });
  const ajuste = saldoFigma - (disponivel._sum.amountCents ?? 0);
  if (ajuste !== 0) {
    await prisma.ledgerEntry.create({
      data: { playerId: contaJogador.id, type: 'ADJUSTMENT', status: 'AVAILABLE', amountCents: ajuste, description: 'Saldo inicial', createdAt: diasAtras(60) },
    });
  }

  for (const playerId of [contaJogador.id, ...testers.map((t) => t.id)]) {
    const [livre, pendente] = await Promise.all([
      prisma.ledgerEntry.aggregate({ where: { playerId, status: 'AVAILABLE' }, _sum: { amountCents: true } }),
      prisma.ledgerEntry.aggregate({ where: { playerId, status: 'PENDING' }, _sum: { amountCents: true } }),
    ]);
    await prisma.playerProfile.update({
      where: { userId: playerId },
      data: { balanceCents: livre._sum.amountCents ?? 0, pendingBalanceCents: pendente._sum.amountCents ?? 0 },
    });
  }
}
