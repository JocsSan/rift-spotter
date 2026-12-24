# ==============================================================================
# Dockerfile de LoL Copiloto IA (Compilación Multi-Etapa / Multi-Stage Build)
#
# ¿Por qué 2 etapas?
# - Etapa 1 (builder): instala TypeScript y compila el código fuente (src -> dist).
# - Etapa 2 (runtime): copia SOLO el resultado compilado y las dependencias de
#   producción, logrando una imagen liviana y sin secretos (.env bloqueado en
#   .dockerignore; las claves se inyectan solo al arrancar con docker-compose).
# ==============================================================================

# ------------------------------------------------------------------------------
# ETAPA 1: Compilación de TypeScript (builder)
# ------------------------------------------------------------------------------
# Imagen oficial ligera de Node.js 20 sobre Alpine Linux
FROM node:20-alpine AS builder

# Carpeta de trabajo dentro del contenedor
WORKDIR /app

# Copiamos primero package.json y package-lock.json para aprovechar la caché de Docker
COPY package*.json ./
# Instala todas las dependencias exactas del lockfile (incluye TypeScript para compilar)
RUN npm ci

# Copiamos configuración de TypeScript y el código fuente del backend
COPY tsconfig*.json ./
COPY src ./src
# Compila src/ -> dist/ usando tsconfig.build.json
RUN npm run build

# ------------------------------------------------------------------------------
# ETAPA 2: Imagen final de producción (runtime)
# ------------------------------------------------------------------------------
FROM node:20-alpine AS runtime
WORKDIR /app

# Indica a Node.js y Express que corran en modo producción
ENV NODE_ENV=production

# Instala únicamente dependencias de producción (sin TypeScript ni herramientas dev)
# e incluye msedge-tts (voz neural latina), express, ws y qrcode
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Trae el servidor compilado desde la Etapa 1 (dist/)
COPY --from=builder /app/dist ./dist
# Copia la interfaz web móvil Modo Reojo (HTML, CSS, JS)
COPY public ./public

# Precrea las carpetas persistentes de caché (Data Dragon del parche y OP.GG en vivo)
# y asigna permisos al usuario sin privilegios "node" (seguridad: no correr como root)
RUN mkdir -p /app/data/patch-cache /app/data/opgg-cache && chown -R node:node /app
USER node

# Puerto interno del servidor web + WebSocket (mapeado en docker-compose.yml)
EXPOSE 3000

# Verificación automática de salud cada 30s contra /api/status
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/status >/dev/null || exit 1

# Comando principal que arranca el servidor compilado en producción
CMD ["node", "dist/index.js"]
