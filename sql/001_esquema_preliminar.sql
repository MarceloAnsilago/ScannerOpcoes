-- PRELIMINAR: nao aplicado em nenhum banco remoto. Testado apenas em PostgreSQL local.
-- Destino sugerido: projeto Supabase proprio, separado do projeto de Long & Short.
begin;

create schema privado;
revoke all on schema privado from public;

-- Vincula um usuario do Supabase Auth a um coletor. Preenchida manualmente pelo dono.
create table privado.coletor (
  id text primary key,
  usuario uuid not null unique
);

create table public.instrumento (
  simbolo text primary key,
  ativo text not null,
  tipo text not null check (tipo in ('ATIVO', 'CALL', 'PUT')),
  strike numeric(14, 4) check (strike > 0),
  vencimento date,
  estilo text check (estilo in ('EUROPEIA', 'AMERICANA')),
  atualizado_em timestamptz not null default now(),
  check ((tipo = 'ATIVO') = (strike is null and vencimento is null))
);
create index on public.instrumento (ativo, vencimento, strike);

-- Uma linha por simbolo. (sessao, seq) decide o que e mais novo; null = ausente, nunca zero.
create table public.cotacao_atual (
  simbolo text primary key references public.instrumento on delete cascade,
  sessao bigint not null,
  seq bigint not null,
  bid numeric(14, 4) check (bid > 0),
  ask numeric(14, 4) check (ask > 0),
  ultimo numeric(14, 4) check (ultimo > 0),
  volume_ultimo numeric(18, 2),
  tick_em timestamptz,
  lida_em timestamptz not null,
  oferta text not null,
  recebida_em timestamptz not null default now()
) with (fillfactor = 70);

create table public.cotacao_historico (
  simbolo text not null references public.instrumento on delete cascade,
  sessao bigint not null,
  seq bigint not null,
  bid numeric(14, 4),
  ask numeric(14, 4),
  ultimo numeric(14, 4),
  volume_ultimo numeric(18, 2),
  tick_em timestamptz,
  lida_em timestamptz not null,
  primary key (simbolo, sessao, seq)
);
create index on public.cotacao_historico using brin (lida_em);

-- A tela so pode tratar cotacoes como vivas se este registro estiver recente e conectado.
create table public.fonte_estado (
  coletor text primary key,
  fonte text not null,
  sessao bigint not null,
  pulso bigint not null,
  conectado boolean not null,
  ultima_leitura_em timestamptz,
  simbolos int not null,
  descartadas bigint not null,
  recebido_em timestamptz not null default now()
);

alter table privado.coletor enable row level security;
alter table public.instrumento enable row level security;
alter table public.cotacao_atual enable row level security;
alter table public.cotacao_historico enable row level security;
alter table public.fonte_estado enable row level security;

-- Leitura so para usuario autenticado; escrita direta para ninguem.
revoke all on public.instrumento, public.cotacao_atual, public.cotacao_historico, public.fonte_estado from anon, authenticated;
grant select on public.instrumento, public.cotacao_atual, public.cotacao_historico, public.fonte_estado to authenticated;
create policy leitura on public.instrumento for select to authenticated using (true);
create policy leitura on public.cotacao_atual for select to authenticated using (true);
create policy leitura on public.cotacao_historico for select to authenticated using (true);
create policy leitura on public.fonte_estado for select to authenticated using (true);

create function privado.exigir_coletor(p_id text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from privado.coletor c where c.id = p_id and c.usuario = auth.uid()) then
    raise exception 'coletor nao autorizado' using errcode = '42501';
  end if;
end $$;

create function public.publicar_catalogo(p_coletor text, p_itens jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform privado.exigir_coletor(p_coletor);
  if jsonb_array_length(p_itens) > 1000 then
    raise exception 'catalogo acima de 1000 itens' using errcode = '22023';
  end if;
  insert into public.instrumento as i (simbolo, ativo, tipo, strike, vencimento, estilo)
  select distinct on (x.simbolo) x.simbolo, x.ativo, x.tipo, x.strike, x.vencimento, x.estilo
  from jsonb_to_recordset(p_itens) as x(simbolo text, ativo text, tipo text, strike numeric, vencimento date, estilo text)
  order by x.simbolo
  on conflict (simbolo) do update set ativo = excluded.ativo, tipo = excluded.tipo, strike = excluded.strike,
    vencimento = excluded.vencimento, estilo = excluded.estilo, atualizado_em = now()
  where (i.ativo, i.tipo, i.strike, i.vencimento, i.estilo)
    is distinct from (excluded.ativo, excluded.tipo, excluded.strike, excluded.vencimento, excluded.estilo);
  get diagnostics n = row_count;
  return n;
end $$;

-- Idempotente: o mesmo lote pode chegar varias vezes e em qualquer ordem.
create function public.publicar_lote(p_lote jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  f jsonb := p_lote -> 'fonte';
  v_aceitas jsonb;
  v_desconhecidas jsonb;
  g record;
begin
  if (p_lote ->> 'versao')::int is distinct from 1 then
    raise exception 'versao de contrato nao suportada' using errcode = '22023';
  end if;
  if jsonb_array_length(p_lote -> 'cotacoes') > 500 or jsonb_array_length(p_lote -> 'historico') > 500 then
    raise exception 'lote acima de 500 itens' using errcode = '22023';
  end if;
  perform privado.exigir_coletor(f ->> 'coletor');

  insert into public.fonte_estado as e (coletor, fonte, sessao, pulso, conectado, ultima_leitura_em, simbolos, descartadas)
  values (f ->> 'coletor', f ->> 'fonte', (f ->> 'sessao')::bigint, (f ->> 'pulso')::bigint, (f ->> 'conectado')::boolean,
          (f ->> 'ultima_leitura_em')::timestamptz, (f ->> 'simbolos')::int, (f ->> 'descartadas')::bigint)
  on conflict (coletor) do update set fonte = excluded.fonte, sessao = excluded.sessao, pulso = excluded.pulso,
    conectado = excluded.conectado, ultima_leitura_em = excluded.ultima_leitura_em, simbolos = excluded.simbolos,
    descartadas = excluded.descartadas, recebido_em = now()
  where (excluded.sessao, excluded.pulso) > (e.sessao, e.pulso);

  -- Simbolo fora do catalogo e devolvido ao coletor; nao pode travar o lote inteiro.
  select coalesce(jsonb_agg(distinct q ->> 'simbolo'), '[]') into v_desconhecidas
  from jsonb_array_elements((p_lote -> 'cotacoes') || (p_lote -> 'historico')) q
  where not exists (select 1 from public.instrumento i where i.simbolo = q ->> 'simbolo');

  with novas as (
    select distinct on (x.simbolo) x.*
    from jsonb_to_recordset(p_lote -> 'cotacoes') as x(simbolo text, sessao bigint, seq bigint, bid numeric, ask numeric,
      ultimo numeric, volume_ultimo numeric, tick_em timestamptz, lida_em timestamptz, oferta text)
    join public.instrumento i on i.simbolo = x.simbolo
    order by x.simbolo, x.sessao desc, x.seq desc
  ), gravadas as (
    insert into public.cotacao_atual as a (simbolo, sessao, seq, bid, ask, ultimo, volume_ultimo, tick_em, lida_em, oferta)
    select simbolo, sessao, seq, bid, ask, ultimo, volume_ultimo, tick_em, lida_em, oferta from novas
    on conflict (simbolo) do update set sessao = excluded.sessao, seq = excluded.seq, bid = excluded.bid, ask = excluded.ask,
      ultimo = excluded.ultimo, volume_ultimo = excluded.volume_ultimo, tick_em = excluded.tick_em,
      lida_em = excluded.lida_em, oferta = excluded.oferta, recebida_em = now()
    where (excluded.sessao, excluded.seq) > (a.sessao, a.seq)
    returning a.simbolo, a.sessao, a.seq, a.bid, a.ask, a.ultimo, a.tick_em, a.oferta
  )
  select coalesce(jsonb_agg(to_jsonb(gravadas) || jsonb_build_object('ativo', i.ativo)), '[]') into v_aceitas
  from gravadas join public.instrumento i using (simbolo);

  insert into public.cotacao_historico (simbolo, sessao, seq, bid, ask, ultimo, volume_ultimo, tick_em, lida_em)
  select x.simbolo, x.sessao, x.seq, x.bid, x.ask, x.ultimo, x.volume_ultimo, x.tick_em, x.lida_em
  from jsonb_to_recordset(p_lote -> 'historico') as x(simbolo text, sessao bigint, seq bigint, bid numeric, ask numeric,
    ultimo numeric, volume_ultimo numeric, tick_em timestamptz, lida_em timestamptz)
  join public.instrumento i on i.simbolo = x.simbolo
  on conflict do nothing;

  -- Uma mensagem por ativo e por lote, em vez de uma por linha alterada.
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    for g in select q ->> 'ativo' as ativo, jsonb_agg(q - 'ativo') as itens from jsonb_array_elements(v_aceitas) q group by 1 loop
      execute 'select realtime.send($1, $2, $3, true)' using jsonb_build_object('cotacoes', g.itens), 'cotacoes', 'cotacoes:' || g.ativo;
    end loop;
  end if;

  return jsonb_build_object('aceitas', jsonb_array_length(v_aceitas),
    'ignoradas', jsonb_array_length(p_lote -> 'cotacoes') - jsonb_array_length(v_aceitas), 'desconhecidas', v_desconhecidas);
end $$;

-- Retencao do plano gratuito. Agendar somente apos definir o prazo.
create function privado.limpar_historico(p_dias int) returns bigint
language plpgsql security definer set search_path = '' as $$
declare n bigint;
begin
  if p_dias < 1 then raise exception 'prazo invalido'; end if;
  delete from public.cotacao_historico where lida_em < now() - make_interval(days => p_dias);
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on all functions in schema privado from public, anon, authenticated;
revoke all on function public.publicar_catalogo(text, jsonb), public.publicar_lote(jsonb) from public, anon;
grant execute on function public.publicar_catalogo(text, jsonb), public.publicar_lote(jsonb) to authenticated;

commit;
