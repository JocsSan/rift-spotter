import qrcodeTerminal from 'qrcode-terminal';
import { config } from './config.js';
import { createCopilotServer } from './server.js';
import { getLanIpAddress } from './utils/localHttps.js';

async function main(): Promise<void> {
  const server = createCopilotServer();
  const port = await server.start(true);
  const displayPort = config.publicPort > 0 ? config.publicPort : port;
  const lanIp = getLanIpAddress();
  const mobileUrl = `http://${lanIp}:${displayPort}`;
  const pcUrl = `http://127.0.0.1:${displayPort}/pc`;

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
  console.log('Tip: Tambien puedes activar el Modo Demo directo desde tu celular.\n');
}

main().catch((err) => {
  console.error('Error fatal al iniciar LoL Copiloto:', err);
  process.exit(1);
});
