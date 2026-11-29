import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { UserRole } from '@prisma/client';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { RateLimitStore, tooManyRequests } from '../../common/security/rate-limit.guard';
import { SecurityLogService } from '../../common/security/security-log.service';
import { TokenService } from '../../common/security/token.service';
import { RESET_TOKEN_TTL_MINUTES } from '../../common/constants/domain.constants';
import { ErrorCode } from '../../common/constants/error-codes';
import type { JwtPayload, RequestUser } from '../../common/interfaces/jwt-payload.interface';
import { MailService } from '../../common/mail/mail.service';
import type { AuthSession, AuthUser, RegisterPending } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import { hashPassword, needsRehash, UNUSABLE_PASSWORD_HASH, verifyPassword } from '../users/password';
import { normalizeEmail, UsersService } from '../users/users.service';
import type { LoginDto } from './dto/login.dto';
import type { RecoverPasswordDto } from './dto/recover-password.dto';
import type { RegisterDto } from './dto/register.dto';
import type { ResendCodeDto } from './dto/resend-code.dto';
import type { ResetPasswordDto } from './dto/reset-password.dto';
import type { VerifyEmailDto } from './dto/verify-email.dto';

/**
 * A conta só trava quando as falhas, somadas de todas as origens, passam disso vezes o limite por origem:
 * ataque distribuído é barrado, mas um único IP não consegue trancar a conta de outra pessoa.
 */
const FATOR_BLOQUEIO_DA_CONTA = 4;

/** Código de verificação do cadastro: validade, palpites por código e e-mails por hora, tudo por CONTA (auditoria M-02). */
const CODIGO_VALE_MIN = 10;
const CODIGO_MAX_TENTATIVAS = 5;
const CODIGO_MAX_EMAILS_POR_HORA = 5;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly tokens: TokenService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly limits: RateLimitStore,
    private readonly log: SecurityLogService,
  ) {}

  /**
   * A mensagem de credencial inválida é a mesma para e-mail e senha (Tela 01,
   * RN-02). A aba escolhida não dá papel a ninguém: a sessão sai com o papel
   * da conta, e estúdio/jogador na aba errada é recusado (RN-03).
   */
  async login({ email, password, role, remember }: LoginDto, ip = 'desconhecido'): Promise<AuthSession> {
    const maxFalhas = this.config.getOrThrow<number>('security.loginMaxFailures');
    const bloqueioMin = this.config.getOrThrow<number>('security.loginLockMinutes');
    const emailRef = SecurityLogService.emailRef(email);
    // O contador em memória vale também para e-mail inexistente: bloqueada ou não, a resposta é a mesma.
    // Ele é por e-mail E origem: quem erra a senha de outra pessoa trava a si mesmo, não a vítima.
    const chave = `login:${emailRef}:${ip}`;
    const user = await this.users.findByEmail(email);

    const travado = await this.limits.isBlocked(chave, maxFalhas);
    if ((user?.lockedUntil && user.lockedUntil > new Date()) || travado.blocked) {
      this.log.event('login_blocked', { email: emailRef, ip });
      throw tooManyRequests(travado.retryAfter || bloqueioMin * 60);
    }

    const senhaConfere = await verifyPassword(password, user?.passwordHash);
    if (!user || !senhaConfere) {
      await this.limits.hit(chave, maxFalhas, bloqueioMin * 60_000);
      if (user) await this.registerFailure(user.id, maxFalhas * FATOR_BLOQUEIO_DA_CONTA, bloqueioMin);
      this.log.event('login_failed', { email: emailRef, ip });
      throw new UnauthorizedException({
        message: 'E-mail ou senha inválidos.',
        code: ErrorCode.INVALID_CREDENTIALS,
      });
    }

    if (user.status === 'INACTIVE') {
      throw new ForbiddenException({ message: 'Esta conta está desativada.', code: ErrorCode.ACCOUNT_INACTIVE });
    }
    if (user.status === 'PENDING') {
      throw new ForbiddenException({
        message: 'Defina sua senha pelo link do convite antes de entrar.',
        code: ErrorCode.ACCOUNT_PENDING,
      });
    }

    const administra = user.role === 'OWNER' || user.role === 'ADMIN';
    if (!administra && user.role !== role) {
      throw new ForbiddenException({
        message: `Esta conta é do tipo ${user.role === 'STUDIO' ? 'Estúdio' : 'Jogador'}. Troque a aba de login.`,
        code: ErrorCode.ROLE_MISMATCH,
      });
    }

    await this.limits.clear(chave);
    // "Último acesso" da tabela de Gerenciamento de acessos; acerto zera as falhas e, se o hash é antigo, refaz.
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        lastLoginAt: new Date(),
        failedLoginCount: 0,
        lockedUntil: null,
        ...(needsRehash(user.passwordHash) ? { passwordHash: await hashPassword(password) } : {}),
      },
    });
    return this.issueSession(user.id, user.role, remember ?? false);
  }

  private async registerFailure(userId: string, maxFalhas: number, bloqueioMin: number): Promise<void> {
    // Incremento atômico: tentativas em paralelo não perdem contagem (ler, somar e gravar deixava passar).
    const { failedLoginCount } = await this.prisma.user.update({
      where: { id: userId },
      data: { failedLoginCount: { increment: 1 } },
      select: { failedLoginCount: true },
    });
    if (failedLoginCount >= maxFalhas) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { failedLoginCount: 0, lockedUntil: new Date(Date.now() + bloqueioMin * 60_000) },
      });
    }
  }

  /** Encerra o token apresentado. Sem token (ou inválido) não há o que revogar — e não é erro. */
  async logout(bearer: string | undefined): Promise<void> {
    const [tipo, token] = bearer?.split(' ') ?? [];
    if (tipo?.toLowerCase() !== 'bearer' || !token) return;
    try {
      const { jti, exp } = await this.tokens.verify<JwtPayload>('access', token);
      if (!jti || !exp) return;
      await this.prisma.revokedToken.upsert({
        where: { jti },
        create: { jti, expiresAt: new Date(exp * 1000) },
        update: {},
      });
    } catch {
      // token vencido ou inválido: nada a revogar.
    }
  }

  async me(user: RequestUser): Promise<AuthUser> {
    const conta = await this.users.toAuthUser(user.id);
    if (!conta) throw new NotFoundException({ message: 'Usuário não encontrado.' });
    return conta;
  }

  /** "Criar nova conta": estúdio nasce com a organização e permissão de gestão (Tela 01, RN-05). */
  async register(dto: RegisterDto): Promise<AuthSession | RegisterPending> {
    const email = normalizeEmail(dto.email);
    const verificar = this.config.get<boolean>('security.emailVerification') === true;
    if (await this.prisma.user.findUnique({ where: { email }, select: { id: true } })) {
      if (verificar) {
        // Resposta idêntica à de um cadastro novo (M-03): quem já tem conta recebe um aviso por e-mail, e quem pergunta não descobre nada.
        await hashPassword(dto.password); // mesmo custo de tempo de um cadastro novo
        void this.mail
          .send(email, 'Tentativa de cadastro', 'Alguém tentou criar uma conta com o seu e-mail. Se foi você, use "Esqueci a senha" na tela de entrada.')
          .catch(() => undefined);
        return { email, verificationRequired: true };
      }
      throw new ConflictException({
        message: 'Já existe uma conta com este e-mail.',
        code: ErrorCode.EMAIL_TAKEN,
        fields: { email: 'Já existe uma conta com este e-mail.' },
      });
    }

    const passwordHash = await hashPassword(dto.password);
    const user = await this.prisma.$transaction(async (tx) => {
      if (dto.role === 'STUDIO') {
        const studio = await tx.studio.create({
          data: { name: dto.organization!.trim(), cnpj: dto.cnpj, website: dto.website },
        });
        return tx.user.create({
          data: {
            name: dto.name.trim(),
            email,
            passwordHash,
            role: 'STUDIO',
            status: verificar ? 'PENDING' : undefined,
            studioId: studio.id,
            studioPermission: 'MANAGE',
            lastLoginAt: new Date(),
          },
        });
      }

      return tx.user.create({
        data: {
          name: dto.name.trim(),
          email,
          passwordHash,
          role: 'PLAYER',
          status: verificar ? 'PENDING' : undefined,
          lastLoginAt: new Date(),
          player: {
            create: {
              birthDate: dto.birthDate ? new Date(dto.birthDate) : undefined,
              location: dto.location,
              playerType: dto.playerType === 'ALL' ? undefined : dto.playerType,
              archetype: dto.archetype === 'ALL' ? undefined : dto.archetype,
            },
          },
        },
      });
    });

    if (verificar) {
      await this.issueEmailCode(user.id, email).catch(() => this.log.event('verification_mail_failed', { userId: user.id }));
      return { email, verificationRequired: true };
    }
    return this.issueSession(user.id, user.role, false);
  }

  /** Confirma o e-mail do cadastro: a conta PENDING vira ACTIVE e já sai logada. */
  async verifyEmail({ email, code }: VerifyEmailDto): Promise<AuthSession> {
    const invalido = new BadRequestException({ message: 'Código inválido ou expirado.', code: ErrorCode.INVALID_CODE });
    const user = await this.users.findByEmail(email);
    if (!user || user.status !== 'PENDING') throw invalido;
    // Gasta a tentativa ANTES de comparar e de forma atômica: rajadas paralelas não passam do teto.
    const { count } = await this.prisma.emailVerification.updateMany({
      where: { userId: user.id, expiresAt: { gt: new Date() }, attempts: { lt: CODIGO_MAX_TENTATIVAS } },
      data: { attempts: { increment: 1 } },
    });
    if (count === 0) throw invalido;
    const registro = await this.prisma.emailVerification.findUnique({ where: { userId: user.id } });
    const esperado = Buffer.from(registro?.codeHash ?? '', 'hex');
    const recebido = Buffer.from(hashToken(code), 'hex');
    if (!registro || esperado.length !== recebido.length || !timingSafeEqual(esperado, recebido)) {
      this.log.event('email_code_failed', { userId: user.id });
      throw invalido;
    }
    await this.prisma.$transaction([
      this.prisma.emailVerification.delete({ where: { userId: user.id } }),
      this.prisma.user.update({ where: { id: user.id }, data: { status: 'ACTIVE', lastLoginAt: new Date() } }),
    ]);
    return this.issueSession(user.id, user.role, false);
  }

  /** Reenvio do código. A resposta é a mesma para qualquer e-mail; o teto de e-mails por hora vale por conta. */
  async resendCode({ email }: ResendCodeDto): Promise<{ message: string }> {
    const user = await this.users.findByEmail(email);
    // Convite da Central também é PENDING, mas a senha dele é inutilizável: só reenvia a quem se cadastrou.
    // (O código vencido é apagado pela limpeza horária, então não dá para exigir que o registro exista.)
    if (user?.status === 'PENDING' && user.passwordHash !== UNUSABLE_PASSWORD_HASH) {
      await this.issueEmailCode(user.id, user.email).catch(() => undefined);
    }
    return { message: `Se existir um cadastro aguardando confirmação para ${email}, enviaremos um novo código.` };
  }

  /** Gera o código, guarda só o hash e manda por e-mail. Reemitir herda as tentativas já gastas na janela de 1 h. */
  private async issueEmailCode(userId: string, email: string): Promise<void> {
    const atual = await this.prisma.emailVerification.findUnique({ where: { userId } });
    const janelaNova = !atual || Date.now() - atual.windowStart.getTime() > 3_600_000;
    if (!janelaNova && atual.issuedCount >= CODIGO_MAX_EMAILS_POR_HORA) throw tooManyRequests(3600);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const dados = {
      codeHash: hashToken(code),
      expiresAt: new Date(Date.now() + CODIGO_VALE_MIN * 60_000),
      attempts: janelaNova ? 0 : atual.attempts,
      issuedCount: janelaNova ? 1 : atual.issuedCount + 1,
      windowStart: janelaNova ? new Date() : atual.windowStart,
    };
    await this.prisma.emailVerification.upsert({ where: { userId }, create: { userId, ...dados }, update: dados });
    await this.mail.send(email, 'Confirme seu e-mail', `Seu código de verificação é ${code}. Ele vale ${CODIGO_VALE_MIN} minutos.`);
  }

  /**
   * Primeiro passo da recuperação. A resposta é a mesma com ou sem conta, para
   * não revelar quais e-mails existem.
   */
  async recover({ email }: RecoverPasswordDto): Promise<{ message: string }> {
    const user = await this.users.findByEmail(email);
    if (user && user.status !== 'INACTIVE') {
      // Em segundo plano: a resposta leva o mesmo tempo com ou sem conta.
      void this.sendPasswordLink(user.id, user.email, 'Redefinição de senha').catch(() =>
        this.log.event('recover_mail_failed', { email: SecurityLogService.emailRef(email) }),
      );
    }

    return {
      message: `Se existir uma conta para ${email}, enviaremos as instruções de recuperação.`,
    };
  }

  /** Também serve para o convite da Central de usuários: a conta PENDING vira ACTIVE. */
  async resetPassword({ token, password }: ResetPasswordDto): Promise<{ message: string }> {
    const registro = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: { select: { status: true } } },
    });
    if (!registro || registro.usedAt || registro.expiresAt < new Date() || registro.user.status === 'INACTIVE') {
      throw new BadRequestException({
        message: 'Este link de redefinição é inválido ou já expirou. Peça um novo.',
        code: ErrorCode.INVALID_RESET_TOKEN,
      });
    }

    const agora = new Date();
    const passwordHash = await hashPassword(password);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: registro.userId },
        // Tokens emitidos antes da troca deixam de valer.
        data: { passwordHash, status: 'ACTIVE', sessionsValidAfter: agora, failedLoginCount: 0, lockedUntil: null },
      }),
      this.prisma.passwordResetToken.updateMany({
        where: { userId: registro.userId, usedAt: null },
        data: { usedAt: agora },
      }),
    ]);

    this.log.event('password_reset', { userId: registro.userId });
    return { message: 'Senha redefinida. Entre com a nova senha.' };
  }

  /** Gera o link de uso único e manda por e-mail. Usado também pelo convite da Central. */
  async sendPasswordLink(userId: string, email: string, assunto: string): Promise<void> {
    const token = randomBytes(32).toString('base64url');
    // Um link só vale por vez: o pedido novo cancela os anteriores ainda abertos.
    await this.prisma.$transaction([
      this.prisma.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } }),
      this.prisma.passwordResetToken.create({
        data: {
          userId,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MINUTES * 60_000),
        },
      }),
    ]);

    // O app usa HashRouter, então a rota vai depois do `#`.
    const link = `${this.config.getOrThrow<string>('app.url')}/#/reset-password?token=${token}`;
    await this.mail.send(email, assunto, `Use este link em até ${RESET_TOKEN_TTL_MINUTES} minutos:\n${link}`);
  }

  /** Sessão nova para quem já está logado — depois de trocar a senha, por exemplo. */
  sessionFor(userId: string, role: UserRole): Promise<AuthSession> {
    return this.issueSession(userId, role, false);
  }

  /** "Lembrar login" estende a sessão; sem ele, ela dura um expediente (Tela 01, RN-04). */
  private async issueSession(userId: string, role: UserRole, remember: boolean): Promise<AuthSession> {
    const segundos = this.config.getOrThrow<number>(
      remember ? 'jwt.rememberExpiresInSeconds' : 'jwt.expiresInSeconds',
    );
    const payload: JwtPayload = { sub: userId, role };
    const [token, user] = await Promise.all([
      this.tokens.sign('access', { ...payload }, segundos),
      this.users.toAuthUser(userId),
    ]);
    if (!user) throw new NotFoundException({ message: 'Usuário não encontrado.' });

    return { token, user, expiresAt: new Date(Date.now() + segundos * 1000).toISOString() };
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
