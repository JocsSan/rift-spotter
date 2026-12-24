import https from 'node:https';
import os from 'node:os';
import { config } from '../config.js';

export interface LocalHttpsOptions {
  hostname?: string;
  port: number;
  path: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

// Scoped agent ONLY for Riot local loopback endpoints (127.0.0.1) which use a self-signed cert.
// Never sets global NODE_TLS_REJECT_UNAUTHORIZED=0.
const loopbackHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
});

export function localHttpsRequest<T>(options: LocalHttpsOptions): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const method = options.method ?? 'GET';
    const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(options.headers ?? {}),
    };

    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload).toString();
    }

    const targetHost = options.hostname ?? config.lolHost;
    if (!headers.Host && !headers.host && targetHost !== '127.0.0.1' && targetHost !== 'localhost') {
      headers.Host = `127.0.0.1:${options.port}`;
    }

    const req = https.request(
      {
        hostname: targetHost,
        port: options.port,
        path: options.path,
        method,
        headers,
        agent: loopbackHttpsAgent,
        timeout: options.timeoutMs ?? 1500,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode ?? 0;

          if (status < 200 || status >= 300) {
            reject(new Error(`Local HTTPS ${method} ${options.path} failed with status ${status}: ${raw.slice(0, 200)}`));
            return;
          }

          if (!raw.trim()) {
            resolve(undefined as T);
            return;
          }

          try {
            resolve(JSON.parse(raw) as T);
          } catch (err) {
            reject(new Error(`Invalid JSON from local HTTPS ${options.path}: ${(err as Error).message}`));
          }
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Local HTTPS timeout (${options.timeoutMs ?? 1500}ms) on ${targetHost}:${options.port}${options.path}`));
    });

    req.on('error', (err) => {
      reject(err);
    });

    if (payload !== undefined) {
      req.write(payload);
    }
    req.end();
  });
}

const VIRTUAL_ADAPTER_REGEX = /(vmware|virtualbox|vbox|hyper-v|vethernet|wsl|docker|loopback|tailscale|zerotier|hamachi)/i;

export function getLanIpAddress(): string {
  if (config.publicHost) return config.publicHost;
  const interfaces = os.networkInterfaces();
  const candidates: Array<{ address: string; score: number }> = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    const isVirtual = VIRTUAL_ADAPTER_REGEX.test(name);

    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;

      let score = 0;
      if (!isVirtual) score += 100;
      if (addr.address.startsWith('192.168.')) score += 50;
      else if (addr.address.startsWith('10.')) score += 40;
      else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(addr.address)) score += 30;

      if (/wi-?fi|wlan|ethernet/i.test(name)) score += 20;

      candidates.push({ address: addr.address, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address ?? '127.0.0.1';
}
