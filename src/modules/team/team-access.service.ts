import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { GameAccessService } from '../../common/access/game-access.service';
import { studioIdOf } from '../../common/access/studio-scope';
import { GAME_PERMISSIONS } from '../../common/constants/domain.constants';
import { ErrorCode } from '../../common/constants/error-codes';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import type { GameAccessEntry, GamePermission } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { GameAccessDto } from './dto/team.dto';
import { groupsOf, invalido, membersOf } from './team.helpers';

/** Permissões por jogo (Figma `1188:10038`): quem, ou qual grupo, pode o quê em cada jogo do estúdio. */
@Injectable()
export class TeamAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GameAccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async getGameAccess(user: RequestUser, gameId: string): Promise<GameAccessEntry[]> {
    const game = await this.prisma.game.findFirst({ where: { id: gameId, ...this.access.visibleGames(user) }, select: { id: true } });
    if (!game) throw new NotFoundException({ message: 'Jogo não encontrado.' });
    return this.accessEntries(gameId);
  }

  /**
   * Troca a tabela inteira de uma vez — é o "Salvar" do passo Permissões.
   * Quem não tem MANAGE no estúdio não pode se tirar do próprio controle.
   */
  async setGameAccess(user: RequestUser, gameId: string, dto: GameAccessDto): Promise<GameAccessEntry[]> {
    const studioId = studioIdOf(user);
    await this.access.assert(user, gameId, 'MANAGE_ACCESS');

    const vistos = new Set<string>();
    dto.entries.forEach((entrada, i) => {
      if (!!entrada.userId === !!entrada.groupId) {
        throw invalido(`entries.${i}`, 'Informe um membro ou um grupo, não os dois.');
      }
      const chave = entrada.userId ? `u:${entrada.userId}` : `g:${entrada.groupId}`;
      if (vistos.has(chave)) throw invalido(`entries.${i}`, 'Membro ou grupo repetido.');
      vistos.add(chave);
    });

    const userIds = dto.entries.flatMap((e) => (e.userId ? [e.userId] : []));
    const groupIds = dto.entries.flatMap((e) => (e.groupId ? [e.groupId] : []));
    await membersOf(this.prisma, studioId, userIds);
    await groupsOf(this.prisma, studioId, groupIds);

    const anteriores = await this.prisma.gameAccess.findMany({ where: { gameId }, select: { userId: true } });
    const game = await this.prisma.game.findUniqueOrThrow({ where: { id: gameId }, select: { name: true } });

    await this.prisma.$transaction(async (tx) => {
      await tx.gameAccess.deleteMany({ where: { gameId } });
      await tx.gameAccess.createMany({
        data: dto.entries.map((e) => ({
          gameId,
          userId: e.userId ?? null,
          groupId: e.groupId ?? null,
          permissions: GAME_PERMISSIONS.filter((p) => e.permissions.includes(p)),
        })),
      });

      if (user.studioPermission !== 'MANAGE') {
        const minhas = await this.access.permissionsOf(user, gameId, tx);
        if (!minhas.includes('MANAGE_ACCESS')) {
          throw new UnprocessableEntityException({
            message: 'Você não pode tirar de si mesmo a permissão de editar permissões deste jogo.',
            code: ErrorCode.GAME_PERMISSION,
          });
        }
      }

      const novos = userIds.filter((id) => id !== user.id && !anteriores.some((a) => a.userId === id));
      await this.notifications.notify(
        novos,
        {
          type: 'GAME_ACCESS_GRANTED',
          title: 'Você entrou em um jogo',
          body: `Você agora faz parte da equipe de "${game.name}".`,
          link: `/studio/games/${gameId}`,
          data: { gameId },
        },
        tx,
      );
      await this.audit.record(
        { actorId: user.id, action: 'game.access', targetType: 'game', targetId: gameId, data: { entries: dto.entries.length } },
        tx,
      );
    });

    return this.accessEntries(gameId);
  }

  private async accessEntries(gameId: string): Promise<GameAccessEntry[]> {
    const entradas = await this.prisma.gameAccess.findMany({
      where: { gameId },
      include: {
        user: { select: { id: true, name: true, avatarUrl: true } },
        group: { select: { id: true, name: true, _count: { select: { members: true } } } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return entradas.map((e) =>
      e.group
        ? {
            id: e.id,
            kind: 'GROUP' as const,
            targetId: e.group.id,
            name: e.group.name,
            avatarUrl: null,
            memberCount: e.group._count.members,
            permissions: e.permissions as GamePermission[],
          }
        : {
            id: e.id,
            kind: 'MEMBER' as const,
            targetId: e.user!.id,
            name: e.user!.name,
            avatarUrl: e.user!.avatarUrl,
            permissions: e.permissions as GamePermission[],
          },
    );
  }
}
