# Troca o banco do sistema para outra conta/projeto do Supabase.
#
# Executar interativamente na pasta do projeto:
#   .\scripts\trocar-conta-supabase.ps1                   -> simulacao (so conta registros)
#   .\scripts\trocar-conta-supabase.ps1 -Confirmar        -> copia os dados para a conta nova
#   .\scripts\trocar-conta-supabase.ps1 -Confirmar -AtualizarVercel
#                                                         -> copia e troca DATABASE_URL na Vercel
#
# As senhas/URIs sao pedidas sem aparecer na tela e nunca sao gravadas em arquivo.
# A conta antiga so e lida; ela continua intacta como copia de seguranca.
param(
  [switch]$Confirmar,
  [switch]$AtualizarVercel
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
Push-Location $projectDirectory

function Read-Segredo([string]$texto) {
  $seguro = Read-Host $texto -AsSecureString
  $plano = [System.Net.NetworkCredential]::new('', $seguro).Password
  if ([string]::IsNullOrWhiteSpace($plano)) { throw 'Valor vazio.' }
  return $plano.Trim()
}

try {
  Write-Host ''
  Write-Host 'CONTA ANTIGA (origem) - projeto arrasckigyaryfjwfgjb'
  $senhaAntiga = Read-Segredo 'Senha do banco da conta ANTIGA (nao sera exibida)'
  $env:ORIGEM_DATABASE_URL = "postgresql://postgres.arrasckigyaryfjwfgjb:$([uri]::EscapeDataString($senhaAntiga))@aws-1-us-east-2.pooler.supabase.com:6543/postgres?uselibpqcompat=true&sslmode=require"
  $senhaAntiga = $null

  Write-Host ''
  Write-Host 'CONTA NOVA (destino)'
  Write-Host 'No Supabase da conta nova: Connect > Transaction pooler (porta 6543), copie a URI'
  Write-Host 'ja com a senha no lugar de [YOUR-PASSWORD] (caracteres especiais codificados).'
  $uriNova = Read-Segredo 'URI do banco da conta NOVA (nao sera exibida)'
  if ($uriNova -notmatch '^postgres(ql)?://') { throw 'A URI precisa comecar com postgresql://' }
  if ($uriNova -match '\[YOUR-PASSWORD\]') { throw 'Troque [YOUR-PASSWORD] pela senha do banco.' }
  $env:DESTINO_DATABASE_URL = $uriNova
  $uriNova = $null

  Write-Host ''
  if (-not $Confirmar) {
    node scripts/migrar-supabase.mjs
    if ($LASTEXITCODE -ne 0) { throw 'A simulacao falhou.' }
    Write-Host ''
    Write-Host 'Para copiar de verdade:  .\scripts\trocar-conta-supabase.ps1 -Confirmar -AtualizarVercel'
    return
  }

  node scripts/migrar-supabase.mjs --confirmar
  if ($LASTEXITCODE -ne 0) { throw 'A migracao falhou; a Vercel nao foi alterada.' }

  if ($AtualizarVercel) {
    Write-Host ''
    Write-Host 'Atualizando DATABASE_URL (Production) na Vercel...'
    # Remove a variavel antiga, se existir (no PowerShell 5.1 o stderr redirecionado viraria erro fatal).
    $ErrorActionPreference = 'Continue'
    npx vercel env rm DATABASE_URL production --yes *> $null
    $ErrorActionPreference = 'Stop'
    $env:DESTINO_DATABASE_URL | npx vercel env add DATABASE_URL production --sensitive
    if ($LASTEXITCODE -ne 0) { throw 'Dados copiados, mas nao foi possivel trocar DATABASE_URL na Vercel. Troque no painel.' }
    Write-Host 'DATABASE_URL trocada. Publique de novo para valer:  npx vercel --prod'
  } else {
    Write-Host ''
    Write-Host 'Dados copiados. Agora troque DATABASE_URL na Vercel (Settings > Environment Variables)'
    Write-Host 'pela URI da conta nova e publique de novo (npx vercel --prod).'
  }
} finally {
  Remove-Item Env:ORIGEM_DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DESTINO_DATABASE_URL -ErrorAction SilentlyContinue
  Pop-Location
}
