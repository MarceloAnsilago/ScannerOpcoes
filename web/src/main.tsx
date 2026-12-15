import '@fontsource/ibm-plex-sans-condensed/latin-400.css';
import '@fontsource/ibm-plex-sans-condensed/latin-500.css';
import '@fontsource/ibm-plex-sans-condensed/latin-600.css';
import './estilos.css';
import { useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { consultarUso, supabase } from './lib/dados';
import { Painel } from './Painel';

function Login() {
  const [erro, setErro] = useState(''), [enviando, setEnviando] = useState(false);
  const entrar = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setEnviando(true); setErro('');
    const { error } = await supabase!.auth.signInWithPassword({ email: String(f.get('email')), password: String(f.get('senha')) });
    setEnviando(false);
    if (error) setErro(error.code === 'invalid_credentials' ? 'E-mail ou senha incorretos.' : 'Não foi possível entrar agora. Tente de novo em instantes.');
  };
  return (
    <form className="cartao" onSubmit={entrar}>
      <h1>Grade de opções</h1>
      <label>E-mail<input name="email" type="email" autoComplete="username" required autoFocus /></label>
      <label>Senha<input name="senha" type="password" autoComplete="current-password" required /></label>
      {erro && <p className="faixa erro" role="alert">{erro}</p>}
      <button type="submit" disabled={enviando}>{enviando ? 'Entrando…' : 'Entrar'}</button>
    </form>
  );
}

function App() {
  const [usuario, setUsuario] = useState<string | null>(), [negado, setNegado] = useState(false);
  useEffect(() => supabase?.auth.onAuthStateChange((_, s) => setUsuario(s?.user.id ?? null)).data.subscription.unsubscribe, []);
  useEffect(() => {
    setNegado(false);
    if (usuario) consultarUso().then(r => setNegado(r.negado));
  }, [usuario]);
  if (!supabase) return <div className="cartao"><h1>Configuração ausente</h1><p>Defina VITE_SUPABASE_URL e VITE_SUPABASE_PUBLISHABLE_KEY antes de gerar o site.</p></div>;
  if (usuario === undefined) return null;
  if (!usuario) return <Login />;
  if (negado) return <div className="cartao"><h1>Acesso não liberado</h1><p>Esta conta existe, mas não está na lista de leitores. Peça a liberação ao administrador.</p>
    <button type="button" onClick={() => supabase!.auth.signOut()}>Sair</button></div>;
  return <Painel key={usuario} />;
}

createRoot(document.getElementById('raiz')!).render(<App />);
