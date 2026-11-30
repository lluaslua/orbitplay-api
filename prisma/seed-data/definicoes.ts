/**
 * Definições do seed: formato das fixtures, tipos de jogador, gatilhos e mapas do plug-in, e os
 * ajudantes de montagem (perguntas, respostas, orçamento). Separadas do `seed.ts` para ele ficar só
 * com a ordem em que as tabelas são limpas e preenchidas.
 */
import type { Prisma } from '@prisma/client';

// ---------------------------------------------------------------------------
// Formato das fixtures (só o que o seed usa)
// ---------------------------------------------------------------------------

export interface FxGame {
  id: string;
  studioId: string;
  studioName: string;
  name: string;
  shortDescription: string;
  description: string;
  bannerUrl: string;
  thumbnailUrl: string;
  status: 'ACTIVE' | 'DRAFT' | 'PAUSED' | 'ARCHIVED';
  genres: string[];
  platforms: string[];
  buildVersion: string;
  maxRewardCents: number;
  estimatedMinutes: number;
  stats: { totalPlayers: number };
  isNew: boolean;
  createdAt: string;
  updatedAt: string;
  specs: Record<string, unknown>;
}

export interface FxQuestion {
  id: string;
  type: string;
  label: string;
  helperText?: string;
  required: boolean;
  options?: string[];
  columns?: string[];
  scaleMin?: number;
  scaleMax?: number;
  scaleMinLabel?: string;
  scaleMaxLabel?: string;
}

export interface FxBudget {
  slots: number;
  untilDisabled: boolean;
  basePriceCents: number;
  audienceCents: number;
  boostCents: number;
  pricePerTestCents: number;
  totalCents: number;
  rewardPerSessionCents: number;
  durationDays: number;
}

export interface FxTest {
  id: string;
  gameId: string;
  title: string;
  model: 'TELEMETRY' | 'FREE_EXPLORATION' | 'AB_TEST' | 'AB_IMAGES';
  status: 'DRAFT' | 'ACTIVE' | 'FULL' | 'PROCESSING' | 'FINISHED' | 'PAUSED';
  instructions: string;
  requiresRecording: boolean;
  requiresMicrophone: boolean;
  requiresWebcam: boolean;
  questions: FxQuestion[];
  audience: { locations: string[]; playerType: string; archetype: string; minAge: number; maxAge: number };
  budget: FxBudget;
  currentParticipants: number;
  estimatedMinutes: number;
  buildFileName: string;
  buildSizeMb: number;
  createdAt: string;
  expiresAt: string;
  plugin: boolean;
  kind: string;
}

export interface FxSession {
  id: string;
  testId: string;
  playerId: string;
  playerName: string;
  durationSeconds: number;
  feedbackQuality: number;
  bugsFound: number;
  overallRating: number;
  xpEarned: number;
  rewardCents: number;
  rewardStatus: 'PENDING' | 'VALIDATED' | 'PAID' | 'REJECTED';
  recordedAt: string;
  transcript: string;
  timeline: { id: string; atSecond: number; type: string; label: string; detail?: string }[];
  insights: { id: string; title: string; description: string; severity: string; category: string; confidence: number }[];
  answers: { question: string; answer: string }[];
}

export interface FxCard {
  id: string;
  title?: string;
  name?: string;
  description?: string;
  icon?: string;
  category?: string;
  categoryTone?: string;
  text?: string;
  locked?: boolean;
}

export interface FxPlayers {
  accounts: { user: { id: string; name: string; email: string; createdAt: string; studio?: { organization: string; cnpj: string; website: string; balance: number }; player?: Record<string, number | string> } }[];
  achievements: { id: string; name: string; description: string; icon: string; xp: number; unlockedAt?: string }[];
  participations: { id: string; testId: string; status: string; rewardCents: number; rewardStatus: string; xpEarned: number; startedAt: string; finishedAt?: string; durationSeconds?: number }[];
  gameTests: Record<string, { id: string; name: string; kind: string; estimatedMinutes: number; slotsTaken: number; slotsTotal: number; progress: number; rewardCents: number; boosted?: boolean; action: string }[]>;
  gameMyTests: { id: string; name: string; kind: string; estimatedMinutes: number; slotsTaken: number; slotsTotal: number; rewardCents: number; status: string }[];
  gameAchievements: FxCard[];
  sessionReview: { transcript: { at: string; text: string }[] };
  sessionOutcome: Record<string, unknown>;
}

export interface FxReports {
  testReport: { insights: FxCard[] };
  sessionDetail: { transcript: unknown[]; classification: unknown; evaluation: unknown; telemetry: unknown };
  pluginReport: {
    heatmap: { findings: FxCard[]; aiSuggestions: FxCard[] };
    triggers: { findings: FxCard[]; aiSuggestions: FxCard[] };
  };
}

export interface FxCommunity {
  channels: { id: string; name: string }[];
  members: { userId: string; name: string; avatarUrl: string }[];
  messages: Record<string, { id: string; channelId: string; authorId: string; text: string; sentAt: string }[]>;
}

// ---------------------------------------------------------------------------
// Tabelas de preço — o conteúdo exato das constantes do app (utils/constants.ts)
// ---------------------------------------------------------------------------

export const MODELOS: Prisma.TestModelConfigCreateManyInput[] = [
  {
    id: 'TELEMETRY',
    position: 0,
    name: 'Exploração livre + Telemetria',
    tagline: 'Observe o jogador sem interferir. Entenda o comportamento real.',
    description:
      'Nesse modelo, o jogador explora o jogo normalmente, enquanto o estúdio define previamente quais gatilhos, eventos e comportamentos serão medidos. Esses gatilhos são integrados diretamente na build do jogo, permitindo que o plugin de telemetria da OrbitPlay colete dados precisos e relevantes da sessão, revelando como o jogo é realmente jogado, e não apenas o que o jogador relata.',
    deliversTitle: 'O que a telemetria captura:',
    delivers: [
      'Caminhos mais percorridos no mapa.',
      'Tempo de permanência por área ou fase.',
      'Eventos acionados (combate, interação, falha, abandono).',
      'Pontos de confusão, repetição ou desistência.',
      'Ritmo de progressão do jogador.',
    ],
    pricePerTestCents: 69,
    recommended: true,
    requiresPlugin: true,
    icon: 'telemetry',
  },
  {
    id: 'FREE_EXPLORATION',
    position: 1,
    name: 'Exploração livre',
    tagline: 'Ideal para descobertas espontâneas.',
    description:
      'O jogador explora a demo livremente, por tempo ou por fase, sem coleta automática de dados. Os insights vêm da gravação da gameplay e do feedback final, focando nas impressões reais, sensações e opiniões do player.',
    deliversTitle: 'O que entrega:',
    delivers: [
      'Gameplay livre com gravação e transcrição automática.',
      'Insights de IA sobre comportamento, frustração, diversão e engajamento.',
      'Linha de humor/emocional ao longo do tempo ou por fase.',
      'Análise aplicável a jogos 2D ou 3D, sem limitação de gênero.',
      'Pesquisa pós-teste personalizada pelo seu estúdio, focada nos objetivos do projeto.',
    ],
    pricePerTestCents: 59,
    icon: 'free',
  },
  {
    id: 'AB_TEST',
    position: 2,
    name: 'Teste A/B',
    tagline: 'Ideal para comparar versões.',
    description:
      'Nesse modelo, jogadores testam duas versões jogáveis do mesmo jogo (Build A e Build B). A plataforma compara automaticamente métricas de engajamento, dificuldade, retenção e feedback qualitativo, permitindo identificar qual versão entrega a melhor experiência antes do lançamento.',
    deliversTitle: 'O que entrega:',
    delivers: [
      'Comparação direta entre duas builds ou variações',
      'Métricas estatísticas claras',
      'Recomendação automática da melhor versão',
    ],
    pricePerTestCents: 39,
    icon: 'ab',
  },
  {
    id: 'AB_IMAGES',
    position: 3,
    name: 'Teste A/B de imagens',
    tagline: 'Teste rapidamente qual visual gera mais impacto e clareza.',
    description:
      'Jogadores avaliam duas ou mais variações visuais (ex: UI, HUD, menus, personagens ou telas de loja) sem precisar jogar. A IA analisa preferências, clareza, impacto visual e intenção do jogador, ajudando o estúdio a decidir rapidamente qual versão funciona melhor.',
    deliversTitle: 'O que entrega:',
    delivers: [
      'Comparação direta entre duas ou mais variações visuais.',
      'Métricas de preferência, clareza e impacto visual.',
      'Insights de IA sobre atenção, compreensão e decisão do jogador.',
      'Resultados rápidos, sem necessidade de build jogável.',
      'Pesquisa final personalizada pelo estúdio para validar a escolha.',
    ],
    pricePerTestCents: 19,
    icon: 'ab-images',
  },
];

export const TIPOS = [
  { id: 'ALL', name: 'Todos', tier: '$$', extraCents: 10, description: 'Combina diferentes perfis e estilos de jogo. Ideal para obter uma visão ampla e equilibrada da experiência geral do jogo.' },
  { id: 'CASUAL', name: 'Casual', tier: '$', extraCents: 0, description: 'Avalia diversão, clareza e primeira impressão do jogo. Ideal para validar se o jogo é intuitivo para o público geral.' },
  { id: 'EXPERIENT', name: 'Experiente', tier: '$$', extraCents: 10, description: 'Analisa dificuldade, balanceamento e compara com outros jogos do gênero.' },
  { id: 'TRAINED', name: 'Tester treinado', tier: '$$$', extraCents: 15, description: 'Entrega feedback estruturado, claro e acionável para decisões de design e UX.' },
  { id: 'QA', name: 'QA Profissionais', tier: '$$$$', extraCents: 25, description: 'Identifica bugs, glitches, problemas de performance e acessibilidade, com passos de reprodução.' },
];

export const ARQUETIPOS = [
  { id: 'ALL', name: 'Todos', description: 'Inclui diferentes estilos de jogo para revelar padrões variados de comportamento, decisões e engajamento ao longo da experiência.' },
  { id: 'CONQUEROR', name: 'Conquistador', description: 'Focado em progresso, metas e recompensas. Gera insights sobre pacing, economia e sistemas de progressão.' },
  { id: 'EXPLORER', name: 'Explorador', description: 'Curioso por natureza. Revela problemas de level design, orientação e áreas pouco exploradas.' },
  { id: 'SOCIALIZER', name: 'Socializador', description: 'Atento à narrativa e interações. Avalia diálogos, personagens e engajamento emocional.' },
  { id: 'KILLER', name: 'Assassino', description: 'Competitivo e orientado à performance. Detecta problemas de balanceamento e frustração em desafios e PvP.' },
];

export const TOM_ARQUETIPO: Record<string, string> = { ALL: 'amethyst', CONQUEROR: 'amber', EXPLORER: 'emerald', SOCIALIZER: 'sapphire', KILLER: 'ruby' };
export const TOM_CATEGORIA: Record<string, string> = { BALANCE: 'amber', UX: 'sapphire', PERFORMANCE: 'ruby', BUG: 'ruby', ENGAGEMENT: 'emerald' };

/** O que a etapa 3 do app mostra como detectado (PLUGIN_TRIGGERS / PLUGIN_HEATMAPS). */
export const GATILHOS = [
  { id: 'tr-1', varType: 'Int', varTone: 'emerald', name: 'BOSS01_Defeat', kind: 'Contador', amountEditable: true, metrics: ['Média', 'Total', 'Tempo médio'] },
  { id: 'tr-2', varType: 'Time.DeltaTime', varTone: 'sapphire', name: 'Tempo_Fase02', kind: 'Contador tempo', amountEditable: true, metrics: ['Média', 'Máximo/mínimo'] },
  { id: 'tr-3', varType: 'Int', varTone: 'emerald', name: 'Menu_Loja', kind: 'Contador UI', amountEditable: true, metrics: ['Total', 'Tempo médio entre contagem'] },
  { id: 'tr-4', varType: 'Vector3.position', varTone: 'amethyst', name: 'Movimentação', kind: 'Vector3', amountEditable: false, metrics: ['Média', 'Ângulo médio'] },
  { id: 'tr-5', varType: 'Int', varTone: 'emerald', name: 'ESPECIAL_UNO', kind: 'Contador Input', amountEditable: true, metrics: ['Total', 'Tempo médio entre contagem'] },
].map((item) => ({ ...item, enabled: true, selectedMetrics: item.metrics, amount: null }));

export const MAPAS = [
  { id: 'hm-1', varType: 'Vector3.position', varTone: 'amethyst', name: 'Fase_01_São Paulo', kind: 'Vector3', amountEditable: false, metrics: ['Média', 'Ângulo médio'] },
  { id: 'hm-2', varType: 'Int', varTone: 'emerald', name: 'BOSS01_Defeat', kind: 'Contador', amountEditable: true, metrics: ['Média', 'Total', 'Tempo médio'] },
].map((item) => ({ ...item, enabled: true, selectedMetrics: item.metrics, amount: null }));

/** Os gêneros das fixtures estão em português; o cadastro novo usa a lista do Figma (`1183:7598`). */
export const GENERO: Record<string, string> = {
  Ação: 'Action',
  Aventura: 'Adventure',
  Corrida: 'Racing',
  Estratégia: 'Strategy',
  Simulação: 'Simulation',
  Esporte: 'Sports',
  Terror: 'Horror',
};

/** Um sub-gênero (`1183:7695`) por gênero, para os jogos das fixtures terem o cadastro completo. */
export const SUB_GENERO: Record<string, string> = {
  Action: 'Hack and Slash',
  Adventure: 'Narrative Adventure',
  Racing: 'Arcade Racing',
  Strategy: 'Turn-Based Strategy',
  Puzzle: 'Puzzle Platformer',
  RPG: 'Action RPG',
  Sports: 'Competitive',
  Horror: 'Survival Horror',
  Casual: 'Casual',
  Simulation: 'Management Sim',
};

/** Código de acesso do plug-in do Racha de Rua — o que se digita no "Validar código de acesso" da Unity. */
export const CODIGO_PLUGIN_DEMO = 'opk_demo_racha_de_rua_0001';

/** O Inspector do Figma (`423:3000`): o mapa Player_Fase_01 e os gatilhos da etapa 3.1. */
export const CONFIG_PLUGIN = {
  maps: [
    {
      name: 'Fase_01_São Paulo',
      targetObject: 'Player (Transform)',
      deathCondition: { script: 'playerController.cs', variable: 'int_vida_player', operator: '<=', value: 0 },
      deathCauseTracking: ['COLLISION', 'CODE', 'ERROR'],
      dimensions: 3,
    },
  ],
  triggers: [
    { name: 'BOSS01_Defeat', target: 'BossController.defeated', valueType: 'Int', logic: 'ON_CHANGE' },
    { name: 'Tempo_Fase02', target: 'LevelTimer.fase02', valueType: 'Time.DeltaTime', logic: 'CUMULATIVE' },
    { name: 'Menu_Loja', target: 'ShopMenu.open', valueType: 'Int', logic: 'ON_CHANGE' },
    { name: 'ESPECIAL_UNO', target: 'Input.especial', valueType: 'Int', logic: 'ON_CHANGE' },
    { name: 'Especial_Boost', target: '()Especial_01', valueType: 'Int', logic: 'THRESHOLD', threshold: 1, autoScouted: true },
  ],
};

// ---------------------------------------------------------------------------

export const agora = Date.now();
export const PRAZO_FIGMA = (27 * 60 + 32) * 60_000; // "Termina em 27h 32m"
export const emBreve = () => new Date(agora + PRAZO_FIGMA);
export const diasAtras = (dias: number) => new Date(agora - dias * 86_400_000);
export const slug = (texto: string) =>
  texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
export const json = (valor: unknown) => valor as Prisma.InputJsonValue;

/**
 * O formulário da tela "Avaliação do jogo" (Figma `235:7874`), como um estúdio
 * montaria na etapa 2. O bloco "Você encontrou algum problema?" é fixo no app —
 * ele vira os bugs reportados — e por isso não entra aqui.
 */
export const PERGUNTAS_PADRAO: FxQuestion[] = [
  { id: 'q-1', type: 'LINEAR_SCALE', label: 'Avaliação geral', required: true, scaleMin: 1, scaleMax: 5 },
  { id: 'q-2', type: 'LINEAR_SCALE', label: 'Quão divertido foi?', required: false, scaleMin: 1, scaleMax: 10 },
  { id: 'q-3', type: 'LINEAR_SCALE', label: 'Nível do desafio', required: false, scaleMin: 1, scaleMax: 10, scaleMinLabel: 'Fácil', scaleMaxLabel: 'Difícil' },
  { id: 'q-4', type: 'LINEAR_SCALE', label: 'Por quanto tempo você jogaria novamente?', required: false, scaleMin: 1, scaleMax: 10, scaleMinLabel: 'Pouco tempo', scaleMaxLabel: 'Muito tempo' },
  { id: 'q-5', type: 'MULTIPLE_CHOICE', label: 'Você recomendaria esse jogo a um amigo?', required: false, options: ['Sim', 'Não', 'Talvez'] },
  { id: 'q-6', type: 'SHORT_TEXT', label: 'Qual foi o momento mais divertido do teste?', required: false },
  { id: 'q-7', type: 'SHORT_TEXT', label: 'O que mais te incomodou durante o jogo?', required: false },
  { id: 'q-8', type: 'SHORT_TEXT', label: 'Deixe o seu feedback', required: false },
];

/**
 * O formulário do `test-006`: os quatro tipos que o Novo teste oferece
 * (Figma `1192:11096`) — escala linear com e sem marcadores, escolha, múltipla
 * escolha e resposta curta —, na ordem da tela "Avaliação do jogo" (`235:7874`).
 */
export const PERGUNTAS_COMPLETAS: FxQuestion[] = [
  ...PERGUNTAS_PADRAO.slice(0, 5),
  { id: 'q-9', type: 'CHECKBOXES', label: 'Quais modos você experimentou?', required: false, options: ['Corrida rápida', 'Campeonato', 'Contra o relógio', 'Multijogador'] },
  ...PERGUNTAS_PADRAO.slice(5),
];

export function questionsOf(perguntas: FxQuestion[]) {
  return perguntas.map((q, position) => ({
    id: q.id,
    position,
    type: q.type,
    label: q.label,
    helperText: q.helperText,
    required: q.required,
    options: q.options ?? [],
    columns: q.columns ?? [],
    scaleMin: q.scaleMin,
    scaleMax: q.scaleMax,
    scaleMinLabel: q.scaleMinLabel,
    scaleMaxLabel: q.scaleMaxLabel,
  }));
}

/** As respostas das fixtures vêm como texto, na ordem das perguntas. */
export function answersOf(perguntas: FxQuestion[], respostas: { answer: string }[]) {
  const saida: Record<string, string | number | string[]> = {};
  perguntas.forEach((pergunta, i) => {
    const resposta = respostas[i]?.answer;
    if (resposta === undefined) return;
    if (pergunta.type === 'LINEAR_SCALE' || pergunta.type === 'RATING') {
      const numero = parseInt(resposta, 10);
      if (!Number.isNaN(numero)) saida[pergunta.id] = numero;
    } else if (pergunta.type === 'CHECKBOXES') {
      saida[pergunta.id] = resposta.split(', ');
    } else {
      saida[pergunta.id] = resposta;
    }
  });
  return saida;
}

export function budgetOf(modelo: string, slots: number, reward: number, boost = false, perfilCents = 10) {
  const base = MODELOS.find((m) => m.id === modelo)!.pricePerTestCents;
  const boostCents = boost ? 15 : 0;
  const pricePerTestCents = base + perfilCents + boostCents;
  return {
    slots,
    untilDisabled: false,
    basePriceCents: base,
    audienceCents: perfilCents,
    boostCents,
    pricePerTestCents,
    totalCents: pricePerTestCents * slots,
    rewardPerSessionCents: reward,
    durationDays: 14,
  };
}
