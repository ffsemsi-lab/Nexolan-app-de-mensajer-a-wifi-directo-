import express from 'express';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

interface ConnectedPeer {
  id: string;
  name: string;
  deviceKind: 'android' | 'desktop' | 'tablet';
  ip: string;
  connectedAt: number;
  lastSeen: number;
  isOnline: boolean;
  socket: WebSocket | null;
}

const peers = new Map<string, ConnectedPeer>();
const offlineQueue = new Map<string, unknown[]>();
const PEER_GRACE_MS = 10 * 60 * 1000; // Keep recent peers visible & queue messages for 10 min if browser sleeps

function getLocalWifiAddresses(): string[] {
  const nets = os.networkInterfaces();
  const results: string[] = [];
  for (const name of Object.keys(nets)) {
    const ifaceList = nets[name] || [];
    for (const iface of ifaceList) {
      if (iface.family === 'IPv4' && !iface.internal) {
        results.push(iface.address);
      }
    }
  }
  return results;
}

function getClientIp(req: http.IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  const raw = req.socket.remoteAddress || '127.0.0.1';
  return raw.replace(/^::ffff:/, '');
}

function serializePeers() {
  const now = Date.now();
  const list = [];
  for (const [id, p] of peers.entries()) {
    const active = Boolean(p.socket && p.socket.readyState === WebSocket.OPEN);
    if (!active && now - p.lastSeen > PEER_GRACE_MS) {
      peers.delete(id);
      offlineQueue.delete(id);
      continue;
    }
    list.push({
      id: p.id,
      name: p.name,
      deviceKind: p.deviceKind,
      ip: p.ip,
      connectedAt: p.connectedAt,
      lastSeen: p.lastSeen,
      isOnline: active,
    });
  }
  return list;
}

function broadcastPeers() {
  const payload = JSON.stringify({
    type: 'peers:list',
    peers: serializePeers(),
  });
  for (const peer of peers.values()) {
    if (peer.socket && peer.socket.readyState === WebSocket.OPEN) {
      peer.socket.send(payload);
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, peers: peers.size });
  });

  app.get('/api/network-info', (_req, res) => {
    res.json({
      hostname: os.hostname(),
      port: PORT,
      addresses: getLocalWifiAddresses(),
      mode: 'lan-server',
    });
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 50 * 1024 * 1024,
  });

  const heartbeatInterval = setInterval(() => {
    for (const peer of peers.values()) {
      const sock = peer.socket;
      if (sock && sock.readyState === WebSocket.OPEN) {
        sock.ping();
      }
    }
  }, 15000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  wss.on('connection', (ws, req) => {
    let currentPeerId: string | null = null;
    const ip = getClientIp(req);

    ws.on('pong', () => {
      if (currentPeerId) {
        const peer = peers.get(currentPeerId);
        if (peer) peer.lastSeen = Date.now();
      }
    });

    ws.on('message', (rawData) => {
      try {
        const event = JSON.parse(rawData.toString());
        if (!event || typeof event.type !== 'string') return;

        switch (event.type) {
          case 'ping': {
            if (currentPeerId) {
              const peer = peers.get(currentPeerId);
              if (peer) peer.lastSeen = Date.now();
            }
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'pong' }));
            }
            break;
          }

          case 'peer:announce': {
            const id = String(event.id || '').slice(0, 64);
            const name = String(event.name || 'Equipo Wi-Fi').trim().slice(0, 40) || 'Equipo Wi-Fi';
            const deviceKind =
              event.deviceKind === 'android' || event.deviceKind === 'tablet'
                ? event.deviceKind
                : 'desktop';
            if (!id) return;
            currentPeerId = id;
            const prev = peers.get(id);
            peers.set(id, {
              id,
              name,
              deviceKind,
              ip,
              connectedAt: prev?.connectedAt ?? Date.now(),
              lastSeen: Date.now(),
              isOnline: true,
              socket: ws,
            });
            broadcastPeers();

            // Flush any messages sent while this peer was temporarily backgrounded
            const queued = offlineQueue.get(id);
            if (queued && queued.length > 0) {
              for (const item of queued) {
                ws.send(JSON.stringify(item));
              }
              offlineQueue.delete(id);
            }
            break;
          }

          case 'peer:rename': {
            if (!currentPeerId) return;
            const existing = peers.get(currentPeerId);
            if (!existing) return;
            const nextName = String(event.name || '').trim().slice(0, 40);
            if (nextName) {
              existing.name = nextName;
              existing.lastSeen = Date.now();
              broadcastPeers();
            }
            break;
          }

          case 'message:send': {
            if (!currentPeerId) return;
            const targetId = String(event.toId || '');
            const target = peers.get(targetId);
            const sender = peers.get(currentPeerId);
            if (!sender) return;
            sender.lastSeen = Date.now();

            const messagePayload = {
              id: String(event.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
              senderId: sender.id,
              senderName: sender.name,
              toId: targetId,
              kind: event.kind,
              text: event.text,
              audioDataUrl: event.audioDataUrl,
              audioDurationSec: event.audioDurationSec,
              fileName: event.fileName,
              fileSize: event.fileSize,
              fileMime: event.fileMime,
              fileDataUrl: event.fileDataUrl,
              timestamp: Number(event.timestamp || Date.now()),
            };

            const envelope = {
              type: 'message:receive',
              message: messagePayload,
            };

            if (target && target.socket && target.socket.readyState === WebSocket.OPEN) {
              target.socket.send(JSON.stringify(envelope));
              ws.send(
                JSON.stringify({
                  type: 'message:ack',
                  id: messagePayload.id,
                  status: 'delivered',
                })
              );
            } else if (target) {
              // Peer is sleeping/backgrounded in browser: queue for instant delivery on wake
              const q = offlineQueue.get(targetId) || [];
              if (q.length < 50) {
                q.push(envelope);
                offlineQueue.set(targetId, q);
              }
              ws.send(
                JSON.stringify({
                  type: 'message:ack',
                  id: messagePayload.id,
                  status: 'delivered',
                })
              );
            } else {
              ws.send(
                JSON.stringify({
                  type: 'message:ack',
                  id: messagePayload.id,
                  status: 'failed',
                })
              );
            }
            break;
          }

          case 'typing:state': {
            if (!currentPeerId) return;
            const target = peers.get(String(event.toId || ''));
            if (target && target.socket && target.socket.readyState === WebSocket.OPEN) {
              target.socket.send(
                JSON.stringify({
                  type: 'typing:state',
                  fromId: currentPeerId,
                  state: event.state,
                })
              );
            }
            break;
          }

          case 'call:signal': {
            if (!currentPeerId) return;
            const target = peers.get(String(event.toId || ''));
            const sender = peers.get(currentPeerId);
            if (!sender) return;

            if (target && target.socket && target.socket.readyState === WebSocket.OPEN) {
              target.socket.send(
                JSON.stringify({
                  type: 'call:signal',
                  signal: {
                    callId: event.callId,
                    fromId: sender.id,
                    fromName: sender.name,
                    toId: target.id,
                    action: event.action,
                    sdp: event.sdp,
                    candidate: event.candidate,
                  },
                })
              );
            }
            break;
          }
        }
      } catch {
        // Ignore malformed packets cleanly
      }
    });

    ws.on('close', () => {
      if (currentPeerId) {
        const entry = peers.get(currentPeerId);
        if (entry && entry.socket === ws) {
          entry.socket = null;
          entry.isOnline = false;
          entry.lastSeen = Date.now();
          broadcastPeers();
        }
      }
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    const addrs = getLocalWifiAddresses();
    console.log(`NexoLAN activo en http://localhost:${PORT}`);
    if (addrs.length > 0) {
      console.log(`Red Wi-Fi local: http://${addrs[0]}:${PORT}`);
    }
  });
}

startServer();
