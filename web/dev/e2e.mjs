// Fluxo completo local: coletor Python -> HTTP -> SQL -> WebSocket -> tela no Chrome, com falhas provocadas.
// Uso: npm run test:e2e [-- --mt5]   (--mt5 acrescenta as ultimas cotacoes do MT5 aberto; nada sai do computador)
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { iniciarGateway } from './gateway.mjs';

const WEB = fileURLToPath(new URL('..', import.meta.url)), RAIZ = join(WEB, '..'), TELAS = join(WEB, 'dist-telas');
const API = 'http://127.0.0.1:54321', CHAVE = 'sb_publishable_teste', comMt5 = process.argv.includes('--mt5');
const dormir = ms => new Promise(r => setTimeout(r, ms));
const ok = t => console.log('ok -', t);
mkdirSync(TELAS, { recursive: true });

execSync('npx vite build --outDir dist-teste --logLevel error', { cwd: WEB, stdio: 'inherit', env: { ...process.env, VITE_SUPABASE_URL: API, VITE_SUPABASE_PUBLISHABLE_KEY: CHAVE } });
// Servidor estatico que aplica os cabecalhos do Caddyfile (inclusive a CSP) usados na publicacao.
const DIST = join(WEB, 'dist-teste');
const cab = Object.fromEntries([...readFileSync(join(WEB, 'Caddyfile'), 'utf8').matchAll(/^\t\t([A-Z][\w-]+) "(.*)"$/gm)]
  .map(m => [m[1], m[2].replace('{$SUPABASE_ORIGENS}', `${API} ${API.replace('http', 'ws')}`)]));
assert.ok(cab['Content-Security-Policy']);
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const site = createServer((q, r) => {
  const p = new URL(q.url, 'http://x').pathname, f = join(DIST, p === '/' ? 'index.html' : p);
  if (!existsSync(f)) return r.writeHead(404).end();
  r.writeHead(200, { ...cab, 'content-type': TIPOS[extname(f)] ?? 'application/octet-stream' }).end(readFileSync(f));
}).listen(4173, '127.0.0.1');

const g = await iniciarGateway();
const coletar = (...args) => {
  const p = spawn('python', ['-m', 'plataforma.publicar', ...args], { cwd: RAIZ, env: { ...process.env, PYTHONIOENCODING: 'utf-8',
    SUPABASE_URL: API, SUPABASE_PUBLISHABLE_KEY: CHAVE, COLETOR_EMAIL: 'coletor@teste.local', COLETOR_SENHA: 'teste' } });
  p.saida = ''; for (const s of [p.stdout, p.stderr]) s.on('data', d => { p.saida += d; });
  p.fim = new Promise(r => p.on('exit', r));
  return p;
};
let sim;
const navegador = await chromium.launch({ channel: 'chrome' });
try {
  const ctx = await navegador.newContext({ viewport: { width: 1360, height: 820 }, locale: 'pt-BR' });
  const pg = await ctx.newPage(), problemas = [];
  pg.on('pageerror', e => problemas.push(e.message));
  pg.on('console', m => /Content Security|Refused/.test(m.text()) && problemas.push(m.text()));
  const ind = id => pg.locator(`[data-id=${id}] strong`);
  const espera = (id, texto, timeout = 20_000) => pg.waitForFunction(([i, t]) => document.querySelector(`[data-id=${i}] strong`)?.textContent === t, [id, texto], { timeout });
  const entrar = async (email, senha) => { await pg.fill('[name=email]', email); await pg.fill('[name=senha]', senha); await pg.click('[type=submit]'); };

  await pg.goto('http://127.0.0.1:4173');
  await pg.waitForSelector('[name=email]');
  await pg.screenshot({ path: join(TELAS, 'login.png') });
  await entrar('leitor@teste.local', 'errada'); await pg.getByText('E-mail ou senha incorretos.').waitFor();
  await entrar('intruso@teste.local', 'teste'); await pg.getByText('Acesso não liberado').waitFor();
  await pg.getByRole('button', { name: 'Sair' }).click();
  ok('senha errada e conta fora da lista sao barradas');

  await entrar('leitor@teste.local', 'teste');
  await pg.getByText('Nenhuma cotação real foi publicada ainda.').waitFor();
  ok('abre em Real e nao troca sozinho para simulacao');

  sim = coletar('--fonte', 'simulador');
  await pg.getByRole('button', { name: 'Simulado' }).click();
  await pg.getByText('Preços fictícios, sem relação com o mercado.').waitFor();
  await pg.reload();      // a tela consulta o catalogo a cada 30 s; recarregar so encurta o teste
  for (let i = 0; i < 20 && !(await pg.locator('tr.atm').count()); i++) { await dormir(1500); await pg.reload(); await dormir(800); }
  await espera('canal', 'Ao vivo'); await espera('coletor', 'Conectado');
  assert.equal(await pg.locator('tr.atm').count(), 1);
  assert.equal(await pg.locator('tbody tr[data-strike]').count(), 15);
  const caixa = await pg.locator('.grade').boundingBox(), atm = await pg.locator('tr.atm').boundingBox();
  assert.ok(atm.y > caixa.y && atm.y + atm.height < caixa.y + caixa.height);
  ok('carga inicial: 15 strikes, um ATM visivel');

  const foto = () => pg.locator('tbody').innerText();
  const a = await foto(); await dormir(7000); assert.notEqual(await foto(), a);
  ok('Realtime atualiza a grade sem recarregar');
  await pg.screenshot({ path: join(TELAS, 'desktop-simulado.png') });

  // Duplicados e fora de ordem, injetados direto no canal.
  const atmStrike = await pg.locator('tr.atm').getAttribute('data-strike'), ativo = await pg.locator('.ativos [aria-pressed=true]').innerText();
  const { rows: [r] } = await g.db.query(`select simbolo, sessao::float8 sessao, seq::float8 seq from public.grade where ambiente='SIMULADO' and tipo='CALL' and ativo=$1 and strike=$2 order by vencimento limit 1`, [ativo, atmStrike]);
  const celula = pg.locator(`tr[data-strike="${atmStrike}"] [data-campo=call-bid]`);
  const injetar = (seq, bid) => g.emitir(`cotacoes:SIMULADO:${ativo}`, { ambiente: 'SIMULADO', cotacoes: [{ simbolo: r.simbolo, sessao: r.sessao, seq, bid, ask: bid + 1, ultimo: bid, volume_ultimo: 1,
    tick_em: new Date().toISOString(), lida_em: new Date().toISOString(), oferta: '' }], fonte: { sessao: r.sessao, pulso: 0, conectado: false, recebido_em: '2020-01-01T00:00:00Z' } });
  injetar(r.seq + 1e6, 77.77); await celula.getByText('77,77').waitFor();
  for (const [s, b] of [[r.seq + 1e6, 11.11], [r.seq + 1e6 - 1, 22.22], [r.seq, 33.33]]) injetar(s, b);
  await dormir(1500);
  assert.equal(await celula.innerText(), '77,77'); assert.equal(await ind('coletor').innerText(), 'Conectado');
  ok('duplicados, atrasados e estado antigo da fonte sao ignorados');
  await pg.reload(); await pg.locator('tr.atm').waitFor(); await espera('canal', 'Ao vivo');

  g.derrubarSockets(); await espera('canal', 'Reconectando', 5000);
  await espera('canal', 'Ao vivo', 30_000);
  const b = await foto(); await dormir(7000); assert.notEqual(await foto(), b);
  ok('queda do WebSocket: avisa, reconecta e volta a atualizar');

  g.falharHttp = true; await dormir(9000); g.falharHttp = false;
  const { rows: [p0] } = await g.db.query(`select pulso::int p from public.fonte_estado where ambiente='SIMULADO'`);
  await dormir(14_000);
  const { rows: [p1] } = await g.db.query(`select pulso::int p from public.fonte_estado where ambiente='SIMULADO'`);
  assert.ok(p1.p > p0.p); ok('API fora do ar: o coletor espera e retoma sozinho');

  // Acesso direto a API, sem passar pela tela.
  const login = async e => (await (await fetch(`${API}/auth/v1/token?grant_type=password`, { method: 'POST', body: JSON.stringify({ email: e, password: 'teste' }) })).json()).access_token;
  const api = (c, t, m = 'GET', corpo) => fetch(`${API}/rest/v1/${c}`, { method: m, headers: t ? { authorization: `Bearer ${t}` } : {}, body: corpo && JSON.stringify(corpo) });
  const [leitor, intruso] = [await login('leitor@teste.local'), await login('intruso@teste.local')];
  assert.equal((await api('cotacao_atual')).status, 401);
  assert.deepEqual(await (await api('cotacao_atual', intruso)).json(), []);
  assert.equal((await api('cotacao_atual', leitor, 'DELETE')).status, 403);
  assert.equal((await api('rpc/publicar_lote', leitor, 'POST', { p_lote: { versao: 2, cotacoes: [], fonte: { coletor: 'simulador' } } })).status, 403);
  assert.equal((await api('cotacao_atual', leitor.slice(0, -2) + 'xx')).status, 401);
  ok('API recusa anonimo, intruso, escrita do leitor e token adulterado');

  await pg.setViewportSize({ width: 390, height: 844 }); await pg.reload(); await pg.locator('tr.atm').waitFor(); await espera('canal', 'Ao vivo'); await dormir(800);
  assert.ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.grade').scrollWidth <= innerWidth));
  await pg.locator('tr.atm').click(); await pg.locator('.detalhe').waitFor();
  await pg.screenshot({ path: join(TELAS, 'celular-simulado.png') });
  ok('celular: sem rolagem lateral e detalhe ao tocar');
  await pg.setViewportSize({ width: 1360, height: 820 });

  sim.kill(); await sim.fim;
  await espera('coletor', 'Sem sinal', 70_000);
  assert.equal(await pg.locator('tbody td.parada').count(), await pg.locator('tbody tr[data-strike] td:not(.dist)').count());
  await pg.screenshot({ path: join(TELAS, 'desktop-sem-sinal.png') });
  ok('coletor parado: em ate 60 s todas as cotacoes deixam de valer como atuais');

  if (comMt5) {
    const mt5 = coletar('--fonte', 'mt5', '--segundos', '40');
    await Promise.race([mt5.fim, dormir(22_000)]);
    const { rows: [n] } = await g.db.query(`select count(*)::int n, max(tick_em) t from public.cotacao_atual where ambiente='REAL'`);
    if (!n.n) console.log('MT5 nao publicou:', mt5.saida.slice(-400));
    else {
      await pg.getByRole('button', { name: 'Real', exact: true }).click(); await pg.locator('tr.atm').waitFor(); await dormir(1500);
      await pg.screenshot({ path: join(TELAS, 'desktop-mt5-ultimo-pregao.png') });
      assert.equal((await pg.locator('.faixa.simulado').count()), 0);
      console.log('MT5:', n.n, 'simbolos; ultimo tick', n.t, '| aviso:', await pg.locator('.faixa').first().innerText());
      ok('ultimas cotacoes do MT5 exibidas como Real, sem mistura com a simulacao');
    }
    await mt5.fim; console.log(mt5.saida.trim().split('\n').pop());
  }
  assert.deepEqual(problemas, []); ok('sem erros de pagina nem violacoes da CSP');
  console.log('Telas em', TELAS);
} catch (e) {
  console.log('coletor:', sim?.saida.slice(-600));
  for (const c of navegador.contexts()) for (const p of c.pages()) await p.screenshot({ path: join(TELAS, 'falha.png') }).catch(() => {});
  throw e;
} finally {
  sim?.kill(); await navegador.close(); site.close(); await g.fechar();
}
process.exit(0);
