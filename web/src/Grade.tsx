import { Fragment, useEffect, useRef, useState } from 'react';
import { estaViva, hora, pct, preco, spread, type Fonte, type Linha, type Strike } from './lib/dominio';
import { analisar, CDI } from './lib/gregas';

/** Numero que pisca ao mudar. A cor indica so a direcao da ultima mudanca. */
function Valor({ v, forte }: { v?: number | null; forte?: boolean }) {
  const antes = useRef(v), ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const a = antes.current;
    antes.current = v;
    if (a == null || v == null || a === v || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    ref.current?.animate([{ backgroundColor: v > a ? 'rgb(61 170 122 / .5)' : 'rgb(214 96 92 / .5)' }, { backgroundColor: 'transparent' }], 900);
  }, [v]);
  return <span ref={ref} className={forte ? 'valor forte' : 'valor'}>{preco(v)}</span>;
}

const Spread = ({ l }: { l?: Linha }) => {
  const s = spread(l);
  return s ? <>{preco(s.valor)}<small> {Math.round(s.pct)}%</small></> : <>–</>;
};

const numero = (n: number | undefined, casas: number) => n == null ? '–' : (Math.abs(n) < 0.5 / 10 ** casas ? 0 : n)
  .toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });

/** Dados e gregas do strike aberto. Sem precos vivos, calcula para o momento do ultimo tick. */
function Detalhe({ s, referencia, agora, vivo }: { s: Strike; referencia: number | null; agora: number; vivo: boolean }) {
  const ticks = [s.call, s.put].flatMap(l => l?.tick_em ? [Date.parse(l.tick_em)] : []);
  const a = analisar(s.call, s.put, referencia, vivo || !ticks.length ? agora : Math.max(...ticks));
  return (
    <>
      <div>
        {[s.call, s.put].map((l, i) => {
          const g = l && a?.[i ? 'put' : 'call'];
          return (
            <section key={i}>
              <dl className={i ? 'put' : 'call'}>
                <dt>{i ? 'Put' : 'Call'}</dt><dd>{l?.simbolo ?? 'não coletada'}</dd>
                <dt>Último</dt><dd>{preco(l?.ultimo)}</dd>
                <dt>Spread</dt><dd><Spread l={l} /></dd>
                <dt>Estilo</dt><dd>{l?.estilo === 'AMERICANA' ? 'Americana' : l?.estilo ? 'Europeia' : '–'}</dd>
                <dt>Último tick</dt><dd>{hora(l?.tick_em, agora)}</dd>
              </dl>
              <dl className="gregas" data-lado={i ? 'put' : 'call'}>
                <dt title="Volatilidade implícita anual">Vol. implícita</dt><dd>{g ? `${a!.imprecisa ? '≈ ' : ''}${numero(a!.vol * 100, 1)}%` : '–'}</dd>
                <dt title="Variação do prêmio se o ativo subir R$ 1">Delta</dt><dd>{numero(g?.delta, 3)}</dd>
                <dt title="Variação do delta se o ativo subir R$ 1">Gama</dt><dd>{numero(g?.gama, 3)}</dd>
                <dt title="Variação do prêmio, em R$, com a passagem de 1 dia útil">Theta/dia</dt><dd>{numero(g?.theta, 3)}</dd>
                <dt title="Variação do prêmio, em R$, se a volatilidade subir 1 ponto percentual">Vega/1%</dt><dd>{numero(g?.vega, 3)}</dd>
                <dt title="Variação do prêmio, em R$, se os juros subirem 1 ponto percentual">Rho/1%</dt><dd>{numero(g?.rho, 4)}</dd>
              </dl>
            </section>
          );
        })}
      </div>
      <p>{!a ? 'Gregas indisponíveis: faltam ofertas de compra e venda utilizáveis neste strike.' : <>
        {a.imprecisa && <strong>Estimativa imprecisa: spread largo. </strong>}
        {a.dias <= 1 && <strong>Último dia: as gregas mudam muito rápido. </strong>}
        {!vivo && <strong>Calculado com os últimos preços recebidos. </strong>}
        Black-Scholes sem dividendos, {numero(a.dias, 1)} dias úteis, CDI de {numero(CDI.taxa * 100, 2)}% a.a. ({CDI.data}).</>}</p>
    </>
  );
}

interface Props { grade: Strike[]; spot: number | null; referencia: number | null; fonte: Fonte | null; agora: number; chave: string; encerrado: boolean }

export function Grade({ grade, spot, referencia, fonte, agora, chave, encerrado }: Props) {
  const atm = useRef<HTMLTableRowElement>(null), caixa = useRef<HTMLDivElement>(null);
  const [aberto, setAberto] = useState<number | null>(null);
  const centralizar = () => {
    const c = caixa.current, r = atm.current;
    if (c && r) c.scrollTop = r.offsetTop - c.clientHeight / 2 + r.offsetHeight / 2;
  };
  const pronta = grade.some(s => s.atm);
  useEffect(() => { setAberto(null); centralizar(); }, [chave, pronta]);

  const classes = (l: Linha | undefined, dentro: boolean) =>
    [dentro ? 'itm' : '', !encerrado && estaViva(l, fonte, agora) ? '' : 'parada'].join(' ');
  const dica = (l?: Linha) => l && `${l.simbolo} · ${l.estilo === 'AMERICANA' ? 'americana' : 'europeia'}`;

  return (
    <div className="grade" ref={caixa}>
      <table>
        <thead>
          <tr className="lados">
            <th colSpan={4} className="extra" /><th colSpan={2} className="call">Calls</th>
            <th colSpan={2}><button type="button" onClick={centralizar}>Centralizar</button></th>
            <th colSpan={2} className="put">Puts</th><th colSpan={4} className="extra" />
          </tr>
          <tr>
            <th className="extra codigo">Opção</th><th className="extra">Hora</th><th className="extra">Último</th><th className="extra">Spread</th><th>Bid</th><th>Ask</th>
            <th className="strike">Strike</th><th className="dist">Dist.</th>
            <th>Bid</th><th>Ask</th><th className="extra">Spread</th><th className="extra">Último</th><th className="extra">Hora</th><th className="extra">Opção</th>
          </tr>
        </thead>
        <tbody>
          {grade.map(s => {
            const c = classes(s.call, !!spot && s.strike < spot), p = classes(s.put, !!spot && s.strike > spot);
            return (
              <Fragment key={s.strike}>
                <tr ref={s.atm ? atm : undefined} className={s.atm ? 'atm' : undefined} data-strike={s.strike}
                  onClick={() => setAberto(a => a === s.strike ? null : s.strike)}>
                  <td className={`extra codigo ${c}`} title={dica(s.call)}>{s.call?.simbolo ?? '–'}</td>
                  <td className={`extra hora ${c}`} title={dica(s.call)}>{hora(s.call?.tick_em, agora)}</td>
                  <td className={`extra ${c}`}><Valor v={s.call?.ultimo} /></td>
                  <td className={`extra spread ${c}`}><Spread l={s.call} /></td>
                  <td className={c} title={dica(s.call)} data-campo="call-bid"><Valor v={s.call?.bid} forte /></td>
                  <td className={c} title={dica(s.call)}><Valor v={s.call?.ask} forte /></td>
                  <th scope="row" className="strike">{preco(s.strike)}{s.atm && <b>ATM</b>}</th>
                  <td className="dist">{pct(s.distancia)}</td>
                  <td className={p} title={dica(s.put)}><Valor v={s.put?.bid} forte /></td>
                  <td className={p} title={dica(s.put)}><Valor v={s.put?.ask} forte /></td>
                  <td className={`extra spread ${p}`}><Spread l={s.put} /></td>
                  <td className={`extra ${p}`}><Valor v={s.put?.ultimo} /></td>
                  <td className={`extra hora ${p}`} title={dica(s.put)}>{hora(s.put?.tick_em, agora)}</td>
                  <td className={`extra ${p}`} title={dica(s.put)} data-campo="put-codigo">{s.put?.simbolo ?? '–'}</td>
                </tr>
                {aberto === s.strike && (
                  <tr className="detalhe">
                    <td colSpan={14}><Detalhe s={s} referencia={referencia} agora={agora} vivo={!encerrado && [s.call, s.put].some(l => estaViva(l, fonte, agora))} /></td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
