param(
  [ValidateSet("zip", "images")]
  [string]$Mode = "zip",
  [switch]$IncludeModels,
  [string]$OutputDir = ""
)

$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($OutputDir)) {
  $OutputDir = Join-Path $ProjectRoot "exports"
}

if (-not (Test-Path $OutputDir)) {
  New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
}

function Assert-NoSecrets {
  param([string]$RootPath)

  $forbiddenFiles = Get-ChildItem -Path $RootPath -Recurse -Force -File | Where-Object {
    ($_.Name -eq ".env" -or ($_.Name -like ".env.*" -and $_.Name -ne ".env.example")) -or
    ($_.Name -like "*.log") -or
    ($_.Name -like "*.tar") -or
    ($_.Name -like "*.tar.gz") -or
    ($_.Name -like "*.zip")
  }

  if ($forbiddenFiles) {
    $names = ($forbiddenFiles | ForEach-Object { $_.FullName }) -join ", "
    throw "ABORTADO por seguridad: se detectaron archivos prohibidos en el paquete: $names"
  }

  $forbiddenTopDirs = @("node_modules", "data", "dist", "exports", ".git")
  $forbiddenDirs = Get-ChildItem -Path $RootPath -Force -Directory | Where-Object {
    $_.Name -in $forbiddenTopDirs
  }
  $nestedForbidden = Get-ChildItem -Path $RootPath -Recurse -Force -Directory | Where-Object {
    $_.Name -in @("node_modules", ".git")
  }
  $allForbiddenDirs = @($forbiddenDirs) + @($nestedForbidden)

  if ($allForbiddenDirs.Count -gt 0) {
    $dirs = ($allForbiddenDirs | ForEach-Object { $_.FullName }) -join ", "
    throw "ABORTADO por seguridad: se detectaron carpetas prohibidas en el paquete: $dirs"
  }
}

function Copy-CleanTree {
  param(
    [string]$Source,
    [string]$Destination
  )

  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  $items = Get-ChildItem -Path $Source -Force

  foreach ($item in $items) {
    if ($item.PSIsContainer) {
      if ($item.Name -in @("node_modules", "dist", "exports", ".git")) {
        continue
      }
      Copy-CleanTree -Source $item.FullName -Destination (Join-Path $Destination $item.Name)
    } else {
      if (
        $item.Name -eq ".env" -or
        ($item.Name -like ".env.*" -and $item.Name -ne ".env.example") -or
        $item.Name -like "*.log" -or
        $item.Name -like "*.tar" -or
        $item.Name -like "*.tar.gz" -or
        $item.Name -like "*.zip"
      ) {
        continue
      }
      Copy-Item -Path $item.FullName -Destination (Join-Path $Destination $item.Name) -Force
    }
  }
}

if ($Mode -eq "zip") {
  $stagingDir = Join-Path ([System.IO.Path]::GetTempPath()) ("lol-copiloto-export-" + [guid]::NewGuid().ToString("N"))
  $zipPath = Join-Path $OutputDir "lol-copiloto-portable.zip"

  try {
    New-Item -ItemType Directory -Path $stagingDir -Force | Out-Null

    $rootFiles = @(
      "Dockerfile",
      "docker-compose.yml",
      "docker-compose.gpu.yml",
      ".dockerignore",
      ".gitignore",
      ".env.example",
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      "tsconfig.build.json",
      "README.md",
      "DOCKER.md"
    )

    foreach ($file in $rootFiles) {
      $srcFile = Join-Path $ProjectRoot $file
      if (Test-Path $srcFile) {
        Copy-Item -Path $srcFile -Destination (Join-Path $stagingDir $file) -Force
      }
    }

    $rootDirs = @("src", "public", "docker")
    foreach ($dir in $rootDirs) {
      $srcDir = Join-Path $ProjectRoot $dir
      if (Test-Path $srcDir) {
        Copy-CleanTree -Source $srcDir -Destination (Join-Path $stagingDir $dir)
      }
    }

    # Verificacion estricta: cero .env reales ni secretos antes de comprimir
    Assert-NoSecrets -RootPath $stagingDir

    if (Test-Path $zipPath) {
      Remove-Item -Path $zipPath -Force
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory(
      $stagingDir,
      $zipPath,
      [System.IO.Compression.CompressionLevel]::Optimal,
      $false
    )

    $sizeKB = [Math]::Round((Get-Item $zipPath).Length / 1KB, 1)
    Write-Host "Exportacion ZIP completada (sin secretos / sin .env):" -ForegroundColor Green
    Write-Host "  Archivo: $zipPath"
    Write-Host "  Tamano:  $sizeKB KB"
    Write-Host ""
    Write-Host "Nota: En la PC destino crea tu .env desde .env.example y ejecuta:" -ForegroundColor Cyan
    Write-Host "  docker compose up -d --build"
    Write-Host "  (Docker descargara automaticamente ollama/ollama:latest y el modelo qwen2.5:3b)."
  } finally {
    if (Test-Path $stagingDir) {
      Remove-Item -Path $stagingDir -Recurse -Force
    }
  }

  exit 0
}

# Mode: images (paquete offline con imagenes Docker: lol-copiloto + ollama)
Write-Host "Verificando Docker Desktop..." -ForegroundColor Cyan
& docker info *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host "ERROR: Docker Desktop no esta en ejecucion. Abre Docker Desktop, espera a que este listo y vuelve a intentar." -ForegroundColor Red
  exit 1
}

$bundleDir = Join-Path $OutputDir "lol-copiloto-offline"
$bundleDockerDir = Join-Path $bundleDir "docker"
$bundlePlaceholderDir = Join-Path $bundleDockerDir "lol-placeholder"

New-Item -ItemType Directory -Path $bundlePlaceholderDir -Force | Out-Null

Push-Location $ProjectRoot
try {
  Write-Host "Compilando imagen lol-copiloto:latest..." -ForegroundColor Cyan
  & docker compose build lol-copiloto
  if ($LASTEXITCODE -ne 0) {
    throw "Fallo 'docker compose build lol-copiloto'."
  }

  Write-Host "Descargando imagen ollama/ollama:latest..." -ForegroundColor Cyan
  & docker pull ollama/ollama:latest
  if ($LASTEXITCODE -ne 0) {
    throw "Fallo 'docker pull ollama/ollama:latest'."
  }

  $bundleFiles = @(
    "docker-compose.yml",
    "docker-compose.gpu.yml",
    ".env.example",
    "DOCKER.md"
  )
  foreach ($file in $bundleFiles) {
    $srcFile = Join-Path $ProjectRoot $file
    if (Test-Path $srcFile) {
      Copy-Item -Path $srcFile -Destination (Join-Path $bundleDir $file) -Force
    }
  }

  Copy-Item -Path (Join-Path $ProjectRoot "docker\lol-host-bridge.mjs") -Destination (Join-Path $bundleDockerDir "lol-host-bridge.mjs") -Force
  Copy-Item -Path (Join-Path $ProjectRoot "docker\import-portable.ps1") -Destination (Join-Path $bundleDockerDir "import-portable.ps1") -Force
  $gitkeep = Join-Path $ProjectRoot "docker\lol-placeholder\.gitkeep"
  if (Test-Path $gitkeep) {
    Copy-Item -Path $gitkeep -Destination (Join-Path $bundlePlaceholderDir ".gitkeep") -Force
  }

  $imagesTar = Join-Path $bundleDir "lol-copiloto-images.tar"
  Write-Host "Guardando imagenes (lol-copiloto:latest + ollama/ollama:latest) en $imagesTar..." -ForegroundColor Cyan
  & docker save -o $imagesTar lol-copiloto:latest ollama/ollama:latest
  if ($LASTEXITCODE -ne 0) {
    throw "Fallo 'docker save'."
  }

  if ($IncludeModels) {
    $volName = (& docker volume ls --format "{{.Name}}" | Where-Object { $_ -like "*ollama_models" } | Select-Object -First 1)
    if ([string]::IsNullOrWhiteSpace($volName)) {
      Write-Host "AVISO: No se encontro ningun volumen '*ollama_models' con modelos descargados todavia. Se omitio ollama-models.tar.gz." -ForegroundColor Yellow
    } else {
      Write-Host "Exportando volumen de modelos '$volName' a ollama-models.tar.gz..." -ForegroundColor Cyan
      & docker run --rm -v "${volName}:/from:ro" -v "${bundleDir}:/to" alpine tar -czf /to/ollama-models.tar.gz -C /from .
      if ($LASTEXITCODE -ne 0) {
        throw "Fallo al exportar el volumen de modelos '$volName'."
      }
    }
  }

  Assert-NoSecrets -RootPath $bundleDir

  $tarSizeMB = [Math]::Round((Get-Item $imagesTar).Length / 1MB, 1)
  Write-Host "Exportacion offline completada (sin secretos / sin .env):" -ForegroundColor Green
  Write-Host "  Carpeta:  $bundleDir"
  Write-Host "  Imagenes: $imagesTar ($tarSizeMB MB)"
  $modelsPath = Join-Path $bundleDir "ollama-models.tar.gz"
  if (Test-Path $modelsPath) {
    $modelsSizeMB = [Math]::Round((Get-Item $modelsPath).Length / 1MB, 1)
    Write-Host "  Modelos:  $modelsPath ($modelsSizeMB MB)"
  }
  Write-Host ""
  Write-Host "En la PC destino ejecuta:" -ForegroundColor Cyan
  Write-Host "  powershell -NoProfile -ExecutionPolicy Bypass -File docker\import-portable.ps1"
} finally {
  Pop-Location
}
