/**
 * Seed de desenvolvimento.
 *
 * As contas de demonstração do app e o conteúdo das fixtures (prisma/seed-data/*.json), convertidos para o
 * modelo real. Os números agregados — dashboards, relatórios — não vêm daqui: a API calcula a partir
 * destes dados.
 *
 * Este arquivo só carrega as fixtures, limpa o banco na ordem das dependências e chama as seções
 * (`seed-data/secoes-principais.ts` e `secoes-finais.ts`). Apaga tudo antes de inserir: só para banco
 * local. Senha de todas as contas: 123456.
 */
import { PrismaClient } from '@prisma/client';
import { hash } from 'bcryptjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FxCommunity, FxGame, FxPlayers, FxReports, FxSession, FxTest } from './seed-data/definicoes';
import { semearBase } from './seed-data/secoes/base';
import { semearCatalogo } from './seed-data/secoes/catalogo';
import { semearConquistas } from './seed-data/secoes/conquistas';
import { semearHorizon } from './seed-data/secoes/horizon';
import { semearJogos } from './seed-data/secoes/jogos';
import { semearSessoes } from './seed-data/secoes/sessoes';
import { semearTestes } from './seed-data/secoes/testes';
import type { Dados } from './seed-data/contexto';
import { ajustarCarteiras, semearComunidade, semearEquipe, semearNotificacoes, semearPlugin } from './seed-data/secoes-finais';

// O seed apaga o banco e cria contas com senha conhecida (123456) e um código de plug-in público
// (`opk_demo_...`): em produção isso é uma porta aberta, então ele se recusa a rodar.
if (process.env.NODE_ENV === 'production' && process.env.ALLOW_SEED_IN_PRODUCTION !== 'true') {
  throw new Error('O seed apaga o banco e cria contas de demonstração: não roda com NODE_ENV=production.');
}

const prisma = new PrismaClient();

function load<T>(arquivo: string): T {
  return JSON.parse(readFileSync(join(__dirname, 'seed-data', arquivo), 'utf8')) as T;
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('O seed apaga o banco — não rode em produção.');

  const games = load<FxGame[]>('games.json');
  const tests = load<FxTest[]>('tests.json');
  const sessions = load<FxSession[]>('sessions.json');
  const players = load<FxPlayers>('players.json');
  const reports = load<FxReports>('reports.json');
  const community = load<FxCommunity>('community.json');
  const senha = await hash('123456', 10);

  // Limpa na ordem das dependências.
  await prisma.$transaction([
    prisma.notification.deleteMany(),
    prisma.retestInvite.deleteMany(),
    prisma.gameAccess.deleteMany(),
    prisma.studioGroupMember.deleteMany(),
    prisma.studioGroup.deleteMany(),
    prisma.pluginKey.deleteMany(),
    prisma.gamePluginConfig.deleteMany(),
    prisma.idempotencyRecord.deleteMany(),
    prisma.rateLimitWindow.deleteMany(),
    prisma.auditLog.deleteMany(),
    prisma.messageReaction.deleteMany(),
    prisma.chatMessage.deleteMany(),
    prisma.communityChannel.deleteMany(),
    prisma.ledgerEntry.deleteMany(),
    prisma.withdrawal.deleteMany(),
    prisma.playerGameAchievement.deleteMany(),
    prisma.gameAchievement.deleteMany(),
    prisma.playerAchievement.deleteMany(),
    prisma.achievement.deleteMany(),
    prisma.insight.deleteMany(),
    prisma.sessionEvent.deleteMany(),
    prisma.session.deleteMany(),
    prisma.participation.deleteMany(),
    prisma.order.deleteMany(),
    prisma.testQuestion.deleteMany(),
    prisma.playtest.deleteMany(),
    prisma.build.deleteMany(),
    prisma.game.deleteMany(),
    prisma.passwordResetToken.deleteMany(),
    prisma.playerProfile.deleteMany(),
    prisma.user.deleteMany(),
    prisma.studio.deleteMany(),
    prisma.testModelConfig.deleteMany(),
    prisma.playerTypeConfig.deleteMany(),
    prisma.archetypeConfig.deleteMany(),
    prisma.setting.deleteMany(),
  ]);

  const dados: Dados = { games, tests, sessions, players, reports, community, senha };
  const base = await semearBase(prisma, dados);
  await semearJogos(prisma, dados, base);
  const testesCriados = await semearTestes(prisma, dados, base);
  await semearSessoes(prisma, dados, base);
  const horizon = await semearHorizon(prisma, dados, base, testesCriados);
  await semearCatalogo(prisma, dados, base, testesCriados, horizon);
  await semearConquistas(prisma, dados, base, horizon);
  await semearComunidade(prisma, community);
  await semearEquipe(prisma, { senha, contaEstudio: base.contaEstudio });
  await semearPlugin(prisma, { contaEstudio: base.contaEstudio });
  await semearNotificacoes(prisma, { contaJogador: base.contaJogador, contaEstudio: base.contaEstudio });
  await ajustarCarteiras(prisma, { contaJogador: base.contaJogador, testers: base.testers, saldoFigma: Number(base.p.balance) });

  const contagem = await Promise.all([
    prisma.user.count(),
    prisma.game.count(),
    prisma.playtest.count(),
    prisma.session.count(),
    prisma.insight.count(),
  ]);
  console.log(`Seed pronto: ${contagem[0]} contas, ${contagem[1]} jogos, ${contagem[2]} testes, ${contagem[3]} sessões, ${contagem[4]} insights.`);
}

main()
  .catch((erro) => {
    console.error(erro);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
