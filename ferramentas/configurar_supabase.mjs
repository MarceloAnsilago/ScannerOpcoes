// Configura o projeto Supabase do .env pela CLI oficial. Pode ser repetido: pula o que ja esta pronto.
// Antes: "npx supabase login" no seu terminal e LEITOR_EMAIL preenchido no .env.
// Uso: node ferramentas/configurar_supabase.mjs            (so inspeciona)
//      node ferramentas/configurar_supabase.mjs --aplicar
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('..', import.meta.url)), ENV = join(RAIZ, '.env'), aplicar = process.argv.includes('--aplicar');
const env = () => Object.fromEntries(readFileSync(ENV, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter(l => /^\w+=/.test(l)).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
// Lanca em vez de encerrar, para que os arquivos temporarios sejam sempre apagados.
const sair = m => { throw new Error(m); };
process.on('uncaughtException', e => { console.error('PAROU:', e.message); process.exit(1); });
const ref = env().SUPABASE_URL?.match(/^https:\/\/([a-z]{20})\.supabase\.co$/)?.[1] ?? sair('SUPABASE_URL invalida no .env');

// O projeto vai explicito em todo comando: nenhum outro pode ser alterado por engano.
const cli = (...args) => {
  const r = spawnSync(['npx', '--yes', 'supabase', ...args.map(a => `"${a}"`)].join(' '), { cwd: RAIZ, shell: true, encoding: 'utf8' });
  if (r.status !== 0) sair(`supabase ${args.slice(0, 2).join(' ')}: ${(r.stdout + r.stderr).slice(-1200)}`);
  return r.stdout;
};
const json = t => { const i = t.search(/[[{]/); try { return JSON.parse(t.slice(i)); } catch { return sair('resposta inesperada da CLI'); } };
const sql = (texto, ...opcoes) => {
  const pasta = mkdtempSync(join(tmpdir(), 'sql-')), f = join(pasta, 'consulta.sql');
  try { writeFileSync(f, texto); return cli('db', 'query', `--remote=${ref}`, '--file', f, '--output-format', 'json', ...opcoes); }
  finally { rmSync(pasta, { recursive: true, force: true }); }
};
const ler = texto => { const r = json(sql(texto, '--read-only')); return r.rows ?? r.data?.rows ?? r.data ?? r; };

const [estado] = ler(`select (select string_agg(schemaname || '.' || tablename, ', ' order by 1) from pg_tables where schemaname in ('public', 'privado')) as tabelas,
  (select count(*)::int from auth.users) as usuarios, to_regclass('privado.leitor') is not null as pronto`);
console.log('Projeto:', ref, '| tabelas:', estado.tabelas ?? 'nenhuma', '| usuarios:', estado.usuarios);
if (estado.tabelas && !estado.pronto) sair('o banco tem tabelas de outro sistema; nada foi alterado');
if (!aplicar) { console.log(cli('config', 'diff', `--remote=${ref}`).trim()); console.log('So inspecao. Use --aplicar para executar.'); process.exit(0); }

const email = env().LEITOR_EMAIL;
if (!/^[^\s@'"]+@[^\s@'"]+\.[^\s@'"]+$/.test(email ?? '')) sair('preencha LEITOR_EMAIL no .env com o e-mail que voce usara para entrar no site');

if (estado.pronto) console.log('001: ja aplicado');
else { sql(readFileSync(join(RAIZ, 'sql/001_esquema.sql'), 'utf8'), '--yes'); console.log('001: aplicado'); }

cli('config', 'push', `--remote=${ref}`, '--yes'); console.log('Cadastro publico: desligado');

// Senhas geradas aqui ficam so no .env, que o Git ignora.
const padrao = { COLETOR_EMAIL: 'coletor@example.com', COLETOR_SENHA: randomBytes(24).toString('base64url'), LEITOR_SENHA: randomBytes(12).toString('base64url') };
let texto = readFileSync(ENV, 'utf8');
for (const [k, v] of Object.entries(padrao)) if (!env()[k]) texto = new RegExp(`^${k}=.*$`, 'm').test(texto) ? texto.replace(new RegExp(`^${k}=.*$`, 'm'), `${k}=${v}`) : `${texto.trimEnd()}\n${k}=${v}\n`;
writeFileSync(ENV, texto);
const e = env();
if (e.LEITOR_EMAIL.toLowerCase() === e.COLETOR_EMAIL.toLowerCase()) sair('leitor e coletor precisam de e-mails diferentes');
if (/['\s]/.test(e.COLETOR_EMAIL)) sair('COLETOR_EMAIL invalido');

// A chave secreta existe so na memoria deste processo, para criar as contas. Nunca e gravada nem exibida.
const chaves = json(cli('projects', 'api-keys', `--remote=${ref}`, '--reveal', '--output-format', 'json'));
const lista = [chaves, chaves.keys, chaves.data, chaves.data?.keys, chaves.api_keys].find(Array.isArray) ?? sair('lista de chaves em formato inesperado');
const secreta = (lista.find(k => k.api_key?.startsWith('sb_secret_')) ?? lista.find(k => k.name === 'service_role'))?.api_key ?? sair('chave administrativa nao encontrada');
for (const [nome, mail, password] of [['leitor', e.LEITOR_EMAIL, e.LEITOR_SENHA], ['coletor', e.COLETOR_EMAIL, e.COLETOR_SENHA]]) {
  const r = await fetch(`${e.SUPABASE_URL}/auth/v1/admin/users`, { method: 'POST', body: JSON.stringify({ email: mail, password, email_confirm: true }),
    headers: { apikey: secreta, 'content-type': 'application/json', ...(secreta.startsWith('sb_') ? {} : { authorization: `Bearer ${secreta}` }) } });
  const c = await r.json();
  if (!r.ok && c.error_code !== 'email_exists') sair(`criar ${nome}: HTTP ${r.status} ${c.error_code ?? ''}`);
  console.log(`Usuario ${nome}:`, r.ok ? 'criado' : 'ja existia');
}
sql(readFileSync(join(RAIZ, 'sql/002_usuarios.sql'), 'utf8').replace('TROQUE-PELO-SEU-EMAIL', e.LEITOR_EMAIL).replace('TROQUE-PELO-EMAIL-DO-COLETOR', e.COLETOR_EMAIL), '--yes');
const [n] = ler(`select (select count(*)::int from privado.leitor) as leitores, (select count(*)::int from privado.coletor) as coletores,
  (select count(*)::int from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname in ('public', 'privado') and c.relkind = 'r' and not c.relrowsecurity) as sem_rls`);
if (n.leitores !== 1 || n.coletores !== 2 || n.sem_rls) sair(`conferencia final: ${JSON.stringify(n)}`);
console.log('002: aplicado |', JSON.stringify(n), '\nFalta validar: cd web && node dev/validar_supabase.mjs');
