-- Rode depois de criar os dois usuarios em Authentication > Users.
-- Troque os dois e-mails abaixo. Nao coloque senhas aqui.
do $$
declare
  email_leitor text := 'TROQUE-PELO-SEU-EMAIL';
  email_coletor text := 'TROQUE-PELO-EMAIL-DO-COLETOR';
  l uuid; c uuid;
begin
  select id into l from auth.users where email = lower(email_leitor);
  select id into c from auth.users where email = lower(email_coletor);
  if l is null or c is null then raise exception 'Usuario nao encontrado: leitor=%, coletor=%', l, c; end if;
  if l = c then raise exception 'Use usuarios diferentes para leitura e coleta'; end if;
  insert into privado.leitor values (l) on conflict do nothing;
  insert into privado.coletor values ('simulador', c, 'SIMULADO'), ('mt5', c, 'REAL')
    on conflict (id) do update set usuario = excluded.usuario;
end $$;
select (select count(*) from privado.leitor) as leitores, (select count(*) from privado.coletor) as coletores;
