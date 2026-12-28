import qrcodeTerminal from 'qrcode-terminal';
import { config } from './config.js';
import { createCopilotServer } from './server.js';
import { getLanIpAddress } from './utils/localHttps.js';

export interface StartedCopilot {
  server: ReturnType<typeof createCopilotServer>;
  port: number;
  displayPort: number;
  lanIp: string;
  mobileUrl: string;
  pcUrl: string;
}

export async function startCopilot(): Promise<StartedCopilot> {
  const server = createCopilotServer();
  const port = await server.start(true);
  const displayPort = config.publicPort > 0 ? config.publicPort : port;
  const lanIp = getLanIpAddress();

  return {
    server,
    port,
    displayPort,
    lanIp,
    mobileUrl: `http://${lanIp}:${displayPort}`,
    pcUrl: `http://127.0.0.1:${port}/pc`,
  };
}

export function printCopilotBanner(started: StartedCopilot): void {
  const { server, displayPort, mobileUrl, pcUrl } = started;

  console.log('\n==================================================');
  console.log('   LoL Copiloto IA (PC <-> Telefono) INICIADO');
  console.log('==================================================');
  console.log(`Parche activo : ${server.patchService.getPatchVersion()}`);
  console.log(`Motor Cloud   : ${config.geminiApiKey ? `${config.geminiPrimaryModel} (Configurado)` : 'Sin GEMINI_API_KEY (usando Ollama/Motor Local)'}`);
  console.log(`Ollama Local  : ${config.ollamaUrl} (${config.ollamaLiveModel})`);
  console.log(`Panel PC      : ${pcUrl}`);
  console.log(`App Movil LAN : ${mobileUrl}`);
  console.log('--------------------------------------------------');
  console.log('Escanea este QR con tu telefono (mismo Wi-Fi):\n');

  qrcodeTerminal.generate(mobileUrl, { small: true });

  console.log('\nEsperando cliente de LoL (LCU) o partida en vivo (127.0.0.1:2999)...');
  console.log(`Puerto local  : ${displayPort}`);
  console.log('Tip: Tambien puedes activar el Modo Demo directo desde tu celular.\n');
}
