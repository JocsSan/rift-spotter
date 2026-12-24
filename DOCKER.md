# Docker para LoL Copiloto IA

Esta configuración empaqueta **todo el proyecto** (servidor Node.js de producción, datos **OP.GG en vivo** con caché persistente en `copiloto_data:/app/data/opgg-cache`, exclusión estricta de ítems de tienda, indicador de riesgo de gank, rutas de jungla dinámicas post-back, voz neural latina gratuita con `msedge-tts`, interfaz web móvil **Modo Reojo** y **Ollama** con descarga automática de modelo local) **sin incluir ninguna API key** dentro de la imagen (`.dockerignore` bloquea `.env`, `data/` y `exports/`).

## 1. Preparar variables de entorno (`.env`)

Las llaves solo se leen en tiempo de ejecución desde tu archivo `.env` local (nunca se copian al contenedor ni a la imagen):

```env
GEMINI_API_KEY=tu_clave_aqui
RIOT_API_KEY=
PUBLIC_HOST=192.168.1.XX
LOL_INSTALL_DIR=D:/Riot Games/League of Legends
PULL_POSTGAME_MODEL=false
```

- `PUBLIC_HOST`: IP Wi-Fi de tu PC para que el QR apunte directo a tu teléfono.
- `LOL_INSTALL_DIR`: carpeta donde tienes instalado League of Legends (solo lectura `:ro`).
- `PULL_POSTGAME_MODEL=true`: opcional, si además de `qwen2.5:3b` quieres que `ollama-init` descargue `qwen2.5:7b` automáticamente.

> Si dejas `GEMINI_API_KEY` vacía, el copiloto sigue funcionando usando **Ollama local** + motor matemático determinista.

## 2. Levantar todo el stack

### Con GPU NVIDIA (recomendado para tu RTX 4060)
```powershell
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build
```

### Solo CPU
```powershell
docker compose up -d --build
```

Al iniciar:
1. `ollama` levanta el servidor local de IA en el puerto `11434`.
2. `ollama-init` descarga automáticamente `qwen2.5:3b` (y `qwen2.5:7b` si `PULL_POSTGAME_MODEL=true`) en el volumen persistente `ollama_models`.
3. `lol-copiloto` levanta la app compilada (`dist/index.js`) en el puerto `3000`.

## 3. Conectar con LoL real desde Windows

Como League of Legends solo escucha en `127.0.0.1` en Windows y el contenedor corre en Linux, cuando vayas a jugar usando Docker abre una terminal en tu PC y ejecuta:

```powershell
node docker/lol-host-bridge.mjs
```

Ese puente TCP reenvía únicamente los puertos oficiales de Riot (`2999` Live Client Data y el puerto dinámico del `lockfile` de LCU) hacia el contenedor sin tocar memoria ni archivos del juego.

## 4. Comandos útiles

```powershell
# Ver estado de contenedores y salud
docker compose ps

# Ver logs en vivo (incluye el QR para el teléfono)
docker compose logs -f lol-copiloto

# Detener todo sin borrar modelos descargados ni caché
docker compose down
```

## 5. Exportar a otra PC (¿incluye Ollama?)

Depende de cómo exportes el proyecto:

- **Con el paquete ligero (`-Mode zip`):** **SÍ incluye Ollama** automáticamente al desplegar. El ZIP no pesa gigabytes porque solo lleva el código y los archivos Docker, pero `docker-compose.yml` levanta el contenedor `ollama/ollama:latest` y `ollama-init` descarga `qwen2.5:3b` (y `qwen2.5:7b` si `PULL_POSTGAME_MODEL=true`) la primera vez que ejecutas `docker compose up -d --build` (requiere internet en la PC destino).
- **Con `docker save` manual de solo `lol-copiloto:latest`:** **NO incluye Ollama**, porque Ollama es una imagen separada (`ollama/ollama:latest`) y los pesos de los modelos (`qwen2.5`) viven aparte dentro del volumen `ollama_models`. Para llevarlo offline usa `-Mode images` (empaqueta ambas imágenes) y añade `-IncludeModels` si también quieres llevar los modelos ya descargados.

| Opción | Qué incluye | Cuándo usarla | Tamaño aprox. |
| --- | --- | --- | --- |
| `-Mode zip` | Código fuente + `Dockerfile` + `docker-compose*.yml` + scripts (sin `.env`) | La PC destino tiene internet | ~100–250 KB |
| `-Mode images` | Imágenes `lol-copiloto:latest` + `ollama/ollama:latest` + compose | No quieres compilar ni bajar imágenes | ~2–4 GB |
| `-Mode images -IncludeModels` | Todo lo anterior + volumen `ollama_models` (`qwen2.5`) | Offline total sin volver a bajar modelos | ~4–8 GB |

> **Seguridad:** Ninguna opción incluye `.env`, `GEMINI_API_KEY`, `node_modules/` ni `data/`. El script `export-portable.ps1` aborta si detecta algún `.env` real.

### Exportar en esta PC

```powershell
# Opción A: ZIP portátil ligero (no requiere tener Docker Desktop abierto)
powershell -NoProfile -ExecutionPolicy Bypass -File docker\export-portable.ps1 -Mode zip

# Opción B: Paquete offline con imágenes Docker (lol-copiloto + ollama)
powershell -NoProfile -ExecutionPolicy Bypass -File docker\export-portable.ps1 -Mode images

# Opción B+: Paquete offline total incluyendo los modelos de Ollama ya descargados
powershell -NoProfile -ExecutionPolicy Bypass -File docker\export-portable.ps1 -Mode images -IncludeModels
```

### Importar en la PC destino

**Si llevaste `exports\lol-copiloto-portable.zip` (Opción A):**

1. Descomprime el ZIP en una carpeta (por ejemplo `C:\proyectos\lol-copiloto`).
2. Copia `.env.example` a `.env` y llena `GEMINI_API_KEY` (opcional) y `PUBLIC_HOST`.
3. Levanta todo el stack (descarga Ollama y `qwen2.5:3b` automáticamente):
   ```powershell
   docker compose up -d --build
   # O con GPU NVIDIA:
   docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build
   ```

**Si llevaste `exports\lol-copiloto-offline\` (Opción B / B+):**

1. Copia la carpeta `lol-copiloto-offline` a la PC destino.
2. Abre Docker Desktop y ejecuta:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File docker\import-portable.ps1 -Start
   # O con GPU NVIDIA:
   powershell -NoProfile -ExecutionPolicy Bypass -File docker\import-portable.ps1 -Start -Gpu
   ```
3. Si vas a usar una `GEMINI_API_KEY`, edita el `.env` generado y reinicia `docker compose -p lol-copiloto up -d --no-build`.
