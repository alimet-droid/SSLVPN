import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import express from 'express';
import { createServer as createViteServer } from 'vite';

const PORT = 3000;
const PROBE_TIMEOUT_MS = 5000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 20;

const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(clientKey: string): boolean {
  const now = Date.now();
  const entry = rateLimitStore.get(clientKey);
  if (!entry || now > entry.resetAt) {
    rateLimitStore.set(clientKey, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMIT_MAX_REQUESTS) {
    return false;
  }
  entry.count += 1;
  return true;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 192 && b === 0) return true; // IETF protocol / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().trim();
  if (net.isIPv4(ip)) {
    return isBlockedIpv4(ip);
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // Link-local
    if (ip.startsWith('ff')) return true; // Multicast
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice('::ffff:'.length);
      if (net.isIPv4(mapped)) {
        return isBlockedIpv4(mapped);
      }
      return true;
    }
    return false;
  }
  return true;
}

interface ProbeResponse {
  reachable: boolean;
  host: string;
  port: number;
  resolvedIp?: string;
  latencyMs?: number;
  tlsProtocol?: string;
  authorized?: boolean;
  certSubject?: string;
  certIssuer?: string;
  certValidTo?: string;
  sha256Fingerprint?: string;
  fortiGateDetected?: boolean;
  httpStatus?: number | null;
  error?: string;
}

async function probeFortiGateway(host: string, port: number, realm: string): Promise<ProbeResponse> {
  const trimmedHost = host.trim().toLowerCase();
  if (
    !trimmedHost ||
    trimmedHost.length > 253 ||
    !/^[a-z0-9.-]+$/.test(trimmedHost) ||
    trimmedHost.startsWith('.') ||
    trimmedHost.endsWith('.') ||
    trimmedHost.startsWith('-') ||
    trimmedHost.endsWith('-') ||
    !trimmedHost.includes('.') ||
    trimmedHost === 'localhost' ||
    trimmedHost.endsWith('.local') ||
    trimmedHost.endsWith('.internal')
  ) {
    return {
      reachable: false,
      host: trimmedHost,
      port,
      error: 'Geçerli bir genel sunucu alan adı veya genel IPv4 adresi girin.',
    };
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      reachable: false,
      host: trimmedHost,
      port,
      error: 'Port 1 ile 65535 arasında olmalıdır.',
    };
  }

  const sanitizedRealm = realm.trim().replace(/^\/+/, '');
  if (sanitizedRealm.length > 100 || !/^[a-zA-Z0-9_\-/]*$/.test(sanitizedRealm)) {
    return {
      reachable: false,
      host: trimmedHost,
      port,
      error: 'Realm yolu yalnızca harf, rakam, tire, alt çizgi ve / içerebilir.',
    };
  }

  let resolvedAddresses: { address: string; family: number }[];
  try {
    resolvedAddresses = await dns.lookup(trimmedHost, { all: true, verbatim: true });
  } catch {
    return {
      reachable: false,
      host: trimmedHost,
      port,
      error: 'Sunucu DNS kaydı çözümlenemedi. Alan adını kontrol edin.',
    };
  }

  if (!resolvedAddresses.length || resolvedAddresses.some((entry) => isBlockedIp(entry.address))) {
    return {
      reachable: false,
      host: trimmedHost,
      port,
      error: 'Yerel veya özel ağ adreslerine güvenlik nedeniyle doğrudan test yapılamaz.',
    };
  }

  const target = resolvedAddresses.find((r) => r.family === 4) ?? resolvedAddresses[0];
  const startedAt = Date.now();

  return new Promise<ProbeResponse>((resolve) => {
    let settled = false;
    const finish = (result: ProbeResponse) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const socket = tls.connect({
      host: target.address,
      port,
      servername: net.isIP(trimmedHost) ? undefined : trimmedHost,
      rejectUnauthorized: false,
      timeout: PROBE_TIMEOUT_MS,
    });

    let responseChunks = '';
    let handshakeLatency = 0;
    let certMeta: Partial<ProbeResponse> = {};

    socket.setTimeout(PROBE_TIMEOUT_MS);

    socket.on('secureConnect', () => {
      handshakeLatency = Math.max(1, Date.now() - startedAt);
      const cert = socket.getPeerCertificate();
      const rawFp = typeof cert?.fingerprint256 === 'string' ? cert.fingerprint256 : '';
      const compactSha256 = rawFp.replace(/:/g, '').toLowerCase();

      const pickStr = (val: string | string[] | undefined): string | undefined =>
        Array.isArray(val) ? val[0] : val;

      certMeta = {
        resolvedIp: target.address,
        latencyMs: handshakeLatency,
        tlsProtocol: socket.getProtocol() ?? undefined,
        authorized: socket.authorized,
        certSubject: pickStr(cert?.subject?.CN) || pickStr(cert?.subject?.O) || trimmedHost,
        certIssuer: pickStr(cert?.issuer?.O) || pickStr(cert?.issuer?.CN) || 'Bilinmeyen Sağlayıcı',
        certValidTo: cert?.valid_to,
        sha256Fingerprint: compactSha256 || undefined,
      };

      const pathTarget = sanitizedRealm ? `/${sanitizedRealm}` : '/remote/info';
      socket.write(
        `GET ${pathTarget} HTTP/1.1\r\nHost: ${trimmedHost}\r\nUser-Agent: FortiQuick-Probe/1.0\r\nConnection: close\r\n\r\n`,
      );
    });

    socket.on('data', (chunk: Buffer) => {
      if (responseChunks.length < 8192) {
        responseChunks += chunk.toString('utf8', 0, Math.min(chunk.length, 8192 - responseChunks.length));
      }
      if (responseChunks.length >= 2048 || responseChunks.includes('\r\n\r\n')) {
        socket.end();
      }
    });

    socket.on('end', () => {
      const statusMatch = responseChunks.match(/^HTTP\/\d\.\d\s+(\d{3})/i);
      const httpStatus = statusMatch ? Number(statusMatch[1]) : null;
      const lowerBody = responseChunks.toLowerCase();
      const fortiGateDetected =
        lowerBody.includes('fortigate') ||
        lowerBody.includes('forticlient') ||
        lowerBody.includes('svpncookie') ||
        lowerBody.includes('/remote/login') ||
        lowerBody.includes('sslvpn');

      finish({
        reachable: true,
        host: trimmedHost,
        port,
        ...certMeta,
        httpStatus,
        fortiGateDetected,
      });
    });

    socket.on('timeout', () => {
      socket.destroy();
      finish({
        reachable: false,
        host: trimmedHost,
        port,
        error: 'Sunucu yanıt süresi zaman aşımına uğradı (5 sn). Port veya güvenlik duvarını kontrol edin.',
      });
    });

    socket.on('error', () => {
      socket.destroy();
      finish({
        reachable: false,
        host: trimmedHost,
        port,
        error: 'TLS bağlantısı kurulamadı. Sunucu kapalı veya belirtilen SSL VPN portu erişilemiyor.',
      });
    });
  });
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/vpn/probe', async (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkRateLimit(clientIp)) {
      res.status(429).json({
        reachable: false,
        error: 'Çok fazla test isteği gönderildi. Lütfen 1 dakika sonra tekrar deneyin.',
      });
      return;
    }

    const host = typeof req.body?.host === 'string' ? req.body.host : '';
    const port = Number(req.body?.port ?? 443);
    const realm = typeof req.body?.realm === 'string' ? req.body.realm : '';

    const result = await probeFortiGateway(host, port, realm);
    res.status(200).json(result);
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    process.env.DISABLE_HMR = 'true';
    const noWsViteClient = `
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay extends HTMLElement {}
`;
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.send(noWsViteClient);
    });

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FortiQuick server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
