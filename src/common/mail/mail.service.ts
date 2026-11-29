import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import type SMTPPool from 'nodemailer/lib/smtp-pool';
import { isProduction, isTest, mailFrom, resendApiKey, smtpUrl } from '../../config/env';

/**
 * Envio de e-mail. O transporte vem do ambiente, nesta ordem:
 *
 *  1. `SMTP_URL` — qualquer servidor SMTP, inclusive os grátis: Gmail (senha de app, 500 por dia),
 *     Brevo (300 por dia) ou o SMTP do seu domínio. Entrega a qualquer destinatário, sem domínio próprio.
 *  2. `RESEND_API_KEY` — a API do Resend (sem domínio verificado só entrega ao dono da conta).
 *  3. Nenhum: em desenvolvimento o e-mail — inclusive o link de redefinição — sai no log para teste;
 *     em produção nada é enviado e o erro fica registrado.
 *
 * Em teste nunca se envia nem se loga o corpo. Em produção o corpo NUNCA é logado (o link de redefinição é
 * uma credencial) e o destinatário sai mascarado.
 */
@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly logger = new Logger(MailService.name);
  private smtp?: { url: string; transporte: Transporter };

  async send(to: string, subject: string, body: string): Promise<void> {
    if (!isTest()) {
      const url = smtpUrl();
      if (url) return this.enviarPorSmtp(url, to, subject, body);
      const chave = resendApiKey();
      if (chave) return this.enviarPeloResend(chave, to, subject, body);
    }
    if (isProduction()) {
      this.logger.error(`Transporte de e-mail não configurado: "${subject}" não foi enviado.`);
      return;
    }
    // O e-mail é dado pessoal: sai mascarado. O corpo (link de redefinição) só aparece fora de teste e de produção.
    const comCorpo = !isTest();
    this.logger.log(`E-mail para ${mascarar(to)} — ${subject}${comCorpo ? `\n${body}` : ''}`);
  }

  onModuleDestroy(): void {
    this.smtp?.transporte.close();
  }

  /** Falha do provedor não derruba a rota (a recuperação de senha responde igual para qualquer e-mail). */
  private async enviarPorSmtp(url: string, to: string, subject: string, body: string): Promise<void> {
    try {
      // Uma conexão reaproveitada (pool) em vez de abrir TLS a cada e-mail; recria se a URL mudar.
      if (this.smtp?.url !== url) {
        this.smtp?.transporte.close();
        this.smtp = { url, transporte: createTransport(opcoesDoSmtp(url)) };
      }
      await this.smtp.transporte.sendMail({ from: mailFrom(), to, subject, text: body });
    } catch (erro) {
      this.logger.error(`Falha ao enviar e-mail por SMTP para ${mascarar(to)}: ${(erro as Error).message}`);
    }
  }

  private async enviarPeloResend(chave: string, to: string, subject: string, body: string): Promise<void> {
    try {
      const resposta = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: mailFrom(), to: [to], subject, text: body }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!resposta.ok) this.logger.error(`Resend recusou o e-mail para ${mascarar(to)}: HTTP ${resposta.status}.`);
    } catch (erro) {
      this.logger.error(`Falha ao enviar e-mail para ${mascarar(to)}: ${(erro as Error).message}`);
    }
  }
}

/** `smtps://` fala TLS desde o começo (porta 465); `smtp://` sobe para TLS com STARTTLS (587) e recusa texto puro. */
export function opcoesDoSmtp(url: string): SMTPPool.Options {
  const u = new URL(url);
  const seguro = u.protocol === 'smtps:';
  return {
    host: u.hostname,
    port: Number(u.port) || (seguro ? 465 : 587),
    secure: seguro,
    requireTLS: !seguro,
    auth: u.username ? { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) } : undefined,
    pool: true,
    connectionTimeout: 10_000,
    socketTimeout: 15_000,
  };
}

function mascarar(email: string): string {
  const [usuario, dominio] = email.split('@');
  return dominio ? `${usuario.slice(0, 1)}***@${dominio}` : '***';
}
