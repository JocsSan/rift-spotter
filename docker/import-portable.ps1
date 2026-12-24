param(
  [switch]$Gpu,
  [switch]$Start,
  [string]$BundleDir = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($BundleDir)) {
  $parentDir = Split-Path -Parent $PSScriptRoot
  if (Test-Path (Join-Path $parentDir "lol-copiloto-images.tar")) {
    $BundleDir = $parentDir
  } else {
    $BundleDir = $PSScriptRoot
  }
}

$imagesTar = Join-Path $BundleDir "lol-copiloto-images.tar"
if (-not (Test-Path $imagesTar)) {
  Write-Host "ERROR: No se encontro '$imagesTar'. Pasa -BundleDir <ruta_carpeta_offline>." -ForegroundColor Red
  exit 1
}

Write-Host "Verificando Docker Desktop..." -ForegroundColor Cyan
& docker info *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host "ERROR: Docker Desktop no esta en ejecucion. Abre Docker Desktop y vuelve a intentar." -ForegroundColor Red
  exit 1
}

Write-Host "Cargando imagenes Docker (lol-copiloto:latest + ollama/ollama:latest)..." -ForegroundColor Cyan
& docker load -i $imagesTar
if ($LASTEXITCODE -ne 0) {
  throw "Fallo 'docker load'."
}

$modelsTar = Join-Path $BundleDir "ollama-models.tar.gz"
$projectName = "lol-copiloto"
$modelsVolume = "${projectName}_ollama_models"

if (Test-Path $modelsTar) {
  Write-Host "Restaurando volumen de modelos Ollama ($modelsVolume)..." -ForegroundColor Cyan
  & docker volume create $modelsVolume | Out-Null
  & docker run --rm -v "${modelsVolume}:/to" -v "${BundleDir}:/from:ro" alpine tar -xzf /from/ollama-models.tar.gz -C /to
  if ($LASTEXITCODE -ne 0) {
    throw "Fallo al restaurar los modelos de Ollama en '$modelsVolume'."
  }
} else {
  Write-Host "Nota: No se encontro ollama-models.tar.gz; al iniciar, ollama-init descargara qwen2.5:3b si hay internet." -ForegroundColor Yellow
}

$envPath = Join-Path $BundleDir ".env"
$envExamplePath = Join-Path $BundleDir ".env.example"
if (-not (Test-Path $envPath) -and (Test-Path $envExamplePath)) {
  Copy-Item -Path $envExamplePath -Destination $envPath -Force
  Write-Host "Se creo '.env' a partir de '.env.example'. Recuerda editarlo para configurar GEMINI_API_KEY (opcional) y PUBLIC_HOST." -ForegroundColor Yellow
}

$composeArgs = @("-p", $projectName, "-f", "docker-compose.yml")
if ($Gpu) {
  $composeArgs += @("-f", "docker-compose.gpu.yml")
}
$composeArgs += @("up", "-d", "--no-build")

$displayCmd = "docker compose " + ($composeArgs -join " ")
Write-Host ""
if ($Start) {
  Write-Host "Iniciando stack: $displayCmd" -ForegroundColor Cyan
  Push-Location $BundleDir
  try {
    & docker compose @composeArgs
    if ($LASTEXITCODE -ne 0) {
      throw "Fallo al iniciar los contenedores."
    }
  } finally {
    Pop-Location
  }
  Write-Host "Listo! Revisa los logs con: docker compose -p $projectName logs -f lol-copiloto" -ForegroundColor Green
} else {
  Write-Host "Importacion completada! Para iniciar ejecuta:" -ForegroundColor Green
  Write-Host "  $displayCmd"
  Write-Host "(o vuelve a correr este script con -Start y opcionalmente -Gpu)"
}
