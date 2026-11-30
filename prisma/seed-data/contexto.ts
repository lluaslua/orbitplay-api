import type { FxCommunity, FxGame, FxPlayers, FxReports, FxSession, FxTest } from './definicoes';
import type { semearBase } from './secoes/base';
import type { semearHorizon } from './secoes/horizon';
import type { semearTestes } from './secoes/testes';

/** O que o seed carrega antes de começar: as fixtures e a senha das contas. */
export interface Dados {
  games: FxGame[];
  tests: FxTest[];
  sessions: FxSession[];
  players: FxPlayers;
  reports: FxReports;
  community: FxCommunity;
  senha: string;
}

/** As contas e ajudantes que a primeira seção cria e as outras usam. */
export type Base = Awaited<ReturnType<typeof semearBase>>;
/** Pagamento de teste, usado pelas seções que criam testes. */
export type Testes = Awaited<ReturnType<typeof semearTestes>>;
/** Ids do Horizon Chase 2, usados pelo catálogo e pelas conquistas. */
export type Horizon = Awaited<ReturnType<typeof semearHorizon>>;
