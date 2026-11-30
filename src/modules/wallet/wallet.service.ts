import { ForbiddenException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { Prisma, Withdrawal } from '@prisma/client';
import { MIN_WITHDRAWAL_CENTS, REWARD_HOLD_DAYS, WITHDRAWAL_DAILY_LIMIT_CENTS } from '../../common/constants/domain.constants';
import { ErrorCode } from '../../common/constants/error-codes';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import { formatBRL } from '../../common/utils/money';
import type { Wallet, WithdrawalInfo } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { WithdrawalDto } from './dto/withdrawal.dto';
import { decryptPixKey, encryptPixKey } from './pix-crypto';
import { normalizePixKey } from './pix-key';

/**
 * Carteira do jogador (Tela 13). O saldo recebe a recompensa assim que o teste
 * é enviado; `pendingBalanceCents` só guarda o que sobrou de sessões antigas
 * ainda em análise. O que dá para SACAR é o saldo menos a recompensa de sessões
 * que o estúdio ainda não avaliou (por até `REWARD_HOLD_DAYS` dias): sem isso, dava para
 * sacar antes de qualquer validação e a recusa depois não recuperava o dinheiro (A-03).
 */
@Injectable()
export class WalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async getWallet(user: RequestUser): Promise<Wallet> {
    const [perfil, extrato, saques] = await Promise.all([
      this.profileOf(user.id),
      this.prisma.ledgerEntry.findMany({ where: { playerId: user.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      this.prisma.withdrawal.findMany({ where: { playerId: user.id }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);

    const retido = await this.heldCents(this.prisma, user.id);
    const sacavel = Math.max(0, perfil.balanceCents - retido);
    const bloqueio = this.blockedReason(sacavel, saques.some((s) => s.status === 'REQUESTED'), perfil.balanceCents, retido);
    return {
      balanceCents: perfil.balanceCents,
      pendingBalanceCents: perfil.pendingBalanceCents,
      minWithdrawalCents: MIN_WITHDRAWAL_CENTS,
      dailyLimitCents: WITHDRAWAL_DAILY_LIMIT_CENTS,
      canWithdraw: bloqueio === null,
      withdrawBlockedReason: bloqueio,
      transactions: extrato.map((e) => ({
        id: e.id,
        type: e.type,
        status: e.status,
        amountCents: e.amountCents,
        description: e.description,
        createdAt: e.createdAt.toISOString(),
      })),
      withdrawals: saques.map(toWithdrawalInfo),
    };
  }

  /**
   * Pede o saque. O valor sai do saldo na hora e volta se o saque for recusado.
   * O perfil fica travado na transação: dois pedidos simultâneos não sacam duas vezes.
   */
  async requestWithdrawal(user: RequestUser, { amountCents, pixKey }: WithdrawalDto): Promise<WithdrawalInfo> {
    const saque = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "PlayerProfile" WHERE "userId" = ${user.id} FOR UPDATE`;
      const perfil = await tx.playerProfile.findUnique({ where: { userId: user.id } });
      if (!perfil) throw new ForbiddenException({ message: 'Esta conta não tem perfil de jogador.' });

      const aberto = await tx.withdrawal.count({ where: { playerId: user.id, status: 'REQUESTED' } });
      const retido = await this.heldCents(tx, user.id);
      const sacavel = Math.max(0, perfil.balanceCents - retido);
      const bloqueio = this.blockedReason(sacavel, aberto > 0, perfil.balanceCents, retido);
      if (bloqueio) throw bloqueado(bloqueio);
      if (amountCents > sacavel) throw bloqueado(retido > 0 ? `O valor passa do que já pode ser sacado (${formatBRL(sacavel)}).` : 'O valor passa do saldo disponível.');

      // Teto de 24 h, somando o que já saiu: vários saques pequenos não furam o limite.
      const { _sum } = await tx.withdrawal.aggregate({
        where: { playerId: user.id, status: { not: 'REJECTED' }, createdAt: { gte: new Date(Date.now() - 24 * 3_600_000) } },
        _sum: { amountCents: true },
      });
      if ((_sum.amountCents ?? 0) + amountCents > WITHDRAWAL_DAILY_LIMIT_CENTS) {
        throw bloqueado(`O limite de saque é de ${formatBRL(WITHDRAWAL_DAILY_LIMIT_CENTS)} a cada 24 horas.`);
      }

      await tx.playerProfile.update({ where: { userId: user.id }, data: { balanceCents: { decrement: amountCents } } });
      const criado = await tx.withdrawal.create({ data: { playerId: user.id, amountCents, pixKey: encryptPixKey(normalizePixKey(pixKey)) } });
      await tx.ledgerEntry.create({
        data: {
          playerId: user.id,
          type: 'WITHDRAWAL',
          status: 'AVAILABLE',
          amountCents: -amountCents,
          description: 'Saque via Pix',
          withdrawalId: criado.id,
        },
      });
      // Só o valor vai para a auditoria: a chave Pix não é gravada fora do saque.
      await this.audit.record(
        { actorId: user.id, action: 'withdrawal.requested', targetType: 'withdrawal', targetId: criado.id, data: { amountCents } },
        tx,
      );
      return criado;
    });
    return toWithdrawalInfo(saque);
  }

  /** O motivo vai pronto para o app — ele só habilita ou desabilita o botão (Tela 13, RN-03). */
  private blockedReason(sacavel: number, temSaqueAberto: boolean, saldo = sacavel, retido = 0): string | null {
    if (temSaqueAberto) return 'Já existe um saque em análise.';
    if (sacavel < MIN_WITHDRAWAL_CENTS) {
      // Saldo existe, mas está esperando o estúdio avaliar as sessões: o tester precisa saber por quê.
      if (retido > 0 && saldo >= MIN_WITHDRAWAL_CENTS) {
        return `${formatBRL(retido)} aguardam o estúdio avaliar suas sessões (ou ${REWARD_HOLD_DAYS} dias) para poder sacar.`;
      }
      return `O saque mínimo é de ${formatBRL(MIN_WITHDRAWAL_CENTS)}.`;
    }
    return null;
  }

  /** Recompensa de sessões ainda sem avaliação do estúdio e dentro do prazo de retenção. */
  private async heldCents(client: Prisma.TransactionClient | PrismaService, playerId: string): Promise<number> {
    const { _sum } = await client.participation.aggregate({
      where: {
        playerId,
        rewardStatus: 'PENDING',
        finishedAt: { gte: new Date(Date.now() - REWARD_HOLD_DAYS * 24 * 3_600_000) },
      },
      _sum: { rewardCents: true },
    });
    return _sum.rewardCents ?? 0;
  }

  private async profileOf(playerId: string) {
    const perfil = await this.prisma.playerProfile.findUnique({ where: { userId: playerId } });
    if (!perfil) throw new ForbiddenException({ message: 'Esta conta não tem perfil de jogador.' });
    return perfil;
  }
}

function bloqueado(mensagem: string) {
  return new UnprocessableEntityException({ message: mensagem, code: ErrorCode.WITHDRAWAL_BLOCKED });
}

/** A chave Pix nunca volta inteira. */
export function toWithdrawalInfo(saque: Withdrawal): WithdrawalInfo {
  const chave = decryptPixKey(saque.pixKey);
  return {
    id: saque.id,
    amountCents: saque.amountCents,
    status: saque.status,
    pixKey: chave.length <= 4 ? '••••' : `•••${chave.slice(-4)}`,
    note: saque.note,
    createdAt: saque.createdAt.toISOString(),
    processedAt: saque.processedAt?.toISOString() ?? null,
  };
}