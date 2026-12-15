import { createClient, type RealtimeChannel } from '@supabase/supabase-js';
import { useEffect, useMemo, useState } from 'react';
import { aplicar, combinar, fonteMaisNova, type Ambiente, type Cotacao, type Fonte, type Linha } from './dominio';

const url = import.meta.env.VITE_SUPABASE_URL, chave = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
export const supabase = url && chave ? createClient(url, chave, { auth: { storageKey: 'grade-opcoes' } }) : null;

export interface EstadoFonte extends Fonte { coletor: string; fonte: string; ultima_leitura_em: string | null; simbolos: number }
export interface Vencimento { ativo: string; vencimento: string; opcoes: number }
export interface Uso { banco_bytes: number; mes_mensagens: number; mes_bytes: number; mes_lotes: number; historico_ativo: boolean; retencao_dias: number }
export type Canal = 'CONECTANDO' | 'AO_VIVO' | 'RECONECTANDO';

/** Diferenca entre o relogio do servidor e o do aparelho, para calcular idades corretamente. */
async function medirDesvio(): Promise<number> {
  const t0 = Date.now(), { data } = await supabase!.rpc('hora_servidor');
  return data ? Date.parse(data) - (t0 + Date.now()) / 2 : 0;
}

export async function consultarUso(): Promise<{ uso: Uso | null; negado: boolean }> {
  const { data, error } = await supabase!.rpc('consultar_uso');
  return { uso: data, negado: error?.code === '42501' };
}

/** Relogio que avanca a cada segundo, corrigido pelo servidor. */
export function useAgora(): number {
  const [desvio, setDesvio] = useState(0), [agora, setAgora] = useState(Date.now);
  useEffect(() => {
    medirDesvio().then(setDesvio);
    const t = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return agora + desvio;
}

// Trocar de canal em sequencia: abrir o mesmo topico enquanto o antigo fecha derrubaria o novo.
let trocas: Promise<unknown> = Promise.resolve();

export function useMercado(ambiente: Ambiente, ativoPedido: string, vencimentoPedido: string, hoje: string) {
  const [recarga, setRecarga] = useState(0);
  const [catalogo, setCatalogo] = useState<{ ambiente: Ambiente; itens: Vencimento[] } | null>(null);
  const [carga, setCarga] = useState<{ chave: string; linhas: Linha[] } | null>(null);
  const [vivas, setVivas] = useState<{ topico: string; mapa: ReadonlyMap<string, Cotacao> }>({ topico: '', mapa: new Map() });
  const [fontes, setFontes] = useState<Partial<Record<Ambiente, EstadoFonte>>>({});
  const [canal, setCanal] = useState<Canal>('CONECTANDO');
  const [erro, setErro] = useState('');

  const itens = catalogo?.ambiente === ambiente ? catalogo.itens : null;
  const validos = (itens ?? []).filter(v => v.vencimento >= hoje);
  const ativos = [...new Set(validos.map(v => v.ativo))].sort();
  const ativo = ativos.includes(ativoPedido) ? ativoPedido : ativos[0] ?? '';
  const vencimentos = validos.filter(v => v.ativo === ativo).sort((a, b) => a.vencimento.localeCompare(b.vencimento));
  const vencimento = vencimentos.some(v => v.vencimento === vencimentoPedido) ? vencimentoPedido : vencimentos[0]?.vencimento ?? '';
  const topico = ativo && `cotacoes:${ambiente}:${ativo}`, chave = `${topico}:${vencimento}`;

  // Catalogo e estado do coletor. A consulta periodica detecta silencio mesmo sem mensagens.
  useEffect(() => {
    let valido = true;
    const estado = async () => {
      const { data, error } = await supabase!.from('fonte_estado').select('*').eq('ambiente', ambiente);
      if (!valido) return;
      setErro(error ? 'Sem conexão com o servidor. Tentando de novo.' : '');
      if (data?.[0]) setFontes(f => ({ ...f, [ambiente]: fonteMaisNova(f[ambiente] ?? null, data[0]) as EstadoFonte }));
    };
    const vencs = async () => {
      const { data } = await supabase!.from('vencimento').select('*').eq('ambiente', ambiente);
      if (valido && data) setCatalogo({ ambiente, itens: data });
    };
    estado(); vencs();
    const a = setInterval(estado, 15_000), b = setInterval(vencs, 30_000);
    return () => { valido = false; clearInterval(a); clearInterval(b); };
  }, [ambiente, recarga]);

  // Canal privado do ativo. Cada (re)conexao dispara nova carga, que cobre o que se perdeu.
  useEffect(() => {
    if (!topico) return;
    let valido = true, c: RealtimeChannel | undefined;
    setCanal('CONECTANDO');
    setVivas({ topico, mapa: new Map() });
    trocas = trocas.then(async () => {
      if (!valido) return;
      await supabase!.realtime.setAuth();
      if (!valido) return;
      c = supabase!.channel(topico, { config: { private: true } })
        .on('broadcast', { event: 'cotacoes' }, ({ payload }) => {
          if (!valido || payload.ambiente !== ambiente) return;
          setVivas(v => {
            const mapa = aplicar(v.mapa, payload.cotacoes);
            return mapa === v.mapa ? v : { topico, mapa };
          });
          setFontes(f => {
            const antes = f[ambiente], nova = fonteMaisNova(antes ?? null, payload.fonte);
            return nova === antes || !antes ? f : { ...f, [ambiente]: { ...antes, ...nova } };
          });
        })
        .subscribe(estado => {
          if (!valido) return;
          setCanal(estado === 'SUBSCRIBED' ? 'AO_VIVO' : 'RECONECTANDO');
          if (estado === 'SUBSCRIBED') setRecarga(n => n + 1);
        });
    });
    return () => {
      valido = false;
      trocas = trocas.then(() => c && supabase!.removeChannel(c)).catch(() => {});
    };
  }, [topico, ambiente]);

  // Carga inicial do vencimento escolhido, mais a cotacao do ativo.
  useEffect(() => {
    if (!vencimento) return;
    let valido = true;
    const grade = () => supabase!.from('grade').select('*').eq('ambiente', ambiente).eq('ativo', ativo);
    Promise.all([grade().eq('tipo', 'ATIVO'), grade().eq('vencimento', vencimento)]).then(([a, o]) => {
      if (!valido) return;
      if (a.error || o.error) setErro('Não foi possível carregar a grade. Tentando de novo.');
      else setCarga({ chave, linhas: [...a.data, ...o.data] });
    });
    return () => { valido = false; };
  }, [chave, recarga]);

  // Sem Realtime, consulta a cada 15 s. Ao voltar para a aba, recarrega.
  useEffect(() => {
    const t = canal === 'AO_VIVO' ? undefined : setInterval(() => setRecarga(n => n + 1), 15_000);
    const voltar = () => document.visibilityState === 'visible' && setRecarga(n => n + 1);
    document.addEventListener('visibilitychange', voltar);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', voltar); };
  }, [canal]);

  const linhas = useMemo(() => carga?.chave !== chave ? null
    : vivas.topico === topico ? combinar(carga.linhas, vivas.mapa) : carga.linhas, [carga, vivas, chave, topico]);
  return { ativos, ativo, vencimentos, vencimento, linhas, fonte: fontes[ambiente] ?? null, canal, erro, carregando: !itens };
}
