// Testa o esquema, a idempotencia e as permissoes em PostgreSQL local. Uso: npm run test:sql
import assert from 'node:assert/strict';
import { COLETOR, ESQUEMA, INTRUSO, LEITOR, como, criarBanco, podeOuvir } from './banco.mjs';

const db = await criarBanco();
const q = (simbolo, seq, bid, sessao = 10) => ({ simbolo, sessao, seq, bid, ask: bid && bid + 0.1, ultimo: 1, volume_ultimo: 100,
  tick_em: '2026-12-16T13:00:00.000Z', lida_em: '2026-12-16T13:00:01.000Z', oferta: bid ? 'COMPRA_E_VENDA' : 'SEM_OFERTA' });
const lote = (cotacoes, pulso = 1, fonte = {}) => ({ versao: 2, cotacoes, fonte: { coletor: 'simulador', fonte: 'SIMULADOR',
  sessao: 10, pulso, conectado: true, ultima_leitura_em: '2026-12-16T13:00:01.000Z', simbolos: 2, ...fonte } });
const publicar = async (l, uid = COLETOR, papel = 'authenticated') =>
  (await como(db, uid, papel, 'select public.publicar_lote($1::jsonb) r', [JSON.stringify(l)]))[0].r;
const atual = async (s, a = 'SIMULADO') => (await db.query('select * from public.cotacao_atual where simbolo=$1 and ambiente=$2', [s, a])).rows[0];
const contar = async t => (await db.query(`select count(*)::int n from ${t}`)).rows[0].n;
const CATALOGO = JSON.stringify([{ simbolo: 'PETR4', ativo: 'PETR4', tipo: 'ATIVO' },
  { simbolo: 'PETRL390', ativo: 'PETR4', tipo: 'CALL', strike: 39, vencimento: '2030-12-18', estilo: 'EUROPEIA' },
  { simbolo: 'VALEX550', ativo: 'VALE3', tipo: 'PUT', strike: 55, vencimento: '2030-12-18', estilo: 'EUROPEIA' }]);
const catalogo = (c, uid = COLETOR) => como(db, uid, 'authenticated', 'select public.publicar_catalogo($1, $2::jsonb) n', [c, CATALOGO]);
const TABELAS = ['instrumento', 'cotacao_atual', 'cotacao_minuto', 'fonte_estado', 'grade', 'vencimento'];

const casos = {
  'recusa projeto que ja tem tabelas': async () => {
    await assert.rejects(db.exec(ESQUEMA), /nao esta vazio/); await db.exec('rollback');
  },
  'catalogo idempotente': async () => {
    assert.equal((await catalogo('simulador'))[0].n, 3); assert.equal((await catalogo('simulador'))[0].n, 0);
  },
  'publica e transmite uma mensagem privada por ativo': async () => {
    assert.deepEqual(await publicar(lote([q('PETR4', 1, 39), q('PETRL390', 1, 1), q('VALEX550', 1, 2)])), { aceitas: 3, ignoradas: 0, desconhecidas: [] });
    const e = (await db.query(`select topic, private, jsonb_array_length(payload->'cotacoes') n from realtime.messages order by 1`)).rows;
    assert.deepEqual(e, [{ topic: 'cotacoes:SIMULADO:PETR4', private: true, n: 2 }, { topic: 'cotacoes:SIMULADO:VALE3', private: true, n: 1 }]);
  },
  'reenvio nao duplica nem retransmite': async () => {
    await db.exec('delete from realtime.messages');
    assert.equal((await publicar(lote([q('PETR4', 1, 39), q('PETRL390', 1, 1)]))).aceitas, 0);
    assert.equal(await contar('realtime.messages'), 0);
  },
  'fora de ordem e repetida no mesmo lote': async () => {
    await publicar(lote([q('PETRL390', 5, 1.5), q('PETRL390', 4, 1.4)], 2));
    await publicar(lote([q('PETRL390', 3, 1.3)], 3));
    assert.equal(Number((await atual('PETRL390')).bid), 1.5);
  },
  'nova sessao vence seq menor': async () => {
    await publicar(lote([q('PETRL390', 1, 2, 11)], 4)); assert.equal(Number((await atual('PETRL390')).bid), 2);
  },
  'retirada de oferta vira null': async () => {
    await publicar(lote([q('PETRL390', 2, null, 11)], 5));
    const a = await atual('PETRL390'); assert.equal(a.bid, null); assert.equal(a.oferta, 'SEM_OFERTA');
  },
  'simbolo desconhecido nao trava o lote': async () => {
    const r = await publicar(lote([q('XXXX', 1, 1), q('VALEX550', 2, 3)], 6));
    assert.deepEqual([r.aceitas, r.desconhecidas], [1, ['XXXX']]);
  },
  'estado da fonte nao retrocede': async () => {
    await publicar(lote([], 20)); await publicar(lote([], 19, { conectado: false }));
    const f = (await db.query('select * from public.fonte_estado')).rows[0];
    assert.equal(f.conectado, true); assert.equal(Number(f.pulso), 20);
  },
  'real e simulado nao se misturam': async () => {
    await assert.rejects(publicar(lote([], 1, { coletor: 'mt5' })), /incompativel/);
    await assert.rejects(publicar(lote([], 1, { fonte: 'MT5' })), /incompativel/);
    await catalogo('mt5');
    await publicar(lote([q('PETR4', 1, 77)], 1, { coletor: 'mt5', fonte: 'MT5' }));
    assert.equal(Number((await atual('PETR4')).bid), 39);
    assert.equal(Number((await atual('PETR4', 'REAL')).bid), 77);
  },
  'leitor le tudo e nao escreve': async () => {
    for (const t of TABELAS.filter(t => t !== 'cotacao_minuto')) assert.ok((await como(db, LEITOR, 'authenticated', `select * from public.${t}`)).length, t);
    for (const sql of ['delete from public.cotacao_atual', 'update public.cotacao_atual set bid = 1', `insert into public.fonte_estado values ('REAL','x','x',1,1,true,null,1)`,
      'select * from privado.coletor', 'select * from privado.leitor', 'select privado.manutencao()', `insert into realtime.messages (topic, extension) values ('cotacoes:REAL:PETR4','broadcast')`])
      await assert.rejects(como(db, LEITOR, 'authenticated', sql), /permission denied|row-level security/, sql);
    await assert.rejects(publicar(lote([]), LEITOR), /nao autorizado/);
    await assert.rejects(catalogo('simulador', LEITOR), /nao autorizado/);
  },
  'autenticado fora da lista nao ve nada': async () => {
    for (const uid of [INTRUSO, COLETOR]) {
      for (const t of TABELAS) assert.equal((await como(db, uid, 'authenticated', `select * from public.${t}`)).length, 0, t);
      await assert.rejects(como(db, uid, 'authenticated', 'select public.consultar_uso()'), /acesso negado/);
      assert.equal(await podeOuvir(db, uid, 'authenticated', 'cotacoes:REAL:PETR4'), false);
    }
    await assert.rejects(publicar(lote([]), INTRUSO), /nao autorizado/);
  },
  'anonimo e recusado': async () => {
    for (const t of TABELAS) await assert.rejects(como(db, '', 'anon', `select * from public.${t}`), /permission denied/);
    for (const f of ['consultar_uso()', 'hora_servidor()']) await assert.rejects(como(db, '', 'anon', `select public.${f}`), /permission denied/);
    await assert.rejects(publicar(lote([]), '', 'anon'), /permission denied/);
    assert.equal(await podeOuvir(db, '', 'anon', 'cotacoes:REAL:PETR4'), false);
  },
  'canal privado so para leitor e so cotacoes': async () => {
    assert.equal(await podeOuvir(db, LEITOR, 'authenticated', 'cotacoes:REAL:PETR4'), true);
    assert.equal(await podeOuvir(db, LEITOR, 'authenticated', 'outro:canal'), false);
  },
  'contrato e limites': async () => {
    await assert.rejects(publicar({ ...lote([]), versao: 1 }), /versao/);
    await assert.rejects(publicar(lote(Array.from({ length: 501 }, (_, i) => q('PETR4', i + 9, 1)))), /500/);
  },
  'historico desligado por padrao, por minuto quando ligado, com retencao': async () => {
    assert.equal(await contar('public.cotacao_minuto'), 0);
    await db.exec('update privado.config set historico_ativo = true');
    await publicar(lote([q('PETR4', 50, 40)], 30)); await publicar(lote([q('PETR4', 51, 41)], 31));
    assert.equal(await contar('public.cotacao_minuto'), 1);
    await db.exec(`update public.cotacao_minuto set minuto = now() - interval '30 days'`);
    await publicar(lote([], 500));
    assert.equal(await contar('public.cotacao_minuto'), 0);
  },
  'uso e contabilizado': async () => {
    const u = (await como(db, LEITOR, 'authenticated', 'select public.consultar_uso() u'))[0].u;
    assert.ok(u.mes_mensagens >= 5 && u.mes_bytes > 0 && u.banco_bytes > 0);
  },
};
for (const [nome, f] of Object.entries(casos)) { await f(); console.log('ok -', nome); }
console.log(Object.keys(casos).length, 'casos ok;', (await db.query('select version() v')).rows[0].v.split(' on ')[0]);
