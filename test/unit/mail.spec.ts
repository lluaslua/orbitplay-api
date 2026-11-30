import 'reflect-metadata';

const sendMail = jest.fn().mockResolvedValue({});
const close = jest.fn();
const createTransport = jest.fn(() => ({ sendMail, close }));
jest.mock('nodemailer', () => ({ createTransport: (...args: unknown[]) => (createTransport as jest.Mock)(...args) }));

import { MailService, opcoesDoSmtp } from '../../src/common/mail/mail.service';

describe('opcoesDoSmtp', () => {
  it('smtps:// fala TLS desde o começo na 465 e decodifica o usuário (@ como %40) e a senha', () => {
    const o = opcoesDoSmtp('smtps://ana%40gmail.com:senha%20de%20app@smtp.gmail.com:465');
    expect(o).toMatchObject({ host: 'smtp.gmail.com', port: 465, secure: true, requireTLS: false, pool: true });
    expect(o.auth).toEqual({ user: 'ana@gmail.com', pass: 'senha de app' });
  });

  it('smtp:// usa STARTTLS na 587 e recusa texto puro', () => {
    const o = opcoesDoSmtp('smtp://usuario:chave@smtp-relay.brevo.com');
    expect(o).toMatchObject({ host: 'smtp-relay.brevo.com', port: 587, secure: false, requireTLS: true });
  });

  it('sem usuário não manda autenticação', () => {
    expect(opcoesDoSmtp('smtp://localhost:2525').auth).toBeUndefined();
  });
});

describe('MailService', () => {
  const ambiente = { ...process.env };
  beforeEach(() => {
    sendMail.mockClear();
    close.mockClear();
    createTransport.mockClear();
    process.env.NODE_ENV = 'development';
    delete process.env.RESEND_API_KEY;
    process.env.MAIL_FROM = 'OrbitPlay <ana@gmail.com>';
    process.env.SMTP_URL = 'smtps://ana%40gmail.com:segredo@smtp.gmail.com:465';
  });
  afterAll(() => {
    process.env = ambiente;
  });

  it('com SMTP_URL envia pelo SMTP, com remetente, destinatário, assunto e texto', async () => {
    await new MailService().send('quem@exemplo.com', 'Confirme seu e-mail', 'Seu código é 123456');
    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith({ from: 'OrbitPlay <ana@gmail.com>', to: 'quem@exemplo.com', subject: 'Confirme seu e-mail', text: 'Seu código é 123456' });
  });

  it('reaproveita a conexão entre e-mails e recria quando a URL muda', async () => {
    const mail = new MailService();
    await mail.send('a@x.com', 's', 't');
    await mail.send('b@x.com', 's', 't');
    expect(createTransport).toHaveBeenCalledTimes(1);
    process.env.SMTP_URL = 'smtp://outro:chave@smtp-relay.brevo.com';
    await mail.send('c@x.com', 's', 't');
    expect(createTransport).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('falha do SMTP não derruba quem chamou', async () => {
    sendMail.mockRejectedValueOnce(new Error('535 credenciais recusadas'));
    await expect(new MailService().send('a@x.com', 's', 't')).resolves.toBeUndefined();
  });

  it('em teste nada é enviado, mesmo com SMTP_URL no ambiente', async () => {
    process.env.NODE_ENV = 'test';
    await new MailService().send('a@x.com', 's', 't');
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('o SMTP tem prioridade sobre o Resend', async () => {
    process.env.RESEND_API_KEY = 're_chave';
    const fetchEspiao = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}'));
    await new MailService().send('a@x.com', 's', 't');
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(fetchEspiao).not.toHaveBeenCalled();
    fetchEspiao.mockRestore();
  });

  it('sem SMTP, usa o Resend quando há chave', async () => {
    delete process.env.SMTP_URL;
    process.env.RESEND_API_KEY = 're_chave';
    const fetchEspiao = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    await new MailService().send('a@x.com', 's', 't');
    expect(sendMail).not.toHaveBeenCalled();
    expect(fetchEspiao).toHaveBeenCalledWith('https://api.resend.com/emails', expect.objectContaining({ method: 'POST' }));
    fetchEspiao.mockRestore();
  });
});
