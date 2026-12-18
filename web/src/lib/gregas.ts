// Volatilidade implicita e gregas por Black-Scholes, sem dividendos. Prazo em dias uteis da B3 (base 252).
// Sem dividendos, a call americana vale o mesmo que a europeia.
import { diaSP, type Linha } from './dominio';

/** CDI anual, base 252 (Banco Central, serie 4389). Atualizar quando a Selic mudar. */
export const CDI = { taxa: 0.1365, data: '17/12/2026' };
const DIA = 86_400_000, ABRE = 600, FECHA = 1075;

function pascoa(a: number): number {
  const c = Math.floor(a / 100), n = a % 19, k = Math.floor((c - 17) / 25);
  let i = (c - Math.floor(c / 4) - Math.floor((c - k) / 3) + 19 * n + 15) % 30;
  i -= Math.floor(i / 28) * (1 - Math.floor(i / 28) * Math.floor(29 / (i + 1)) * Math.floor((21 - n) / 11));
  const l = i - (a + Math.floor(a / 4) + i + 2 - c + Math.floor(c / 4)) % 7, m = 3 + Math.floor((l + 40) / 44);
  return Date.UTC(a, m - 1, l + 28 - 31 * Math.floor(m / 4));
}

const FIXOS = new Set(['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-24', '12-25', '12-31']);
/** Dia com pregao. Inclui 24 e 31/12, sem negociacao, e Carnaval, Sexta-feira Santa e Corpus Christi. */
export function temPregao(ms: number): boolean {
  const d = new Date(ms), s = d.getUTCDay();
  if (s === 0 || s === 6 || FIXOS.has(d.toISOString().slice(5, 10))) return false;
  return ![-48, -47, -2, 60].includes(Math.round((ms - pascoa(d.getUTCFullYear())) / DIA));
}

const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Dias uteis ate o fechamento do vencimento, com a fracao que resta do pregao de hoje. */
export function diasUteis(agora: number, vencimento: string): number {
  const hoje = Date.parse(diaSP(agora)), fim = Date.parse(vencimento);
  if (hoje > fim) return 0;
  const [h, m] = hm.format(agora).split(':').map(Number);
  let n = temPregao(hoje) ? Math.min(1, Math.max(0, (FECHA - h * 60 - m) / (FECHA - ABRE))) : 0;
  for (let d = hoje + DIA; d <= fim; d += DIA) n += +temPregao(d);
  return n;
}

const fi = (x: number) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
/** Normal acumulada (Abramowitz e Stegun 26.2.17, erro menor que 1e-7). */
function N(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const c = fi(x) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - c : c;
}

export interface Gregas { delta: number; gama: number; theta: number; vega: number; rho: number }
/** r continuo; t em anos. Theta por dia util; vega e rho por ponto percentual. */
export function blackScholes(call: boolean, s: number, k: number, t: number, r: number, v: number): Gregas & { premio: number } {
  const q = v * Math.sqrt(t), d1 = (Math.log(s / k) + (r + v * v / 2) * t) / q, d2 = d1 - q, w = call ? 1 : -1, kd = k * Math.exp(-r * t);
  return {
    premio: w * (s * N(w * d1) - kd * N(w * d2)), delta: w * N(w * d1), gama: fi(d1) / (s * q),
    theta: (-s * fi(d1) * v / (2 * Math.sqrt(t)) - w * r * kd * N(w * d2)) / 252,
    vega: s * fi(d1) * Math.sqrt(t) / 100, rho: w * kd * t * N(w * d2) / 100,
  };
}

export function volImplicita(call: boolean, premio: number, s: number, k: number, t: number, r: number): number | null {
  let a = 0.01, b = 5;
  const f = (v: number) => blackScholes(call, s, k, t, r, v).premio - premio;
  if (!(f(a) < 0 && f(b) > 0)) return null;
  for (let i = 0; i < 50; i++) { const m = (a + b) / 2; if (f(m) < 0) a = m; else b = m; }
  return (a + b) / 2;
}

export interface Analise { vol: number; imprecisa: boolean; dias: number; call: Gregas; put: Gregas }
/**
 * Call e put do mesmo strike tem a mesma volatilidade teorica e o mesmo vega. Por isso usa a ponta com menor spread
 * em reais, que da a medida mais precisa. Sem compra e venda em nenhuma das duas, nao calcula.
 */
export function analisar(call: Linha | undefined, put: Linha | undefined, spot: number | null, agora: number): Analise | null {
  const base = call ?? put;
  if (!spot || !base?.strike || !base.vencimento) return null;
  const dias = diasUteis(agora, base.vencimento), t = dias / 252, r = Math.log(1 + CDI.taxa), k = base.strike;
  if (t <= 0) return null;
  const pontas = [call, put].flatMap(l => l?.bid && l.ask && l.ask >= l.bid ? [{ call: l === call, meio: (l.bid + l.ask) / 2, spread: l.ask - l.bid }] : [])
    .sort((a, b) => a.spread - b.spread);
  for (const p of pontas) {
    const vol = volImplicita(p.call, p.meio, spot, k, t, r);
    if (vol == null) continue;
    const c = blackScholes(true, spot, k, t, r, vol);
    // Mais de 5 pontos de volatilidade entre o meio e as ofertas: serve so como ordem de grandeza.
    return { vol, imprecisa: p.spread / 2 > 5 * c.vega, dias, call: c, put: blackScholes(false, spot, k, t, r, vol) };
  }
  return null;
}
