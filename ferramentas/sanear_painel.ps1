<#
Remove a chave secreta do commit local ainda nao enviado do repositorio do painel.
Sem -Executar apenas mostra o que faria. Nao faz push e nao revoga a chave no Supabase.

  1. Cria um bundle de seguranca FORA do repositorio (ele contem a chave: apague depois de revoga-la).
  2. Troca o valor da chave por "" nos arquivos atuais.
  3. Refaz os commits nao enviados como um unico commit, sem a chave.
  4. Confere que nenhum commit alcancavel pela branch contem a chave.
#>
param([string]$Repo = (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent), [switch]$Executar)
$ErrorActionPreference = 'Stop'
$padrao = 'sb_secret_[A-Za-z0-9_-]+'
function Git { $r = & git.exe -C $Repo @args; if ($LASTEXITCODE -notin 0, 1) { throw "git $($args -join ' ') falhou" }; $r }

Git fetch -q origin | Out-Null
$base = Git merge-base HEAD origin/main
if ($base -ne (Git rev-parse origin/main)) { throw 'origin/main tem commits novos; revise manualmente.' }
if (Git log --oneline "-G$padrao" origin/main) { throw 'A chave ja esta no GitHub. Revogue-a antes de qualquer outra coisa.' }
$locais = @(Git log --oneline "$base..HEAD")
$arquivos = @(Git grep -lE $padrao HEAD -- | ForEach-Object { $_ -replace '^HEAD:', '' })
"Commits locais a refazer: $($locais.Count)"; $locais
"Arquivos com a chave: $($arquivos -join ', ')"
if (Git diff --cached --name-only) { throw 'Ha arquivos preparados para commit; resolva antes.' }
if (-not $arquivos) { 'Nada a fazer.'; return }
if (-not $Executar) { 'SIMULACAO: nada foi alterado. Use -Executar para aplicar.'; return }

$bundle = Join-Path ([Environment]::GetFolderPath('MyDocuments')) "painel_antes_do_saneamento_$(Get-Date -Format yyyyMMdd_HHmmss).bundle"
Git bundle create -q $bundle HEAD main | Out-Null
"Copia de seguranca: $bundle"
$mensagem = Git log -1 --format=%s
$latin = [Text.Encoding]::GetEncoding(28591)     # preserva os bytes do arquivo
foreach ($a in $arquivos) {
   $p = Join-Path $Repo $a
   [IO.File]::WriteAllText($p, ($latin.GetString([IO.File]::ReadAllBytes($p)) -replace $padrao, ''), $latin)
}
$lista = @(Git diff --name-only $base HEAD)
Git reset --soft $base | Out-Null
Git add -- $arquivos | Out-Null
Git commit -q -m $mensagem | Out-Null
if (Git log --oneline "-G$padrao" "$base..HEAD") { throw 'A chave ainda aparece no historico.' }
if (Git grep -lE $padrao HEAD --) { throw 'A chave ainda aparece no commit.' }
if (Compare-Object $lista @(Git diff --name-only $base HEAD)) { throw 'A lista de arquivos do commit mudou.' }
"OK: $((Git log --oneline -1)) sem a chave. Nenhum push foi feito."
'O commit antigo continua recuperavel localmente pelo reflog; a chave so deixa de valer quando for excluida no Supabase.'
