# ScannerOpcoes

Expert Advisor para MetaTrader 5 que monitora opções da B3 e procura estruturas
de três pernas (ativo, put e call) com capital protegido.

O scanner é **informativo**: coleta cotações e grava resultados em CSV. Ele não
envia ordens.

## Arquivos

| Arquivo | Conteúdo |
|---|---|
| `ScannerCapitalProtegido.mq5` | Código principal do Expert Advisor |
| `CapitalProtegidoMath.mqh` | Cálculos da estrutura |
| `ScannerCapitalProtegido_REDUZIDO_20261203.set` | PETR4 e BOVA11, 1 a 14 dias, até 100 símbolos |
| `ScannerCapitalProtegido_COMPLETO_20261203.set` | Cinco ativos, 1 a 120 dias, até 500 símbolos |
| `INSTALACAO_VPS_SC05.txt` | Instruções de instalação |
| `RELATORIO_SC05.txt` | Testes e limitações conhecidas |

## Como usar

1. Copie os arquivos para uma pasta dentro de `MQL5/Experts`.
2. Compile `ScannerCapitalProtegido.mq5` no MetaEditor.
3. Anexe o EA a um gráfico dedicado e carregue o preset `REDUZIDO`.
4. Confira `CPTests PASS` na aba Experts.

Os resultados são gravados em `MQL5/Files/ScannerCapitalProtegido/`.

## Situação

Versão 1.11. O teste de estabilidade foi feito fora do pregão; a validação com o
mercado aberto ainda está pendente.

Este projeto não constitui recomendação de investimento.
