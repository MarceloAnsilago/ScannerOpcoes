// Confere permissoes e Realtime no projeto Supabase configurado no .env da raiz. Publica apenas SIMULADO.
// Uso: node dev/validar_supabase.mjs   (precisa tambem de LEITOR_EMAIL e LEITOR_SENHA no .env)
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const arquivo = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(arquivo)) process.loadEnvFile(arquivo);
const E = process.env, faltam = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'LEITOR_EMAIL', 'LEITOR_SENHA', 'COLETOR_EMAIL', 'COLETOR_SENHA'].filter(n => !E[n]);
if (faltam.length) { console.error('Faltam no .env:', faltam.join(', ')); process.exit(2); }

const novo = () => createClient(E.SUPABASE_URL, E.SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
const entrar = async (email, password) => {
  const c = novo(), { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`login ${error.code}`);
  await c.realtime.setAuth();
  return c;
};
let falhas = 0;
const conferir = (nome, certo, detalhe = '') => { falhas += !certo; console.log(certo ? 'ok   ' : 'FALHA', nome, detalhe); };
const anonimo = novo(), leitor = await entrar(E.LEITOR_EMAIL, E.LEITOR_SENHA), coletor = await entrar(E.COLETOR_EMAIL, E.COLETOR_SENHA);

const TABELAS = ['instrumento', 'cotacao_atual', 'cotacao_minuto', 'fonte_estado', 'grade', 'vencimento'];
const sessao = Date.now(), simbolo = 'SIMVALIDACAO';
const lote = seq => ({ versao: 2, fonte: { coletor: 'simulador', fonte: 'SIMULADOR', sessao, pulso: seq, conectado: false, ultima_leitura_em: null, simbolos: 0 },
  cotacoes: [{ simbolo, sessao, seq, bid: seq, ask: seq + 1, ultimo: seq, volume_ultimo: 1, tick_em: new Date().toISOString(), lida_em: new Date().toISOString(), oferta: 'COMPRA_E_VENDA' }] });
const publicar = (c, l) => c.rpc('publicar_lote', { p_lote: l });

for (const t of TABELAS) {
  const a = await anonimo.from(t).select('*').limit(1), c = await coletor.from(t).select('*').limit(1), l = await leitor.from(t).select('*').limit(1);
  conferir(`leitura ${t}: anonimo recusado, coletor sem linhas, leitor permitido`, !!a.error && !c.error && c.data.length === 0 && !l.error);
}
for (const [nome, c] of [['anonimo', anonimo], ['leitor', leitor], ['coletor', coletor]]) {
  const r = await Promise.all([c.from('cotacao_atual').insert({ ambiente: 'REAL', simbolo: 'X', sessao: 1, seq: 1, lida_em: new Date().toISOString(), oferta: '' }),
    c.from('cotacao_atual').update({ bid: 1 }).eq('simbolo', 'X'), c.from('cotacao_atual').delete().eq('simbolo', 'X'), c.from('instrumento').delete().eq('simbolo', 'X')]);
  conferir(`escrita direta recusada: ${nome}`, r.every(x => x.error));
}
for (const [nome, c] of [['anonimo', anonimo], ['leitor', leitor]]) conferir(`publicacao recusada: ${nome}`, !!(await publicar(c, lote(1))).error);
conferir('esquema privado fora da API', !!(await leitor.schema('privado').from('coletor').select('*')).error);
const trocado = lote(1); trocado.fonte.coletor = 'mt5';
conferir('simulador nao publica como REAL', !!(await publicar(coletor, trocado)).error);

const ouvir = (c, aoReceber = () => {}, privado = true) => new Promise(r => {
  const canal = c.channel('cotacoes:SIMULADO:VALIDACAO', { config: { private: privado } });
  canal.on('broadcast', { event: 'cotacoes' }, m => aoReceber(m.payload));
  const t = setTimeout(() => r({ estado: 'TEMPO', canal }), 12_000);
  canal.subscribe(estado => { clearTimeout(t); r({ estado, canal }); });
});
conferir('canal recusado: anonimo', (await ouvir(anonimo)).estado !== 'SUBSCRIBED');
conferir('canais publicos desligados', (await ouvir(novo(), undefined, false)).estado !== 'SUBSCRIBED', 'Realtime > Settings > Allow public access');
conferir('canal recusado: coletor', (await ouvir(coletor)).estado !== 'SUBSCRIBED');
const recebidas = [], { estado } = await ouvir(leitor, p => recebidas.push({ p, em: Date.now() }));
conferir('canal aceito: leitor', estado === 'SUBSCRIBED', estado);

const cat = await coletor.rpc('publicar_catalogo', { p_coletor: 'simulador', p_itens: [{ simbolo, ativo: 'VALIDACAO', tipo: 'ATIVO' }] });
conferir('coletor publica catalogo', !cat.error, cat.error?.message);
const tempos = [];
for (let seq = 1; seq <= 5; seq++) {
  const t0 = Date.now(), r = await publicar(coletor, lote(seq));
  if (r.error) conferir('coletor publica lote', false, r.error.message);
  for (let i = 0; i < 100 && !recebidas.some(x => x.p.cotacoes[0].seq === seq); i++) await new Promise(x => setTimeout(x, 50));
  const m = recebidas.find(x => x.p.cotacoes[0].seq === seq);
  if (m) tempos.push(m.em - t0);
}
conferir('Realtime entregou 5 de 5 lotes', tempos.length === 5, `ms da publicacao a tela: ${tempos.join(', ')}`);
const repetido = await publicar(coletor, lote(5)), atrasado = await publicar(coletor, lote(2));
await new Promise(r => setTimeout(r, 2000));
const { data: final } = await leitor.from('cotacao_atual').select('seq').eq('simbolo', simbolo);
conferir('repetido e atrasado ignorados', repetido.data?.aceitas === 0 && atrasado.data?.aceitas === 0 && recebidas.length === 5 && final?.[0]?.seq === 5);
// Um segundo cliente do leitor tenta transmitir; o primeiro, que esta ouvindo, nao pode receber.
const outro = await ouvir(await entrar(E.LEITOR_EMAIL, E.LEITOR_SENHA));
await outro.canal.send({ type: 'broadcast', event: 'cotacoes', payload: { falso: true } });
await new Promise(r => setTimeout(r, 1500));
conferir('leitor nao consegue transmitir', outro.estado === 'SUBSCRIBED' && recebidas.length === 5);

const ajustes = await fetch(`${E.SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: E.SUPABASE_PUBLISHABLE_KEY } }).then(r => r.ok ? r.json() : null);
conferir('cadastro publico desligado', ajustes?.disable_signup === true, ajustes?.disable_signup === true ? '' : 'desligue em Authentication > Sign In / Providers');
console.log(falhas ? `${falhas} falha(s)` : 'Tudo certo');
process.exit(falhas ? 1 : 0);
