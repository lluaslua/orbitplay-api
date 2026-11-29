import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import { SecurityLogService } from '../../common/security/security-log.service';
import { PrismaService } from '../../prisma/prisma.service';
import { CommunityHub } from './community.hub';
import { CommunityService } from './community.service';
import { CommunityTicketService } from './community-ticket.service';

/** Pings a cada 30 s derrubam conexões mortas (aba fechada sem despedida) e revalidam a sessão. */
const PING_MS = 30_000;
/** O cliente só ouve: qualquer mensagem dele é lixo, e o limite pequeno corta abuso de memória. */
const MAX_PAYLOAD_BYTES = 1024;
const MAX_CONEXOES_POR_CONTA = 5;
/** Subprotocolo que leva o token: o navegador não manda cabeçalho no WebSocket e a URL vai para logs e histórico. */
export const WS_PROTOCOL = 'orbit.v1';

interface Conexao {
  userId: string;
  jti?: string;
  iat: number;
}

/**
 * `new WebSocket('ws://host/api/community/ws?gameId=…', ['orbit.v1', ticket])`.
 * O ticket (30 s, uso único) vai no cabeçalho `Sec-WebSocket-Protocol`, nunca na URL. As mesmas
 * regras do `JwtAuthGuard` e do `CommunityAccessGuard` valem aqui, mais a
 * conferência de Origin; quem não passa recebe o status HTTP no upgrade.
 */
@Injectable()
export class CommunitySocketServer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CommunitySocketServer.name);
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
    handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
  });
  private readonly conexoes = new Map<WebSocket, Conexao>();
  private pinger?: NodeJS.Timeout;
  /** Tentativas de upgrade por IP na janela atual (30 por minuto). */
  private readonly upgrades = new Map<string, { inicio: number; total: number }>();

  private upgradeExcedeu(ip: string): boolean {
    const agora = Date.now();
    if (this.upgrades.size > 5_000) for (const [chave, v] of this.upgrades) if (agora - v.inicio > 60_000) this.upgrades.delete(chave);
    const atual = this.upgrades.get(ip);
    if (!atual || agora - atual.inicio > 60_000) {
      this.upgrades.set(ip, { inicio: agora, total: 1 });
      return false;
    }
    atual.total += 1;
    return atual.total > 30;
  }

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly config: ConfigService,
    private readonly tickets: CommunityTicketService,
    private readonly prisma: PrismaService,
    private readonly community: CommunityService,
    private readonly hub: CommunityHub,
    private readonly security: SecurityLogService,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.adapterHost.httpAdapter.getHttpServer() as Server;
    const path = `/${this.config.getOrThrow<string>('app.prefix')}/community/ws`;

    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(request.url ?? '', 'http://localhost');
      if (url.pathname !== path) return;

      // O upgrade não passa pelos guards do Nest: limite por IP antes de verificar o JWT e consultar o banco.
      if (this.upgradeExcedeu(request.socket.remoteAddress ?? 'desconhecido')) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      this.authorize(request, url)
        .then(({ gameId, conexao }) =>
          this.wss.handleUpgrade(request, socket, head, (ws) => {
            this.conexoes.set(ws, conexao);
            this.hub.join(gameId, ws);
            (ws as typeof ws & { alive: boolean }).alive = true;
            ws.on('pong', () => ((ws as typeof ws & { alive: boolean }).alive = true));
            ws.on('error', () => ws.terminate());
            ws.on('message', () => ws.close(1008, 'somente leitura'));
            ws.once('close', () => this.conexoes.delete(ws));
          }),
        )
        .catch((status: number) => {
          const frase = status === 401 ? 'Unauthorized' : status === 429 ? 'Too Many Requests' : 'Forbidden';
          socket.write(`HTTP/1.1 ${typeof status === 'number' ? status : 500} ${frase}\r\nConnection: close\r\n\r\n`);
          socket.destroy();
        });
    });

    this.pinger = setInterval(() => void this.tick(), PING_MS);
    this.pinger.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.pinger);
    this.wss.close();
  }

  /** Derruba as conexões mortas e as de sessão encerrada (logout, troca de senha, conta suspensa). */
  private async tick(): Promise<void> {
    for (const ws of this.wss.clients) {
      const viva = (ws as typeof ws & { alive?: boolean }).alive;
      if (viva === false) ws.terminate();
      else {
        (ws as typeof ws & { alive?: boolean }).alive = false;
        ws.ping();
      }
    }
    if (!this.conexoes.size) return;

    const ids = [...new Set([...this.conexoes.values()].map((c) => c.userId))];
    const jtis = [...this.conexoes.values()].flatMap((c) => (c.jti ? [c.jti] : []));
    const [contas, revogados] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, sessionsValidAfter: true } }),
      this.prisma.revokedToken.findMany({ where: { jti: { in: jtis } }, select: { jti: true } }),
    ]).catch(() => [null, null] as const);
    if (!contas || !revogados) return;

    const porId = new Map(contas.map((c) => [c.id, c]));
    const revogado = new Set(revogados.map((r) => r.jti));
    for (const [ws, conexao] of this.conexoes) {
      const conta = porId.get(conexao.userId);
      const invalidaEm = conta?.sessionsValidAfter ? Math.floor(conta.sessionsValidAfter.getTime() / 1000) : 0;
      if (!conta || conta.status !== 'ACTIVE' || conexao.iat < invalidaEm || (conexao.jti && revogado.has(conexao.jti))) {
        ws.close(4401, 'sessão encerrada');
      }
    }
  }

  /** Devolve o id do jogo se a conta existe, está ativa e pode entrar no chat; senão rejeita com o status. */
  private async authorize(request: IncomingMessage, url: URL): Promise<{ gameId: string; conexao: Conexao }> {
    const origin = request.headers.origin;
    // Navegador manda Origin; cliente sem Origin (Electron em file:// manda "null") não é navegador de terceiro.
    if (origin && !this.config.getOrThrow<string[]>('app.corsOrigins').includes(origin)) {
      this.security.event('ws_origin_refused', { origin });
      throw 403;
    }

    const protocolos = String(request.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    // O subprotocolo leva um ticket de uso único (`POST games/:id/community/ws-ticket`), nunca o JWT de acesso.
    const ticket = protocolos.find((p) => p !== WS_PROTOCOL);
    const gameId = url.searchParams.get('gameId');
    if (!protocolos.includes(WS_PROTOCOL) || !ticket || !gameId) throw 401;

    const resgatado = await this.tickets.redeem(ticket, gameId);
    // O ticket nasceu de um token de acesso: se ele foi revogado (logout) entre o pedido e a conexão, a conexão cai.
    if (resgatado.accessJti && (await this.prisma.revokedToken.findUnique({ where: { jti: resgatado.accessJti } }))) throw 401;

    const user = await this.prisma.user.findUnique({
      where: { id: resgatado.userId },
      select: { id: true, role: true, status: true, studioId: true, studioPermission: true, sessionsValidAfter: true },
    });
    if (!user || user.status !== 'ACTIVE') throw 401;
    const invalidadasEm = user.sessionsValidAfter ? Math.floor(user.sessionsValidAfter.getTime() / 1000) : 0;
    if (resgatado.accessIat < invalidadasEm) throw 401;

    const abertas = [...this.conexoes.values()].filter((c) => c.userId === user.id).length;
    if (abertas >= MAX_CONEXOES_POR_CONTA) throw 429;

    const viewer: RequestUser = {
      id: user.id,
      role: user.role,
      studioId: user.studioId,
      studioPermission: user.studioPermission,
    };
    try {
      await this.community.assertAccess(viewer, gameId);
    } catch (error) {
      this.logger.debug(`Socket recusado (${viewer.id}, ${gameId}): ${(error as Error).message}`);
      throw 403;
    }
    return { gameId, conexao: { userId: user.id, jti: resgatado.accessJti, iat: resgatado.accessIat } };
  }
}
