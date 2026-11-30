import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { GameAccessService } from '../../common/access/game-access.service';
import { studioIdOf } from '../../common/access/studio-scope';
import { ErrorCode } from '../../common/constants/error-codes';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import type { StudioMember, StudioPermission, StudioTeam, UserStatus } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MENSAGEM_CONVITE_RECUSADO } from '../../common/constants/domain.constants';
import { UNUSABLE_PASSWORD_HASH } from '../users/password';
import { normalizeEmail } from '../users/users.service';
import { TeamGroupsService } from './team-groups.service';
import { groupsOf } from './team.helpers';
import type { InviteMemberDto, ListMembersQueryDto, UpdateMemberDto } from './dto/team.dto';

const membroInclude = {
  groups: { select: { group: { select: { id: true, name: true } } } },
} satisfies Prisma.UserInclude;

type MembroRow = Prisma.UserGetPayload<{ include: typeof membroInclude }>;

/**
 * Equipe do estúdio: membros, grupos e as permissões de cada um por jogo
 * (Figma `1187:9418` e `1188:10038`). Tudo filtrado pela organização de quem pede.
 */
@Injectable()
export class TeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GameAccessService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly groups: TeamGroupsService,
  ) {}

  // --- Membros ---------------------------------------------------------------

  async listMembers(user: RequestUser, query: ListMembersQueryDto): Promise<StudioMember[]> {
    const termo = query.search?.trim().replace(/^@/, '');
    const membros = await this.prisma.user.findMany({
      where: {
        studioId: studioIdOf(user),
        role: 'STUDIO',
        status: { not: 'INACTIVE' },
        ...(termo
          ? { OR: [{ name: { contains: termo, mode: 'insensitive' } }, { email: { contains: termo, mode: 'insensitive' } }] }
          : {}),
      },
      include: membroInclude,
      orderBy: { name: 'asc' },
    });
    return membros.map(toMember);
  }

  /** A conta nasce PENDING e recebe o link para criar a senha, como o convite da Central. */
  async inviteMember(user: RequestUser, dto: InviteMemberDto): Promise<StudioMember> {
    const studioId = studioIdOf(user);
    const email = normalizeEmail(dto.email);
    if (await this.prisma.user.findUnique({ where: { email }, select: { id: true } })) {
      // Não confirma que a conta existe (M-03): o convite simplesmente não pode ser enviado a este e-mail.
      throw new ConflictException({
        message: MENSAGEM_CONVITE_RECUSADO,
        code: ErrorCode.INVITE_NOT_POSSIBLE,
        fields: { email: MENSAGEM_CONVITE_RECUSADO },
      });
    }
    const grupos = await groupsOf(this.prisma, studioId, dto.groupIds ?? []);

    const criado = await this.prisma.$transaction(async (tx) => {
      const membro = await tx.user.create({
        data: {
          name: dto.name.trim(),
          email,
          passwordHash: UNUSABLE_PASSWORD_HASH,
          role: 'STUDIO',
          status: 'PENDING',
          studioId,
          studioPermission: dto.permission ?? 'EDIT',
          groups: { create: grupos.map((groupId) => ({ groupId })) },
        },
        include: membroInclude,
      });
      await this.audit.record(
        { actorId: user.id, action: 'team.invite', targetType: 'user', targetId: membro.id, data: { email, permission: membro.studioPermission } },
        tx,
      );
      return membro;
    });

    const estudio = await this.prisma.studio.findUniqueOrThrow({ where: { id: studioId }, select: { name: true } });
    await this.auth.sendPasswordLink(criado.id, criado.email, `Convite para a equipe ${estudio.name} na OrbitPlay`);
    return toMember(criado);
  }

  async updateMember(user: RequestUser, id: string, dto: UpdateMemberDto): Promise<StudioMember> {
    const studioId = studioIdOf(user);
    const alvo = await this.memberOf(studioId, id);
    if (dto.permission && dto.permission !== 'MANAGE' && alvo.studioPermission === 'MANAGE') {
      await this.assertAnotherManager(studioId, id);
    }
    const grupos = dto.groupIds ? await groupsOf(this.prisma, studioId, dto.groupIds) : null;

    const atualizado = await this.prisma.$transaction(async (tx) => {
      if (grupos) {
        await tx.studioGroupMember.deleteMany({ where: { userId: id, group: { studioId } } });
        await tx.studioGroupMember.createMany({ data: grupos.map((groupId) => ({ groupId, userId: id })) });
      }
      const membro = await tx.user.update({
        where: { id },
        data: {
          studioPermission: dto.permission,
          // Permissão menor vale na hora: tokens antigos caem.
          ...(dto.permission && dto.permission !== alvo.studioPermission ? { sessionsValidAfter: new Date() } : {}),
        },
        include: membroInclude,
      });
      await this.audit.record(
        { actorId: user.id, action: 'team.update', targetType: 'user', targetId: id, data: { permission: dto.permission, groupIds: dto.groupIds } },
        tx,
      );
      return membro;
    });
    return toMember(atualizado);
  }

  /** Tira da equipe: a conta é desativada e sai dos grupos e dos jogos. */
  async removeMember(user: RequestUser, id: string): Promise<{ removed: true }> {
    const studioId = studioIdOf(user);
    const alvo = await this.memberOf(studioId, id);
    if (alvo.studioPermission === 'MANAGE') await this.assertAnotherManager(studioId, id);

    await this.prisma.$transaction(async (tx) => {
      await tx.studioGroupMember.deleteMany({ where: { userId: id } });
      await tx.gameAccess.deleteMany({ where: { userId: id } });
      // `removedFromStudioAt` separa quem saiu da equipe de quem só está suspenso.
      await tx.user.update({ where: { id }, data: { status: 'INACTIVE', sessionsValidAfter: new Date(), removedFromStudioAt: new Date() } });
      await this.audit.record({ actorId: user.id, action: 'team.remove', targetType: 'user', targetId: id }, tx);
    });
    return { removed: true };
  }

  /**
   * `GET /studio/team` — o que o modal "Adicionar membro ou grupo" do Novo
   * jogo oferece (Figma `1188:10038`).
   */
  async teamOf(user: RequestUser): Promise<StudioTeam> {
    const [grupos, membros] = await Promise.all([this.groups.listGroups(user), this.listMembers(user, {})]);
    return {
      groups: grupos.map(({ id, name, memberCount }) => ({ id, name, memberCount })),
      members: membros.map(({ id, name, avatarUrl }) => ({ id, name, ...(avatarUrl ? { avatarUrl } : {}) })),
    };
  }

  // --- Conferências ----------------------------------------------------------

  private async memberOf(studioId: string, id: string) {
    const membro = await this.prisma.user.findFirst({ where: { id, studioId, role: 'STUDIO', status: { not: 'INACTIVE' } } });
    if (!membro) throw new NotFoundException({ message: 'Membro não encontrado.' });
    return membro;
  }

  /** O estúdio nunca fica sem alguém que possa pagar e gerir a equipe. */
  private async assertAnotherManager(studioId: string, exceto: string) {
    const outros = await this.prisma.user.count({
      where: { studioId, role: 'STUDIO', status: 'ACTIVE', studioPermission: 'MANAGE', id: { not: exceto } },
    });
    if (!outros) {
      throw new ConflictException({
        message: 'O estúdio precisa de pelo menos um membro com permissão de gestão.',
        code: ErrorCode.LAST_MANAGER,
      });
    }
  }
}

function toMember(membro: MembroRow): StudioMember {
  return {
    id: membro.id,
    name: membro.name,
    email: membro.email,
    avatarUrl: membro.avatarUrl,
    status: membro.status as UserStatus,
    permission: (membro.studioPermission ?? 'VIEW') as StudioPermission,
    groups: membro.groups.map((g) => g.group),
  };
}

