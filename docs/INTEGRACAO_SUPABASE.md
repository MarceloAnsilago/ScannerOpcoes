# Integração com o Supabase

Passos de instalação em `docs/PUBLICACAO.md`.

## O que aproveitar de LsCotacoes

| Mecanismo | Onde | Decisão |
|---|---|---|
| Upsert com `on_conflict` e `merge-duplicates` | `LsCotacoes2.mq5:518-548` | Aproveitar a ideia, com número de sequência |
| Envio só quando o preço muda | `ShouldSendLive`, linha 151 | Aproveitar; o novo também compara bid, ask e volume |
| Cabeçalhos e tratamento de resposta | `1229-1280` | Referência |
| Um `WebRequest` por símbolo, síncrono, até 10 s | `574-597` | Não usar: bloqueia o EA |
| Sem fila nem reenvio programado | — | Substituir pela fila local |
| `updated_at` com a hora do envio | `521` | Não usar: esconde cotação antiga |
| Ponte de ordens | `1019` em diante | **Fora do projeto** |

## Contrato

O esquema está em `sql/001_esquema.sql`, testado em PostgreSQL local (`npm run test:sql`, em `web`). O coletor chama a função `publicar_lote` com:

```json
{
  "versao": 2,
  "fonte": {"coletor": "mt5", "fonte": "MT5", "sessao": 1797427800000, "pulso": 42, "conectado": true,
            "ultima_leitura_em": "2026-12-16T13:30:00.000Z", "simbolos": 99},
  "cotacoes": [{"simbolo": "PETRL390", "sessao": 1797427800000, "seq": 7, "bid": 1.23, "ask": 1.25, "ultimo": 1.24,
                "volume_ultimo": 100, "tick_em": "…Z", "lida_em": "…Z", "oferta": "COMPRA_E_VENDA"}]
}
```

Resposta: `{"aceitas": 1, "ignoradas": 0, "desconhecidas": []}`.

- **Incremental:** só entra no lote o que mudou. Tick novo com preço igual é confirmado no máximo a cada 30 s.
- **Em lote:** até 500 itens, a cada 3 s.
- **Idempotente:** vale o maior par `(sessao, seq)` por símbolo. Reenviar ou chegar fora de ordem não muda o resultado.
- **Real e simulado:** o ambiente vem do cadastro do coletor no banco, nunca do lote. As chaves e os canais são separados.
- **Ausência:** `null` significa sem preço; nunca zero.
- **Frescor:** a tela só trata preços como vivos se `fonte` estiver conectada e com leitura recente.
- **Falha transitória:** rede, 429 e 5xx são reenviados com espera de 6, 12, 24 s, até 60 s.
- **Falha permanente:** outros 4xx param o envio e encerram o coletor com a mensagem de erro.

## Fila local

SQLite em arquivo. Para o preço atual, guarda só a versão mais nova de cada símbolo. A coleta nunca espera a rede.

## Atual e histórico separados

- **Supabase:** cotação atual e, no máximo, histórico resumido por minuto.

## Consumo do plano gratuito

Base: ticks reais de 15/12/2026, 96 opções próximas do preço: 574.448 mudanças no dia, ou 320.474 agrupando a cada 2 s.
Mês de 21 pregões, de 7h55 cada. Limites: 500 MB de banco, 5 GB de tráfego e 2 milhões de mensagens Realtime.
Uma mensagem conta no envio e em cada recebimento.

| Abordagem | Mensagens por mês | Cabe? |
|---|---|---|
| Uma mensagem por linha (Postgres Changes), 2 s, 1 tela | 6,7 milhões ou mais | **Não** |
| Uma mensagem por ativo e lote, 2 s, 1 tela com 3 ativos | 1,8 milhão | No limite |
| **Uma por ativo e lote, 3 s, 1 tela com 1 ativo** | **0,8 milhão** | **Sim** |

| Histórico no Supabase (161 bytes por linha, medidos em PostgreSQL local) | Por dia | 500 MB duram |
|---|---|---|
| Todas as mudanças | cerca de 92 MB | menos de 6 pregões |
| Resumo por minuto | cerca de 7 MB | cerca de 68 pregões |

Tráfego: supondo 150 bytes por cotação, uma tela com os 3 ativos recebe cerca de 1 GB por mês para 96 opções.
O envio real usa 456 (4 vencimentos e 19 strikes por ativo). Estimativa: até 2,6 GB por mês com uma tela em um ativo,
a partir de 45 s medidos em 18/12/2026 com 288 opções (8,2 kB/s somando os 3 ativos).
O consumo cresce com o número de opções e de telas.

## Segurança

- Projeto Supabase separado do Long & Short.
- O coletor entra com um usuário próprio do Supabase Auth, que só pode executar as funções de publicação.
  **Não usar chave secreta na VPS:** ela ignora as regras de acesso às linhas.
- Credenciais em variável de ambiente ou no cofre do Windows, nunca no código.

Fontes: [limites do Realtime](https://supabase.com/docs/guides/realtime/limits),
[preços](https://supabase.com/pricing), [troca de chave vazada](https://supabase.com/docs/guides/security/rotate-leaked-api-keys).
