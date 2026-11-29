import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import { pageArgs } from '../../src/common/pagination/pagination';
import { jsonList, jsonObject, jsonObjectOrNull } from '../../src/common/json';
import { passwordProblem } from '../../src/common/security/password-policy';
import { assinaturaConfere } from '../../src/common/storage/upload-filters';
import { creditedSeconds } from '../../src/modules/gameplay/play-status';
import { verifyWebhookSignature } from '../../src/modules/payments/payment-gateway';
import { rewardFor, xpFor } from '../../src/modules/player/feedback-score';
import { advanceProgress } from '../../src/modules/player/progression';
import { buildSessionResult } from '../../src/modules/player/session-result';
import { ratingFrom, requiredAnswers } from '../../src/modules/player/session-answers';
import { HeatmapBuilder } from '../../src/modules/reports/heatmap';
import { decryptPixKey, encryptPixKey } from '../../src/modules/wallet/pix-crypto';
import { normalizePixKey, pixKeyType } from '../../src/modules/wallet/pix-key';

/**
 * Testes rápidos das funções puras que decidem dinheiro, segurança e dados: rodam sem banco
 * (`npm run test:unit`), ao contrário das e2e.
 */

describe('rewardFor e xpFor', () => {
  const bonus = { completeFeedbackCents: 5, bugReportedCents: 5 };

  it('soma o crédito base e só os bônus que a sessão ganhou', () => {
    expect(rewardFor(45, bonus, false, 0).totalCents).toBe(45);
    expect(rewardFor(45, bonus, true, 0).totalCents).toBe(50);
    expect(rewardFor(45, bonus, false, 3).totalCents).toBe(50);
    expect(rewardFor(45, bonus, true, 3).totalCents).toBe(55);
  });

  it('bug reportado vale um bônus só, não um por bug', () => {
    expect(rewardFor(45, bonus, false, 1).totalCents).toBe(rewardFor(45, bonus, false, 9).totalCents);
  });

  it('explica a conta em três linhas, como a tela de conclusão', () => {
    const { lines } = rewardFor(45, bonus, true, 1);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Crédito base');
  });

  it('o XP segue a mesma regra de bônus', () => {
    const regras = { base: 50, completeFeedback: 5, bugReported: 5 };
    expect(xpFor(regras, false, 0).total).toBe(50);
    expect(xpFor(regras, true, 2).total).toBe(60);
  });
});

describe('creditedSeconds', () => {
  const agora = new Date('2026-11-28T12:00:00Z');

  it('sem batida anterior nada conta', () => {
    expect(creditedSeconds(1500, null, agora)).toBe(0);
  });

  it('conta o que o app informou, mas nunca mais que o tempo desde a batida anterior (mais a folga)', () => {
    const ha30s = new Date(agora.getTime() - 30_000);
    expect(creditedSeconds(10, ha30s, agora)).toBe(10);
    // O app diz ter jogado 25 minutos, mas só passaram 30 s: o limite é 30 s + 5 s de folga.
    expect(creditedSeconds(1500, ha30s, agora)).toBe(35);
  });

  it('relógio adiantado ou valor negativo não geram crédito negativo', () => {
    const noFuturo = new Date(agora.getTime() + 60_000);
    expect(creditedSeconds(100, noFuturo, agora)).toBeGreaterThanOrEqual(0);
    expect(creditedSeconds(-5, new Date(agora.getTime() - 10_000), agora)).toBe(0);
  });
});

describe('pixKeyType e normalizePixKey', () => {
  it.each([
    ['123.456.789-09', 'CPF'],
    ['12345678909', 'CPF'],
    ['12.345.678/0001-95', 'CNPJ'],
    ['+55 (11) 91234-5678', 'PHONE'],
    ['Maria@Exemplo.com', 'EMAIL'],
    ['123e4567-e89b-12d3-a456-426614174000', 'RANDOM'],
  ])('reconhece %s como %s', (valor, tipo) => {
    expect(pixKeyType(valor)).toBe(tipo);
  });

  it.each(['11111111111', '00000000000000', 'abc', '', '+1 202 555 0100', 'sem-arroba.com'])('recusa %p', (valor) => {
    expect(pixKeyType(valor)).toBeNull();
  });

  it('guarda CPF só com dígitos, telefone com +, e-mail em minúsculas', () => {
    expect(normalizePixKey('123.456.789-09')).toBe('12345678909');
    expect(normalizePixKey('+55 (11) 91234-5678')).toBe('+5511912345678');
    expect(normalizePixKey('Maria@Exemplo.com')).toBe('maria@exemplo.com');
  });
});

describe('chave Pix cifrada', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = 'segredo-de-teste-unitario-com-bastante-entropia-123456';
  });

  it('volta igual depois de cifrar e não deixa a chave legível', () => {
    const guardado = encryptPixKey('12345678909');
    expect(guardado.startsWith('enc:v1:')).toBe(true);
    expect(guardado).not.toContain('12345678909');
    expect(decryptPixKey(guardado)).toBe('12345678909');
  });

  it('cada cifra usa um IV novo e valor adulterado não decifra', () => {
    expect(encryptPixKey('a@b.com')).not.toBe(encryptPixKey('a@b.com'));
    // Troca o primeiro caractere do dado cifrado: o GCM tem de notar (o último pode ser só preenchimento do base64).
    const partes = encryptPixKey('a@b.com').split(':');
    const dado = partes[partes.length - 1];
    partes[partes.length - 1] = `${dado[0] === 'A' ? 'B' : 'A'}${dado.slice(1)}`;
    expect(decryptPixKey(partes.join(':'))).toBe('');
  });

  it('valor antigo, gravado sem cifra, passa como está', () => {
    expect(decryptPixKey('12345678909')).toBe('12345678909');
  });
});

describe('verifyWebhookSignature', () => {
  const segredo = 'segredo-do-webhook-de-teste-bem-longo';
  const corpo = Buffer.from('{"evento":"pago"}');
  const agora = 1_800_000_000_000;
  const assinar = (t: number, body = corpo) => `t=${t},v1=${createHmac('sha256', segredo).update(`${t}.`).update(body).digest('hex')}`;
  const verificar = (cabecalho: string | undefined, body: Buffer | undefined = corpo, chave = segredo) =>
    verifyWebhookSignature({ 'x-orbit-signature': cabecalho }, body, chave, 300, agora);

  it('aceita assinatura válida dentro da tolerância', () => {
    expect(() => verificar(assinar(agora / 1000))).not.toThrow();
  });

  it('recusa corpo alterado, segredo errado e cabeçalho ausente ou malformado', () => {
    expect(() => verificar(assinar(agora / 1000), Buffer.from('{"evento":"outro"}'))).toThrow();
    expect(() => verificar(assinar(agora / 1000), corpo, 'outro-segredo')).toThrow();
    expect(() => verificar(undefined)).toThrow();
    expect(() => verificar('lixo')).toThrow();
    expect(() => verifyWebhookSignature({ 'x-orbit-signature': assinar(agora / 1000) }, undefined, segredo, 300, agora)).toThrow();
  });

  it('recusa repetição: carimbo fora da tolerância, para trás ou para a frente', () => {
    expect(() => verificar(assinar(agora / 1000 - 301))).toThrow();
    expect(() => verificar(assinar(agora / 1000 + 301))).toThrow();
    expect(() => verificar(assinar(agora / 1000 - 299))).not.toThrow();
  });
});

describe('passwordProblem', () => {
  it('aceita senha com letras e números dentro dos limites', () => {
    expect(passwordProblem('Orbit#Teste-2026')).toBeNull();
  });

  it.each(['curta1', 'somenteletras', '12345678', 'aaaaaaaa', 'password1', 'x'.repeat(73) + '1'])('recusa %p', (senha) => {
    expect(passwordProblem(senha)).not.toBeNull();
  });

  it('o limite é de 72 BYTES, não de caracteres', () => {
    expect(passwordProblem('é'.repeat(37) + '1')).not.toBeNull();
    expect(passwordProblem(42)).not.toBeNull();
  });
});

describe('assinaturaConfere', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

  it('confere o começo do arquivo contra a extensão', () => {
    expect(assinaturaConfere(png, '.png')).toBe(true);
    expect(assinaturaConfere(png, '.jpg')).toBe(false);
    expect(assinaturaConfere(Buffer.from([0x4d, 0x5a, 0x90]), '.exe')).toBe(true);
    expect(assinaturaConfere(Buffer.from([0x50, 0x4b, 3, 4]), '.zip')).toBe(true);
  });

  it('um .exe disfarçado de .png não passa', () => {
    expect(assinaturaConfere(Buffer.from([0x4d, 0x5a, 0x90, 0]), '.png')).toBe(false);
  });

  it('arquivo curto demais não passa; extensão sem assinatura conhecida passa', () => {
    expect(assinaturaConfere(Buffer.from([0x89]), '.png')).toBe(false);
    expect(assinaturaConfere(Buffer.alloc(0), '.dmg')).toBe(true);
  });
});

describe('HeatmapBuilder', () => {
  const evento = (type: string, x: number, y: number, z: number) => ({ type, payload: { x, y, z } });

  it('junta posições e mortes por célula e leva a menor célula para 0,0,0', () => {
    const builder = new HeatmapBuilder('Fase_01', 10);
    builder.add([evento('POSITION', 12, 0, 3), evento('POSITION', 15, 0, 4), evento('DEATH', 16, 0, 2)]);
    const mapa = builder.build(2);
    expect(mapa.cells).toHaveLength(1);
    expect(mapa.totalSamples).toBe(2);
    expect(mapa.totalDeaths).toBe(1);
    expect(mapa.sessions).toBe(2);
  });

  it('somar em lotes dá o mesmo resultado que somar tudo de uma vez', () => {
    const eventos = Array.from({ length: 50 }, (_, i) => evento(i % 7 === 0 ? 'DEATH' : 'POSITION', (i * 3) % 40, 0, (i * 5) % 30));
    const inteiro = new HeatmapBuilder('m', 5);
    inteiro.add(eventos);
    const emLotes = new HeatmapBuilder('m', 5);
    for (let i = 0; i < eventos.length; i += 10) emLotes.add(eventos.slice(i, i + 10));
    expect(emLotes.build(1)).toEqual(inteiro.build(1));
  });

  it('ignora evento sem posição válida', () => {
    const builder = new HeatmapBuilder('m', 1);
    builder.add([{ type: 'POSITION', payload: null }, { type: 'POSITION', payload: { x: 'a', y: 1 } }]);
    expect(builder.build(0).cells).toHaveLength(0);
  });
});

describe('helpers de coluna JSON', () => {
  it('jsonList devolve só objetos e [] para o que não é lista', () => {
    expect(jsonList([{ a: 1 }, 3, null, 'x', { b: 2 }])).toEqual([{ a: 1 }, { b: 2 }]);
    expect(jsonList(null)).toEqual([]);
    expect(jsonList({ a: 1 })).toEqual([]);
  });

  it('jsonObject recusa o que não é objeto, com o nome da coluna', () => {
    expect(jsonObject({ a: 1 }, 'X.col')).toEqual({ a: 1 });
    expect(() => jsonObject([1], 'X.col')).toThrow('X.col');
    expect(() => jsonObject(null, 'X.col')).toThrow('X.col');
  });

  it('jsonObjectOrNull aceita vazio', () => {
    expect(jsonObjectOrNull(null, 'X.col')).toBeNull();
    expect(jsonObjectOrNull(undefined, 'X.col')).toBeNull();
    expect(jsonObjectOrNull({ a: 1 }, 'X.col')).toEqual({ a: 1 });
  });
});

describe('pageArgs', () => {
  it('padrão é a primeira página de 50, e a página pedida pula os anteriores', () => {
    expect(pageArgs({})).toEqual({ skip: 0, take: 50 });
    expect(pageArgs({ page: 3, pageSize: 10 })).toEqual({ skip: 20, take: 10 });
    expect(pageArgs({ page: 2 })).toEqual({ skip: 50, take: 50 });
  });
});

describe('advanceProgress', () => {
  const perfil = { xp: 40, level: 3, xpToNextLevel: 100, rating: 8, completedSessions: 4 };

  it('só soma o XP enquanto não passa do que falta para o próximo nível', () => {
    const r = advanceProgress(perfil, 30, 8);
    expect(r).toMatchObject({ newXp: 70, newLevel: 3, leveledUp: false, proximoNivel: 100 });
  });

  it('ao passar, sobe de nível, leva o excedente e o nível seguinte pede 20% mais', () => {
    const r = advanceProgress(perfil, 75, 8);
    expect(r).toMatchObject({ newXp: 15, newLevel: 4, leveledUp: true, proximoNivel: 120 });
  });

  it('chegar exatamente no limite também sobe de nível', () => {
    const r = advanceProgress(perfil, 60, 8);
    expect(r).toMatchObject({ newXp: 0, newLevel: 4, leveledUp: true });
  });

  it('a nota é a média ponderada pelas sessões já concluídas', () => {
    // (8 × 4 + 10) / 5 = 8,4
    expect(advanceProgress(perfil, 0, 10).novaNota).toBe(8.4);
    // Primeira sessão: a nota é a da própria sessão.
    expect(advanceProgress({ ...perfil, completedSessions: 0, rating: 0 }, 0, 7).novaNota).toBe(7);
  });
});

describe('buildSessionResult', () => {
  const entrada = {
    participationId: 'part-1',
    game: { id: 'game-1', name: 'Racha de Rua!' },
    perfilLevel: 3,
    newXp: 15,
    newLevel: 4,
    leveledUp: true,
    proximoNivel: 120,
    xp: { total: 60, lines: ['XP base: 50', 'Bônus por feedback completo: +5', 'Bônus por bug reportado: +5'] },
    credito: { totalCents: 55, lines: ['Crédito base: R$ 0,45'] },
    recompensa: 55,
    feedback: { total: 8.5, lines: ['Respostas completas'] },
    conquistas: {
      global: [{ id: 'g1', name: 'Primeiro teste', description: 'd', icon: 'i', xp: 10 }],
      game: [{ id: 'j1', title: 'Caçador', description: 'dj' }],
    },
  };

  it('o resultado curto leva XP, nível, recompensa pendente e as conquistas globais', () => {
    const { resultado } = buildSessionResult(entrada as never);
    expect(resultado).toMatchObject({ participationId: 'part-1', xpEarned: 60, newXp: 15, newLevel: 4, leveledUp: true, rewardCents: 55, rewardStatus: 'PENDING', feedbackQuality: 8.5 });
    expect(resultado.unlockedAchievements.map((c) => c.id)).toEqual(['g1']);
  });

  it('o detalhamento junta as conquistas do jogo e as globais, e dá a fração do nível', () => {
    const { outcome } = buildSessionResult(entrada as never);
    expect(outcome.achievements.map((c) => c.id)).toEqual(['j1', 'g1']);
    expect(outcome.level).toMatchObject({ from: 3, to: 4, gainedXp: 60 });
    // 15 de 120 de XP no nível novo.
    expect(outcome.level.progress).toBe(0.13);
    expect(outcome.reward.totalCents).toBe(55);
  });
});

describe('requiredAnswers e ratingFrom', () => {
  const perguntas = [
    { id: 'q1', required: true, type: 'LINEAR_SCALE', scaleMin: 1, scaleMax: 5 },
    { id: 'q2', required: false, type: 'SHORT_TEXT' },
    { id: 'q3', required: true, type: 'SHORT_TEXT' },
  ] as never;

  it('mantém só as respostas das perguntas do teste e recusa obrigatória em branco, com o campo', () => {
    expect(requiredAnswers(perguntas, { q1: 4, q3: 'oi', fora: 'x' })).toEqual({ q1: 4, q3: 'oi' });
    try {
      requiredAnswers(perguntas, { q1: 4, q3: '   ' });
      throw new Error('não recusou');
    } catch (erro) {
      expect(JSON.stringify((erro as { response?: unknown }).response)).toContain('answers.q3');
    }
  });

  it('a primeira pergunta de escala, levada para 0 a 5, vira a nota', () => {
    expect(ratingFrom(perguntas, { q1: 5 })).toBe(5);
    expect(ratingFrom(perguntas, { q1: 1 })).toBe(0);
    expect(ratingFrom(perguntas, { q1: 3 })).toBe(2.5);
    expect(ratingFrom(perguntas, {})).toBeNull();
  });
});
