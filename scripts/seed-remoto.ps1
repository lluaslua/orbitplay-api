# Carrega o banco remoto (Supabase) com as contas de demonstracao.
# Uso, dentro de orbitplay-api:  .\scripts\seed-remoto.ps1
# Apaga o banco apontado pela URI e recria os dados de demonstracao.

Set-Location (Split-Path $PSScriptRoot -Parent)

$uri = Read-Host "Cole a DATABASE_URL do Supabase e aperte Enter"
$uri = $uri.Trim().Trim('"')
if ($uri -notmatch '^postgres(ql)?://') {
  Write-Host "Isso nao parece uma URI de banco (deve comecar com postgresql://). Nada foi feito." -ForegroundColor Red
  return
}

$env:DATABASE_URL = $uri
Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
try {
  Write-Host "1/2 Aplicando migracoes..." -ForegroundColor Cyan
  npm run db:deploy
  if ($LASTEXITCODE -ne 0) { Write-Host "Falhou nas migracoes." -ForegroundColor Red; return }
  Write-Host "2/2 Carregando dados de demonstracao..." -ForegroundColor Cyan
  npm run db:seed
  if ($LASTEXITCODE -ne 0) { Write-Host "Falhou no seed." -ForegroundColor Red; return }
  Write-Host "Pronto. Contas: player@orbitplay.com, studio@orbitplay.com, owner@orbitplay.com (senha 123456)." -ForegroundColor Green
}
finally {
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
}
