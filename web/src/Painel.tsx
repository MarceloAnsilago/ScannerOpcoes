import { useMemo, useState } from 'react';
import { Grade } from './Grade';
import { consultarUso, supabase, useAgora, useMercado, type Uso } from './lib/dados';
import { dataCurta, dataHora, diaSP, diasAte, estaViva, estadoColetor, hora, idade, mercado, montarGrade, precoReferencia, preco, spread, ultimoTick, type Ambiente } from './lib/dominio';

const lembrado = (k: string) => localStorage.getItem('grade.' + k) ?? '';
const lembrar = (k: string, v: string) => localStorage.setItem('grade.' + k, v);
const mb = (b: number) => `${(b / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;

const COLETOR = {
  CONECTADO: ['ok', 'Conectado'], SEM_SINAL: ['ruim', 'Sem sinal'],
  MT5_DESCONECTADO: ['ruim', 'MT5 desconectado'], NUNCA_PUBLICOU: ['neutro', 'Nunca publicou'],
} as const;
const CANAL = { AO_VIVO: ['ok', 'Ao vivo'], CONECTANDO: ['neutro', 'Conectando'], RECONECTANDO: ['ruim', 'Reconectando'] } as const;
const MERCADO = { ABERTO: ['ok', 'Aberto'], FECHADO: ['neutro', 'Fechado'], SEM_NEGOCIOS: ['ruim', 'Sem ticks há 15 min'] } as const;

function Indicador({ nome, estado, detalhe, id }: { nome: string; estado: readonly [string, string]; detalhe?: string; id: string }) {
  return <div className="indicador" data-id={id}><span>{nome}</span><strong className={estado[0]}>{estado[1]}</strong>{detalhe && <small>{detalhe}</small>}</div>;
}

export function Painel() {
  const [ambiente, setAmbiente] = useState<Ambiente>(() => lembrado('ambiente') === 'SIMULADO' ? 'SIMULADO' : 'REAL');
  const [ativoPedido, setAtivo] = useState(() => lembrado('ativo')), [vencPedido, setVenc] = useState('');
  const [uso, setUso] = useState<Uso | null>(null);
  const agora = useAgora();
  const m = useMercado(ambiente, ativoPedido, vencPedido, diaSP(agora));
  const simulado = ambiente === 'SIMULADO';

  const ativoLinha = m.linhas?.find(l => l.tipo === 'ATIVO'), spot = precoReferencia(ativoLinha);
  const grade = useMemo(() => montarGrade(m.linhas ?? [], spot), [m.linhas, spot]);
  const coletor = estadoColetor(m.fonte, agora), tick = ultimoTick(m.linhas ?? []);
  const pregao = mercado(agora, tick), encerrado = !simulado && pregao === 'FECHADO';
  const vivo = !encerrado && estaViva(ativoLinha, m.fonte, agora), quando = tick ? dataHora(tick) : '';
  const s = spread(ativoLinha);
  const referencia = s && s.valor >= 0 ? (ativoLinha!.bid! + ativoLinha!.ask!) / 2 : spot;
  const origem = !m.fonte ? 'Sem dados' : simulado ? 'Simulador' : `${m.fonte.fonte} (corretora)`;

  const aviso = simulado || !m.linhas || !tick ? ''
    : coletor !== 'CONECTADO' ? `A coleta está parada. Estes são os últimos preços recebidos, de ${quando}. Não são ofertas atuais.`
    : encerrado ? `Mercado fechado. Dados do último pregão, de ${quando}. Não são ofertas atuais.` : '';

  const trocarAmbiente = (a: Ambiente) => { setAmbiente(a); lembrar('ambiente', a); };

  return (
    <div className="painel">
      <header>
        <h1>Grade de opções</h1>
        <div className="segmento" role="group" aria-label="Origem dos dados">
          {(['REAL', 'SIMULADO'] as const).map(a => (
            <button key={a} type="button" aria-pressed={ambiente === a} onClick={() => trocarAmbiente(a)}>{a === 'REAL' ? 'Real' : 'Simulado'}</button>
          ))}
        </div>
        <button type="button" className="discreto" onClick={async () => setUso(uso ? null : (await consultarUso()).uso)}>Uso</button>
        <button type="button" className="discreto" onClick={() => supabase!.auth.signOut()}>Sair</button>
      </header>

      {simulado && <p className="faixa simulado" role="status"><strong>Simulação.</strong> Preços fictícios, sem relação com o mercado.</p>}
      {aviso && <p className="faixa" role="status">{aviso}</p>}
      {m.erro && <p className="faixa erro" role="alert">{m.erro}</p>}
      {uso && (
        <p className="faixa uso">Banco: {mb(uso.banco_bytes)} de 500 MB · Enviado ao Realtime no mês: {uso.mes_mensagens.toLocaleString('pt-BR')} mensagens,{' '}
          {mb(uso.mes_bytes)}. Cada tela aberta soma uma cópia. Limite gratuito: 2 milhões · Histórico {uso.historico_ativo ? `por minuto, ${uso.retencao_dias} dias` : 'desligado'}</p>
      )}

      <section className="contexto">
        <div className="ativos" role="group" aria-label="Ativo">
          {m.ativos.map(a => <button key={a} type="button" aria-pressed={a === m.ativo} onClick={() => { setAtivo(a); lembrar('ativo', a); }}>{a}</button>)}
        </div>
        {ativoLinha && (
          <div className={vivo ? 'spot' : 'spot parada'}>
            <strong data-campo="spot">{preco(spot)}</strong>
            <span>Bid {preco(ativoLinha.bid)}</span><span>Ask {preco(ativoLinha.ask)}</span>
            <span>Spread {s ? preco(s.valor) : '–'}</span><span>{hora(ativoLinha.tick_em, agora)}</span>
          </div>
        )}
        <div className="indicadores">
          <Indicador id="origem" nome="Origem" estado={[simulado ? 'alerta' : 'neutro', origem]} />
          <Indicador id="coletor" nome="Coletor" estado={COLETOR[coletor]} detalhe={m.fonte ? `há ${idade(agora - Date.parse(m.fonte.recebido_em))}` : undefined} />
          <Indicador id="mercado" nome="Mercado B3" estado={MERCADO[simulado && pregao === 'SEM_NEGOCIOS' ? 'ABERTO' : pregao]} />
          <Indicador id="dados" nome="Último tick" estado={['neutro', tick ? `há ${idade(agora - tick)}` : '–']} />
          <Indicador id="canal" nome="Tempo real" estado={CANAL[m.canal]} />
        </div>
      </section>

      <nav className="vencimentos" aria-label="Vencimento">
        {m.vencimentos.map(v => {
          const d = diasAte(v.vencimento, agora);
          return <button key={v.vencimento} type="button" aria-pressed={v.vencimento === m.vencimento} onClick={() => setVenc(v.vencimento)}>
            {dataCurta(v.vencimento)}<small>{d === 0 ? 'hoje' : d === 1 ? '1 dia' : `${d} dias`}</small></button>;
        })}
      </nav>

      {grade.length ? <Grade grade={grade} spot={spot} referencia={referencia} fonte={m.fonte} agora={agora} encerrado={encerrado} chave={`${ambiente}${m.ativo}${m.vencimento}`} />
        : m.carregando || m.ativo ? <p className="vazio">Carregando…</p>
        : <div className="vazio"><p>{simulado ? 'O simulador ainda não publicou nada.' : 'Nenhuma cotação real foi publicada ainda.'}</p>
            <p>Inicie o coletor no computador com o MetaTrader{simulado ? ', usando a fonte simulador' : ''}.{!simulado && ' Para conhecer a tela, use Simulado.'}</p></div>}
      <footer>Ferramenta de análise. Não envia ordens. Uso pessoal. Coleta validada em pregão com 466 opções em 18/12/2026.</footer>
    </div>
  );
}
