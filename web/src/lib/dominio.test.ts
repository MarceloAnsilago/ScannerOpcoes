import { describe, expect, it } from 'vitest';
import { aplicar, combinar, estaViva, estadoColetor, fonteMaisNova, hora, idade, mercado, montarGrade, spread, type Cotacao, type Fonte, type Linha } from './dominio';

const T = Date.parse('2026-12-16T14:00:00Z'); // quarta, 11:00 em Sao Paulo
const q = (simbolo: string, seq: number, bid: number | null, sessao = 10): Cotacao =>
  ({ simbolo, sessao, seq, bid, ask: 2, ultimo: 1.5, volume_ultimo: 1, tick_em: '2026-12-16T13:59:00Z', lida_em: '2026-12-16T13:59:00Z', oferta: '' });
const op = (tipo: 'CALL' | 'PUT', strike: number): Linha => ({ simbolo: tipo + strike, ativo: 'PETR4', tipo, strike, vencimento: '2026-12-18', estilo: null });
const fonte = (extra: Partial<Fonte> = {}): Fonte => ({ sessao: 10, pulso: 1, conectado: true, recebido_em: new Date(T - 5000).toISOString(), ...extra });

describe('ordem dos eventos', () => {
  it('ignora repetidas e atrasadas sem recriar o mapa', () => {
    const m = aplicar(new Map(), [q('A', 5, 1)]);
    expect(aplicar(m, [q('A', 5, 9), q('A', 4, 9)])).toBe(m);
    expect(aplicar(m, [q('A', 7, 3), q('A', 6, 2)]).get('A')!.bid).toBe(3);
  });
  it('sessao nova vence seq maior da antiga', () => {
    expect(aplicar(aplicar(new Map(), [q('A', 900, 1)]), [q('A', 1, 2, 11)]).get('A')!.bid).toBe(2);
  });
  it('evento recebido antes da carga inicial prevalece se for mais novo', () => {
    const linha = { ...op('CALL', 30), ...q('CALL30', 5, 1) };
    expect(combinar([linha], aplicar(new Map(), [q('CALL30', 6, 8)]))[0].bid).toBe(8);
    expect(combinar([linha], aplicar(new Map(), [q('CALL30', 4, 8)]))[0].bid).toBe(1);
    expect(combinar([op('CALL', 30)], aplicar(new Map(), [q('CALL30', 1, null)]))[0].bid).toBeNull();
  });
  it('estado da fonte nao retrocede', () => {
    const a = fonte({ pulso: 9 });
    expect(fonteMaisNova(a, fonte({ pulso: 8 }))).toBe(a);
    expect(fonteMaisNova(a, fonte({ pulso: 1, sessao: 11 }))!.sessao).toBe(11);
  });
});

describe('validade', () => {
  it('tick antigo nao invalida a oferta; silencio do coletor invalida', () => {
    const l = { ...op('CALL', 30), ...q('CALL30', 1, 1), tick_em: '2026-12-16T13:00:00Z' };
    expect(estaViva(l, fonte(), T)).toBe(true);
    expect(estaViva(l, fonte(), T + 60_000)).toBe(false);
    expect(estaViva(l, fonte({ conectado: false }), T)).toBe(false);
    expect(estaViva(l, fonte({ sessao: 11 }), T)).toBe(false);
  });
  it('estados do coletor', () => {
    expect([estadoColetor(null, T), estadoColetor(fonte(), T), estadoColetor(fonte({ conectado: false }), T), estadoColetor(fonte(), T + 60_000)])
      .toEqual(['NUNCA_PUBLICOU', 'CONECTADO', 'MT5_DESCONECTADO', 'SEM_SINAL']);
  });
  it('mercado', () => {
    expect(mercado(T, T - 1000)).toBe('ABERTO');
    expect(mercado(T, T - 20 * 60_000)).toBe('SEM_NEGOCIOS');
    expect(mercado(Date.parse('2026-12-16T20:55:00Z'), null)).toBe('FECHADO');
    expect(mercado(Date.parse('2026-12-16T12:59:00Z'), null)).toBe('FECHADO');
    expect(mercado(Date.parse('2026-12-19T15:00:00Z'), null)).toBe('FECHADO');
  });
});

describe('grade', () => {
  it('ordena strikes como numero e marca um unico ATM', () => {
    const g = montarGrade([op('CALL', 100), op('PUT', 100), op('CALL', 9.5), op('PUT', 39), op('CALL', 41)], 40.5);
    expect(g.map(s => s.strike)).toEqual([9.5, 39, 41, 100]);
    expect(g.filter(s => s.atm).map(s => s.strike)).toEqual([41]);
    expect(g[3].call && g[3].put).toBeTruthy();
    expect(g[1].distancia).toBeCloseTo(-3.70, 2);
  });
  it('sem preco do ativo nao inventa distancia nem ATM', () => {
    expect(montarGrade([op('CALL', 10)], null)[0]).toMatchObject({ distancia: null, atm: false });
  });
  it('spread exige as duas ofertas', () => {
    expect(spread({ ...op('CALL', 1), bid: 1, ask: null })).toBeNull();
    expect(spread({ ...op('CALL', 1), bid: 0.95, ask: 1.05 })!.pct).toBeCloseTo(10);
  });
  it('textos de tempo', () => {
    expect([idade(5000), idade(125_000), idade(3_900_000), idade(90_000_000)]).toEqual(['5 s', '2 min', '1 h 5 min', '1 dia']);
    expect(hora('2026-12-16T13:59:07Z', T)).toBe('10:59:07');
    expect(hora('2026-12-15T20:54:00Z', T)).toBe('15/12 17:54');
  });
});
