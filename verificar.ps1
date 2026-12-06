#Requires -Version 7.0
<#
.SYNOPSIS
  Rotina local do padrão Modelos_Apps_Pessoal (itens Q01 e Q03) adaptada ao Voz
  (Electron + TypeScript), na mesma ordem e com os mesmos comandos da CI.

.DESCRIPTION
  ./verificar.ps1            SemVer, instalação (quando faltar node_modules), testes e
                             smoke da interface no Windows.
  ./verificar.ps1 -Producao  a mesma rotina, com a instalação limpa (npm ci) e o
                             CHANGELOG conferido contra o VERSION.

  O Voz não tem back-end .NET nem laboratório Python: as etapas são do npm. Qualquer
  comando novo da CI (.github/workflows/ci-cd.yml, job de qualidade) entra aqui também,
  para o resultado local bater com o da CI.
#>
param(
  [switch]$Producao
)

$ErrorActionPreference = 'Stop'
$raiz = $PSScriptRoot
$resultados = [System.Collections.Generic.List[object]]::new()

function Invoke-Etapa {
  param([string]$Nome, [string[]]$Argumentos)
  Write-Host "`n==> $Nome" -ForegroundColor Cyan
  Push-Location $raiz
  try {
    & npm @Argumentos
    $status = if ($LASTEXITCODE -eq 0) { 'ok' } else { "falhou ($LASTEXITCODE)" }
  } catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    $status = 'falhou (erro ao executar)'
  } finally {
    Pop-Location
  }
  $resultados.Add([pscustomobject]@{ Etapa = $Nome; Resultado = $status })
}

function Add-Pulada {
  param([string]$Nome, [string]$Motivo)
  Write-Host "`n==> ${Nome}: pulada ($Motivo)" -ForegroundColor Yellow
  $status = if ($Producao) { "falhou (pulada: $Motivo)" } else { "pulada ($Motivo)" }
  $resultados.Add([pscustomobject]@{ Etapa = $Nome; Resultado = $status })
}

function Add-Resultado {
  param([string]$Nome, [bool]$Ok, [string]$Detalhe)
  $resultados.Add([pscustomobject]@{ Etapa = $Nome; Resultado = if ($Ok) { 'ok' } else { "falhou ($Detalhe)" } })
}

function Add-NaoSeAplica {
  param([string]$Nome, [string]$Motivo)
  Write-Host "`n==> ${Nome}: não se aplica ($Motivo)" -ForegroundColor DarkGray
  $resultados.Add([pscustomobject]@{ Etapa = $Nome; Resultado = "não se aplica ($Motivo)" })
}

function Test-Ferramenta { param([string]$Nome) [bool](Get-Command $Nome -ErrorAction SilentlyContinue) }

# ---- Versão: SemVer 2.0.0 em VERSION (o mesmo teste da CI) e, em produção, a entrada no CHANGELOG
$arquivoVersao = Join-Path $raiz 'VERSION'
if (Test-Path $arquivoVersao) {
  $versao = (Get-Content $arquivoVersao -Raw).Trim()
  $semver = '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'
  Add-Resultado 'SemVer: VERSION' ($versao -match $semver) "'$versao' não é SemVer"
  if ($Producao) {
    $changelog = Join-Path $raiz 'CHANGELOG.md'
    $temEntrada = (Test-Path $changelog) -and ((Get-Content $changelog -Raw) -match [regex]::Escape("## [$versao]"))
    Add-Resultado 'SemVer: entrada no CHANGELOG' $temEntrada "sem '## [$versao]' no CHANGELOG.md"
  }
} else {
  Add-Resultado 'SemVer: VERSION' $false 'arquivo VERSION ausente'
}

# ---- Aplicação npm (Electron/TypeScript): instalação, testes e smoke da interface
if (Test-Path (Join-Path $raiz 'package.json')) {
  if (Test-Ferramenta 'npm') {
    if ($Producao -or -not (Test-Path (Join-Path $raiz 'node_modules'))) {
      Invoke-Etapa 'Instalação: npm ci' @('ci')
    }
    Invoke-Etapa 'Testes: npm test' @('test')
    if ($env:OS -eq 'Windows_NT' -or $IsWindows) {
      Invoke-Etapa 'Interface: npm run smoke:ui' @('run', 'smoke:ui')
    } else {
      Add-NaoSeAplica 'Interface: npm run smoke:ui' 'o smoke da interface só roda no Windows'
    }
  } else {
    Add-Pulada 'npm' 'npm não encontrado'
  }
} else {
  Add-Pulada 'Aplicação npm' 'package.json ausente'
}

Write-Host ''
$resultados | Format-Table -AutoSize | Out-Host
$falhas = @($resultados | Where-Object { $_.Resultado -like 'falhou*' })
if ($falhas.Count) {
  Write-Host "$($falhas.Count) etapa(s) falharam." -ForegroundColor Red
  exit 1
}
Write-Host 'Verificação concluída.' -ForegroundColor Green
exit 0
