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
| `SelecaoStrikes.mqh` | Escolha dos strikes mais próximos do preço |
| `plataforma/` | Coletor Python, simulador, publicador e sonda de homologação |
| `web/` | Grade de opções no navegador (React), com testes locais |
| `sql/` | Esquema do Supabase e liberação de usuários |
| `testes/` | Testes automatizados (`python -m pytest testes`) |
| `docs/` | Publicação, integração com o Supabase e roteiro de homologação |
| `ScannerCapitalProtegido_REDUZIDO_20261203.set` | PETR4 e BOVA11, 1 a 14 dias, até 100 símbolos |
| `ScannerCapitalProtegido_COMPLETO_20261203.set` | Cinco ativos, 1 a 120 dias, até 500 símbolos |
| `INSTALACAO_VPS_SC05.txt` | Instruções de instalação |
| `RELATORIO_SC05.txt` | Testes e limitações conhecidas |

## Como usar

1. Copie os arquivos para uma pasta dentro de `MQL5/Experts`.
2. Compile `ScannerCapitalProtegido.mq5` no MetaEditor.
3. Anexe o EA a um gráfico dedicado e carregue o preset `REDUZIDO`.
4. Confira `CPTests: PASS` e `SSTests: PASS` na aba Experts.

Os resultados são gravados em `MQL5/Files/ScannerCapitalProtegido/`.

## Plataforma online

A grade mostra calls e puts por vencimento e atualiza sozinha. Versão publicada, de uso
pessoal e acesso restrito: https://grade-opcoes.fly.dev. Passos em `docs/PUBLICACAO.md`.

![Grade com preços simulados](docs/telas/desktop-simulado.png)

## Situação

Versão 1.12: corrige a escolha de strikes, que seguia ordem de texto. O teste de
estabilidade é da versão 1.11, fora do pregão. O feed foi
aprovado em pregão com 96 opções em 18/12/2026; o roteiro dos próximos níveis está em `docs/HOMOLOGACAO.md`.

Este projeto não constitui recomendação de investimento.
