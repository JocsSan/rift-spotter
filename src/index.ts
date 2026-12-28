import { printCopilotBanner, startCopilot } from './runtime.js';

async function main(): Promise<void> {
  const started = await startCopilot();
  printCopilotBanner(started);
}

main().catch((err) => {
  console.error('Error fatal al iniciar LoL Copiloto:', err);
  process.exit(1);
});
