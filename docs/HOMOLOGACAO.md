# Homologação do feed em pregão

Tudo é somente leitura. Nenhum componente envia ordens. Execute neste computador, com o MT5 da Rico aberto.

## Antes das 10:00

1. **Carregar o scanner 1.12.** Feche e abra o MT5 normalmente. Na aba *Experts*, confira:
   - `SC_BUILD=E0-20261215-1.12`
   - `CPTests: PASS` e `SSTests: PASS`
2. No CSV de eventos do scanner, confira `PRECO_REFERENCIA` e `SELECAO_STRIKES`. A maior distância deve ser de até 10%.
3. Mantenha a internet ligada. A sonda busca a hora certa por NTP e não depende do relógio do Windows.
   Sem resposta, o critério `relogio_medido` fica em `INVESTIGAR`.
4. Dê dois cliques em `INICIAR_SONDA.cmd`. Pode ser na véspera: ele espera o mercado abrir, aquece 5 minutos e mede por 30.
   Não deixe o computador suspender.

## Depois do ensaio

O resultado fica em `dados/homologacao/<data>_nivel100/`:

| Arquivo | Conteúdo |
|---|---|
| `resumo.json` | Métricas, critérios e veredito |
| `mudancas.csv` | Cada mudança de preço, com hora do tick e da leitura |
| `recursos.csv` | CPU, memória e travamento da interface a cada 5 s |

| Veredito | O que fazer |
|---|---|
| `APROVADO` | `python -m plataforma.sonda aprovar --nivel 100`, depois `INICIAR_SONDA.cmd 500` |
| `INVESTIGAR` ou `REPROVADO` | Parar e analisar; o próximo nível continua bloqueado |
| `SEM_VALOR_DE_HOMOLOGACAO` | O mercado não esteve ativo por pelo menos 90% de um ensaio de 20 minutos ou mais; repetir |

O nível 1.000 só é liberado depois de aprovar o 500. Comece cada ensaio até as 17:00.

## Critérios

| Critério | Aprova | Reprova |
|---|---|---|
| Opções com compra e venda | ≥ 70% | < 40% |
| Atraso mediano dos ativos | ≤ 5 s | ≥ 60 s |
| Leitura completa, p95 | ≤ 2 s | > 10 s |
| Tempo conectado | ≥ 99% | < 95% |
| Falhas de leitura | ≤ 1% | > 5% |
| Interface travada | 0 amostras | > 2 amostras |
| Hora confirmada por NTP | Sim | — |

## Como ler as categorias

- **Oferta**, **negócio** e **recência** são independentes.
- `SEM_TICK_NOVO` não significa que a oferta acabou. Veja a seção `livro` do resumo:
  `sem_tick_novo:igual_ao_livro` indica que a oferta parada continuava no book.
- `SEM_OFERTA`, `SO_COMPRA` e `SO_VENDA` indicam falta de preço no último tick.
- `SEM_NEGOCIO_INFORMADO` significa apenas que o terminal não informou último negócio.

## Ao terminar o dia

`python -m plataforma.sonda limpar` retira da Observação do Mercado o que a sonda incluiu.
Use só com o scanner fora do gráfico, pois os dois compartilham essa lista.

Para analisar o dia inteiro pelos ticks guardados no servidor:
`python -m plataforma.analise_ticks --data AAAA-MM-DD`

## Voltar à versão 1.11

O estado anterior está na tag `pre-etapa0`, e os binários em `backups/20261215_pre_etapa0`.
