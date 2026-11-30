import type { Prisma, PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  DEFAULT_APP_DOWNLOADS,
  DEFAULT_PLUGIN_INFO,
  DEFAULT_REWARD_BONUSES,
  DEFAULT_TIER_RULES,
  DEFAULT_TUTORIAL,
  DEFAULT_XP_RULES,
} from '../../../src/common/settings/settings.defaults';
import {
  ARQUETIPOS,
  MODELOS,
  TIPOS,
  diasAtras,
  json,
  slug,
} from '../definicoes';
import type { FxGame } from '../definicoes';
import type { Dados } from '../contexto';

/** Tabelas de preço, estúdios, builds de amostra e as contas de demonstração. */
export async function semearBase(prisma: PrismaClient, dados: Dados) {
  const { games, players, community, senha } = dados;

  // --- Tabelas de preço ------------------------------------------------------
  await prisma.testModelConfig.createMany({ data: MODELOS });
  await prisma.playerTypeConfig.createMany({ data: TIPOS.map((t, position) => ({ ...t, position })) });
  await prisma.archetypeConfig.createMany({ data: ARQUETIPOS.map((a, position) => ({ ...a, position })) });
  await prisma.setting.createMany({
    data: [
      { key: 'boostCents', value: 15 },
      { key: 'tierRules', value: json(DEFAULT_TIER_RULES) },
      { key: 'rewardBonuses', value: json(DEFAULT_REWARD_BONUSES) },
      { key: 'xpRules', value: json(DEFAULT_XP_RULES) },
      { key: 'pluginInfo', value: json(DEFAULT_PLUGIN_INFO) },
      { key: 'appDownloads', value: json(DEFAULT_APP_DOWNLOADS) },
      { key: 'tutorial', value: json(DEFAULT_TUTORIAL) },
    ],
  });

  // --- Estúdios --------------------------------------------------------------
  const contaEstudio = players.accounts.find((a) => a.user.studio)!.user;
  await prisma.studio.create({
    data: {
      id: 'studio-001',
      name: contaEstudio.studio!.organization,
      cnpj: contaEstudio.studio!.cnpj,
      website: contaEstudio.studio!.website,
      balanceCents: contaEstudio.studio!.balance,
    },
  });
  // Os jogos de terceiros dividem o "studio-ext" das fixtures; aqui cada um tem o seu.
  const estudioDe = (game: FxGame) => (game.studioId === 'studio-001' ? 'studio-001' : `studio-${slug(game.studioName)}`);
  const externos = [...new Map(games.filter((g) => g.studioId !== 'studio-001').map((g) => [estudioDe(g), g.studioName])).entries()];
  await prisma.studio.createMany({ data: externos.map(([id, name]) => ({ id, name })) });

  // --- Arquivos das builds ----------------------------------------------------
  // Toda build aberta tem arquivo de verdade em storage/private (as amostras de
  // samples/), para o tester baixar no tutorial. Uploads de rodadas anteriores saem.
  const pastaBuilds = join(resolve(__dirname, '..', '..', '..', process.env.STORAGE_DIR ?? 'storage'), 'private', 'builds');
  await rm(pastaBuilds, { recursive: true, force: true });
  const AMOSTRAS = { exe: 'RachaDeRua-1.3.0-sem-plugin.exe', plugin: 'RachaDeRua-1.3.0-com-plugin.unity' } as const;
  const buildComArquivo = async (
    data: Omit<Prisma.BuildUncheckedCreateInput, 'fileName' | 'sizeMb' | 'storageKey' | 'sha256'>,
    amostra: keyof typeof AMOSTRAS,
  ) => {
    const fileName = AMOSTRAS[amostra];
    const bytes = await readFile(join(__dirname, '..', '..', '..', 'samples', fileName));
    const build = await prisma.build.create({
      data: {
        ...data,
        fileName,
        sizeMb: Math.round((bytes.length / (1024 * 1024)) * 100) / 100,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
    });
    await mkdir(join(pastaBuilds, build.id), { recursive: true });
    await writeFile(join(pastaBuilds, build.id, fileName), bytes);
    return prisma.build.update({ where: { id: build.id }, data: { storageKey: `builds/${build.id}/${fileName}` } });
  };

  // --- Contas ----------------------------------------------------------------
  const avatar = (userId: string) => community.members.find((m) => m.userId === userId)?.avatarUrl;
  await prisma.user.create({
    data: { id: 'owner-001', name: 'Owner OrbitPlay', email: 'owner@orbitplay.com', passwordHash: senha, role: 'OWNER' },
  });
  await prisma.user.create({
    data: {
      id: contaEstudio.id,
      name: 'Gusmão',
      email: contaEstudio.email,
      passwordHash: senha,
      role: 'STUDIO',
      studioId: 'studio-001',
      studioPermission: 'MANAGE',
      avatarUrl: avatar(contaEstudio.id),
      lastLoginAt: new Date(),
      createdAt: new Date(contaEstudio.createdAt),
    },
  });

  const contaJogador = players.accounts.find((a) => a.user.player)!.user;
  const p = contaJogador.player!;
  await prisma.user.create({
    data: {
      id: contaJogador.id,
      name: contaJogador.name,
      email: contaJogador.email,
      passwordHash: senha,
      role: 'PLAYER',
      avatarUrl: avatar(contaJogador.id),
      createdAt: new Date(contaJogador.createdAt),
      player: {
        create: {
          level: Number(p.level),
          xp: Number(p.xp),
          xpToNextLevel: Number(p.xpToNextLevel),
          rating: Number(p.rating),
          tier: String(p.tier),
          completedSessions: Number(p.completedSessions),
          achievementsCount: Number(p.achievementsCount),
          secondsPlayed: Number(p.hoursPlayed) * 3600,
          location: 'BRASIL',
          birthDate: new Date('2000-05-10'),
          playerType: 'CASUAL',
          archetype: 'EXPLORER',
          tutorialSeenAt: diasAtras(30),
        },
      },
    },
  });

  // Os testers das sessões e do chat não têm conta nas fixtures.
  const testers = [
    { id: 'player-002', name: 'Carlos Mendes', playerType: 'EXPERIENT', archetype: 'CONQUEROR', tier: 'VETERANO' },
    { id: 'player-003', name: 'Beatriz Rocha', playerType: 'CASUAL', archetype: 'EXPLORER', tier: 'NOVATO' },
    { id: 'player-006', name: 'Rafael Souza', playerType: 'CASUAL', archetype: 'KILLER', tier: 'VETERANO' },
    { id: 'player-007', name: 'Juliana Castro', playerType: 'CASUAL', archetype: 'SOCIALIZER', tier: 'NOVATO' },
    { id: 'qa-cellbitos', name: 'Cellbitos', playerType: 'QA', archetype: 'EXPLORER', tier: 'QA' },
    { id: 'qa-jones', name: 'Jones', playerType: 'QA', archetype: 'KILLER', tier: 'QA' },
  ];
  for (const tester of testers) {
    await prisma.user.create({
      data: {
        id: tester.id,
        name: tester.name,
        email: `${slug(tester.name)}@teste.orbitplay.com`,
        passwordHash: senha,
        role: 'PLAYER',
        avatarUrl: avatar(tester.id),
        player: {
          create: {
            level: 6,
            xp: 900,
            xpToNextLevel: 1500,
            tier: tester.tier,
            location: 'BRASIL',
            birthDate: new Date('1996-03-15'),
            playerType: tester.playerType,
            archetype: tester.archetype,
          },
        },
      },
    });
  }
  const perfilDe = new Map([
    [contaJogador.id, { playerType: 'CASUAL', archetype: 'EXPLORER' }],
    ...testers.map((t) => [t.id, { playerType: t.playerType, archetype: t.archetype }] as const),
  ]);
  return { contaEstudio, estudioDe, buildComArquivo, contaJogador, p, testers, perfilDe };
}
