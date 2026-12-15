// Servidor estatico local com os mesmos cabecalhos do Caddyfile (inclusive a CSP) usados na publicacao.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
export function servir(dist, porta, api) {
  const caddy = readFileSync(fileURLToPath(new URL('../Caddyfile', import.meta.url)), 'utf8');
  const cab = Object.fromEntries([...caddy.matchAll(/^\t\t([A-Z][\w-]+) "(.*)"$/gm)].map(m => [m[1], m[2].replace('{$SUPABASE_ORIGENS}', `${api} ${api.replace(/^http/, 'ws')}`)]));
  assert.ok(cab['Content-Security-Policy']);
  return createServer((q, r) => {
    const p = new URL(q.url, 'http://x').pathname, f = join(dist, p === '/' ? 'index.html' : p);
    if (!existsSync(f)) return r.writeHead(404).end();
    r.writeHead(200, { ...cab, 'content-type': TIPOS[extname(f)] ?? 'application/octet-stream' }).end(readFileSync(f));
  }).listen(porta, '127.0.0.1');
}
