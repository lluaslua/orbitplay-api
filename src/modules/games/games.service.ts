import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { GameAccessService } from '../../common/access/game-access.service';
import { studioIdOf } from '../../common/access/studio-scope';
import {
  AGE_RATING_LABELS,
  DEV_STAGE_LABELS,
  ENGINE_LABELS,
  GAME_MODE_LABELS,
  GAME_PERMISSIONS,
  GENRES,
  LANGUAGES,
  PLATFORM_LABELS,
  SUB_GENRES,
} from '../../common/constants/domain.constants';
import { ErrorCode } from '../../common/constants/error-codes';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import { pageArgs, type PaginationQueryDto } from '../../common/pagination/pagination';
import { StorageService } from '../../common/storage/storage.service';
import { IMAGE_TYPES } from '../../common/storage/upload-filters';
import { daysAgo } from '../../common/utils/dates';
import type { CatalogTab, Game, GameOptions, GameSpecs, MyGameAccess, PublicGameCard } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import type { CreateGameDto } from './dto/create-game.dto';
import type { ListGamesQueryDto } from './dto/list-games-query.dto';
import type { UpdateGameDto } from './dto/update-game.dto';
import { jsonObject } from '../../common/json';
import { GameStatsService, comEstudio } from './game-stats.service';


export type ImageKind = 'banner' | 'thumbnail' | 'logo';

/** O que o jogo usa enquanto o estúdio não envia imagem — conta como "falta" no Finalizar. */
const BANNER_PADRAO = '/assets/backgrounds/default-banner.svg';
const THUMB_PADRAO = '/assets/images/default-game.svg';

/** "Novos jogos": criados nos últimos 30 dias ou marcados como novos. */
const DIAS_DE_NOVO = 30;

const SPECS_PADRAO: GameSpecs = {
  minOs: 'Windows 10 64-bit',
  minCpu: 'A definir',
  minRam: '4 GB',
  minGpu: 'A definir',
  diskSpace: 'A definir',
  requiresController: false,
  requiresMicrophone: false,
  requiresWebcam: false,
};

@Injectable()
export class GamesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly access: GameAccessService,
    private readonly stats: GameStatsService,
  ) {}

  /** As listas dos dropdowns do Novo jogo. */
  options(): GameOptions {
    const lista = <T extends string>(labels: Record<T, string>) =>
      (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));
    return {
      genres: GENRES.map((value) => ({ value, label: value })),
      subGenres: SUB_GENRES.map((value) => ({ value, label: value })),
      platforms: lista(PLATFORM_LABELS),
      gameModes: lista(GAME_MODE_LABELS),
      engines: lista(ENGINE_LABELS),
      developmentStages: lista(DEV_STAGE_LABELS),
      ageRatings: lista(AGE_RATING_LABELS),
      languages: LANGUAGES,
    };
  }

  async list(user: RequestUser, query: ListGamesQueryDto): Promise<{ items: Game[]; total: number }> {
    const where: Prisma.GameWhereInput = { AND: [await this.visibleTo(user, 'list', query.studioId), buscaPor(query.search)] };
    if (user.role === 'PLAYER' && query.tab) return this.listTab(where, query.tab, query, user.id);

    const [rows, total] = await Promise.all([
      this.prisma.game.findMany({ where, include: comEstudio, orderBy: { updatedAt: 'desc' }, ...pageArgs(query) }),
      this.prisma.game.count({ where }),
    ]);
    return { items: await this.stats.toGames(rows), total };
  }

  /**
   * Cards da landing pública (Figma `151:2272`): jogos ativos com teste aberto,
   * só com o que o card desenha.
   */
  async listPublic(query: ListGamesQueryDto): Promise<{ items: PublicGameCard[]; total: number }> {
    const where: Prisma.GameWhereInput = {
      AND: [{ status: 'ACTIVE', playtests: { some: { status: { in: ['ACTIVE', 'FULL'] } } } }, buscaPor(query.search)],
    };
    const { items, total } = query.tab === 'COMMUNITIES' ? { items: [], total: 0 } : await this.listTab(where, query.tab, query);
    const elite = await this.prisma.playtest.findMany({
      where: { gameId: { in: items.map((g) => g.id) }, status: { in: ['ACTIVE', 'FULL'] } },
      select: { gameId: true, eliteOnly: true },
    });

    return {
      total,
      items: items.map((game) => {
        const abertos = elite.filter((t) => t.gameId === game.id);
        return {
          id: game.id,
          name: game.name,
          studioName: game.studioName,
          bannerUrl: game.bannerUrl,
          thumbnailUrl: game.thumbnailUrl,
          genres: game.genres,
          isNew: game.isNew,
          endsAt: game.endsAt,
          playingNow: game.stats.playingNow,
          openTests: game.stats.activeTests,
          maxRewardCents: game.maxRewardCents,
          remainingRewardCents: game.stats.remainingRewardCents,
          eliteOnly: abertos.length > 0 && abertos.every((t) => t.eliteOnly),
        };
      }),
    };
  }

  async findOne(user: RequestUser, id: string): Promise<Game> {
    const row = await this.prisma.game.findFirst({ where: { id, ...(await this.visibleTo(user, 'detail')) }, include: comEstudio });
    if (!row) throw notFound();
    const [game] = await this.stats.toGames([row]);
    return game;
  }

  /** Jogo da organização, ou 404 — nunca revela que existe jogo de outro estúdio. */
  async findOwned(studioId: string, id: string) {
    const game = await this.prisma.game.findFirst({ where: { id, studioId } });
    if (!game) throw notFound();
    return game;
  }

  /**
   * Nasce DRAFT (fora do catálogo até o Finalizar), dentro da organização de
   * quem pediu (Tela 04, RN-02). Quem
   * cria entra em "Responsáveis e permissões" com as quatro permissões.
   */
  async create(user: RequestUser, dto: CreateGameDto): Promise<Game> {
    const id = randomUUID();
    const imagens = await this.storeImages(id, dto);
    const row = await this.prisma.game.create({
      data: {
        id,
        studioId: studioIdOf(user),
        name: dto.name.trim(),
        tagline: dto.tagline?.trim() ?? '',
        shortDescription: dto.shortDescription ?? '',
        description: dto.description ?? '',
        bannerUrl: imagens.bannerUrl ?? BANNER_PADRAO,
        // Sem ícone, o card usa a capa.
        thumbnailUrl: imagens.thumbnailUrl ?? imagens.bannerUrl ?? THUMB_PADRAO,
        logoUrl: imagens.logoUrl ?? null,
        genres: dto.genres ?? [],
        subGenres: dto.subGenres ?? [],
        platforms: dto.platforms ?? [],
        gameModes: dto.gameModes ?? [],
        engine: dto.engine ?? null,
        developmentStage: dto.developmentStage ?? null,
        ageRating: dto.ageRating ?? null,
        languages: dto.languages ?? [],
        trailerUrl: dto.trailerUrl ?? null,
        specs: { ...SPECS_PADRAO },
        access: { create: { userId: user.id, permissions: GAME_PERMISSIONS } },
      },
      include: comEstudio,
    });
    const [game] = await this.stats.toGames([row]);
    return game;
  }

  async update(user: RequestUser, id: string, dto: UpdateGameDto): Promise<Game> {
    const atual = await this.access.assert(user, id, 'EDIT_INFO');
    const imagens = await this.storeImages(id, dto);
    await this.prisma.game.update({
      where: { id },
      data: {
        ...imagens,
        name: dto.name?.trim(),
        tagline: dto.tagline?.trim(),
        shortDescription: dto.shortDescription,
        description: dto.description,
        genres: dto.genres,
        subGenres: dto.subGenres,
        platforms: dto.platforms,
        gameModes: dto.gameModes,
        engine: dto.engine,
        developmentStage: dto.developmentStage,
        ageRating: dto.ageRating,
        languages: dto.languages,
        trailerUrl: dto.trailerUrl,
        status: dto.status,
        specs: dto.specs ? { ...jsonObject<GameSpecs>(atual.specs, 'Game.specs'), ...dto.specs } : undefined,
      },
    });
    // Imagem trocada: o arquivo antigo não fica órfão no disco.
    for (const campo of ['bannerUrl', 'thumbnailUrl', 'logoUrl'] as const) {
      const nova = imagens[campo];
      if (nova && nova !== atual[campo]) await this.storage.removeByUrl(atual[campo]);
    }
    return this.findOne(user, id);
  }

  /** Formato e tamanho já foram conferidos pelo filtro do upload (Tela 04, RN-05). */
  async uploadImage(user: RequestUser, id: string, kind: ImageKind, file: Express.Multer.File): Promise<Game> {
    try {
      await this.access.assert(user, id, 'EDIT_INFO');
      const key = `games/${id}/${kind}-${Date.now()}${IMAGE_TYPES[file.mimetype]}`;
      await this.storage.store(file.path, key, 'public');
      const url = this.storage.publicUrl(key);
      const campo: Record<ImageKind, keyof Prisma.GameUpdateInput> = { banner: 'bannerUrl', thumbnail: 'thumbnailUrl', logo: 'logoUrl' };
      const antes = await this.prisma.game.findUnique({ where: { id }, select: { bannerUrl: true, thumbnailUrl: true, logoUrl: true } });
      await this.prisma.game.update({ where: { id }, data: { [campo[kind]]: url } });
      await this.storage.removeByUrl(antes?.[campo[kind] as 'bannerUrl' | 'thumbnailUrl' | 'logoUrl']);
    } finally {
      // Se o arquivo não foi movido, sai da pasta temporária.
      await rm(file.path, { force: true });
    }
    return this.findOne(user, id);
  }

  /**
   * As imagens do passo Mídias chegam como o app guarda o rascunho: data URL.
   * Cada uma vira arquivo em `public/games/<id>/` e o campo guarda a URL. Link
   * comum passa como veio; campo ausente fica de fora do update.
   */
  private async storeImages(
    id: string,
    dto: { bannerUrl?: string | null; logoUrl?: string | null; thumbnailUrl?: string | null },
  ): Promise<{ bannerUrl?: string; logoUrl?: string | null; thumbnailUrl?: string }> {
    const gravar = async (valor: string | null | undefined, kind: ImageKind) => {
      if (!valor || !valor.startsWith('data:')) return valor;
      const key = await this.storage.storeDataUrl(valor, `games/${id}/${kind}-${Date.now()}`, 'public');
      return this.storage.publicUrl(key);
    };
    const [bannerUrl, logoUrl, thumbnailUrl] = await Promise.all([
      gravar(dto.bannerUrl, 'banner'),
      gravar(dto.logoUrl, 'logo'),
      gravar(dto.thumbnailUrl, 'thumbnail'),
    ]);
    return {
      ...(bannerUrl ? { bannerUrl } : {}),
      ...(logoUrl !== undefined ? { logoUrl } : {}),
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
    };
  }

  /**
   * "Finalizar" do Novo jogo (Figma `1187:9418`): confere os campos com * dos
   * dois primeiros passos. Faltando algum, 400 com a lista em `fields`; tudo
   * certo, o jogo é publicado (DRAFT -> ACTIVE).
   */
  async finishSetup(user: RequestUser, id: string): Promise<Game> {
    const game = await this.access.assert(user, id, 'EDIT_INFO');
    const faltando: Record<string, string> = {};
    const obrigatorio = (ok: boolean, campo: string, mensagem: string) => {
      if (!ok) faltando[campo] = mensagem;
    };

    obrigatorio(!!game.name.trim(), 'name', 'Dê um nome ao jogo.');
    obrigatorio(!!game.tagline.trim(), 'tagline', 'Preencha o subtítulo.');
    obrigatorio(!!game.shortDescription.trim(), 'shortDescription', 'Preencha a descrição curta.');
    obrigatorio(game.genres.length > 0, 'genres', 'Escolha pelo menos um gênero.');
    obrigatorio(game.platforms.length > 0, 'platforms', 'Escolha as plataformas.');
    obrigatorio(game.gameModes.length > 0, 'gameModes', 'Escolha o modo de jogo.');
    obrigatorio(!!game.developmentStage, 'developmentStage', 'Informe o estágio de desenvolvimento.');
    obrigatorio(!!game.ageRating, 'ageRating', 'Informe a classificação indicativa.');
    obrigatorio(game.bannerUrl !== BANNER_PADRAO, 'bannerUrl', 'Envie a imagem de capa.');
    obrigatorio(!!game.logoUrl, 'logoUrl', 'Envie o logo.');
    obrigatorio(game.thumbnailUrl !== THUMB_PADRAO, 'thumbnailUrl', 'Envie o ícone.');

    if (Object.keys(faltando).length) {
      throw new BadRequestException({
        message: 'Preencha os campos obrigatórios antes de finalizar.',
        code: ErrorCode.GAME_SETUP_INCOMPLETE,
        fields: faltando,
      });
    }

    // Finalizado, o jogo sai do rascunho e entra em "Jogos disponíveis" do jogador.
    // Pausado ou arquivado continua como o estúdio deixou.
    if (!game.setupCompletedAt || game.status === 'DRAFT') {
      await this.prisma.game.update({
        where: { id },
        data: {
          setupCompletedAt: game.setupCompletedAt ?? new Date(),
          ...(game.status === 'DRAFT' ? { status: 'ACTIVE' } : {}),
        },
      });
    }
    return this.findOne(user, id);
  }

  /**
   * "Excluir projeto": só jogo sem teste publicado ou pago. Com histórico, o
   * caminho é arquivar (`PATCH status: ARCHIVED`) — sessões e pagamentos ficam.
   */
  async remove(user: RequestUser, id: string): Promise<{ deleted: true }> {
    await this.access.assert(user, id, 'MANAGE_ACCESS');
    const comHistorico = await this.prisma.playtest.count({
      where: { gameId: id, OR: [{ status: { not: 'DRAFT' } }, { order: { status: 'PAID' } }, { participations: { some: {} } }] },
    });
    if (comHistorico) {
      throw new ConflictException({
        message: 'Este jogo já teve teste publicado. Arquive em vez de excluir.',
        code: ErrorCode.GAME_HAS_TESTS,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const rascunhos = await tx.playtest.findMany({ where: { gameId: id }, select: { id: true } });
      const ids = rascunhos.map((t) => t.id);
      await tx.order.deleteMany({ where: { playtestId: { in: ids } } });
      await tx.insight.deleteMany({ where: { playtestId: { in: ids } } });
      await tx.playtest.deleteMany({ where: { id: { in: ids } } });
      await tx.build.deleteMany({ where: { gameId: id } });
      await tx.playerGameAchievement.deleteMany({ where: { gameAchievement: { gameId: id } } });
      await tx.gameAchievement.deleteMany({ where: { gameId: id } });
      await tx.chatMessage.deleteMany({ where: { gameId: id } });
      await tx.game.delete({ where: { id } });
    });
    return { deleted: true };
  }

  /** O que a conta pode fazer no jogo — o app esconde o que não pode. */
  async myAccess(user: RequestUser, id: string): Promise<MyGameAccess> {
    await this.findOne(user, id);
    return { gameId: id, permissions: await this.access.permissionsOf(user, id) };
  }

  /**
   * Abas de "Jogos disponíveis". As duas primeiras ordenam por número
   * calculado (jogadores, prêmio), então a ordem sai depois do cálculo.
   */
  private async listTab(
    base: Prisma.GameWhereInput,
    tab: CatalogTab | undefined,
    query: PaginationQueryDto,
    playerId?: string,
  ): Promise<{ items: Game[]; total: number }> {
    const filtros: Prisma.GameWhereInput[] = [base];
    if (tab === 'NEW') filtros.push({ OR: [{ isNew: true }, { createdAt: { gte: daysAgo(DIAS_DE_NOVO) } }] });
    if (tab === 'ELITE') filtros.push({ playtests: { some: { status: { in: ['ACTIVE', 'FULL'] }, eliteOnly: true } } });
    if (tab === 'TOP_PAYING' || tab === 'POPULAR') filtros.push({ playtests: { some: { status: { in: ['ACTIVE', 'FULL'] } } } });
    if (tab === 'COMMUNITIES' && playerId) filtros.push({ playtests: { some: { participations: { some: { playerId } } } } });

    const rows = await this.prisma.game.findMany({
      where: { AND: filtros },
      include: comEstudio,
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    const games = await this.stats.toGames(rows);
    if (tab === 'POPULAR') games.sort((a, b) => b.stats.totalPlayers - a.stats.totalPlayers || b.stats.playingNow - a.stats.playingNow);
    if (tab === 'TOP_PAYING') games.sort((a, b) => b.maxRewardCents - a.maxRewardCents);

    const { skip, take } = pageArgs(query);
    return { items: games.slice(skip, skip + take), total: games.length };
  }

  /**
   * O estúdio vê os jogos da organização que as permissões deixam; o jogador,
   * jogos publicados (na lista, só os ativos); a administração vê tudo.
   */
  private async visibleTo(user: RequestUser, uso: 'list' | 'detail', studioId?: string): Promise<Prisma.GameWhereInput> {
    if (user.role === 'STUDIO') return this.access.visibleGames(user);
    if (user.role === 'PLAYER') return uso === 'list' ? { status: 'ACTIVE' } : { status: { not: 'DRAFT' } };
    return studioId ? { studioId } : {};
  }
}

/** "Buscar jogo..." — no nome do jogo ou do estúdio, sem diferenciar maiúsculas. */
function buscaPor(search: string | undefined): Prisma.GameWhereInput {
  const termo = search?.trim();
  if (!termo) return {};
  return {
    OR: [
      { name: { contains: termo, mode: 'insensitive' } },
      { studio: { name: { contains: termo, mode: 'insensitive' } } },
      { genres: { has: termo } },
    ],
  };
}

function notFound() {
  return new NotFoundException({ message: 'Jogo não encontrado.' });
}
