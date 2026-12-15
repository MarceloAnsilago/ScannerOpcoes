// Regras da grade, sem rede nem React.
export type Ambiente = 'REAL' | 'SIMULADO';

export interface Cotacao {
  simbolo: string; sessao: number; seq: number;
  bid: number | null; ask: number | null; ultimo: number | null; volume_ultimo: number | null;
  tick_em: string | null; lida_em: string; oferta: string;
}
export interface Instrumento {
  simbolo: string; ativo: string; tipo: 'ATIVO' | 'CALL' | 'PUT';
  strike: number | null; vencimento: string | null; estilo: string | null;
}
export type Linha = Instrumento & Partial<Cotacao>;
export interface Fonte { sessao: number; pulso: number; conectado: boolean; recebido_em: string }
export interface Strike { strike: number; call?: Linha; put?: Linha; distancia: number | null; atm: boolean }
export type EstadoColetor = 'CONECTADO' | 'SEM_SINAL' | 'MT5_DESCONECTADO' | 'NUNCA_PUBLICOU';

/** O coletor envia um pulso a cada ~3 s; a tela consulta a cada 15 s. */
export const LIMITE_SINAL_MS = 45_000;

export const maisNova = (a: { sessao?: number; seq?: number }, b: { sessao?: number; seq?: number }) =>
  (a.sessao ?? -1) !== (b.sessao ?? -1) ? (a.sessao ?? -1) > (b.sessao ?? -1) : (a.seq ?? -1) > (b.seq ?? -1);

/** Incorpora cotacoes em qualquer ordem. Repetidas e antigas nao alteram nada (devolve o mesmo mapa). */
export function aplicar(mapa: ReadonlyMap<string, Cotacao>, novas: Cotacao[]): ReadonlyMap<string, Cotacao> {
  let saida: Map<string, Cotacao> | undefined;
  for (const q of novas) {
    const antes = (saida ?? mapa).get(q.simbolo);
    if (!antes || maisNova(q, antes)) (saida ??= new Map(mapa)).set(q.simbolo, q);
  }
  return saida ?? mapa;
}

/** Junta a carga inicial com o que chegou pelo Realtime; vence a versao mais nova de cada simbolo. */
export const combinar = (linhas: Linha[], vivas: ReadonlyMap<string, Cotacao>): Linha[] =>
  linhas.map(l => { const q = vivas.get(l.simbolo); return q && maisNova(q, l) ? { ...l, ...q } : l; });

export const fonteMaisNova = (a: Fonte | null, b: Fonte | null): Fonte | null =>
  !a ? b : !b ? a : maisNova({ sessao: b.sessao, seq: b.pulso }, { sessao: a.sessao, seq: a.pulso }) ? b : a;

export function estadoColetor(f: Fonte | null, agora: number): EstadoColetor {
  if (!f) return 'NUNCA_PUBLICOU';
  if (agora - Date.parse(f.recebido_em) > LIMITE_SINAL_MS) return 'SEM_SINAL';
  return f.conectado ? 'CONECTADO' : 'MT5_DESCONECTADO';
}

/** A idade do tick nao invalida a oferta. O que invalida e o coletor parar, ou o simbolo sair da coleta atual. */
export const estaViva = (l: Linha | undefined, f: Fonte | null, agora: number) =>
  !!l && !!f && l.sessao === f.sessao && estadoColetor(f, agora) === 'CONECTADO';

export const precoReferencia = (l?: Linha): number | null =>
  l?.ultimo ?? (l?.bid && l?.ask ? (l.bid + l.ask) / 2 : l?.bid ?? l?.ask ?? null);

export const spread = (l?: Linha): { valor: number; pct: number } | null => {
  if (!l?.bid || !l?.ask) return null;
  const valor = l.ask - l.bid;
  return { valor, pct: (valor / ((l.ask + l.bid) / 2)) * 100 };
};

export function montarGrade(opcoes: Linha[], spot: number | null): Strike[] {
  const mapa = new Map<number, Strike>();
  for (const o of opcoes) {
    if (o.strike == null || o.tipo === 'ATIVO') continue;
    const s = mapa.get(o.strike) ?? { strike: o.strike, distancia: spot ? (o.strike / spot - 1) * 100 : null, atm: false };
    if (o.tipo === 'CALL') s.call = o; else s.put = o;
    mapa.set(o.strike, s);
  }
  const grade = [...mapa.values()].sort((a, b) => a.strike - b.strike);
  if (spot && grade.length)
    grade.reduce((m, s) => Math.abs(s.strike - spot) < Math.abs(m.strike - spot) ? s : m).atm = true;
  return grade;
}

const FUSO = 'America/Sao_Paulo';
const partes = new Intl.DateTimeFormat('en-GB', { timeZone: FUSO, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Horario regular da B3. Feriado nao consta em calendario: aparece como ausencia de ticks novos. */
export function mercado(agora: number, ultimoTick: number | null): 'ABERTO' | 'FECHADO' | 'SEM_NEGOCIOS' {
  const p = Object.fromEntries(partes.formatToParts(agora).map(x => [x.type, x.value]));
  const min = Number(p.hour) * 60 + Number(p.minute);
  if (p.weekday === 'Sat' || p.weekday === 'Sun' || min < 600 || min >= 1075) return 'FECHADO';
  return min >= 615 && (!ultimoTick || agora - ultimoTick > 15 * 60_000) ? 'SEM_NEGOCIOS' : 'ABERTO';
}

export const ultimoTick = (linhas: Linha[]): number | null =>
  linhas.reduce<number | null>((m, l) => l.tick_em ? Math.max(m ?? 0, Date.parse(l.tick_em)) : m, null);

export const diaSP = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(ms);

export function idade(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  const d = Math.floor(s / 86_400);
  return `${d} ${d > 1 ? 'dias' : 'dia'}`;
}

const fmt2 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const hms = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dmhm = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
export const preco = (n?: number | null) => n == null ? '–' : fmt2.format(n);
export const pct = (n?: number | null) => n == null ? '–' : `${fmt1.format(n)}%`;
export function hora(iso: string | null | undefined, agora: number): string {
  if (!iso) return '–';
  const t = Date.parse(iso);
  return diaSP(t) === diaSP(agora) ? hms.format(t) : dataHora(t);
}
export const dataHora = (ms: number) => dmhm.format(ms).replace(',', '');
export const dataCurta = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
export const diasAte = (iso: string, agora: number) => Math.round((Date.parse(iso) - Date.parse(diaSP(agora))) / 86_400_000);
