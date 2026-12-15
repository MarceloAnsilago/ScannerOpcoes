// Testa o site de producao contra o Supabase do .env, com o simulador publicando durante o teste.
// Uso: node dev/testar_site.mjs [https://endereco]   (sem endereco, serve web/dist neste computador)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { servir } from './site.mjs';

const WEB = fileURLToPath(new URL('..', import.meta.url)), TELAS = join(WEB, 'dist-telas'), dormir = ms => new Promise(r => setTimeout(r, ms));
process.loadEnvFile(join(WEB, '../.env')); mkdirSync(TELAS, { recursive: true });
const E = process.env, publicado = process.argv[2], url = publicado ?? 'http://127.0.0.1:4173', ok = t => console.log('ok -', t);
const site = publicado ? null : servir(join(WEB, 'dist'), 4173, E.SUPABASE_URL);
const sim = spawn('python', ['-m', 'plataforma.publicar', '--fonte', 'simulador'], { cwd: join(WEB, '..') });
let saida = ''; for (const s of [sim.stdout, sim.stderr]) s.on('data', d => { saida += d; });
const nav = await chromium.launch({ channel: 'chrome' });
let falha;
try {
  const r = await fetch(url), csp = r.headers.get('content-security-policy');
  assert.equal(r.status, 200); assert.ok(csp?.includes("default-src 'none'") && csp.includes(E.SUPABASE_URL)); ok('responde com a politica de seguranca');
  if (publicado) assert.equal((await fetch(url.replace('https:', 'http:'), { redirect: 'manual' })).status, 301);
  const pg = await (await nav.newContext({ viewport: { width: 1360, height: 820 }, locale: 'pt-BR' })).newPage(), problemas = [];
  pg.on('pageerror', e => problemas.push(e.message)); pg.on('console', m => /Content Security|Refused/.test(m.text()) && problemas.push(m.text()));
  const quadros = []; pg.on('websocket', w => w.on('framereceived', f => String(f.payload).includes('cotacoes') && String(f.payload).includes('"bid"') && quadros.push(Date.now())));
  const indicador = (id, t) => pg.waitForFunction(([i, x]) => document.querySelector(`[data-id=${i}] strong`)?.textContent === x, [id, t], { timeout: 45_000 });
  await pg.goto(url); await pg.fill('[name=email]', E.LEITOR_EMAIL); await pg.fill('[name=senha]', E.LEITOR_SENHA); await pg.click('[type=submit]');
  await pg.getByText('Nenhuma cotação real foi publicada ainda.').waitFor(); ok('login real; ambiente Real vazio');
  await pg.getByRole('button', { name: 'Simulado' }).click(); await pg.getByText('Preços fictícios').waitFor();
  await pg.locator('tr.atm').waitFor({ timeout: 60_000 }); await indicador('canal', 'Ao vivo'); await indicador('coletor', 'Conectado');
  assert.equal(await pg.locator('tbody tr[data-strike]').count(), 15); ok('grade simulada carregada, com 15 strikes e ATM');
  const antes = await pg.locator('tbody').innerText(), n = quadros.length; await dormir(20_000);
  assert.notEqual(await pg.locator('tbody').innerText(), antes); assert.ok(quadros.length - n >= 4); ok(`Realtime: ${quadros.length - n} mensagens em 20 s e a grade mudou`);
  await pg.screenshot({ path: join(TELAS, publicado ? 'site-publicado.png' : 'site-supabase-real.png') });
  await pg.setViewportSize({ width: 390, height: 844 }); await dormir(800); assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); ok('celular sem rolagem lateral');
  assert.deepEqual(problemas, []); ok('sem erros de pagina nem violacoes da CSP');
} catch (e) { falha = e; console.error('FALHA', e.message, '\ncoletor:', saida.slice(-400)); }
finally { sim.kill(); await nav.close(); site?.close(); }
process.exit(falha ? 1 : 0);
