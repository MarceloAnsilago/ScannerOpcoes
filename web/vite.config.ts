import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

// So a chave publicavel pode ir para o navegador; qualquer outra interrompe a geracao do site.
function validar(url: string, chave: string) {
  let papel = '';
  try { papel = JSON.parse(Buffer.from(chave.split('.')[1], 'base64url').toString()).role; } catch { /* nao e JWT */ }
  if (chave && !chave.startsWith('sb_publishable_') && papel !== 'anon') throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY precisa ser a chave publicavel.');
  if (url && !/^https:\/\/|^http:\/\/127\.0\.0\.1:/.test(url)) throw new Error('VITE_SUPABASE_URL precisa ser https.');
}

const cabecalhos = (url: string): Plugin => ({
  name: 'cabecalhos', apply: 'build',
  generateBundle() {
    const origem = url ? new URL(url).origin : '';
    const csp = `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self' ${origem} ${origem.replace(/^http/, 'ws')}; `
      + `base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
    this.emitFile({ type: 'asset', fileName: '_headers', source: `/*
  Content-Security-Policy: ${csp}
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  X-Robots-Tag: noindex
/assets/*
  Cache-Control: public, max-age=31536000, immutable
` });
  },
});

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  validar(env.VITE_SUPABASE_URL ?? '', env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '');
  return { plugins: [react(), cabecalhos(env.VITE_SUPABASE_URL ?? '')], build: { assetsInlineLimit: 0 } };
});
