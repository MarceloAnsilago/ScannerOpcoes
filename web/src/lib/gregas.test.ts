import { describe, expect, it } from 'vitest';
import type { Linha } from './dominio';
import { analisar, blackScholes, CDI, diasUteis, temPregao, volImplicita } from './gregas';

const bs = (call: boolean, s = 42, t = 0.5, r = 0.1, v = 0.2) => blackScholes(call, s, 40, t, r, v);
const dia = (d: string) => temPregao(Date.parse(d));

describe('Black-Scholes', () => {
  it('reproduz o exemplo classico de Hull', () => {
    expect(bs(true).premio).toBeCloseTo(4.7594, 3);
    expect(bs(false).premio).toBeCloseTo(0.8086, 3);
    expect(bs(true).delta).toBeCloseTo(0.7791, 4);
  });
  it('gregas batem com a variacao numerica do premio', () => {
    for (const c of [true, false]) {
      const g = bs(c), h = 0.01, d = (a: number, b: number, p: number) => (a - b) / (2 * p);
      expect(g.delta).toBeCloseTo(d(bs(c, 42 + h).premio, bs(c, 42 - h).premio, h), 4);
      expect(g.gama).toBeCloseTo(d(bs(c, 42 + h).delta, bs(c, 42 - h).delta, h), 4);
      expect(g.theta).toBeCloseTo(-d(bs(c, 42, 0.5 + 1e-3).premio, bs(c, 42, 0.5 - 1e-3).premio, 1e-3) / 252, 4);
      expect(g.vega).toBeCloseTo(d(bs(c, 42, 0.5, 0.1, 0.21).premio, bs(c, 42, 0.5, 0.1, 0.19).premio, 1), 4);
      expect(g.rho).toBeCloseTo(d(bs(c, 42, 0.5, 0.11).premio, bs(c, 42, 0.5, 0.09).premio, 1), 4);
    }
  });
  it('recupera a volatilidade e recusa premio abaixo do minimo teorico', () => {
    expect(volImplicita(true, bs(true).premio, 42, 40, 0.5, 0.1)).toBeCloseTo(0.2, 4);
    expect(volImplicita(true, 1.5, 42, 40, 0.5, 0.1)).toBeNull();
  });
});

describe('prazo em dias uteis', () => {
  it('pula fim de semana, Natal e feriados moveis', () => {
    const fim = Date.parse('2026-12-18T21:00:00Z');   // sexta, 18:00 em Sao Paulo
    expect(['2026-12-18', '2026-12-23', '2026-12-30', '2027-01-08'].map(v => diasUteis(fim, v))).toEqual([0, 3, 6, 11]);
    expect(diasUteis(Date.parse('2026-12-18T13:00:00Z'), '2026-12-18')).toBe(1);
    expect(diasUteis(fim, '2026-12-17')).toBe(0);
    expect(['2027-02-08', '2027-02-09', '2027-03-26', '2027-05-27'].map(dia)).toEqual([false, false, false, false]);
    expect(['2027-02-10', '2027-03-29', '2027-05-28'].map(dia)).toEqual([true, true, true]);
  });
});

describe('analise do strike', () => {
  const agora = Date.parse('2026-12-18T15:00:00Z'), t = diasUteis(agora, '2027-01-08') / 252, r = Math.log(1 + CDI.taxa);
  const op = (tipo: 'CALL' | 'PUT', spread: number, vol = 0.3): Linha => {
    const p = blackScholes(tipo === 'CALL', 40, 41, t, r, vol).premio;
    return { simbolo: tipo, ativo: 'PETR4', tipo, strike: 41, vencimento: '2027-01-08', estilo: null, bid: p - spread / 2, ask: p + spread / 2 };
  };
  it('usa a ponta com menor spread para os dois lados', () => {
    const a = analisar(op('CALL', 0.02, 0.3), op('PUT', 0.6, 0.5), 40, agora)!;
    expect(a.vol).toBeCloseTo(0.3, 3);
    expect(a.imprecisa).toBe(false);
    expect(a.call.delta - a.put.delta).toBeCloseTo(1, 6);
  });
  it('avisa quando o spread torna a conta imprecisa e nao inventa sem ofertas', () => {
    expect(analisar(op('CALL', 0.9), undefined, 40, agora)!.imprecisa).toBe(true);
    expect(analisar({ ...op('CALL', 0.1), bid: null }, undefined, 40, agora)).toBeNull();
    expect(analisar(op('CALL', 0.1), undefined, null, agora)).toBeNull();
  });
});
