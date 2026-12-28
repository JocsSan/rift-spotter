import fs from 'node:fs';
import net from 'node:net';

const LIVE_LISTEN_PORT = 2999;
const LIVE_TARGET_PORT = 2999;
const LCU_PROXY_LISTEN_PORT = Number.parseInt(process.env.LOL_LCU_PROXY_PORT || '2998', 10);

const homeDir = process.env.HOME || process.env.USERPROFILE || '';
const installDir = (process.env.LOL_INSTALL_DIR || '').trim();

const LOCKFILE_CANDIDATES = [
  process.env.LOL_LOCKFILE_PATH,
  installDir ? `${installDir.replace(/[\\/]+$/, '')}/lockfile` : '',
  installDir ? `${installDir.replace(/[\\/]+$/, '')}/Contents/LoL/lockfile` : '',
  'D:\\Riot Games\\League of Legends\\lockfile',
  'C:\\Riot Games\\League of Legends\\lockfile',
  'E:\\Riot Games\\League of Legends\\lockfile',
  'C:\\Program Files\\Riot Games\\League of Legends\\lockfile',
  '/Applications/League of Legends.app/Contents/LoL/lockfile',
  homeDir ? `${homeDir}/Applications/League of Legends.app/Contents/LoL/lockfile` : '',
].filter(Boolean);

function getActiveLcuPort() {
  for (const filePath of LOCKFILE_CANDIDATES) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8').trim();
      const parts = raw.split(':');
      if (parts.length < 5) continue;
      const port = Number.parseInt(parts[2], 10);
      if (Number.isFinite(port) && port > 0) return port;
    } catch {
      // Try next lockfile candidate
    }
  }
  return null;
}

function createTcpForwarder(listenPort, resolveTargetPort, label) {
  const server = net.createServer((clientSocket) => {
    const targetPort = resolveTargetPort();
    if (!targetPort) {
      clientSocket.destroy();
      return;
    }

    const upstream = net.createConnection({ host: '127.0.0.1', port: targetPort });
    clientSocket.setNoDelay(true);
    upstream.setNoDelay(true);
    clientSocket.pipe(upstream);
    upstream.pipe(clientSocket);

    const cleanup = () => {
      clientSocket.destroy();
      upstream.destroy();
    };
    clientSocket.on('error', cleanup);
    upstream.on('error', cleanup);
  });

  server.on('error', (err) => {
    console.error(`[${label}] Error en puerto ${listenPort}: ${err.message}`);
  });

  server.listen(listenPort, '0.0.0.0', () => {
    console.log(`[${label}] Escuchando en 0.0.0.0:${listenPort} -> 127.0.0.1:${label === 'LIVE' ? LIVE_TARGET_PORT : '<lockfile>'}`);
  });
}

console.log('====================================================');
console.log('  Puente TCP LoL (Windows Host <-> Docker Linux)');
console.log('====================================================');
console.log('Manten esta ventana abierta solo cuando juegues con Docker.');
console.log('Solo reenvia los puertos locales oficiales de Riot (sin leer memoria).\n');

createTcpForwarder(LIVE_LISTEN_PORT, () => LIVE_TARGET_PORT, 'LIVE');
createTcpForwarder(LCU_PROXY_LISTEN_PORT, getActiveLcuPort, 'LCU');
