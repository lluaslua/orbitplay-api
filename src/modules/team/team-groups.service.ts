import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { studioIdOf } from '../../common/access/studio-scope';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import type { StudioGroup } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import type { GroupDto, UpdateGroupDto } from './dto/team.dto';
import { membersOf } from './team.helpers';

const grupoInclude = {
  members: { select: { user: { select: { id: true, name: true, avatarUrl: true } } } },
} satisfies Prisma.StudioGroupInclude;

type GrupoRow = Prisma.StudioGroupGetPayload<{ include: typeof grupoInclude }>;

/** Grupos do estúdio: a mesma lista de membros que ganha permissão junta, por jogo. Tudo filtrado pela organização de quem pede. */
@Injectable()
export class TeamGroupsService {
  constructor(private readonly prisma: PrismaService) {}

  async listGroups(user: RequestUser): Promise<StudioGroup[]> {
    const grupos = await this.prisma.studioGroup.findMany({
      where: { studioId: studioIdOf(user) },
      include: grupoInclude,
      orderBy: { name: 'asc' },
    });
    return grupos.map(toGroup);
  }

  async createGroup(user: RequestUser, dto: GroupDto): Promise<StudioGroup> {
    const studioId = studioIdOf(user);
    const membros = await membersOf(this.prisma, studioId, dto.memberIds ?? []);
    try {
      const grupo = await this.prisma.studioGroup.create({
        data: { studioId, name: dto.name.trim(), members: { create: membros.map((userId) => ({ userId })) } },
        include: grupoInclude,
      });
      return toGroup(grupo);
    } catch (erro) {
      throw nomeRepetido(erro);
    }
  }

  async updateGroup(user: RequestUser, id: string, dto: UpdateGroupDto): Promise<StudioGroup> {
    await this.groupOf(studioIdOf(user), id);
    try {
      const grupo = await this.prisma.studioGroup.update({ where: { id }, data: { name: dto.name?.trim() }, include: grupoInclude });
      return toGroup(grupo);
    } catch (erro) {
      throw nomeRepetido(erro);
    }
  }

  async setGroupMembers(user: RequestUser, id: string, memberIds: string[]): Promise<StudioGroup> {
    const studioId = studioIdOf(user);
    await this.groupOf(studioId, id);
    const membros = await membersOf(this.prisma, studioId, memberIds);
    const grupo = await this.prisma.$transaction(async (tx) => {
      await tx.studioGroupMember.deleteMany({ where: { groupId: id } });
      await tx.studioGroupMember.createMany({ data: membros.map((userId) => ({ groupId: id, userId })) });
      return tx.studioGroup.findUniqueOrThrow({ where: { id }, include: grupoInclude });
    });
    return toGroup(grupo);
  }

  async removeGroup(user: RequestUser, id: string): Promise<{ deleted: true }> {
    await this.groupOf(studioIdOf(user), id);
    await this.prisma.studioGroup.delete({ where: { id } });
    return { deleted: true };
  }

  private async groupOf(studioId: string, id: string) {
    const grupo = await this.prisma.studioGroup.findFirst({ where: { id, studioId } });
    if (!grupo) throw new NotFoundException({ message: 'Grupo não encontrado.' });
    return grupo;
  }
}

function toGroup(grupo: GrupoRow): StudioGroup {
  return {
    id: grupo.id,
    name: grupo.name,
    memberCount: grupo.members.length,
    members: grupo.members.map((m) => m.user),
  };
}

function nomeRepetido(erro: unknown) {
  if (erro instanceof Prisma.PrismaClientKnownRequestError && erro.code === 'P2002') {
    return new ConflictException({ message: 'Já existe um grupo com este nome.', fields: { name: 'Já existe um grupo com este nome.' } });
  }
  return erro;
}
