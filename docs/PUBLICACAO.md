# Como colocar a plataforma no ar

Tudo cabe nos planos gratuitos do Supabase e do Cloudflare Pages.

## 1. Supabase

1. Crie um projeto **novo e exclusivo**, região São Paulo. Não use o do Long & Short.
2. Em *SQL Editor*, rode `sql/001_esquema.sql`. Se o projeto já tiver tabelas, o script para sem alterar nada.
3. Em *Authentication*, desligue o cadastro público (*Allow new users to sign up*).
4. Em *Authentication → Users*, crie dois usuários com senhas fortes e diferentes: o seu, para ver a tela, e o do coletor, que só publica. Marque *Auto Confirm User*.
5. Troque os dois e-mails em `sql/002_usuarios.sql` e rode no *SQL Editor*. O resultado deve ser 1 leitor e 2 coletores. Não salve os e-mails no arquivo: o repositório é público.
6. Em *Realtime → Settings*, desligue o acesso público aos canais (*Allow public access*).

## 2. Computador da coleta

Copie `.env.example` para `.env` e preencha com o endereço do projeto, a chave **publicável** e os dois usuários.
O `.env` não vai para o Git. Depois:

```
cd web
npm install
node dev/validar_supabase.mjs
cd ..
python -m plataforma.publicar --fonte simulador
```

O validador tenta ler, escrever e escutar sem permissão e mede o tempo do Realtime. Só siga se terminar com "Tudo certo".

## 3. Site

Copie `web/.env.example` para `web/.env.production.local` e preencha os dois valores públicos.

```
cd web
npm run build
npx wrangler login
npx wrangler pages project create grade-opcoes --production-branch main
npx wrangler pages deploy dist --project-name grade-opcoes --branch main
```

A geração do site falha se a chave configurada não for a publicável.

## Dados reais

`--fonte mt5` fica bloqueado até `PERMITIR_DADOS_REAIS=sim` no `.env`. A B3 exige autorização e contrato para
distribuir seus dados, e não foi encontrada permissão da corretora para publicar as cotações do MT5. Confirme com a
corretora antes de liberar. A quantidade de opções reais também é limitada pelo nível aprovado em `docs/HOMOLOGACAO.md`.

Para ver os dados do MT5 só neste computador: `cd web` e `npm run test:e2e -- --mt5`.

## Testes locais

| Comando | O que cobre |
|---|---|
| `python -m pytest testes` | Seleção, coletor, fila, publicador e simulador |
| `npm test` (em `web`) | Regras da grade |
| `npm run test:sql` (em `web`) | Esquema, idempotência e permissões |
| `npm run test:e2e` (em `web`) | Coletor, API, banco, WebSocket e tela no Chrome |

Os dois últimos usam PostgreSQL embutido e uma emulação do Supabase. Não substituem o validador no projeto real.
Se `npm test` falhar com "reading 'config'", abra o terminal com a unidade em maiúscula (`C:`).

## Limites e manutenção

- Projeto gratuito do Supabase pausa após uma semana sem uso.
- O botão **Uso** mostra tamanho do banco e mensagens do mês.
- Histórico vem desligado. Para ligar o resumo por minuto: `update privado.config set historico_ativo = true, retencao_dias = 7;`
