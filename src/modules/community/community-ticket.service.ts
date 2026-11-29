import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { JwtPayload, RequestUser } from '../../common/interfaces/jwt-payload.interface';
import { TokenService } from '../../common/security/token.service';
import { PrismaService } from '../../prisma/prisma.service';

/** O ticket vale só o tempo de abrir a conexão. */
export const TICKET_TTL_SEGUNDOS = 30;

interface TicketPayload {
  sub: string;
  /** Jogo para o qual o ticket vale. */
  gid: string;
  /** Id e emissão do token de acesso de quem pediu: logout e troca de senha continuam derrubando o socket. */
  ajti?: string;
  aiat?: number;
}

export interface TicketResgatado {
  userId: string;
  accessJti?: string;
  accessIat: number;
}

/**
 * Ticket de uso único do WebSocket (auditoria S-10): o cliente troca o token de acesso, que vale
 * horas, por um ticket de 30 segundos preso a um jogo, e é o ticket que vai no subprotocolo.
 * Um ticket que vaze (log de proxy, captura) já venceu ou já foi usado.
 */
@Injectable()
export class CommunityTicketService {
  constructor(
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
  ) {}

  async issue(user: RequestUser, gameId: string, authorization: string | undefined): Promise<{ ticket: string; expiresInSeconds: number }> {
    const [tipo, token] = authorization?.split(' ') ?? [];
    const acesso = await this.tokens
      .verify<JwtPayload>('access', tipo?.toLowerCase() === 'bearer' ? (token ?? '') : '')
      .catch(() => null);
    if (!acesso) throw new UnauthorizedException({ message: 'Sessão inválida ou expirada.' });
    const payload: TicketPayload = { sub: user.id, gid: gameId, ajti: acesso.jti, aiat: acesso.iat };
    return { ticket: await this.tokens.sign('ws', { ...payload }, TICKET_TTL_SEGUNDOS), expiresInSeconds: TICKET_TTL_SEGUNDOS };
  }

  /** Confere o ticket e o gasta. O segundo uso do mesmo ticket falha, mesmo noutra instância da API. */
  async redeem(ticket: string, gameId: string): Promise<TicketResgatado> {
    let payload: TicketPayload & { jti?: string; exp?: number };
    try {
      payload = await this.tokens.verify<TicketPayload>('ws', ticket);
    } catch {
      throw 401;
    }
    if (!payload.jti || !payload.exp || payload.gid !== gameId) throw 401;
    try {
      // A chave primária de `RevokedToken` é o que garante o uso único; a limpeza horária apaga a linha depois do vencimento.
      await this.prisma.revokedToken.create({ data: { jti: `ws-ticket:${payload.jti}`, expiresAt: new Date(payload.exp * 1000) } });
    } catch {
      throw 401;
    }
    return { userId: payload.sub, accessJti: payload.ajti, accessIat: payload.aiat ?? 0 };
  }
}
