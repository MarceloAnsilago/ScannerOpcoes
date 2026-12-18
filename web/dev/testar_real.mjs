// Confere a aba Real do site publicado contra o MT5 aberto. So le: o envio (plataforma.publicar --fonte mt5) ja precisa estar ligado.
// Uso: node dev/testar_real.mjs https://endereco
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const WEB = fileURLToPath(new URL('..', import.meta.url)), TELAS = join(WEB, 'dist-telas'), dormir = ms => new Promise(r => setTimeout(r, ms));
process.loadEnvFile(join(WEB, '../.env')); mkdirSync(TELAS, { recursive: true });
const E = process.env, ok = t => console.log('ok -', t);
const PY = `import json
from plataforma.fontes import FonteMT5
f = FonteMT5()
print(json.dumps({q.simbolo: q.ultimo for q in f.ler(["PETR4", "VALE3", "BOVA11"])}))
f.fechar()`;
const nav = await chromium.launch({ channel: 'chrome' });
let falha;
try {
  const pg = await (await nav.newContext({ viewport: { width: 1360, height: 820 }, locale: 'pt-BR' })).newPage(), problemas = [], vivas = new Map();
  pg.on('pageerror', e => problemas.push(e.message));
  let quadros = 0;
  pg.on('websocket', w => w.on('framereceived', f => {
    const t = String(f.payload);
    if (!t.includes('"bid"')) return;
    quadros++;
    for (const m of t.matchAll(/\{[^{}]*"simbolo"[^{}]*\}/g)) try { const q = JSON.parse(m[0]); vivas.set(q.simbolo, q); } catch { /* quadro parcial */ }
  }));
  await pg.goto(process.argv[2]); await pg.fill('[name=email]', E.LEITOR_EMAIL); await pg.fill('[name=senha]', E.LEITOR_SENHA); await pg.click('[type=submit]');
  await pg.getByRole('button', { name: 'Real', exact: true }).click();
  await pg.locator('tr.atm').waitFor({ timeout: 45_000 });
  for (const [id, t] of [['canal', 'Ao vivo'], ['coletor', 'Conectado']])
    await pg.waitForFunction(([i, x]) => document.querySelector(`[data-id=${i}] strong`)?.textContent === x, [id, t], { timeout: 45_000 });
  ok('grade Real carregada, ao vivo e com o coletor conectado');
  const antes = await pg.locator('tbody').innerText(); await dormir(15_000);
  assert.notEqual(await pg.locator('tbody').innerText(), antes); assert.ok(quadros >= 3); ok(`${quadros} mensagens em 15 s e a grade mudou`);
  for (const t of ['PETR4', 'VALE3', 'BOVA11']) { vivas.delete(t); await pg.getByRole('button', { name: t, exact: true }).click(); for (let i = 0; i < 200 && !vivas.has(t); i++) await dormir(200); }
  const r = spawnSync('python', ['-c', PY], { cwd: join(WEB, '..'), encoding: 'utf8' }), mt5 = JSON.parse(r.stdout);
  const comparados = Object.entries(mt5).filter(([s]) => vivas.has(s)).map(([s, p]) => [s, vivas.get(s).ultimo, p]);
  assert.equal(comparados.length, 3, 'ativos recebidos: ' + comparados.map(x => x[0])); for (const [s, site, p] of comparados) assert.ok(Math.abs(site / p - 1) < 0.002, `${s}: site ${site}, MT5 ${p}`);
  ok('precos iguais ao MT5 (tolerancia 0,2%): ' + comparados.map(x => `${x[0]} site ${x[1]} / MT5 ${x[2]}`).join('; '));
  // 5a letra na regra da B3: A-L para calls e M-X para puts, conforme o mes do vencimento.
  const codigos = await pg.locator('tbody tr[data-strike]').evaluateAll(l => l.map(r => [r.querySelector('.codigo').textContent, r.querySelector('[data-campo=put-codigo]').textContent]));
  assert.ok(codigos.length && codigos.every(([c, p]) => /^([A-Z0-9]{4}[A-L]|–$)/.test(c) && /^([A-Z0-9]{4}[M-X]|–$)/.test(p)), JSON.stringify(codigos)); ok(`codigos das opcoes visiveis, ex.: ${codigos[Math.floor(codigos.length / 2)].join(' / ')}`);
  await pg.locator('.vencimentos button').nth(1).click(); await dormir(2500); await pg.locator('tr.atm').click(); await pg.locator('.detalhe').waitFor();
  const [c, p] = await pg.locator('.gregas').evaluateAll(l => l.map(d => [...d.querySelectorAll('dd')].map(x => parseFloat(x.textContent.replace(/[^\d,-]/g, '').replace(',', '.')))));
  assert.ok(c[0] > 1 && c[1] > 0.2 && c[1] < 0.8 && Math.abs(c[1] - p[1] - 1) < 0.002 && c[3] < 0, JSON.stringify([c, p])); ok(`gregas no ATM: vol ${c[0]}%, delta ${c[1]} / ${p[1]}`);
  await pg.screenshot({ path: join(TELAS, 'site-real.png') });
  assert.deepEqual(problemas, []); ok('sem erros de pagina');
} catch (e) { falha = e; console.error('FALHA', e.message); }
finally { await nav.close(); }
process.exit(falha ? 1 : 0);
