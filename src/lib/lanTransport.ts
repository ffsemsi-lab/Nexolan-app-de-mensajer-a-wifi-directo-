import type { CallSignalPayload, ChatMessage, DeviceKind, LanPeer } from '../types/chat';

export interface NexoLanNativeBridge {
  getDeviceInfo?: () => string;
  setDeviceName?: (name: string) => void;
  startDiscovery?: (peerId: string, peerName: string) => void;
  rescanPeers?: () => void;
  sendMessage?: (jsonPayload: string) => void;
  sendCallSignal?: (jsonPayload: string) => void;
  showMessageNotification?: (senderName: string, preview: string, peerId: string) => void;
  showCallNotification?: (callerName: string, peerId: string) => void;
  dismissCallNotification?: () => void;
  isBackgroundServiceRunning?: () => boolean;
}

declare global {
  interface Window {
    NexoLanNative?: NexoLanNativeBridge;
    __nexolanNativeEvent?: (eventJson: string) => void;
    __nexolanHandleBack?: () => boolean;
  }
}

function safeGetStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors
  }
}

export type TransportEvent =
  | { type: 'connected'; connected: boolean }
  | { type: 'peers'; peers: LanPeer[] }
  | { type: 'message'; message: ChatMessage }
  | { type: 'ack'; id: string; status: 'delivered' | 'failed' }
  | { type: 'typing'; fromId: string; state: 'typing' | 'recording' | 'idle' }
  | { type: 'call'; signal: CallSignalPayload };

export function isAndroidApkRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.NexoLanNative);
}

export function detectDeviceKind(): DeviceKind {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent.toLowerCase();
  if (/ipad|tablet/.test(ua)) return 'tablet';
  if (/android|iphone|mobile/.test(ua)) return 'android';
  return 'desktop';
}

export function getOrCreateLocalPeerId(): string {
  const key = 'nexolan_peer_id';
  if (window.NexoLanNative?.getDeviceInfo) {
    try {
      const info = JSON.parse(window.NexoLanNative.getDeviceInfo());
      if (info?.id) {
        safeSetStorage(key, info.id);
        return info.id;
      }
    } catch {
      // Fallback below
    }
  }
  const existing = safeGetStorage(key);
  if (existing) return existing;
  const generated = `dev-${Math.random().toString(36).slice(2, 10)}`;
  safeSetStorage(key, generated);
  return generated;
}

export function getOrCreateDeviceName(): string {
  const key = 'nexolan_device_name';
  const existing = safeGetStorage(key);
  if (existing) return existing;

  if (window.NexoLanNative?.getDeviceInfo) {
    try {
      const info = JSON.parse(window.NexoLanNative.getDeviceInfo());
      if (info?.model) {
        safeSetStorage(key, info.model);
        return info.model;
      }
    } catch {
      // Fallback below
    }
  }

  const kind = detectDeviceKind();
  const suffix = Math.floor(100 + Math.random() * 899);
  const label =
    kind === 'android'
      ? `Móvil ${suffix}`
      : kind === 'tablet'
        ? `Tablet ${suffix}`
        : `Equipo ${suffix}`;
  safeSetStorage(key, label);
  return label;
}

export class LanTransport {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private closedByUser = false;
  private peerId: string;
  private peerName: string;
  private deviceKind: DeviceKind;
  private listeners = new Set<(ev: TransportEvent) => void>();
  private cleanupLifecycle: (() => void) | null = null;

  constructor(peerId: string, peerName: string) {
    this.peerId = peerId;
    this.peerName = peerName;
    this.deviceKind = detectDeviceKind();
  }

  subscribe(fn: (ev: TransportEvent) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(ev: TransportEvent) {
    for (const listener of this.listeners) {
      listener(ev);
    }
  }

  connect() {
    this.closedByUser = false;

    if (isAndroidApkRuntime() && window.NexoLanNative?.startDiscovery) {
      // Native Kotlin NSD (mDNS) + UDP Beacon + ForegroundService P2P mode
      window.__nexolanNativeEvent = (eventJson: string) => {
        try {
          const data = JSON.parse(eventJson);
          this.handleIncomingPayload(data);
        } catch {
          // Ignore malformed native payload
        }
      };
      window.NexoLanNative.startDiscovery(this.peerId, this.peerName);
      this.emit({ type: 'connected', connected: true });
      return;
    }

    this.bindLifecycleReconnect();
    this.connectWebSocket();
  }

  private bindLifecycleReconnect() {
    if (this.cleanupLifecycle) return;
    const ensureConnected = () => {
      if (this.closedByUser) return;
      if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
        if (this.reconnectTimer !== null) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.connectWebSocket();
      } else if (this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: 'ping' }));
        } catch {
          // Will reconnect on close
        }
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        ensureConnected();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', ensureConnected);
    window.addEventListener('pageshow', ensureConnected);
    window.addEventListener('online', ensureConnected);

    this.cleanupLifecycle = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', ensureConnected);
      window.removeEventListener('pageshow', ensureConnected);
      window.removeEventListener('online', ensureConnected);
    };
  }

  private startHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
    }
    this.heartbeatTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: 'ping' }));
        } catch {
          // Ignore
        }
      }
    }, 10000);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private connectWebSocket() {
    if (this.closedByUser) return;
    if (this.ws && (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN)) {
      return;
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;

    try {
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.onopen = () => {
        this.emit({ type: 'connected', connected: true });
        socket.send(
          JSON.stringify({
            type: 'peer:announce',
            id: this.peerId,
            name: this.peerName,
            deviceKind: this.deviceKind,
          })
        );
        this.startHeartbeat();
      };

      socket.onmessage = (msg) => {
        try {
          const data = JSON.parse(String(msg.data));
          this.handleIncomingPayload(data);
        } catch {
          // Ignore malformed packet
        }
      };

      socket.onclose = () => {
        this.stopHeartbeat();
        this.ws = null;
        this.emit({ type: 'connected', connected: false });
        if (!this.closedByUser) {
          this.reconnectTimer = window.setTimeout(() => this.connectWebSocket(), 1200);
        }
      };

      socket.onerror = () => {
        socket.close();
      };
    } catch {
      this.emit({ type: 'connected', connected: false });
      this.reconnectTimer = window.setTimeout(() => this.connectWebSocket(), 1500);
    }
  }

  private handleIncomingPayload(data: Record<string, unknown>) {
    switch (data.type) {
      case 'peers:list': {
        const rawList = Array.isArray(data.peers) ? (data.peers as LanPeer[]) : [];
        const filtered = rawList.filter((p) => p.id !== this.peerId);
        this.emit({ type: 'peers', peers: filtered });
        break;
      }

      case 'message:receive': {
        const msg = data.message as Omit<ChatMessage, 'peerId' | 'status' | 'fromSelf'>;
        if (!msg || !msg.id) return;
        this.emit({
          type: 'message',
          message: {
            ...msg,
            peerId: msg.senderId,
            status: 'delivered',
            fromSelf: false,
          },
        });
        break;
      }

      case 'message:ack': {
        this.emit({
          type: 'ack',
          id: String(data.id || ''),
          status: data.status === 'failed' ? 'failed' : 'delivered',
        });
        break;
      }

      case 'typing:state': {
        this.emit({
          type: 'typing',
          fromId: String(data.fromId || ''),
          state:
            data.state === 'typing' || data.state === 'recording' ? data.state : 'idle',
        });
        break;
      }

      case 'call:signal': {
        const signal = data.signal as CallSignalPayload;
        if (signal && signal.fromId) {
          this.emit({ type: 'call', signal });
        }
        break;
      }
    }
  }

  rename(nextName: string) {
    this.peerName = nextName;
    safeSetStorage('nexolan_device_name', nextName);
    if (isAndroidApkRuntime() && window.NexoLanNative?.setDeviceName) {
      window.NexoLanNative.setDeviceName(nextName);
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'peer:rename', name: nextName }));
    }
  }

  rescan() {
    if (isAndroidApkRuntime() && window.NexoLanNative?.rescanPeers) {
      window.NexoLanNative.rescanPeers();
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'peer:announce',
          id: this.peerId,
          name: this.peerName,
          deviceKind: this.deviceKind,
        })
      );
    } else if (!this.closedByUser) {
      this.connectWebSocket();
    }
  }

  sendMessage(toId: string, msg: ChatMessage) {
    const payload = {
      type: 'message:send',
      id: msg.id,
      toId,
      senderId: this.peerId,
      senderName: this.peerName,
      kind: msg.kind,
      text: msg.text,
      audioDataUrl: msg.audioDataUrl,
      audioDurationSec: msg.audioDurationSec,
      fileName: msg.fileName,
      fileSize: msg.fileSize,
      fileMime: msg.fileMime,
      fileDataUrl: msg.fileDataUrl,
      timestamp: msg.timestamp,
    };

    if (isAndroidApkRuntime() && window.NexoLanNative?.sendMessage) {
      window.NexoLanNative.sendMessage(JSON.stringify(payload));
      return;
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    } else {
      this.emit({ type: 'ack', id: msg.id, status: 'failed' });
    }
  }

  sendTypingState(toId: string, state: 'typing' | 'recording' | 'idle') {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'typing:state', toId, state }));
    }
  }

  sendCallSignal(signal: Omit<CallSignalPayload, 'fromId' | 'fromName'>) {
    const payload = {
      type: 'call:signal',
      ...signal,
      fromId: this.peerId,
      fromName: this.peerName,
    };

    if (isAndroidApkRuntime() && window.NexoLanNative?.sendCallSignal) {
      window.NexoLanNative.sendCallSignal(JSON.stringify(payload));
      return;
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  notifyMessage(senderName: string, preview: string, peerId: string) {
    if (window.NexoLanNative?.showMessageNotification) {
      window.NexoLanNative.showMessageNotification(senderName, preview, peerId);
      return;
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
      new Notification(senderName, {
        body: preview,
        icon: '/src/assets/images/nexolan_app_icon_1797101598304.jpg',
        tag: `msg-${peerId}`,
      });
    }
  }

  notifyCall(callerName: string, peerId: string) {
    if (window.NexoLanNative?.showCallNotification) {
      window.NexoLanNative.showCallNotification(callerName, peerId);
      return;
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
      new Notification(`Llamada Wi-Fi de ${callerName}`, {
        body: 'Pulsa para responder en NexoLAN',
        icon: '/src/assets/images/nexolan_app_icon_1797101598304.jpg',
        tag: `call-${peerId}`,
        requireInteraction: true,
      });
    }
  }

  dismissCallNotification() {
    window.NexoLanNative?.dismissCallNotification?.();
  }

  disconnect() {
    this.closedByUser = true;
    this.stopHeartbeat();
    this.cleanupLifecycle?.();
    this.cleanupLifecycle = null;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }
}
