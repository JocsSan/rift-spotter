# Rift Spotter

Copiloto táctico en vivo para **League of Legends**. Deja el celular o una segunda pantalla junto a la PC y mira picks, builds, habilidades, jungla y alertas sin tapar la partida.

Habla con las APIs locales oficiales de Riot (`LCU` y Live Client Data en `127.0.0.1`), Data Dragon y el meta público de OP.GG. No inyecta overlays, no lee memoria del juego y no automatiza clics ni teclado dentro de la partida.

Esta guía cubre dos caminos:

- **[Para jugadores](#para-jugadores)** — instalar, abrir y jugar.
- **[Para desarrolladores](#para-desarrolladores)** — clonar, correr, probar y empaquetar.

---

## Qué hace

- **Vista móvil “Modo Reojo”** con tarjetas grandes, voz neural latina y pantalla siempre encendida.
- **Inicio** con tus mejores campeones (maestría + winrate reciente) cruzados con el meta de OP.GG.
- **Selección de campeones:** sugerencias de draft, y carga automática de runas, ruta de tienda y hechizos al elegir.
- **En partida:** qué comprar en este back, ruta de ítems, orden de habilidades, rutas de jungla y radar de ganks.
- **Selector de línea** (`Auto | Top | Jungla | Medio | Tirador | Soporte`) cuando juegas comodín o cambias rol.
- **IA configurable:** Gemini con tu API key, Ollama local, o motor matemático determinista.

El teléfono y la PC tienen que estar en **el mismo Wi-Fi**. El servidor corre en tu computadora; el celular solo abre la página.

```text
League of Legends  →  Rift Spotter en tu PC  →  navegador del celular
   LCU + Live API         puerto 3000                 QR en la LAN
```

---

## Para jugadores

### Qué necesitas

| Pieza | Para qué |
| --- | --- |
| Windows o macOS | Aquí corre League of Legends y Rift Spotter |
| League of Legends | Cliente oficial abierto en esa misma PC |
| Un celular o segundo navegador | Para mirar el copiloto de reojo |
| Wi-Fi compartido | El teléfono entra a la IP de tu PC |
| Node.js 20+ | Solo si vas a arrancar el proyecto desde el código |

La IA **no es obligatoria**. Sin Gemini ni Ollama, el copiloto sigue recomendando con el motor matemático.

### Arranque más simple (desde el código)

En la PC donde juegas:

**Windows (PowerShell)**

```powershell
git clone https://github.com/JocsSan/rift-spotter.git
cd rift-spotter
npm install
npm start
```

**macOS (Terminal)**

```bash
git clone https://github.com/JocsSan/rift-spotter.git
cd rift-spotter
npm install
npm start
```

Rift Spotter detecta solo la IP de tu red y las rutas habituales de LoL:

- Windows: `C:\Riot Games\League of Legends`, y también `D:\`, `E:\` o `Program Files`
- macOS: `/Applications/League of Legends.app`

Cuando arranque verás un QR en la terminal.

### Conectar el celular

1. En la PC abre `http://localhost:3000/pc`. Ahí está el QR grande.
2. En el celular, con la cámara, escanea el QR. O entra a la URL que aparece debajo, del estilo `http://192.168.1.50:3000`.
3. Si Windows pregunta por el Firewall, permite el acceso en **redes privadas**.
4. En la pantalla de inicio, el estado debe pasar de “Esperando cliente LoL” a conectado cuando abras el cliente.

Consejo: en el navegador del teléfono usa **Agregar a pantalla de inicio**. La app pide mantener la pantalla encendida mientras juegas.

### Primera partida

1. Deja Rift Spotter abierto en la PC.
2. Abre League of Legends e inicia sesión.
3. Entra a cola. La vista del celular cambia sola a **Selección**.
4. Si la línea no es la que vas a jugar, toca `Top`, `Jungla`, `Medio`, `Tirador` o `Soporte`.
5. Al elegir campeón se cargan runas, tienda y hechizos. Revisa la tienda del cliente si quieres confirmar.
6. En partida, mira el celular en los backs, al subir de nivel o cuando el copiloto avise por voz.

Pestañas de arriba:

| Pestaña | Cuándo aparece |
| --- | --- |
| Inicio | Fuera de partida: meta, tu pool y la última partida |
| Selección | Champ select o Swiftplay |
| En partida | Mientras estás en el mapa |
| Post-partida | Al terminar, con el resumen y el coach |

### Elegir cómo piensa el copiloto

Toca **Configuración** (en el panel de la PC, en el Inicio o con el botón flotante del celular).

| Motor | Cuándo usarlo | Qué necesitas |
| --- | --- | --- |
| **Gemini** | Respuestas más conversadas, en la nube | Una API key propia de [Google AI Studio](https://aistudio.google.com/apikey) |
| **Ollama local** | Todo en tu PC, sin clave | [Ollama](https://ollama.com) corriendo y el modelo `qwen2.5:3b` |
| **Motor matemático** | Cero IA, recomendaciones deterministas | Nada extra |

Para Ollama, en la PC:

```powershell
ollama pull qwen2.5:3b
```

La clave de Gemini se guarda en tu máquina. La pantalla solo muestra los últimos dígitos.

### App de escritorio

La app nativa abre el panel de la PC, deja un icono en la bandeja y habla con LoL en `127.0.0.1` sin Docker ni puentes.

Si ya tienes el código:

```powershell
npm install
npm run desktop
```

Cerrar la ventana la manda a la bandeja. Para salir de verdad: clic derecho en el icono → **Salir**.

Los instaladores (`.exe` en Windows, `.dmg` en macOS) se generan con los comandos de la sección de desarrolladores y quedan en `release/`. En la app instalada, la configuración vive en la carpeta de datos del usuario.

### Problemas frecuentes

**El celular no abre la página**  
Misma red Wi-Fi, sin datos móviles. Prueba la URL a mano. En Windows, Firewall → permitir Node.js o Rift Spotter en redes privadas. Evita VPN, Hotspot de invitados o redes que aíslan clientes.

**Dice “Esperando cliente LoL”**  
Abre el cliente de Riot e inicia sesión. Si LoL está en otra carpeta, define `LOL_INSTALL_DIR` o `LOL_LOCKFILE_PATH` en `.env` (ver más abajo).

**El QR apunta a una IP rara** (`172.x`, `10.x` de Docker/WSL)  
Pon tu IPv4 real en `PUBLIC_HOST`. En Windows sale con `ipconfig` → Dirección IPv4 del adaptador Wi-Fi o Ethernet.

**La voz no suena**  
La voz neural necesita internet. Elige otra voz en Inicio y sube el volumen del navegador. Algunos teléfonos piden un toque en la página antes de reproducir audio.

**Ollama no responde**  
El copiloto sigue con el motor matemático. Comprueba que Ollama esté abierto en `http://127.0.0.1:11434` y que exista el modelo: `ollama list`.

**El puerto 3000 está ocupado**  
Crea `.env` y cambia `PORT=3001`. Reinicia y usa el puerto nuevo en el navegador.

---

## Para desarrolladores

### Requisitos

- **Node.js 20+** y npm
- Git
- League of Legends, solo para probar LCU / Live Client de verdad
- Opcional: Docker Desktop, Ollama, una GPU NVIDIA

El frontend es HTML/CSS/JS en `public/`. El backend es TypeScript + Express + WebSocket.

### Puesta en marcha

```powershell
git clone https://github.com/JocsSan/rift-spotter.git
cd rift-spotter
npm install
Copy-Item .env.example .env
npm run dev
```

En macOS o Linux:

```bash
cp .env.example .env
npm run dev
```

`.env` es opcional: sin archivo, el servidor usa los valores por defecto (`PORT=3000`, Ollama en `127.0.0.1:11434`, idioma `es_MX`).

- Recarga al editar: `npm run dev`
- Arranque normal: `npm start`
- Vista móvil: `http://localhost:3000`
- Panel PC + QR: `http://localhost:3000/pc`

`npm run dev` y `npm start` usan `tsx` y no requieren compilar. La app de escritorio sí: `npm run desktop` ejecuta `npm run build` y luego Electron.

### Variables de entorno

Copia `.env.example`. Ninguna clave se sube al repo (`.env` está en `.gitignore`).

| Variable | Default | Uso |
| --- | --- | --- |
| `PORT` | `3000` | Puerto HTTP + WebSocket |
| `GEMINI_API_KEY` | vacío | Clave inicial de Gemini; también se puede pegar en Configuración |
| `GEMINI_PRIMARY_MODEL` | `gemini-3.5-flash-lite` | Modelo principal |
| `GEMINI_FALLBACK_MODEL` | `gemini-flash-latest` | Reintento si el principal falla |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Servidor local de Ollama |
| `OLLAMA_LIVE_MODEL` | `qwen2.5:3b` | Modelo en vivo |
| `OLLAMA_POSTGAME_MODEL` | `qwen2.5:7b` | Reservado para post-partida |
| `RIOT_API_KEY` | vacío | Opcional |
| `LOL_LANG` | `es_MX` | Idioma de Data Dragon |
| `LOL_LOCKFILE_PATH` | vacío | Ruta explícita al `lockfile` del cliente |
| `LOL_INSTALL_DIR` | vacío | Carpeta de instalación de LoL |
| `PUBLIC_HOST` | autodetectado | IP que va en el QR del teléfono |
| `PUBLIC_PORT` | `0` | Puerto anunciado en el QR (útil detrás de Docker) |

Solo Docker:

| Variable | Uso |
| --- | --- |
| `LOL_HOST` | Host donde el contenedor alcanza el puente (`host.docker.internal`) |
| `LOL_LCU_PROXY_PORT` | Puerto del puente LCU (`2998`) |
| `PULL_POSTGAME_MODEL` | `true` para que `ollama-init` baje también `qwen2.5:7b` |

Los ajustes de IA de la UI se guardan en `data/ai-settings.json`. El perfil (pool, auto-aplicar runas, etc.) vive en `data/profile.json`. Esas carpetas no se versionan.

### Scripts

```powershell
npm run dev          # servidor con recarga
npm start            # servidor con tsx
npm run build        # compila src/ → dist/
npm run start:prod   # node dist/index.js
npm run desktop      # build + Electron
npm run dist:win     # instalador NSIS x64 (Windows)
npm run dist:mac     # DMG (hay que construirlo en una Mac)
npm run typecheck    # TypeScript sin emitir
npm test             # suite node:test
```

### Mapa del código

```text
electron/main.mjs          App de escritorio, bandeja y panel PC
public/                    UI móvil, panel /pc, estilos y PWA
src/index.ts               Entrada CLI
src/runtime.ts             Arranque, IP LAN y banner con QR
src/server.ts              HTTP, WebSocket, LCU y ajustes
src/config.ts              .env y rutas de datos
src/engine/                Builds, habilidades, exclusividad de ítems
src/services/              LCU, Live Client, OP.GG, IA, TTS, parche
src/utils/lolPaths.ts      Rutas del lockfile en Windows, macOS y Docker
src/utils/appVersion.ts    Versión de la app leída de package.json
src/tests/                 Tests del motor, servidor, IA, rutas y versión
docker/                    Puente LoL y scripts portátiles
```

Flujo en runtime:

1. `LcuConnector` lee el `lockfile`, sigue champ select y aplica runas / tienda / hechizos por la API local.
2. `LiveClientMonitor` consulta `https://127.0.0.1:2999` durante la partida.
3. `PatchSync` y OP.GG alimentan ítems, campeones y meta.
4. `MathEngine` arma el snapshot táctico; `AiOrchestrator` pide consejo al motor elegido y, si falla, cae al motor matemático.
5. El celular recibe el estado por WebSocket y la voz por `msedge-tts`.

APIs locales útiles al depurar:

- `GET /api/status` — versión de la app, parche, LCU y Live API
- `GET /api/qr` — URL LAN y QR
- `GET|POST /api/settings/ai` — motor de IA (nunca devuelve la clave completa)

### Versiones

La versión de Rift Spotter es el campo `version` de `package.json`. Electron, el instalador, el banner, la UI y `/api/status` leen ese mismo número. El parche de LoL (`patchVersion`) es otro dato: cambia con Data Dragon y no sube la versión de la app.

Al publicar un lote:

1. Sube `version` en `package.json` y `package-lock.json` (`patch` para correcciones, `minor` para funciones, `major` si rompes config, datos o el instalador).
2. Anota el cambio en [CHANGELOG.md](./CHANGELOG.md).
3. Crea el tag `vX.Y.Z` sobre `main` y publica el GitHub Release con los instaladores de `release/`.

### App de escritorio y empaquetado

```powershell
npm run desktop
```

Electron carga `dist/runtime.js`, sirve la UI y abre `/pc`. En desarrollo lee el `.env` del repo. En la app empaquetada crea uno en la carpeta de datos del usuario.

```powershell
npm run dist:win
```

```bash
npm run dist:mac
```

Salida: `release/`. El instalador de Windows permite elegir carpeta. Iconos en `build/`.

### Docker (opcional)

Docker empaqueta el servidor y Ollama. En Windows, LoL solo escucha en loopback, así que hace falta un puente en la PC anfitriona.

1. Copia `.env.example` a `.env` y completa `PUBLIC_HOST` y, si hace falta, `LOL_INSTALL_DIR` (usa `/` en la ruta).
2. Levanta el stack:

```powershell
docker compose up -d --build
```

Con GPU NVIDIA:

```powershell
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build
```

3. Cuando vayas a jugar, deja corriendo el puente:

```powershell
node docker/lol-host-bridge.mjs
```

4. Abre `http://localhost:3000` o el QR de `docker compose logs -f lol-copiloto`.

Exportar el proyecto a otra PC, volúmenes de Ollama y comandos de importación están en [DOCKER.md](./DOCKER.md).

### Tests

```powershell
npm test
npm run typecheck
```

La suite usa `node:test` y no necesita LoL abierto. Cubre el motor táctico, endpoints, champ select, rutas del lockfile, el guardado de ajustes de IA y la versión de la app.

Antes de un PR conviene correr también `npm run build`.

### Notas de seguridad y Riot

- Las APIs de LoL se consultan solo en loopback, con el certificado local de Riot acotado a esas peticiones.
- Preseleccionar un campeón sugerido carga runas y tienda; el hover en el cliente es opt-in y no completa el pick.
- No subas `.env`, `data/` ni claves. `.dockerignore` ya excluye secretos de la imagen.

---

## Enlaces

- Repositorio: [github.com/JocsSan/rift-spotter](https://github.com/JocsSan/rift-spotter)
- Docker avanzado: [DOCKER.md](./DOCKER.md)
- Clave de Gemini: [Google AI Studio](https://aistudio.google.com/apikey)
- Ollama: [ollama.com](https://ollama.com)
