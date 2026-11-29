import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { ErrorCode } from '../constants/error-codes';
import type { AuthenticatedRequest } from '../interfaces/jwt-payload.interface';
import { PrismaService } from '../../prisma/prisma.service';
import { SecurityLogService } from './security-log.service';

export const RATE_LIMIT_KEY = 'rateLimit';

export interface RateLimitOptions {
  /** Requisições permitidas na janela. */
  limit: number;
  windowMs: number;
  /** `ip` (padrão), `user` (conta logada) ou `ip+email` (corpo `email`, para login/recuperação). */
  by?: 'ip' | 'user' | 'ip+email';
}

/** Limita a rota. Vale por rota, por chave (IP, conta ou IP+e-mail). */
export const RateLimit = (options: RateLimitOptions) => SetMetadata(RATE_LIMIT_KEY, options);

interface Janela {
  count: number;
  resetAt: number;
}

/**
 * Contadores do rate limit. O limite global por IP (`g:`) fica em memória do processo:
 * é só o freio de inundação e cada instância pode contá-lo sozinha. Os demais (login,
 * cadastro, recuperação de senha e o bloqueio por e-mail) vão para o Postgres, então
 * valem entre várias instâncias e sobrevivem a um restart (auditoria B-06).
 * A coluna é `timestamp` em UTC, por isso o `AT TIME ZONE 'UTC'` nas contas. Se o banco falhar, o contador cai para a memória: a API não deixa de atender.
 */
@Injectable()
export class RateLimitStore {
  private readonly logger = new Logger(RateLimitStore.name);
  private readonly janelas = new Map<string, Janela>();
  private readonly limpeza: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {
    this.limpeza = setInterval(() => this.varrer(), 60_000);
    this.limpeza.unref();
  }

  /** Conta uma requisição; devolve se passou do limite e os segundos até liberar. */
  async hit(key: string, limit: number, windowMs: number): Promise<{ exceeded: boolean; retryAfter: number }> {
    if (!key.startsWith('g:')) {
      try {
        const [linha] = await this.prisma.$queryRaw<{ count: number; retry: number }[]>`
          INSERT INTO "RateLimitWindow" ("key", "count", "resetAt")
          VALUES (${key}, 1, (NOW() AT TIME ZONE 'UTC') + (${windowMs}::double precision * INTERVAL '1 millisecond'))
          ON CONFLICT ("key") DO UPDATE SET
            "count" = CASE WHEN "RateLimitWindow"."resetAt" <= (NOW() AT TIME ZONE 'UTC') THEN 1 ELSE "RateLimitWindow"."count" + 1 END,
            "resetAt" = CASE WHEN "RateLimitWindow"."resetAt" <= (NOW() AT TIME ZONE 'UTC')
              THEN (NOW() AT TIME ZONE 'UTC') + (${windowMs}::double precision * INTERVAL '1 millisecond') ELSE "RateLimitWindow"."resetAt" END
          RETURNING "count", EXTRACT(EPOCH FROM ("resetAt" - (NOW() AT TIME ZONE 'UTC')))::double precision AS "retry"`;
        return { exceeded: linha.count > limit, retryAfter: Math.max(1, Math.ceil(linha.retry)) };
      } catch (erro) {
        this.logger.warn(`Rate limit no banco indisponível, usando a memória: ${(erro as Error).message}`);
      }
    }
    return this.hitEmMemoria(key, limit, windowMs);
  }

  /** Limite da janela já estourado, sem contar mais uma. */
  async isBlocked(key: string, limit: number): Promise<{ blocked: boolean; retryAfter: number }> {
    if (!key.startsWith('g:')) {
      try {
        const [linha] = await this.prisma.$queryRaw<{ count: number; retry: number }[]>`
          SELECT "count", EXTRACT(EPOCH FROM ("resetAt" - (NOW() AT TIME ZONE 'UTC')))::double precision AS "retry"
          FROM "RateLimitWindow" WHERE "key" = ${key} AND "resetAt" > (NOW() AT TIME ZONE 'UTC')`;
        if (!linha) return { blocked: false, retryAfter: 0 };
        return { blocked: linha.count >= limit, retryAfter: Math.ceil(linha.retry) };
      } catch (erro) {
        this.logger.warn(`Rate limit no banco indisponível, usando a memória: ${(erro as Error).message}`);
      }
    }
    return this.isBlockedEmMemoria(key, limit);
  }

  async clear(key: string): Promise<void> {
    this.janelas.delete(key);
    if (key.startsWith('g:')) return;
    await this.prisma.rateLimitWindow.deleteMany({ where: { key } }).catch(() => undefined);
  }

  private hitEmMemoria(key: string, limit: number, windowMs: number): { exceeded: boolean; retryAfter: number } {
    const agora = Date.now();
    let janela = this.janelas.get(key);
    if (!janela || janela.resetAt <= agora) {
      janela = { count: 0, resetAt: agora + windowMs };
      this.janelas.set(key, janela);
    }
    janela.count += 1;
    return { exceeded: janela.count > limit, retryAfter: Math.max(1, Math.ceil((janela.resetAt - agora) / 1000)) };
  }

  private isBlockedEmMemoria(key: string, limit: number): { blocked: boolean; retryAfter: number } {
    const janela = this.janelas.get(key);
    if (!janela || janela.resetAt <= Date.now()) return { blocked: false, retryAfter: 0 };
    return { blocked: janela.count >= limit, retryAfter: Math.ceil((janela.resetAt - Date.now()) / 1000) };
  }

  private varrer(): void {
    const agora = Date.now();
    for (const [chave, janela] of this.janelas) if (janela.resetAt <= agora) this.janelas.delete(chave);
  }
}

export function tooManyRequests(retryAfterSeconds: number) {
  return new HttpException(
    { message: 'Muitas tentativas. Aguarde um pouco e tente de novo.', code: ErrorCode.TOO_MANY_REQUESTS, retryAfter: retryAfterSeconds },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

export function clientIp(request: Request): string {
  return request.ip ?? request.socket.remoteAddress ?? 'desconhecido';
}

abstract class BaseRateLimitGuard implements CanActivate {
  constructor(
    protected readonly reflector: Reflector,
    protected readonly store: RateLimitStore,
    protected readonly config: ConfigService,
    protected readonly log: SecurityLogService,
  ) {}

  protected abstract applies(options: RateLimitOptions | undefined): boolean;

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.config.get<boolean>('rateLimit.disabled')) return true;
    const alvos = [context.getHandler(), context.getClass()];
    const options = this.reflector.getAllAndOverride<RateLimitOptions | undefined>(RATE_LIMIT_KEY, alvos);
    if (!this.applies(options)) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const rota = `${context.getClass().name}.${context.getHandler().name}`;
    const { limit, windowMs, key } = this.resolve(options, request, rota);
    const { exceeded, retryAfter } = await this.store.hit(key, limit, windowMs);
    if (!exceeded) return true;

    context.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(retryAfter));
    this.log.event('rate_limit', { route: rota, ip: clientIp(request) });
    throw tooManyRequests(retryAfter);
  }

  private resolve(options: RateLimitOptions | undefined, request: AuthenticatedRequest, rota: string) {
    if (!options) {
      const global = this.config.getOrThrow<number>('rateLimit.globalPerMinute');
      return { limit: global, windowMs: 60_000, key: `g:${clientIp(request)}` };
    }
    const por = options.by ?? 'ip';
    let quem = clientIp(request);
    if (por === 'user') quem = request.user?.id ?? quem;
    if (por === 'ip+email') {
      const email = String((request.body as { email?: unknown } | undefined)?.email ?? '').trim().toLowerCase();
      quem = `${quem}:${createHash('sha256').update(email).digest('hex').slice(0, 16)}`;
    }
    return { limit: options.limit, windowMs: options.windowMs, key: `r:${rota}:${quem}` };
  }
}

/** Antes da autenticação: limite global por IP e os limites por IP / IP+e-mail. */
@Injectable()
export class IpRateLimitGuard extends BaseRateLimitGuard {
  constructor(reflector: Reflector, store: RateLimitStore, config: ConfigService, log: SecurityLogService) {
    super(reflector, store, config, log);
  }
  protected applies(options: RateLimitOptions | undefined): boolean {
    return !options || options.by !== 'user';
  }
}

/** Depois do JwtAuthGuard: os limites por conta (`by: 'user'`). */
@Injectable()
export class UserRateLimitGuard extends BaseRateLimitGuard {
  constructor(reflector: Reflector, store: RateLimitStore, config: ConfigService, log: SecurityLogService) {
    super(reflector, store, config, log);
  }
  protected applies(options: RateLimitOptions | undefined): boolean {
    return options?.by === 'user';
  }
}
