// Emula, so em 127.0.0.1, o minimo do Supabase (Auth, REST e Realtime) sobre o esquema real.
// Uso: npm run local   (senha de todos os usuarios de teste: "teste")
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { COLETOR, INTRUSO, LEITOR, como, criarBanco, podeOuvir } from './banco.mjs';

const USUARIOS = { 'leitor@teste.local': LEITOR, 'coletor@teste.local': COLETOR, 'intruso@teste.local': INTRUSO };

export async function iniciarGateway(porta = 54321, validade = 3600) {
  const db = await criarBanco(), segredo = randomBytes(32);
  const b64 = x => Buffer.from(JSON.stringify(x)).toString('base64url');
  const assinar = t => createHmac('sha256', segredo).update(t).digest('base64url');
  const emitirToken = (sub, email) => {
    const agora = Math.floor(Date.now() / 1000);
    const t = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, email, role: 'authenticated', iat: agora, exp: agora + validade })}`;
    return `${t}.${assinar(t)}`;
  };
  const validar = token => {
    const [c, p, s] = (token ?? '').split('.');
    if (!s || assinar(`${c}.${p}`) !== s) return null;
    const j = JSON.parse(Buffer.from(p, 'base64url'));
    return j.exp > Date.now() / 1000 ? j : null;
  };
  const sessao = (sub, email) => ({ access_token: emitirToken(sub, email), token_type: 'bearer', expires_in: validade,
    expires_at: Math.floor(Date.now() / 1000) + validade, refresh_token: `${sub}|${email}`,
    user: { id: sub, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } });

  const clientes = new Set();
  const g = { db, porta, falharHttp: false, mensagens: 0 };

  const servidor = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const responder = (status, corpo) => {
      res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*',
        'access-control-allow-methods': '*', 'access-control-expose-headers': '*' });
      res.end(corpo === undefined ? '' : JSON.stringify(corpo));
    };
    if (req.method === 'OPTIONS') return responder(204);
    if (g.falharHttp) return responder(503, { message: 'falha provocada' });
    let texto = ''; for await (const parte of req) texto += parte;
    const corpo = texto ? JSON.parse(texto) : {};
    try {
      if (url.pathname === '/auth/v1/token') {
        if (url.searchParams.get('grant_type') === 'refresh_token') return responder(200, sessao(...corpo.refresh_token.split('|')));
        const id = USUARIOS[corpo.email];
        return id && corpo.password === 'teste' ? responder(200, sessao(id, corpo.email))
          : responder(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      }
      if (url.pathname === '/auth/v1/logout') return responder(204);
      if (url.pathname === '/auth/v1/settings') return responder(200, { disable_signup: true });
      const bruto = req.headers.authorization?.replace('Bearer ', '');
      const quem = validar(bruto);
      if (bruto?.split('.').length === 3 && !quem) return responder(401, { code: 'PGRST303', message: 'JWT expired' });
      if (url.pathname === '/auth/v1/user') return quem ? responder(200, sessao(quem.sub, quem.email).user) : responder(401, {});
      if ((req.headers['content-profile'] ?? req.headers['accept-profile'] ?? 'public') !== 'public') return responder(406, { code: 'PGRST106', message: 'schema nao exposto' });
      const papel = quem ? 'authenticated' : 'anon';
      const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/), tabela = url.pathname.match(/^\/rest\/v1\/(\w+)$/);
      if (rpc) {
        const nomes = Object.keys(corpo).filter(n => /^\w+$/.test(n));
        const r = await como(db, quem?.sub, papel, `select to_jsonb(public.${rpc[1]}(${nomes.map((n, i) => `${n} => $${i + 1}`).join(', ')})) r`,
          nomes.map(n => typeof corpo[n] === 'object' ? JSON.stringify(corpo[n]) : corpo[n]));
        responder(200, r[0].r);
        return distribuir();
      }
      if (tabela && req.method === 'GET') {
        const filtros = [...url.searchParams].filter(([, v]) => v.startsWith('eq.'));
        const onde = filtros.map(([k], i) => `t.${k.replace(/\W/g, '')}::text = $${i + 1}`).join(' and ') || 'true';
        const r = await como(db, quem?.sub, papel, `select coalesce(jsonb_agg(to_jsonb(t)), '[]') r from public.${tabela[1]} t where ${onde}`, filtros.map(([, v]) => v.slice(3)));
        return responder(200, r[0].r);
      }
      if (tabela) {     // tentativas de escrita direta
        const alvo = req.method === 'PATCH' ? `update public.${tabela[1]} set simbolo = simbolo` : req.method === 'DELETE' ? `delete from public.${tabela[1]}` : `insert into public.${tabela[1]} default values`;
        await como(db, quem?.sub, papel, alvo);
        return responder(200, []);
      }
      responder(404, {});
    } catch (e) {
      responder(e.code === '42501' ? (papelAnonimo(req) ? 401 : 403) : 400, { code: e.code, message: e.message });
    }
  });
  const papelAnonimo = req => !validar(req.headers.authorization?.replace('Bearer ', ''));

  const wss = new WebSocketServer({ server: servidor });
  wss.on('connection', (ws, req) => {
    const v2 = new URL(req.url, 'http://x').searchParams.get('vsn') === '2.0.0';
    ws.canais = new Map();
    ws.emitir = (topic, event, payload, ref = null, join_ref = ws.canais.get(topic) ?? null) =>
      ws.send(JSON.stringify(v2 ? [join_ref, ref, topic, event, payload] : { topic, event, payload, ref, join_ref }));
    clientes.add(ws);
    ws.on('close', () => clientes.delete(ws));
    ws.on('message', async (dados, binario) => {
      if (binario) return;     // transmissao de cliente; nao emulada: a recusa real depende do RLS do Supabase
      const m = JSON.parse(dados);
      const { topic, event, payload, ref, join_ref } = v2 ? { join_ref: m[0], ref: m[1], topic: m[2], event: m[3], payload: m[4] } : m;
      if (event === 'phx_join') {
        const quem = validar(payload.access_token), nome = topic.replace('realtime:', '');
        const pode = payload.config?.private && await podeOuvir(db, quem?.sub, quem ? 'authenticated' : 'anon', nome);
        if (pode) ws.canais.set(topic, join_ref);
        ws.emitir(topic, 'phx_reply', pode ? { status: 'ok', response: { postgres_changes: [] } }
          : { status: 'error', response: { reason: 'Unauthorized: You do not have permissions to read from this Channel topic' } }, ref, join_ref);
      } else {
        if (event === 'phx_leave') ws.canais.delete(topic);
        if (event !== 'access_token') ws.emitir(topic, 'phx_reply', { status: 'ok', response: {} }, ref, join_ref);
      }
    });
  });

  /** Entrega direta, usada pelos testes para duplicar ou inverter eventos. */
  g.emitir = (topico, payload, event = 'cotacoes') => {
    for (const ws of clientes) if (ws.canais.has('realtime:' + topico)) {
      g.mensagens++;
      ws.emitir('realtime:' + topico, 'broadcast', { type: 'broadcast', event, payload });
    }
  };
  async function distribuir() {
    const { rows } = await db.query('delete from realtime.messages where event is not null returning id, topic, event, payload');
    for (const m of rows.sort((a, b) => a.id - b.id)) g.emitir(m.topic, m.payload, m.event);
  }
  g.derrubarSockets = () => { for (const ws of clientes) ws.terminate(); };
  g.ouvintes = () => [...clientes].reduce((n, ws) => n + ws.canais.size, 0);
  g.fechar = async () => { g.derrubarSockets(); servidor.closeAllConnections(); servidor.close(); await db.close(); };
  await new Promise(ok => servidor.listen(porta, '127.0.0.1', ok));
  return g;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await iniciarGateway();
  console.log('Supabase local de teste em http://127.0.0.1:54321');
}
