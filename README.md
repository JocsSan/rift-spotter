# 🎯 Rift Spotter — Copiloto Táctico en Vivo para League of Legends

**Rift Spotter** convierte tu teléfono o un navegador secundario en un *spotter* táctico en tiempo real para **League of Legends** (Top, Jungla, Mid, ADC y Support).

> **100% compatible con Riot Games / Riot Vanguard:** no inyecta overlays, no lee memoria del proceso y no automatiza clics ni teclado dentro de la partida. Solo consulta las APIs locales oficiales de Riot (`LCU` y `Live Client Data 127.0.0.1:2999`), Data Dragon y datos públicos de **OP.GG**.

---

## ✨ Qué incluye

- **📱 Interfaz Modo Reojo (Celular o Navegador):** tarjetas visuales pensadas para leerse en menos de 1 segundo sin distraerte, con pantalla siempre encendida (*Wake Lock*).
- **🗣️ Voz Neural Latina Gratuita (`msedge-tts`):** 6 voces naturales en español latino con sistema de colas inteligente (sin traslapes, repite avisos críticos como subir habilidad o backear hasta que se cumplan).
- **📊 Datos Reales de OP.GG en Vivo + Tu Cuenta:**
  - Pantalla de **Inicio / Tier List** con tus mejores campeones (maestría + WR reciente) cruzados con el meta actual.
  - **7–8 sugerencias en Selección de Campeones** combinando tu pool, sinergia de composición (AD/AP/Tanque/CC) y WR del parche.
- **⚡ Cero Clics en Selección de Campeones:** carga automática de **Runas**, **Ruta de Tienda** y **Hechizos de Invocador** al elegir campeón.
- **🎯 Selector Manual de Línea en 1 Toque (`Auto | TOP | JG | MID | ADC | SUP`):** ideal cuando juegas comodín, normales o cambias línea con un aliado; sincroniza al instante picks, builds, matchups y alertas.
- **🛡️ Builds Dinámicas y Exclusividad Real de Tienda:**
  - Ruta completa `EARLY ▸ MID ▸ LATE` + **qué comprar en este back** (incluso componentes baratos desde 300g según tu oro actual).
  - Adaptación en vivo contra amenazas reales (`🩸 ANTI-CURA`, `🛡️ ANTI-ESCUDOS`, `🛡️ ANTI-AP`, `🛡️ ANTI-AD`, `🗡️ ANTI-TANQUE`) bloqueando pares mutuamente excluyentes (ej. Cuchilla Oscura + Lord Dominik, Sterak + Malmortius).
- **🔢 Matriz Clásica 4×18 de Habilidades:** íconos oficiales y auto-corrección instantánea si subes mal un nivel.
- **🌲 Rutas Dinámicas de Jungla + Postura + Radar Doble:**
  - Orden real de campamentos según lado **Azul (`ORDER`)** o **Rojo (`CHAOS`)**, *half-clears* post-back y rotación automática hacia **Dragón / Larvas / Heraldo / Barón**.
  - Banner dinámico de postura (**`🔥 JUEGA AGRESIVO` / `⚖️ CONTROLADO` / `🛡️ JUEGA PASIVO`**).
  - **Radar de Junglas (Rival + Tu Jungla):** estima peligro de gank enemigo y ventanas de gank de tu jungla aliado.
- **🧠 IA Híbrida Gratuita con Respaldo Local:** `Gemini Flash` (cloud) → `Ollama` (`qwen2.5:3b` local sin API key) → motor matemático determinista (~2 ms).

---

## 🚀 Opción A: Levantar con Docker (Recomendado para compartir · Incluye Ollama)

Docker empaqueta el servidor, la voz neural latina y **Ollama** (descargando automáticamente el modelo local `qwen2.5:3b`).

### Requisitos
1. **Docker Desktop** instalado y abierto.
2. **Node.js 20+** en Windows (únicamente para correr el puente ligero hacia el cliente de LoL cuando juegues partidas reales).

### Paso a paso

**1. Clonar el repositorio y entrar a la carpeta:**
```powershell
git clone https://github.com/JocsSan/rift-spotter.git
cd rift-spotter
```

**2. Crear tu archivo `.env` a partir de `.env.example`:**
```powershell
Copy-Item .env.example .env
```
Edita `.env` con tus datos (no necesitas `GEMINI_API_KEY` si vas a usar Ollama local):
```env
# Puerto para abrir en tu navegador / celular (puedes usar 3000, 4000, etc.)
PORT=3000

# IP Wi-Fi de tu PC (sácala con `ipconfig` -> Dirección IPv4) para que funcione el QR en tu celular
PUBLIC_HOST=192.168.1.XX

# Ruta donde tienes instalado League of Legends (usa diagonales /)
LOL_INSTALL_DIR=C:/Riot Games/League of Legends

# Opcional: clave gratuita de Google AI Studio (si la dejas vacía, usa Ollama local)
GEMINI_API_KEY=
```

**3. Construir y levantar todo el stack:**
```powershell
# Solo CPU:
docker compose up -d --build

# O si tienes tarjeta NVIDIA (acelera Ollama por GPU):
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build
```

**4. Enlazar con League of Legends en Windows (cuando vayas a jugar):**
Como LoL solo escucha en `127.0.0.1` dentro de Windows y Docker corre en una red Linux aislada, abre una terminal en la carpeta del proyecto y deja corriendo:
```powershell
node docker/lol-host-bridge.mjs
```
*(Si el Firewall de Windows te pide permiso, acepta en redes privadas.)*

**5. Abrir Rift Spotter en tu navegador o celular:**
- **En el navegador de tu PC:** abre `http://localhost:3000` (o `http://localhost:4000` si pusiste `PORT=4000`). También puedes abrir `http://localhost:3000/pc` para ver en grande el código QR.
- **En el navegador de tu celular (mismo Wi-Fi):** escanea el QR de los logs (`docker compose logs -f lol-copiloto`) o entra directo a `http://TU_IP_WIFI:3000` (ej. `http://192.168.1.50:4000` si cambiaste a puerto `4000`).
- **¿Quieres probarlo sin abrir LoL?** Abajo del todo toca **"🧪 Herramientas de Prueba / Modo Demo"** y simula Jungla, Top, Support o Draft en vivo.

---

## 🖥️ Opción C: App de escritorio para Windows y macOS (Recomendado para jugar)

La app nativa corre en el mismo sistema que League of Legends, así que lee el `lockfile` y consulta LCU / Live Client en `127.0.0.1` sin Docker ni puente TCP. Incluye bandeja del sistema, panel PC y el QR para el teléfono.

Detecta automáticamente:
- **Windows:** `C:\Riot Games\League of Legends\lockfile` y las rutas habituales en `D:\`, `E:\` y `Program Files`.
- **macOS:** `/Applications/League of Legends.app/Contents/LoL/lockfile`.

### Probarla en desarrollo
```powershell
npm install
npm run desktop
```

### Generar instaladores
```powershell
# Windows (.exe NSIS) — se puede construir en esta PC
npm run dist:win

# macOS (.dmg) — hay que construirlo en una Mac
npm run dist:mac
```

Los instaladores quedan en `release/`. En la app empaquetada, la configuración vive en la carpeta de datos del usuario. Abre **Configuración** para elegir **Gemini** (con tu propia API key), **Ollama local** o **Motor matemático**.

---

## 💻 Opción B: Levantar directo en Windows (Sin Docker)

Si ya tienes **Node.js 20+** en Windows, puedes correrlo directo sin Docker ni puente TCP (detecta tu IP Wi-Fi y las rutas comunes de LoL en Windows y macOS automáticamente):

```powershell
git clone https://github.com/JocsSan/rift-spotter.git
cd rift-spotter
npm install
Copy-Item .env.example .env
npm start
```

- Abre **`http://localhost:3000`** en tu navegador o escanea el código QR que aparece en la terminal desde tu celular.
- Para modo desarrollo con recarga automática al editar código: `npm run dev`.

---

## 🧪 Comandos útiles y pruebas

```powershell
# Verificar tipos TypeScript
npm run typecheck

# Compilar a producción (dist/)
npm run build

# Ejecutar la suite completa de tests (30 tests)
npm test
```

Más detalles sobre exportación offline de imágenes Docker y volúmenes de Ollama en [DOCKER.md](./DOCKER.md).
