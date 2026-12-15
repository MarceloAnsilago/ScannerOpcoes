import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// So a chave publicavel pode ir para o navegador; qualquer outra interrompe a geracao do site.
function validar(url: string, chave: string) {
  let papel = '';
  try { papel = JSON.parse(Buffer.from(chave.split('.')[1], 'base64url').toString()).role; } catch { /* nao e JWT */ }
  if (chave && !chave.startsWith('sb_publishable_') && papel !== 'anon') throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY precisa ser a chave publicavel.');
  if (url && !/^https:\/\/|^http:\/\/127\.0\.0\.1:/.test(url)) throw new Error('VITE_SUPABASE_URL precisa ser https.');
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  validar(env.VITE_SUPABASE_URL ?? '', env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '');
  return { plugins: [react()], build: { assetsInlineLimit: 0 } };
});
