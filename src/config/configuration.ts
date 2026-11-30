/**
 * Lê o .env uma vez; o resto da API pede os valores pelo ConfigService
 * (`app.port`, `jwt.secret`...). O `DATABASE_URL` é lido direto pelo Prisma.
 *
 * Em produção (`NODE_ENV=production`) a API se recusa a subir com configuração
 * insegura: segredo fraco, CORS aberto, gateway de pagamento de teste.
 */
const SEGREDOS_FRACOS = ['troque-este-segredo', 'troque-por-um-segredo', 'segredo', 'changeme', 'secret', 'jwt_secret', 'sandbox'];

/** Frase em texto corrido (só letras e hífen) ou com poucos caracteres distintos não é segredo aleatório. */
function entropiaBaixa(segredo: string): boolean {
  return new Set(segredo).size < 16 || /^[a-z-]+$/i.test(segredo);
}

function inteiro(nome: string, padrao: number): number {
  const valor = process.env[nome];
  if (valor === undefined || valor === '') return padrao;
  const numero = Number(valor);
  if (!Number.isFinite(numero) || numero < 0) throw new Error(`${nome} precisa ser um número válido.`);
  return numero;
}

export default () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET não definido — copie .env.example para .env.');
  }

  const production = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT ?? 3333);
  const prefix = process.env.API_PREFIX ?? 'api';
  const corsOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((origem) => origem.trim())
    .filter(Boolean);
  const provider = process.env.PAYMENT_PROVIDER ?? 'sandbox';
  const driver = process.env.STORAGE_DRIVER === 's3' ? 's3' : 'local';
  if (process.env.STORAGE_DRIVER && !['local', 's3'].includes(process.env.STORAGE_DRIVER)) {
    throw new Error('STORAGE_DRIVER precisa ser "local" ou "s3".');
  }
  if (driver === 's3') {
    const faltando = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_PUBLIC_URL'].filter((nome) => !process.env[nome]);
    if (faltando.length) throw new Error(`STORAGE_DRIVER=s3 exige: ${faltando.join(', ')}.`);
  }

  if (production) {
    const problemas: string[] = [];
    if (secret.length < 32 || entropiaBaixa(secret) || SEGREDOS_FRACOS.some((fraco) => secret.toLowerCase().includes(fraco))) {
      problemas.push('JWT_SECRET precisa ter 32+ caracteres aleatórios (ex.: `openssl rand -base64 48`).');
    }
    if (corsOrigins.includes('*')) problemas.push('CORS_ORIGINS não pode ser "*".');
    if (corsOrigins.includes('null') && process.env.ALLOW_NULL_ORIGIN !== 'true') {
      problemas.push('CORS_ORIGINS não deve conter "null" em produção (qualquer página sandbox se apresenta assim). ALLOW_NULL_ORIGIN=true libera só se o app Electron ainda precisar.');
    }
    if (provider === 'sandbox' && process.env.ALLOW_SANDBOX_PAYMENTS !== 'true') {
      problemas.push('PAYMENT_PROVIDER=sandbox aprova pagamentos sem cobrar: use um gateway real.');
    }
    if (!process.env.PUBLIC_API_URL?.startsWith('https://')) problemas.push('PUBLIC_API_URL precisa ser https:// em produção.');
    if (!process.env.APP_URL?.startsWith('https://') && process.env.ALLOW_INSECURE_APP_URL !== 'true') {
      problemas.push('APP_URL precisa ser https:// em produção (o link de redefinição de senha usa).');
    }
    // Válvulas de escape (I-04): ligadas em produção real publicam teste sem cobrança ou link de senha por HTTP.
    // As duas que enfraquecem cobrança e link só valem com `DEPLOY_ENV=staging`; a da origem "null" (app Electron) só avisa.
    const staging = process.env.DEPLOY_ENV === 'staging';
    for (const flag of ['ALLOW_SANDBOX_PAYMENTS', 'ALLOW_INSECURE_APP_URL']) {
      if (process.env[flag] === 'true' && !staging) problemas.push(`${flag}=true só é aceito com DEPLOY_ENV=staging.`);
    }
    const ligadas = ['ALLOW_NULL_ORIGIN', 'ALLOW_SANDBOX_PAYMENTS', 'ALLOW_INSECURE_APP_URL', 'ALLOW_SEED_IN_PRODUCTION'].filter(
      (flag) => process.env[flag] === 'true',
    );
    if (ligadas.length && !problemas.length) {
      console.warn(`[segurança] Válvula(s) de escape ligada(s) em produção: ${ligadas.join(', ')}. Desligue se não forem mesmo necessárias.`);
    }
    if (!process.env.SMTP_URL && !process.env.SMTP_HOST && !process.env.RESEND_API_KEY) {
      problemas.push('Configure o e-mail (SMTP_URL, SMTP_HOST ou RESEND_API_KEY): sem ele ninguém confirma o cadastro nem recupera a senha.');
    }
    if (problemas.length) throw new Error(`Configuração insegura para produção:\n - ${problemas.join('\n - ')}`);
  } else if (secret.length < 32) {
    console.warn('[segurança] JWT_SECRET com menos de 32 caracteres: aceitável só em desenvolvimento.');
  }

  return {
    app: {
      port,
      prefix,
      production,
      corsOrigins,
      /** Quantos proxies confiáveis estão na frente da API (para o IP real no rate limit). 0 = nenhum. */
      trustProxy: inteiro('TRUST_PROXY_HOPS', 0),
      /** Onde o app roda — base do link de redefinição de senha. */
      url: process.env.APP_URL ?? 'http://localhost:5173',
      /** Endereço público da API — base das URLs de imagens enviadas. */
      publicApiUrl: process.env.PUBLIC_API_URL ?? `http://localhost:${port}/${prefix}`,
    },
    jwt: {
      secret,
      expiresInSeconds: inteiro('JWT_EXPIRES_IN_SECONDS', 43_200),
      rememberExpiresInSeconds: inteiro('JWT_REMEMBER_EXPIRES_IN_SECONDS', 2_592_000),
    },
    security: {
      bcryptCost: Math.min(15, Math.max(10, inteiro('BCRYPT_COST', 12))),
      loginMaxFailures: inteiro('LOGIN_MAX_FAILURES', 5),
      loginLockMinutes: inteiro('LOGIN_LOCK_MINUTES', 15),
    },
    rateLimit: {
      disabled: process.env.RATE_LIMIT_DISABLED === 'true',
      globalPerMinute: inteiro('RATE_LIMIT_GLOBAL_PER_MINUTE', 600),
    },
    storage: {
      dir: process.env.STORAGE_DIR ?? 'storage',
      buildMaxSizeMb: inteiro('BUILD_MAX_SIZE_MB', 4096),
      /** `local` (disco) ou `s3` (Supabase Storage, R2, Backblaze, MinIO...): em hospedagem com disco efêmero, use `s3`. */
      driver: driver,
      s3: {
        endpoint: process.env.S3_ENDPOINT ?? '',
        region: process.env.S3_REGION ?? 'us-east-1',
        bucket: process.env.S3_BUCKET ?? '',
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
        /** Endereço público do bucket: é a base das URLs de capas e avatares. */
        publicUrl: (process.env.S3_PUBLIC_URL ?? '').replace(/\/+$/, ''),
      },
    },
    wallet: {
      /** Segundos até o Pix simulado "pagar" um saque. 0 desliga: o saque fica em análise até a Central processar. */
      simulatedPayoutSeconds: inteiro('SIMULATED_PAYOUT_SECONDS', 15),
    },
    payments: {
      provider,
      /** Segredo HMAC do webhook do provedor (obrigatório para o webhook ser aceito). */
      webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET ?? '',
      webhookToleranceSeconds: inteiro('PAYMENT_WEBHOOK_TOLERANCE_SECONDS', 300),
    },
  };
};
