import { ForbiddenException, Global, Injectable, Module, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { GamePermission, StudioPermission } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { GAME_PERMISSIONS } from '../constants/domain.constants';
import { ErrorCode } from '../constants/error-codes';
import type { RequestUser } from '../interfaces/jwt-payload.interface';
import { studioIdOf } from './studio-scope';

type Cliente = PrismaService | Prisma.TransactionClient;

/**
 * Jogo sem nenhuma linha em "Responsáveis e permissões" segue a permissão do
 * estúdio, como antes de a tela existir: quem edita no estúdio edita o jogo,
 * quem só vê, vê os relatórios. Excluir e mexer em permissões fica com MANAGE.
 */
const PELO_ESTUDIO: Record<StudioPermission, GamePermission[]> = {
  MANAGE: GAME_PERMISSIONS,
  EDIT: ['EDIT_INFO', 'MANAGE_TESTS', 'VIEW_REPORTS'],
  VIEW: ['VIEW_REPORTS'],
};

/**
 * Permissões por jogo (Figma `1187:9418`). A permissão do estúdio continua
 * valendo por cima — o StudioPermissionGuard barra quem só tem VIEW nas rotas
 * de escrita —, e esta camada restringe dentro do estúdio, jogo a jogo.
 */
@Injectable()
export class GameAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** O que a conta pode fazer no jogo. Jogo de outro estúdio: nada. */
  async permissionsOf(user: RequestUser, gameId: string, client: Cliente = this.prisma): Promise<GamePermission[]> {
    if (user.role !== 'STUDIO' || !user.studioId || !user.studioPermission) return [];
    if (user.studioPermission === 'MANAGE') return [...GAME_PERMISSIONS];

    const entradas = await client.gameAccess.findMany({
      where: { gameId },
      select: { userId: true, permissions: true, group: { select: { members: { where: { userId: user.id }, select: { userId: true } } } } },
    });
    if (!entradas.length) return [...PELO_ESTUDIO[user.studioPermission]];

    const minhas = entradas.filter((e) => e.userId === user.id || (e.group?.members.length ?? 0) > 0);
    const todas = new Set(minhas.flatMap((e) => e.permissions as GamePermission[]));
    return GAME_PERMISSIONS.filter((p) => todas.has(p));
  }

  /**
   * `permissionsOf` para vários jogos de uma vez: duas consultas no total (e não
   * uma por jogo), com a mesma regra resolvida em memória.
   */
  async permissionsForGames(user: RequestUser, gameIds: string[], client: Cliente = this.prisma): Promise<Map<string, GamePermission[]>> {
    const resultado = new Map<string, GamePermission[]>();
    if (user.role !== 'STUDIO' || !user.studioId || !user.studioPermission) {
      for (const id of gameIds) resultado.set(id, []);
      return resultado;
    }
    if (user.studioPermission === 'MANAGE') {
      for (const id of gameIds) resultado.set(id, [...GAME_PERMISSIONS]);
      return resultado;
    }
    const [entradas, grupos] = await Promise.all([
      client.gameAccess.findMany({ where: { gameId: { in: gameIds } }, select: { gameId: true, userId: true, groupId: true, permissions: true } }),
      client.studioGroupMember.findMany({ where: { userId: user.id }, select: { groupId: true } }),
    ]);
    const meusGrupos = new Set(grupos.map((g) => g.groupId));
    for (const id of gameIds) {
      const doJogo = entradas.filter((e) => e.gameId === id);
      if (!doJogo.length) {
        resultado.set(id, [...PELO_ESTUDIO[user.studioPermission]]);
        continue;
      }
      const todas = new Set(
        doJogo.filter((e) => e.userId === user.id || (e.groupId && meusGrupos.has(e.groupId))).flatMap((e) => e.permissions as GamePermission[]),
      );
      resultado.set(id, GAME_PERMISSIONS.filter((p) => todas.has(p)));
    }
    return resultado;
  }

  /**
   * Jogo do estúdio de quem pediu e com a permissão pedida. Jogo de outro
   * estúdio é 404 — nunca revela que existe; sem permissão, 403.
   */
  async assert(user: RequestUser, gameId: string, permission: GamePermission, client: Cliente = this.prisma) {
    const game = await client.game.findFirst({ where: { id: gameId, studioId: studioIdOf(user) } });
    if (!game) throw new NotFoundException({ message: 'Jogo não encontrado.' });
    const permissoes = await this.permissionsOf(user, gameId, client);
    if (!permissoes.includes(permission)) throw semPermissao(permission);
    return game;
  }

  /** O mesmo, partindo do teste. Devolve o id do jogo. */
  async assertForTest(user: RequestUser, testId: string, permission: GamePermission): Promise<string> {
    const teste = await this.prisma.playtest.findFirst({
      where: { id: testId, game: { studioId: studioIdOf(user) } },
      select: { gameId: true },
    });
    if (!teste) throw new NotFoundException({ message: 'Teste não encontrado.' });
    await this.assert(user, teste.gameId, permission);
    return teste.gameId;
  }

  /** O mesmo, partindo da sessão. */
  async assertForSession(user: RequestUser, sessionId: string, permission: GamePermission): Promise<string> {
    const sessao = await this.prisma.session.findFirst({
      where: { id: sessionId, participation: { playtest: { game: { studioId: studioIdOf(user) } } } },
      select: { participation: { select: { playtest: { select: { gameId: true } } } } },
    });
    if (!sessao) throw new NotFoundException({ message: 'Sessão não encontrada.' });
    const gameId = sessao.participation.playtest.gameId;
    await this.assert(user, gameId, permission);
    return gameId;
  }

  /**
   * Filtro dos jogos que a conta enxerga no estúdio: todos para MANAGE; para
   * os outros, os sem regra e os em que a conta (ou um grupo dela) aparece.
   */
  visibleGames(user: RequestUser): Prisma.GameWhereInput {
    const studioId = studioIdOf(user);
    if (user.studioPermission === 'MANAGE') return { studioId };
    return {
      studioId,
      OR: [
        { access: { none: {} } },
        {
          access: {
            some: {
              permissions: { isEmpty: false },
              OR: [{ userId: user.id }, { group: { members: { some: { userId: user.id } } } }],
            },
          },
        },
      ],
    };
  }

  /** Contas ativas do estúdio com a permissão no jogo — para quem a notificação vai. */
  async usersWith(gameId: string, permission: GamePermission, client: Cliente = this.prisma): Promise<string[]> {
    const game = await client.game.findUnique({ where: { id: gameId }, select: { studioId: true } });
    if (!game) return [];
    // Duas consultas para o estúdio inteiro (e não uma por membro), a mesma regra de permissionsOf em memória.
    const [membros, entradas] = await Promise.all([
      client.user.findMany({
        where: { studioId: game.studioId, role: 'STUDIO', status: 'ACTIVE' },
        select: { id: true, studioPermission: true, groups: { select: { groupId: true } } },
      }),
      client.gameAccess.findMany({ where: { gameId }, select: { userId: true, groupId: true, permissions: true } }),
    ]);
    return membros
      .filter((membro) => {
        if (!membro.studioPermission) return false;
        if (membro.studioPermission === 'MANAGE') return GAME_PERMISSIONS.includes(permission);
        if (!entradas.length) return PELO_ESTUDIO[membro.studioPermission].includes(permission);
        const grupos = new Set(membro.groups.map((g) => g.groupId));
        return entradas.some(
          (e) => (e.userId === membro.id || (e.groupId && grupos.has(e.groupId))) && (e.permissions as GamePermission[]).includes(permission),
        );
      })
      .map((membro) => membro.id);
  }
}

function semPermissao(permission: GamePermission) {
  const acao: Record<GamePermission, string> = {
    MANAGE_ACCESS: 'mexer nas permissões deste jogo',
    EDIT_INFO: 'editar as informações deste jogo',
    MANAGE_TESTS: 'criar ou editar testes deste jogo',
    VIEW_REPORTS: 'ver os relatórios deste jogo',
  };
  return new ForbiddenException({ message: `Sua conta não tem permissão para ${acao[permission]}.`, code: ErrorCode.GAME_PERMISSION });
}

@Global()
@Module({
  providers: [GameAccessService],
  exports: [GameAccessService],
})
export class GameAccessModule {}
