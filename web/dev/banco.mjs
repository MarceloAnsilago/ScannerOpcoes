// PostgreSQL local (PGlite) com o esquema real e substitutos minimos de auth e realtime.
// Serve so para desenvolvimento e testes: nao substitui a validacao no Supabase.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

export const LEITOR = '00000000-0000-0000-0000-000000000001';
export const COLETOR = '00000000-0000-0000-0000-000000000002';
export const INTRUSO = '00000000-0000-0000-0000-000000000003';

export const ESQUEMA = readFileSync(new URL('../../sql/001_esquema.sql', import.meta.url), 'utf8');

export async function criarBanco() {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated;
    create schema auth; grant usage on schema auth to anon, authenticated;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('teste.uid', true), '')::uuid $$;
    create schema realtime; grant usage on schema realtime to anon, authenticated;
    create table realtime.messages (id bigserial primary key, topic text, extension text, event text, payload jsonb, private boolean);
    alter table realtime.messages enable row level security;
    grant select, insert on realtime.messages to anon, authenticated;
    create function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
      language sql security definer as $$ insert into realtime.messages (topic, extension, event, payload, private) values ($3, 'broadcast', $2, $1, $4) $$;
    insert into auth.users values ('${LEITOR}', 'leitor@teste.local'), ('${COLETOR}', 'coletor@teste.local'), ('${INTRUSO}', 'intruso@teste.local');`);
  await db.exec(ESQUEMA);
  const usuarios = readFileSync(new URL('../../sql/002_usuarios.sql', import.meta.url), 'utf8')
    .replace('TROQUE-PELO-SEU-EMAIL', 'leitor@teste.local').replace('TROQUE-PELO-EMAIL-DO-COLETOR', 'coletor@teste.local');
  await db.exec(usuarios);
  return db;
}

/** Executa como um papel do Supabase, em transacao propria. */
export const como = (db, uid, papel, sql, p = [], topico = '') => db.transaction(async tx => {
  await tx.query(`select set_config('teste.uid', $1, true), set_config('realtime.topic', $2, true)`, [uid ?? '', topico]);
  await tx.exec(`set local role ${papel}`);
  return (await tx.query(sql, p)).rows;
});

/** O Realtime decide a entrada em canal privado testando a politica de SELECT em realtime.messages. */
export async function podeOuvir(db, uid, papel, topico) {
  const { rows: [{ id }] } = await db.query(
    `insert into realtime.messages (topic, extension, private) values ($1, 'broadcast', true) returning id`, [topico]);
  try { return (await como(db, uid, papel, 'select 1 from realtime.messages where id = $1', [id], topico)).length === 1; }
  finally { await db.query('delete from realtime.messages where id = $1', [id]); }
}
