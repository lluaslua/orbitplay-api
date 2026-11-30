import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import { pageArgs } from '../../common/pagination/pagination';
import { formatBRL } from '../../common/utils/money';
import type { AdminWithdrawalRow, StudioSummary } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { markRewardsPaid } from '../wallet/payout';
import { NotificationsService } from '../notifications/notifications.service';
import { toWithdrawalInfo } from '../wallet/wallet.service';
import type { BalanceAdjustmentDto, CreateStudioDto, ListWithdrawalsQueryDto, ProcessWithdrawalDto } from './dto/admin.dto';
import { studioOrFail } from './admin.helpers';

/**
 * Estúdios e saques da Central (Handoff, Tela 20): criar estúdio, ajustar saldo e processar saque. Toda
 * mudança sai com registro de auditoria na mesma transação, como no resto da Central.
 */
@Injectable()
export class AdminFinanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async listStudios(): Promise<StudioSummary[]> {
    const estudios = await this.prisma.studio.findMany({
      include: { _count: { select: { members: true, games: true } } },
      orderBy: { name: 'asc' },
    });
    return estudios.map(toStudio);
  }

  async createStudio(actor: RequestUser, dto: CreateStudioDto): Promise<StudioSummary> {
    const estudio = await this.prisma.$transaction(async (tx) => {
      const criado = await tx.studio.create({
        data: { name: dto.name.trim(), cnpj: dto.cnpj, website: dto.website },
        include: { _count: { select: { members: true, games: true } } },
      });
      await this.audit.record({ actorId: actor.id, action: 'studio.create', targetType: 'studio', targetId: criado.id }, tx);
      return criado;
    });
    return toStudio(estudio);
  }

  /** Saldo que banca os testes "até desativar". Nunca fica negativo. */
  async adjustStudioBalance(actor: RequestUser, studioId: string, dto: BalanceAdjustmentDto): Promise<{ balanceCents: number }> {
    await studioOrFail(this.prisma, studioId);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.studio.updateMany({
        where: { id: studioId, ...(dto.amountCents < 0 ? { balanceCents: { gte: -dto.amountCents } } : {}) },
        data: { balanceCents: { increment: dto.amountCents } },
      });
      if (count === 0) throw new UnprocessableEntityException({ message: 'O saldo do estúdio ficaria negativo.' });

      await this.audit.record(
        { actorId: actor.id, action: 'studio.balance', targetType: 'studio', targetId: studioId, data: { amountCents: dto.amountCents, note: dto.note } },
        tx,
      );
      const estudio = await tx.studio.findUniqueOrThrow({ where: { id: studioId }, select: { balanceCents: true } });
      return { balanceCents: estudio.balanceCents };
    });
  }

  async listWithdrawals(query: ListWithdrawalsQueryDto): Promise<{ items: AdminWithdrawalRow[]; total: number }> {
    const where: Prisma.WithdrawalWhereInput = query.status ? { status: query.status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.withdrawal.findMany({
        where,
        include: { player: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: 'asc' },
        ...pageArgs(query),
      }),
      this.prisma.withdrawal.count({ where }),
    ]);
    return { items: rows.map((r) => ({ ...toWithdrawalInfo(r), player: r.player })), total };
  }

  /**
   * Paga ou recusa um saque. Recusado, o valor volta ao saldo. Pago, as
   * recompensas validadas mais antigas que ele cobre viram PAID.
   */
  async processWithdrawal(actor: RequestUser, id: string, dto: ProcessWithdrawalDto): Promise<AdminWithdrawalRow> {
    const saque = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.withdrawal.updateMany({
        where: { id, status: 'REQUESTED' },
        data: { status: dto.status, note: dto.note, processedAt: new Date(), processedById: actor.id },
      });
      if (count === 0) {
        const existe = await tx.withdrawal.findUnique({ where: { id }, select: { id: true } });
        if (!existe) throw new NotFoundException({ message: 'Saque não encontrado.' });
        throw new ConflictException({ message: 'Este saque já foi processado.' });
      }
      const atual = await tx.withdrawal.findUniqueOrThrow({ where: { id } });

      if (dto.status === 'REJECTED') {
        await tx.playerProfile.update({ where: { userId: atual.playerId }, data: { balanceCents: { increment: atual.amountCents } } });
        await tx.ledgerEntry.updateMany({ where: { withdrawalId: id }, data: { status: 'CANCELED' } });
      } else {
        await markRewardsPaid(tx, atual.playerId, atual.amountCents);
      }

      await this.audit.record(
        { actorId: actor.id, action: `withdrawal.${dto.status.toLowerCase()}`, targetType: 'withdrawal', targetId: id, data: { note: dto.note } },
        tx,
      );
      await this.notifications.notify(
        atual.playerId,
        dto.status === 'PAID'
          ? { type: 'WITHDRAWAL_PAID', title: 'Saque pago!', body: `${formatBRL(atual.amountCents)} foram enviados para a sua chave Pix.`, link: '/player/wallet', data: { withdrawalId: id } }
          : {
              type: 'WITHDRAWAL_REJECTED',
              title: 'Saque recusado',
              body: `${formatBRL(atual.amountCents)} voltaram para o seu saldo.${dto.note ? ` Motivo: ${dto.note}` : ''}`,
              link: '/player/wallet',
              data: { withdrawalId: id },
            },
        tx,
      );
      return tx.withdrawal.findUniqueOrThrow({ where: { id }, include: { player: { select: { id: true, name: true, email: true } } } });
    });
    return { ...toWithdrawalInfo(saque), player: saque.player };
  }
}

function toStudio(estudio: Prisma.StudioGetPayload<{ include: { _count: { select: { members: true; games: true } } } }>): StudioSummary {
  return {
    id: estudio.id,
    name: estudio.name,
    cnpj: estudio.cnpj,
    website: estudio.website,
    members: estudio._count.members,
    games: estudio._count.games,
    createdAt: estudio.createdAt.toISOString(),
  };
}
