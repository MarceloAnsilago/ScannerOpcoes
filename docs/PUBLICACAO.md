# Como colocar a plataforma no ar

O Supabase usa o plano gratuito. No Fly.io, o plano Free inclui US$ 5 de uso por mês e exige
cartão. Se o uso passar de US$ 5, **o mês inteiro é cobrado desde o primeiro centavo**. No Pay As You Go não há franquia.

## 1. Supabase

Crie um projeto novo e exclusivo e preencha `.env`, a partir de `.env.example`, com a URL, a chave publicável e `LEITOR_EMAIL`.

```
npx supabase login
node ferramentas/configurar_supabase.mjs
node ferramentas/configurar_supabase.mjs --aplicar
```

A segunda linha só inspeciona. A terceira cria tabelas e RLS, desliga o cadastro público, cria os usuários do site e do
coletor e libera os dois. As senhas geradas ficam só no `.env`. Se o banco tiver tabelas de outro sistema, nada é alterado.

Falta um ajuste no painel, que a CLI não cobre: *Realtime → Settings*, desligar *Allow public access*.

## 2. Validação e coleta

```
cd web
npm install
node dev/validar_supabase.mjs
cd ..
python -m plataforma.publicar --fonte simulador
```

O validador tenta ler, escrever e escutar sem permissão e mede o tempo do Realtime. Só siga se terminar com "Tudo certo".
O simulador roda no seu computador: ao fechar, o site mostra "Sem sinal".
Não o deixe ligado o mês todo: com 3 ativos, ele sozinho pode passar dos 2 milhões de mensagens do plano gratuito.

## 3. Site no Fly.io

Copie `web/.env.example` para `web/.env.production.local`, preencha os dois valores públicos e ajuste `SUPABASE_ORIGENS`
e `app` em `web/fly.toml`.

```
cd web
npm run build
flyctl auth login
flyctl apps create NOME
flyctl deploy --remote-only --ha=false
node dev/testar_site.mjs https://NOME.fly.dev
```

Se o deploy avisar que não reservou IP, rode `flyctl ips allocate-v4 --shared` e `flyctl ips allocate-v6`, ambos sem custo.

A máquina é a menor disponível, em Ashburn (o Fly.io não aceita mais São Paulo), e desliga sem visitas. Ligada o mês
inteiro custaria cerca de US$ 2,19 mais tráfego. As cotações vão direto do Supabase para o navegador.
A geração do site falha se a chave configurada não for a publicável.

## Dados reais

`--fonte mt5` fica bloqueado até `PERMITIR_DADOS_REAIS=sim` no `.env`. A B3 exige autorização e contrato para
distribuir seus dados. O responsável pelo projeto liberou em 18/12/2026 apenas para **uso pessoal**, com um único
leitor. Não crie outros leitores sem rever a autorização. A quantidade de opções reais também é limitada pelo nível aprovado em `docs/HOMOLOGACAO.md`.

Com o MT5 aberto, dois cliques em `INICIAR_SITE.cmd` ligam o envio; fechar a janela desliga. Abra só uma vez. Para comparar o site com o terminal:
`cd web` e `node dev/testar_real.mjs https://NOME.fly.dev`.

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
- Gregas são calculadas no navegador (`web/src/lib/gregas.ts`). Quando a Selic mudar, atualize `CDI` nesse arquivo e publique o site.
