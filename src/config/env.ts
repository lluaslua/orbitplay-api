/**
 * Único lugar fora de `configuration.ts` que lê `process.env`.
 *
 * Código que roda fora da injeção de dependência (funções puras como o hash de
 * senha e a cifra da chave Pix, e o seed) importa daqui em vez de ler a variável
 * de ambiente por conta própria. Variável nova entra no `.env.example`.
 */

export const isProduction = (): boolean => process.env.NODE_ENV === 'production';
export const isTest = (): boolean => process.env.NODE_ENV === 'test';

/** Custo do bcrypt: 12 por padrão (`BCRYPT_COST`, de 10 a 15). */
export function bcryptCost(): number {
  const valor = Number(process.env.BCRYPT_COST ?? 12);
  return Number.isFinite(valor) ? Math.min(15, Math.max(10, Math.trunc(valor))) : 12;
}

/**
 * Servidor SMTP para os e-mails (`SMTP_URL`, ex.: `smtps://usuario%40gmail.com:SENHA_DE_APP@smtp.gmail.com:465`, ou `SMTP_HOST`/`SMTP_PORT`/`SMTP_SECURE`/`SMTP_USER`/`SMTP_PASS`).
 * Tem prioridade sobre o Resend. O `@` do usuário vira `%40` dentro da URL.
 */
export function smtpUrl(): string {
  if (process.env.SMTP_URL) return process.env.SMTP_URL;
  // Forma em pedaços (SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS): vira a mesma URL.
  const host = process.env.SMTP_HOST;
  if (!host) return '';
  const seguro = process.env.SMTP_SECURE === 'true';
  const credenciais = process.env.SMTP_USER
    ? `${encodeURIComponent(process.env.SMTP_USER)}:${encodeURIComponent(process.env.SMTP_PASS ?? '')}@`
    : '';
  return `${seguro ? 'smtps' : 'smtp'}://${credenciais}${host}${process.env.SMTP_PORT ? `:${process.env.SMTP_PORT}` : ''}`;
}

/** Chave da API do Resend. Sem ela nenhum e-mail sai (em desenvolvimento ele aparece no log). */
export const resendApiKey = (): string => process.env.RESEND_API_KEY ?? '';

/** Remetente dos e-mails. No Gmail tem de ser o próprio endereço; no Resend sem domínio verificado, só `onboarding@resend.dev`. */
export const mailFrom = (): string => process.env.MAIL_FROM || 'OrbitPlay <onboarding@resend.dev>';

/** Segredo da cifra da chave Pix: `PIX_ENCRYPTION_KEY` e, sem ela, o `JWT_SECRET`. */
export function pixEncryptionSecret(): string {
  return process.env.PIX_ENCRYPTION_KEY || process.env.JWT_SECRET || '';
}
