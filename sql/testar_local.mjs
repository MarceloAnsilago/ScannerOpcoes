// Testa o esquema em PostgreSQL local (PGlite), com substitutos minimos de auth e realtime.
// Uso: PGLITE=<caminho de @electric-sql/pglite/dist/index.js> node sql/testar_local.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(pathToFileURL(process.env.PGLITE).href);
const db = new PGlite();
const DONO = '00000000-0000-0000-0000-000000000001', OUTRO = '00000000-0000-0000-0000-000000000002';
await db.exec(`create role anon; create role authenticated;
  create schema auth; grant usage on schema auth to authenticated;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('teste.uid', true), '')::uuid$$;
  create schema realtime; create table realtime.enviadas(topico text, dados jsonb);
  create function realtime.send(jsonb, text, text, boolean) returns void language sql as $$insert into realtime.enviadas values ($3, $1)$$;`);
await db.exec(readFileSync(new URL('./001_esquema_preliminar.sql', import.meta.url), 'utf8'));
await db.query(`insert into privado.coletor values ('vps', $1)`, [DONO]);
const como = async (uid, papel, sql, p = []) => {
  await db.exec(`select set_config('teste.uid', '${uid}', false); set role ${papel}`);
  try { return (await db.query(sql, p)).rows; } finally { await db.exec('reset role'); }
};
const q = (simbolo, seq, bid, sessao = 10) => ({ simbolo, sessao, seq, bid, ask: bid && bid + 0.1, ultimo: 1, volume_ultimo: 100,
  tick_em: '2026-12-16T13:00:00.000Z', lida_em: '2026-12-16T13:00:01.000Z', oferta: bid ? 'COMPRA_E_VENDA' : 'SEM_OFERTA' });
const lote = (cotacoes, historico = cotacoes, pulso = 1, extra = {}) => ({ versao: 1, cotacoes, historico, fonte: { coletor: 'vps', fonte: 'SIMULADOR',
  sessao: 10, pulso, conectado: true, ultima_leitura_em: '2026-12-16T13:00:01.000Z', simbolos: 2, descartadas: 0 }, ...extra });
const publicar = async (l, uid = DONO, papel = 'authenticated') => (await como(uid, papel, 'select public.publicar_lote($1::jsonb) r', [JSON.stringify(l)]))[0].r;
const atual = async s => (await db.query('select * from public.cotacao_atual where simbolo=$1', [s])).rows[0];
const casos = {
  'catalogo idempotente': async () => {
    const c = JSON.stringify([{ simbolo: 'PETR4', ativo: 'PETR4', tipo: 'ATIVO' },
      { simbolo: 'PETRL390', ativo: 'PETR4', tipo: 'CALL', strike: 39, vencimento: '2026-12-18', estilo: 'EUROPEIA' },
      { simbolo: 'VALEX550', ativo: 'VALE3', tipo: 'PUT', strike: 55, vencimento: '2026-12-18', estilo: 'EUROPEIA' }]);
    const r = () => como(DONO, 'authenticated', `select public.publicar_catalogo('vps', $1::jsonb) n`, [c]);
    assert.equal((await r())[0].n, 3); assert.equal((await r())[0].n, 0);
  },
  'publica e transmite uma mensagem por ativo': async () => {
    assert.deepEqual(await publicar(lote([q('PETR4', 1, 39), q('PETRL390', 1, 1), q('VALEX550', 1, 2)])), { aceitas: 3, ignoradas: 0, desconhecidas: [] });
    const e = (await db.query('select topico, jsonb_array_length(dados->$1) n from realtime.enviadas order by 1', ['cotacoes'])).rows;
    assert.deepEqual(e, [{ topico: 'cotacoes:PETR4', n: 2 }, { topico: 'cotacoes:VALE3', n: 1 }]);
  },
  'reenvio nao duplica nem retransmite': async () => {
    await db.exec('delete from realtime.enviadas');
    assert.equal((await publicar(lote([q('PETR4', 1, 39), q('PETRL390', 1, 1)]))).aceitas, 0);
    assert.equal((await db.query('select count(*)::int n from public.cotacao_historico')).rows[0].n, 3);
    assert.equal((await db.query('select count(*)::int n from realtime.enviadas')).rows[0].n, 0);
  },
  'fora de ordem e repetida no mesmo lote': async () => {
    await publicar(lote([q('PETRL390', 5, 1.5), q('PETRL390', 4, 1.4)], [], 2));
    await publicar(lote([q('PETRL390', 3, 1.3)], [q('PETRL390', 3, 1.3)], 3));
    assert.equal(Number((await atual('PETRL390')).bid), 1.5);
    assert.equal((await db.query(`select count(*)::int n from public.cotacao_historico where simbolo='PETRL390'`)).rows[0].n, 2);
  },
  'nova sessao vence seq menor': async () => {
    await publicar(lote([q('PETRL390', 1, 2, 11)], [], 4)); assert.equal(Number((await atual('PETRL390')).bid), 2);
  },
  'retirada de oferta vira null': async () => {
    await publicar(lote([q('PETRL390', 2, null, 11)], [], 5)); const a = await atual('PETRL390');
    assert.equal(a.bid, null); assert.equal(a.oferta, 'SEM_OFERTA');
  },
  'simbolo desconhecido nao trava o lote': async () => {
    const r = await publicar(lote([q('XXXX', 1, 1), q('VALEX550', 2, 3)], undefined, 6));
    assert.deepEqual([r.aceitas, r.desconhecidas], [1, ['XXXX']]);
  },
  'estado da fonte nao retrocede': async () => {
    await publicar(lote([], [], 20)); const velho = lote([], [], 19); velho.fonte.conectado = false; await publicar(velho);
    const f = (await db.query('select * from public.fonte_estado')).rows[0]; assert.equal(f.conectado, true); assert.equal(Number(f.pulso), 20);
  },
  'permissoes': async () => {
    await assert.rejects(publicar(lote([]), OUTRO), /nao autorizado/);
    await assert.rejects(publicar(lote([]), '', 'anon'), /permission denied/);
    await assert.rejects(como(DONO, 'anon', 'select * from public.cotacao_atual'), /permission denied/);
    await assert.rejects(como(DONO, 'authenticated', 'delete from public.cotacao_atual'), /permission denied/);
    await assert.rejects(como(DONO, 'authenticated', 'select * from privado.coletor'), /permission denied/);
    await assert.rejects(como(DONO, 'authenticated', 'select privado.limpar_historico(1)'), /permission denied/);
    assert.equal((await como(OUTRO, 'authenticated', 'select * from public.cotacao_atual')).length, 3);
  },
  'contrato e limites': async () => {
    await assert.rejects(publicar(lote([], [], 1, { versao: 2 })), /versao/);
    await assert.rejects(publicar(lote(Array.from({ length: 501 }, (_, i) => q('PETR4', i + 9, 1)))), /500/);
  },
  'retencao': async () => {
    assert.ok((await db.query(`select privado.limpar_historico(36500) n`)).rows[0].n == 0);
  },
};
for (const [nome, f] of Object.entries(casos)) { await f(); console.log('ok -', nome); }
// Tamanho por linha, para estimar o plano gratuito.
await db.exec(`insert into public.cotacao_historico select 'PETRL390', 99, g, 1.23, 1.25, 1.24, 100, now(), now() from generate_series(1,50000) g`);
console.log('bytes por linha de historico (com indices):', Number((await db.query(`select pg_total_relation_size('public.cotacao_historico')/50000.0 b`)).rows[0].b).toFixed(0));
console.log(JSON.stringify((await db.query('select version() v')).rows[0]));
