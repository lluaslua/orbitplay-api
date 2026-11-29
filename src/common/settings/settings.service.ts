import { Global, Injectable, Module } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

type Cliente = PrismaService | Prisma.TransactionClient;

/**
 * Leitura da tabela `Setting` com valor padrão: chave ausente ou de tipo
 * diferente do padrão cai no padrão, e a API continua funcionando.
 */
@Injectable()
export class SettingsService {
  /** Valores mudam por decisão de produto, não por requisição: 30 s de cache poupam uma consulta por chamada. */
  private static readonly TTL_MS = 30_000;
  private readonly cache = new Map<string, { value: unknown; expiresAt: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async get<T>(key: string, fallback: T, client?: Cliente): Promise<T> {
    // Dentro de transação lê direto do banco: a leitura precisa ser coerente com ela.
    let bruto: unknown;
    const emCache = client ? undefined : this.cache.get(key);
    if (emCache && emCache.expiresAt > Date.now()) {
      bruto = emCache.value;
    } else {
      const setting = await (client ?? this.prisma).setting.findUnique({ where: { key } });
      bruto = setting?.value as unknown;
      if (!client) this.cache.set(key, { value: bruto, expiresAt: Date.now() + SettingsService.TTL_MS });
    }
    const valor = bruto;
    if (valor === null || valor === undefined) return fallback;
    if (Array.isArray(fallback) !== Array.isArray(valor) || typeof valor !== typeof fallback) return fallback;
    return valor as T;
  }
}

@Global()
@Module({
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
