import type { PrismaClient } from '@prisma/client';
import {
  GENERO,
  SUB_GENERO,
  json,
} from '../definicoes';
import type { Dados, Base } from '../contexto';

/** Os jogos de cada estúdio. */
export async function semearJogos(prisma: PrismaClient, dados: Dados, base: Base) {
  const { games } = dados;
  const { estudioDe } = base;

  // --- Jogos -----------------------------------------------------------------
  for (const game of games) {
    const generos = [...new Set(game.genres.map((g) => GENERO[g] ?? g))];
    // O Racha de Rua é o jogo do estúdio de demonstração: ganha o cadastro do "Novo jogo" inteiro.
    const demo = game.id === 'game-001';
    await prisma.game.create({
      data: {
        id: game.id,
        studioId: estudioDe(game),
        name: game.name,
        tagline: demo ? 'Rachas de rua pelas avenidas de São Paulo.' : game.shortDescription,
        shortDescription: game.shortDescription,
        description: game.description,
        bannerUrl: game.bannerUrl,
        thumbnailUrl: game.thumbnailUrl,
        logoUrl: game.thumbnailUrl,
        trailerUrl: demo ? 'https://www.youtube.com/watch?v=racha-de-rua-trailer' : null,
        status: game.status,
        genres: generos,
        subGenres: generos.flatMap((g) => (SUB_GENERO[g] ? [SUB_GENERO[g]] : [])),
        gameModes: demo ? ['SINGLE_PLAYER', 'MULTIPLAYER', 'PVP'] : ['SINGLE_PLAYER'],
        engine: 'UNITY',
        developmentStage: demo ? 'ALPHA' : game.id === 'game-101' ? 'EARLY_ACCESS' : 'BETA',
        ageRating: generos.includes('Horror') ? '14' : 'L',
        languages: demo ? ['pt-BR', 'en'] : ['pt-BR'],
        setupCompletedAt: new Date(game.createdAt),
        platforms: game.platforms,
        buildVersion: game.buildVersion,
        estimatedMinutes: game.estimatedMinutes,
        isNew: game.isNew,
        specs: json(game.specs),
        createdAt: new Date(game.createdAt),
        updatedAt: new Date(game.updatedAt),
      },
    });
  }
}
