import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TokenService } from '../security/token.service';
import { StorageService } from './storage.service';

const PREFIXO = 'arquivo:';
const FINALIDADE = 'answer-file';
const TTL_SEGUNDOS = 900;

/** A resposta de "Envio de arquivo" guardada como referência privada (`arquivo:<chave>`), nunca como URL pública. */
export function isAnswerFile(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.startsWith(PREFIXO);
}

/**
 * Arquivos enviados como resposta ficam em `storage/private`. O estúdio os vê
 * por um link que vale 15 minutos e só abre aquele arquivo daquela sessão.
 */
@Injectable()
export class AnswerFilesService {
  private readonly publicApiUrl: string;

  constructor(
    private readonly tokens: TokenService,
    private readonly storage: StorageService,
    config: ConfigService,
  ) {
    this.publicApiUrl = config.getOrThrow<string>('app.publicApiUrl');
  }

  reference(key: string): string {
    return `${PREFIXO}${key}`;
  }

  /** Troca a referência pelo link temporário; qualquer outro valor passa como veio. */
  async resolve(sessionId: string, valor: unknown): Promise<unknown> {
    if (!isAnswerFile(valor)) return valor;
    const token = await this.tokens.sign('video', { sub: sessionId, purpose: FINALIDADE, key: valor.slice(PREFIXO.length) }, TTL_SEGUNDOS);
    return `${this.publicApiUrl}/sessions/${sessionId}/answer-file?token=${token}`;
  }

  async resolveAll(sessionId: string, respostas: Record<string, unknown>): Promise<Record<string, unknown>> {
    const entradas = await Promise.all(Object.entries(respostas).map(async ([id, valor]) => [id, await this.resolve(sessionId, valor)] as const));
    return Object.fromEntries(entradas);
  }

  /** Caminho do arquivo, conferindo que o link é desta sessão e para este fim. */
  async pathOf(sessionId: string, token: string | undefined): Promise<string> {
    try {
      const { sub, purpose, key } = await this.tokens.verify<{ sub: string; purpose: string; key: string }>('video', token ?? '');
      if (purpose !== FINALIDADE || sub !== sessionId || typeof key !== 'string') throw new Error('finalidade');
      return await this.storage.localPath(key);
    } catch {
      throw new UnauthorizedException({ message: 'Link do arquivo inválido ou expirado.' });
    }
  }
}
