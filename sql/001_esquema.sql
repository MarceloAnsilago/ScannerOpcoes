-- Esquema da plataforma de opcoes. Aplicar uma unica vez, em projeto Supabase exclusivo.
-- Contrato de publicacao: versao 2.
begin;

do $$
declare t text;
begin
  select string_agg(format('%I.%I', schemaname, tablename), ', ') into t from pg_tables where schemaname in ('public', 'privado');
  if t is not null then
    raise exception 'Projeto nao esta vazio: %. Nada foi aplicado.', t;
  end if;
end $$;

create schema privado;
revoke all on schema privado from public;

-- O ambiente (REAL ou SIMULADO) pertence ao coletor e nunca e aceito do lote.
create table privado.coletor (
  id text primary key,
  usuario uuid not null references auth.users on delete cascade,
  ambiente text not null check (ambiente in ('REAL', 'SIMULADO'))
);
create table privado.leitor (usuario uuid primary key references auth.users on delete cascade);
create table privado.config (
  unica boolean primary key default true check (unica),
  historico_ativo boolean not null default false,
  retencao_dias int not null default 7 check (retencao_dias between 1 and 90)
);
insert into privado.config default values;
create table privado.uso_diario (
  dia date, ambiente text, lotes bigint not null, cotacoes bigint not null, mensagens bigint not null, bytes bigint not null,
  primary key (dia, ambiente)
);

create table public.instrumento (
  ambiente text not null check (ambiente in ('REAL', 'SIMULADO')),
  simbolo text not null,
  ativo text not null,
  tipo text not null check (tipo in ('ATIVO', 'CALL', 'PUT')),
  strike numeric(14, 4) check (strike > 0),
  vencimento date,
  estilo text check (estilo in ('EUROPEIA', 'AMERICANA')),
  primary key (ambiente, simbolo),
  check ((tipo = 'ATIVO') = (strike is null and vencimento is null))
);
create index on public.instrumento (ambiente, ativo, vencimento, strike);

-- Uma linha por simbolo. (sessao, seq) decide o que e mais novo; null = ausente, nunca zero.
create table public.cotacao_atual (
  ambiente text not null,
  simbolo text not null,
  sessao bigint not null,
  seq bigint not null,
  bid numeric(14, 4) check (bid > 0),
  ask numeric(14, 4) check (ask > 0),
  ultimo numeric(14, 4) check (ultimo > 0),
  volume_ultimo numeric(18, 2),
  tick_em timestamptz,
  lida_em timestamptz not null,
  oferta text not null,
  recebida_em timestamptz not null default now(),
  primary key (ambiente, simbolo),
  foreign key (ambiente, simbolo) references public.instrumento on delete cascade
) with (fillfactor = 70);

-- Historico opcional: ultima cotacao de cada minuto. Desligado por padrao em privado.config.
create table public.cotacao_minuto (
  ambiente text not null,
  simbolo text not null,
  minuto timestamptz not null,
  bid numeric(14, 4), ask numeric(14, 4), ultimo numeric(14, 4),
  primary key (ambiente, simbolo, minuto),
  foreign key (ambiente, simbolo) references public.instrumento on delete cascade
);

-- A tela so trata cotacoes como vivas se este registro estiver recente e conectado.
create table public.fonte_estado (
  ambiente text primary key check (ambiente in ('REAL', 'SIMULADO')),
  coletor text not null,
  fonte text not null,
  sessao bigint not null,
  pulso bigint not null,
  conectado boolean not null,
  ultima_leitura_em timestamptz,
  simbolos int not null,
  recebido_em timestamptz not null default now()
);

-- Acesso: estar autenticado nao basta; o usuario precisa constar em privado.leitor.
create function privado.eh_leitor() returns boolean
language sql stable security definer set search_path = '' as
$$ select exists (select 1 from privado.leitor l where l.usuario = auth.uid()) $$;

create function privado.ambiente_do_coletor(p_id text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v text;
begin
  select c.ambiente into v from privado.coletor c where c.id = p_id and c.usuario = auth.uid();
  if v is null then raise exception 'coletor nao autorizado' using errcode = '42501'; end if;
  return v;
end $$;

do $$
declare t text;
begin
  foreach t in array array['privado.coletor', 'privado.leitor', 'privado.config', 'privado.uso_diario'] loop
    execute format('alter table %s enable row level security', t);
  end loop;
  foreach t in array array['instrumento', 'cotacao_atual', 'cotacao_minuto', 'fonte_estado'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy leitura on public.%I for select to authenticated using ((select privado.eh_leitor()))', t);
  end loop;
end $$;

create view public.vencimento with (security_invoker = true) as
  select ambiente, ativo, vencimento, count(*)::int as opcoes
  from public.instrumento where tipo <> 'ATIVO' group by 1, 2, 3;

create view public.grade with (security_invoker = true) as
  select i.ambiente, i.simbolo, i.ativo, i.tipo, i.strike, i.vencimento, i.estilo, c.sessao, c.seq, c.bid, c.ask, c.ultimo,
         c.volume_ultimo, c.tick_em, c.lida_em, c.oferta
  from public.instrumento i left join public.cotacao_atual c using (ambiente, simbolo);

create function privado.manutencao() returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.cotacao_minuto where minuto < now() - make_interval(days => (select retencao_dias from privado.config));
  delete from public.instrumento where vencimento < current_date - 7;
  delete from privado.uso_diario where dia < current_date - 400;
end $$;

create function public.publicar_catalogo(p_coletor text, p_itens jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_ambiente text := privado.ambiente_do_coletor(p_coletor);
  n int;
begin
  if jsonb_array_length(p_itens) > 1000 then
    raise exception 'catalogo acima de 1000 itens' using errcode = '22023';
  end if;
  insert into public.instrumento as i (ambiente, simbolo, ativo, tipo, strike, vencimento, estilo)
  select distinct on (x.simbolo) v_ambiente, x.simbolo, x.ativo, x.tipo, x.strike, x.vencimento, x.estilo
  from jsonb_to_recordset(p_itens) as x(simbolo text, ativo text, tipo text, strike numeric, vencimento date, estilo text)
  order by x.simbolo
  on conflict (ambiente, simbolo) do update set ativo = excluded.ativo, tipo = excluded.tipo, strike = excluded.strike,
    vencimento = excluded.vencimento, estilo = excluded.estilo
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
  v_ambiente text := privado.ambiente_do_coletor(p_lote -> 'fonte' ->> 'coletor');
  v_aceitas jsonb;
  v_desconhecidas jsonb;
  v_mensagem jsonb;
  v_mensagens int := 0;
  v_bytes bigint := 0;
  g record;
begin
  if (p_lote ->> 'versao')::int is distinct from 2 then
    raise exception 'versao de contrato nao suportada' using errcode = '22023';
  end if;
  if jsonb_array_length(p_lote -> 'cotacoes') > 500 then
    raise exception 'lote acima de 500 itens' using errcode = '22023';
  end if;
  if (f ->> 'fonte' = 'SIMULADOR') is distinct from (v_ambiente = 'SIMULADO') then
    raise exception 'fonte % incompativel com ambiente %', f ->> 'fonte', v_ambiente using errcode = '42501';
  end if;

  insert into public.fonte_estado as e (ambiente, coletor, fonte, sessao, pulso, conectado, ultima_leitura_em, simbolos)
  values (v_ambiente, f ->> 'coletor', f ->> 'fonte', (f ->> 'sessao')::bigint, (f ->> 'pulso')::bigint,
          (f ->> 'conectado')::boolean, (f ->> 'ultima_leitura_em')::timestamptz, (f ->> 'simbolos')::int)
  on conflict (ambiente) do update set coletor = excluded.coletor, fonte = excluded.fonte, sessao = excluded.sessao,
    pulso = excluded.pulso, conectado = excluded.conectado, ultima_leitura_em = excluded.ultima_leitura_em,
    simbolos = excluded.simbolos, recebido_em = now()
  where (excluded.sessao, excluded.pulso) > (e.sessao, e.pulso);

  -- Simbolo fora do catalogo volta ao coletor; nao pode travar o lote inteiro.
  select coalesce(jsonb_agg(distinct q ->> 'simbolo'), '[]') into v_desconhecidas
  from jsonb_array_elements(p_lote -> 'cotacoes') q
  where not exists (select 1 from public.instrumento i where i.ambiente = v_ambiente and i.simbolo = q ->> 'simbolo');

  with novas as (
    select distinct on (x.simbolo) x.*
    from jsonb_to_recordset(p_lote -> 'cotacoes') as x(simbolo text, sessao bigint, seq bigint, bid numeric, ask numeric,
      ultimo numeric, volume_ultimo numeric, tick_em timestamptz, lida_em timestamptz, oferta text)
    join public.instrumento i on i.ambiente = v_ambiente and i.simbolo = x.simbolo
    order by x.simbolo, x.sessao desc, x.seq desc
  ), gravadas as (
    insert into public.cotacao_atual as a (ambiente, simbolo, sessao, seq, bid, ask, ultimo, volume_ultimo, tick_em, lida_em, oferta)
    select v_ambiente, simbolo, sessao, seq, bid, ask, ultimo, volume_ultimo, tick_em, lida_em, oferta from novas
    on conflict (ambiente, simbolo) do update set sessao = excluded.sessao, seq = excluded.seq, bid = excluded.bid,
      ask = excluded.ask, ultimo = excluded.ultimo, volume_ultimo = excluded.volume_ultimo, tick_em = excluded.tick_em,
      lida_em = excluded.lida_em, oferta = excluded.oferta, recebida_em = now()
    where (excluded.sessao, excluded.seq) > (a.sessao, a.seq)
    returning a.simbolo, a.sessao, a.seq, a.bid, a.ask, a.ultimo, a.volume_ultimo, a.tick_em, a.lida_em, a.oferta
  )
  select coalesce(jsonb_agg(to_jsonb(gravadas) || jsonb_build_object('ativo', i.ativo)), '[]') into v_aceitas
  from gravadas join public.instrumento i on i.ambiente = v_ambiente and i.simbolo = gravadas.simbolo;

  if (select historico_ativo from privado.config) then
    insert into public.cotacao_minuto as m (ambiente, simbolo, minuto, bid, ask, ultimo)
    select v_ambiente, x.simbolo, date_trunc('minute', x.lida_em), x.bid, x.ask, x.ultimo
    from jsonb_to_recordset(v_aceitas) as x(simbolo text, bid numeric, ask numeric, ultimo numeric, lida_em timestamptz)
    on conflict (ambiente, simbolo, minuto) do update set bid = excluded.bid, ask = excluded.ask, ultimo = excluded.ultimo;
  end if;

  -- Uma mensagem por ativo e por lote, em vez de uma por linha alterada.
  for g in select q ->> 'ativo' as ativo, jsonb_agg(q - 'ativo') as itens from jsonb_array_elements(v_aceitas) q group by 1 loop
    v_mensagem := jsonb_build_object('ambiente', v_ambiente, 'cotacoes', g.itens,
      'fonte', jsonb_build_object('sessao', f -> 'sessao', 'pulso', f -> 'pulso', 'conectado', f -> 'conectado', 'recebido_em', now()));
    if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
      execute 'select realtime.send($1, $2, $3, true)' using v_mensagem, 'cotacoes', 'cotacoes:' || v_ambiente || ':' || g.ativo;
    end if;
    v_mensagens := v_mensagens + 1;
    v_bytes := v_bytes + octet_length(v_mensagem::text);
  end loop;

  insert into privado.uso_diario as u values (current_date, v_ambiente, 1, jsonb_array_length(v_aceitas), v_mensagens, v_bytes)
  on conflict (dia, ambiente) do update set lotes = u.lotes + 1, cotacoes = u.cotacoes + excluded.cotacoes,
    mensagens = u.mensagens + excluded.mensagens, bytes = u.bytes + excluded.bytes;
  if (f ->> 'pulso')::bigint % 500 = 0 then perform privado.manutencao(); end if;

  return jsonb_build_object('aceitas', jsonb_array_length(v_aceitas),
    'ignoradas', jsonb_array_length(p_lote -> 'cotacoes') - jsonb_array_length(v_aceitas), 'desconhecidas', v_desconhecidas);
end $$;

-- Mensagens enviadas pelo banco; cada tela conectada recebe uma copia, que tambem conta na cota.
create function public.consultar_uso() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not privado.eh_leitor() then raise exception 'acesso negado' using errcode = '42501'; end if;
  return (select jsonb_build_object('banco_bytes', pg_database_size(current_database()),
    'mes_mensagens', coalesce(sum(mensagens), 0), 'mes_bytes', coalesce(sum(bytes), 0), 'mes_lotes', coalesce(sum(lotes), 0),
    'historico_ativo', (select historico_ativo from privado.config), 'retencao_dias', (select retencao_dias from privado.config))
    from privado.uso_diario where dia >= date_trunc('month', current_date));
end $$;

create function public.hora_servidor() returns timestamptz language sql stable set search_path = '' as $$ select now() $$;

-- Canais privados do Realtime: so leitores recebem; ninguem envia pelo cliente.
do $$ begin
  if to_regclass('realtime.messages') is not null then
    execute $p$create policy leitura_cotacoes on realtime.messages for select to authenticated
      using (extension = 'broadcast' and realtime.topic() like 'cotacoes:%' and (select privado.eh_leitor()))$p$;
  end if;
end $$;

revoke all on all functions in schema privado from public, anon, authenticated;
grant usage on schema privado to authenticated;
grant execute on function privado.eh_leitor() to authenticated;
revoke all on public.vencimento, public.grade from anon, authenticated;
grant select on public.vencimento, public.grade to authenticated;
revoke all on function public.publicar_catalogo(text, jsonb), public.publicar_lote(jsonb), public.consultar_uso(),
  public.hora_servidor() from public, anon;
grant execute on function public.publicar_catalogo(text, jsonb), public.publicar_lote(jsonb), public.consultar_uso(),
  public.hora_servidor() to authenticated;

commit;
