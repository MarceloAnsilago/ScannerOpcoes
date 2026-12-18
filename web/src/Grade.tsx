import { Fragment, useEffect, useRef, useState } from 'react';
import { estaViva, hora, pct, preco, spread, type Fonte, type Linha, type Strike } from './lib/dominio';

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

interface Props { grade: Strike[]; spot: number | null; fonte: Fonte | null; agora: number; chave: string; encerrado: boolean }

export function Grade({ grade, spot, fonte, agora, chave, encerrado }: Props) {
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
                    <td colSpan={14}>
                      <div>
                        {[s.call, s.put].map((l, i) => (
                          <dl key={i} className={i ? 'put' : 'call'}>
                            <dt>{i ? 'Put' : 'Call'}</dt><dd>{l?.simbolo ?? 'não coletada'}</dd>
                            <dt>Último</dt><dd>{preco(l?.ultimo)}</dd>
                            <dt>Spread</dt><dd><Spread l={l} /></dd>
                            <dt>Estilo</dt><dd>{l?.estilo === 'AMERICANA' ? 'Americana' : l?.estilo ? 'Europeia' : '–'}</dd>
                            <dt>Último tick</dt><dd>{hora(l?.tick_em, agora)}</dd>
                          </dl>
                        ))}
                      </div>
                    </td>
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
