# Comeca o sistema do zero num projeto Supabase novo (outra conta).
#
# Executar na pasta do projeto:
#   .\scripts\iniciar-supabase-novo.ps1                    -> cria o banco e os 3 acessos
#   .\scripts\iniciar-supabase-novo.ps1 -AtualizarVercel   -> ...e troca DATABASE_URL na Vercel
#
# A URI e pedida sem aparecer na tela e nunca e gravada em arquivo.
# Senhas e PINs dos acessos ficam em data\acessos-iniciais.txt (ignorado pelo Git).
param(
  [switch]$AtualizarVercel,
  [string]$EmailAdmin = '',
  [string]$EmailGerente = '',
  [string]$EmailCaixa = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
Push-Location $projectDirectory
try {
  Write-Host ''
  Write-Host 'No Supabase da conta NOVA: Connect > Transaction pooler (porta 6543).'
  Write-Host 'Copie a URI e troque [YOUR-PASSWORD] pela senha do banco (caracteres especiais codificados).'
  $seguro = Read-Host 'URI do banco novo (nao sera exibida)' -AsSecureString
  $uri = [System.Net.NetworkCredential]::new('', $seguro).Password.Trim()
  $seguro = $null
  if ($uri -notmatch '^postgres(ql)?://') { throw 'A URI precisa comecar com postgresql://' }
  if ($uri -match '\[YOUR-PASSWORD\]') { throw 'Troque [YOUR-PASSWORD] pela senha do banco.' }
  $env:DATABASE_URL = $uri
  $uri = $null

  $argumentos = @('scripts/iniciar-banco-novo.mjs', '--confirmar')
  if ($EmailAdmin) { $argumentos += "--email-admin=$EmailAdmin" }
  if ($EmailGerente) { $argumentos += "--email-gerente=$EmailGerente" }
  if ($EmailCaixa) { $argumentos += "--email-caixa=$EmailCaixa" }
  node @argumentos
  if ($LASTEXITCODE -ne 0) { throw 'A preparacao do banco falhou; a Vercel nao foi alterada.' }

  if ($AtualizarVercel) {
    Write-Host ''
    Write-Host 'Trocando DATABASE_URL (Production) na Vercel...'
    if (-not (Test-Path '.vercel\project.json')) {
      npx vercel link --yes --project banhodeencanto
      if ($LASTEXITCODE -ne 0) { throw 'Banco pronto, mas nao foi possivel ligar a pasta ao projeto da Vercel.' }
    }
    # Remove a variavel antiga, se existir (no PowerShell 5.1 o stderr redirecionado viraria erro fatal).
    $ErrorActionPreference = 'Continue'
    npx vercel env rm DATABASE_URL production --yes *> $null
    $ErrorActionPreference = 'Stop'
    $env:DATABASE_URL | npx vercel env add DATABASE_URL production --sensitive
    if ($LASTEXITCODE -ne 0) { throw 'Banco pronto, mas nao foi possivel trocar DATABASE_URL na Vercel. Troque no painel.' }
    Write-Host 'DATABASE_URL trocada. Publique para valer:  npx vercel --prod'
  } else {
    Write-Host ''
    Write-Host 'Agora troque DATABASE_URL na Vercel (Settings > Environment Variables) pela URI nova'
    Write-Host 'e publique de novo (npx vercel --prod).'
  }
} finally {
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Pop-Location
}
