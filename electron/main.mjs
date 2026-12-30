import { app, BrowserWindow, Menu, Tray, dialog, nativeImage, shell } from 'electron';
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

let mainWindow = null;
let tray = null;
let started = null;
let isQuitting = false;

function resolveAppRoot() {
  return app.isPackaged ? process.resourcesPath : projectRoot;
}

function resolveEnvPath() {
  return path.join(app.getPath('userData'), '.env');
}

function ensureUserEnvFile(envPath) {
  if (fs.existsSync(envPath)) return;

  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  fs.writeFileSync(
    envPath,
    [
      'PORT=3000',
      'GEMINI_API_KEY=',
      'GEMINI_PRIMARY_MODEL=gemini-3.5-flash-lite',
      'GEMINI_FALLBACK_MODEL=gemini-flash-latest',
      'OLLAMA_URL=http://127.0.0.1:11434',
      'OLLAMA_LIVE_MODEL=qwen2.5:3b',
      'OLLAMA_POSTGAME_MODEL=qwen2.5:7b',
      'RIOT_API_KEY=',
      'LOL_LANG=es_MX',
      'LOL_LOCKFILE_PATH=',
      'LOL_HOST=127.0.0.1',
      'LOL_INSTALL_DIR=',
      'LOL_LCU_PROXY_PORT=0',
      'PUBLIC_HOST=',
      '',
    ].join('\n'),
    'utf8',
  );
}

function loadDesktopEnv() {
  process.env.RIFT_SPOTTER_ROOT = resolveAppRoot();
  process.env.RIFT_SPOTTER_DATA = path.join(app.getPath('userData'), 'data');
  process.env.RIFT_SPOTTER_VERSION = app.getVersion();

  if (app.isPackaged) {
    const userEnvPath = resolveEnvPath();
    ensureUserEnvFile(userEnvPath);
    process.env.RIFT_SPOTTER_ENV = userEnvPath;
    dotenv.config({ path: userEnvPath });
  } else {
    const projectEnvPath = path.join(projectRoot, '.env');
    process.env.RIFT_SPOTTER_ENV = projectEnvPath;
    dotenv.config({ path: projectEnvPath });
  }

  // La app de escritorio habla directo con LoL en loopback; el puente Docker no aplica.
  process.env.LOL_HOST = '127.0.0.1';
  process.env.LOL_LCU_PROXY_PORT = '0';
  // El QR debe apuntar al puerto real de esta app, no al mapeo PUBLIC_PORT de Docker.
  process.env.PUBLIC_PORT = '0';
}

function loadTrayIcon() {
  const iconPath = path.join(resolveAppRoot(), 'public', 'icon.png');
  if (fs.existsSync(iconPath)) {
    return nativeImage.createFromPath(iconPath);
  }
  return nativeImage.createEmpty();
}

function showMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function showPcPanel() {
  showMainWindow();
  if (started && mainWindow) {
    void mainWindow.loadURL(started.pcUrl);
  }
}

function createTray() {
  tray = new Tray(loadTrayIcon());
  tray.setToolTip(`Rift Spotter ${app.getVersion()}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Abrir panel PC', click: () => showPcPanel() },
      {
        label: 'Configuracion',
        click: () => {
          showMainWindow();
          if (started && mainWindow) {
            void mainWindow.loadURL(`${started.pcUrl}?settings=1`);
          }
        },
      },
      {
        label: 'Abrir vista movil',
        click: () => {
          showMainWindow();
          if (started && mainWindow) {
            void mainWindow.loadURL(`http://127.0.0.1:${started.port}/`);
          }
        },
      },
      {
        label: 'Abrir URL del telefono',
        click: () => {
          if (started) void shell.openExternal(started.mobileUrl);
        },
      },
      { type: 'separator' },
      {
        label: 'Salir',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('click', () => showPcPanel());
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 820,
    minWidth: 720,
    minHeight: 640,
    title: `Rift Spotter ${app.getVersion()}`,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow?.hide();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      const localHosts = new Set(['127.0.0.1', 'localhost', started?.lanIp].filter(Boolean));
      if (started && localHosts.has(parsed.hostname) && Number(parsed.port || '80') === started.port) {
        void mainWindow?.loadURL(url);
        return { action: 'deny' };
      }
    } catch {
      // Fall through to the system browser for malformed URLs.
    }
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (started) {
    void mainWindow.loadURL(started.pcUrl);
  }
}

async function bootServer() {
  const runtimeUrl = pathToFileURL(path.join(app.getAppPath(), 'dist', 'runtime.js')).href;
  const runtime = await import(runtimeUrl);
  started = await runtime.startCopilot();
  runtime.printCopilotBanner(started);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(async () => {
    try {
      loadDesktopEnv();
      await bootServer();
      createMainWindow();
      createTray();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      dialog.showErrorBox('Rift Spotter', `No se pudo iniciar la aplicacion.\n\n${message}`);
      app.quit();
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.on('window-all-closed', () => {
    // En Windows/macOS la app sigue viva en la bandeja mientras LoL esta abierto.
  });
}
