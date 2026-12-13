import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Download,
  FileText,
  Laptop,
  Mic,
  Moon,
  Paperclip,
  Pencil,
  Phone,
  RefreshCw,
  Send,
  Smartphone,
  Sun,
  Tablet,
  Trash2,
  Wifi,
} from 'lucide-react';
import { AudioMessagePlayer } from './components/AudioMessagePlayer';
import { ActiveCallState, CallOverlay } from './components/CallOverlay';
import {
  formatDuration,
  formatFileSize,
  playMessageChime,
  startRingtone,
  stopRingtone,
} from './lib/audioUtils';
import {
  getOrCreateDeviceName,
  getOrCreateLocalPeerId,
  LanTransport,
} from './lib/lanTransport';
import type { ChatMessage, DeviceKind, LanPeer } from './types/chat';

const STORAGE_MESSAGES_KEY = 'nexolan_messages_v1';
const STORAGE_THEME_KEY = 'nexolan_theme_v1';
const APP_ICON_URL = '/src/assets/images/nexolan_app_icon_1797101598304.jpg';

function loadSavedMessages(): Record<string, ChatMessage[]> {
  try {
    const raw = localStorage.getItem(STORAGE_MESSAGES_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, ChatMessage[]>;
  } catch {
    return {};
  }
}

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : false
  );

  useEffect(() => {
    const onResize = () => setIsDesktop(window.innerWidth >= 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return isDesktop;
}

function DeviceAvatar({ kind, active }: { kind: DeviceKind; active?: boolean }) {
  const Icon = kind === 'android' ? Smartphone : kind === 'tablet' ? Tablet : Laptop;
  return (
    <div
      className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 transition-colors ${
        active
          ? 'bg-emerald-600 text-white'
          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
      }`}
    >
      <Icon className="w-5 h-5" />
    </div>
  );
}

function AppIconThumb({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  const [imgError, setImgError] = useState(false);
  const dim = size === 'lg' ? 'w-20 h-20 rounded-3xl' : 'w-9 h-9 rounded-xl';

  if (imgError) {
    return (
      <div className={`${dim} bg-[#133532] flex items-center justify-center shrink-0`}>
        <Wifi className={size === 'lg' ? 'w-9 h-9 text-emerald-400' : 'w-5 h-5 text-emerald-400'} />
      </div>
    );
  }

  return (
    <img
      src={APP_ICON_URL}
      alt="NexoLAN"
      referrerPolicy="no-referrer"
      onError={() => setImgError(true)}
      className={`${dim} object-cover shrink-0`}
    />
  );
}

export default function App() {
  const isDesktop = useIsDesktop();

  const [dark, setDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_THEME_KEY);
      if (saved) return saved === 'dark';
    } catch {
      // Ignore storage access issues
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  const [peerId] = useState<string>(() => getOrCreateLocalPeerId());
  const [deviceName, setDeviceName] = useState<string>(() => getOrCreateDeviceName());
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(deviceName);

  const [socketConnected, setSocketConnected] = useState(false);
  const [peers, setPeers] = useState<LanPeer[]>([]);
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [messagesByPeer, setMessagesByPeer] = useState<Record<string, ChatMessage[]>>(loadSavedMessages);
  const [unreadByPeer, setUnreadByPeer] = useState<Record<string, number>>({});
  const [peerTyping, setPeerTyping] = useState<Record<string, 'typing' | 'recording' | 'idle'>>({});

  const [draftText, setDraftText] = useState('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  // Voice recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<number | null>(null);
  const recordingStartedAtRef = useRef<number>(0);
  const recordingCancelledRef = useRef<boolean>(false);

  // Call & WebRTC state
  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [callElapsedSec, setCallElapsedSec] = useState(0);
  const [callMuted, setCallMuted] = useState(false);
  const rtcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeCallRef = useRef<ActiveCallState | null>(null);

  const transportRef = useRef<LanTransport | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectedPeerIdRef = useRef<string | null>(selectedPeerId);
  const typingTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    selectedPeerIdRef.current = selectedPeerId;
  }, [selectedPeerId]);

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, dark ? 'dark' : 'light');
    } catch {
      // Ignore storage access issues
    }
  }, [dark]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_MESSAGES_KEY, JSON.stringify(messagesByPeer));
    } catch {
      // Ignore storage quota overflow for very large files
    }
  }, [messagesByPeer]);

  // Allow Android hardware Back button to close active chat before minimizing app
  useEffect(() => {
    const handleBack = () => {
      if (selectedPeerIdRef.current) {
        setSelectedPeerId(null);
        return true;
      }
      return false;
    };
    const onNativeBack = () => {
      handleBack();
    };
    window.__nexolanHandleBack = handleBack;
    window.addEventListener('nexolan:back', onNativeBack);
    return () => {
      delete window.__nexolanHandleBack;
      window.removeEventListener('nexolan:back', onNativeBack);
    };
  }, []);

  const cleanupCallMedia = useCallback(() => {
    stopRingtone();
    transportRef.current?.dismissCallNotification();
    if (rtcRef.current) {
      rtcRef.current.close();
      rtcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
    setCallMuted(false);
    setCallElapsedSec(0);
  }, []);

  const createPeerConnection = useCallback(
    async (targetPeerId: string, callId: string): Promise<RTCPeerConnection> => {
      const pc = new RTCPeerConnection({ iceServers: [] });
      rtcRef.current = pc;

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      localStreamRef.current = stream;
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          transportRef.current?.sendCallSignal({
            callId,
            toId: targetPeerId,
            action: 'ice',
            candidate: ev.candidate.toJSON(),
          });
        }
      };

      pc.ontrack = (ev) => {
        if (remoteAudioRef.current && ev.streams[0]) {
          remoteAudioRef.current.srcObject = ev.streams[0];
          remoteAudioRef.current.play().catch(() => {});
        }
      };

      return pc;
    },
    []
  );

  // Connect transport
  useEffect(() => {
    const transport = new LanTransport(peerId, deviceName);
    transportRef.current = transport;

    const unsubscribe = transport.subscribe(async (ev) => {
      switch (ev.type) {
        case 'connected':
          setSocketConnected(ev.connected);
          break;

        case 'peers':
          setPeers(ev.peers);
          break;

        case 'message': {
          const msg = ev.message;
          setMessagesByPeer((prev) => {
            const list = prev[msg.peerId] || [];
            if (list.some((item) => item.id === msg.id)) return prev;
            return { ...prev, [msg.peerId]: [...list, msg] };
          });

          if (selectedPeerIdRef.current !== msg.peerId || document.hidden) {
            setUnreadByPeer((prev) => ({
              ...prev,
              [msg.peerId]: (prev[msg.peerId] || 0) + 1,
            }));
            const preview =
              msg.kind === 'text'
                ? msg.text || 'Nuevo mensaje'
                : msg.kind === 'audio'
                  ? 'Nota de voz'
                  : `Archivo: ${msg.fileName || 'adjunto'}`;
            transport.notifyMessage(msg.senderName, preview, msg.peerId);
          }
          playMessageChime();
          break;
        }

        case 'ack': {
          setMessagesByPeer((prev) => {
            const next: Record<string, ChatMessage[]> = {};
            for (const key of Object.keys(prev)) {
              next[key] = prev[key].map((m) =>
                m.id === ev.id ? { ...m, status: ev.status } : m
              );
            }
            return next;
          });
          break;
        }

        case 'typing': {
          setPeerTyping((prev) => ({ ...prev, [ev.fromId]: ev.state }));
          break;
        }

        case 'call': {
          const signal = ev.signal;
          const current = activeCallRef.current;

          if (signal.action === 'ring') {
            if (current) {
              transport.sendCallSignal({
                callId: signal.callId,
                toId: signal.fromId,
                action: 'reject',
              });
              return;
            }
            setActiveCall({
              callId: signal.callId,
              peerId: signal.fromId,
              peerName: signal.fromName,
              direction: 'incoming',
              status: 'ringing',
            });
            startRingtone();
            transport.notifyCall(signal.fromName, signal.fromId);
          } else if (signal.action === 'accept' && current?.callId === signal.callId) {
            stopRingtone();
            setActiveCall((prev) =>
              prev ? { ...prev, status: 'connected', startedAt: Date.now() } : null
            );
            try {
              const pc = await createPeerConnection(signal.fromId, signal.callId);
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              transport.sendCallSignal({
                callId: signal.callId,
                toId: signal.fromId,
                action: 'offer',
                sdp: pc.localDescription ?? offer,
              });
            } catch {
              setErrorBanner('Activa el permiso del micrófono para realizar llamadas Wi-Fi.');
              cleanupCallMedia();
              setActiveCall(null);
            }
          } else if (signal.action === 'offer' && signal.sdp) {
            try {
              const pc =
                rtcRef.current ?? (await createPeerConnection(signal.fromId, signal.callId));
              await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              transport.sendCallSignal({
                callId: signal.callId,
                toId: signal.fromId,
                action: 'answer',
                sdp: pc.localDescription ?? answer,
              });
            } catch {
              cleanupCallMedia();
              setActiveCall(null);
            }
          } else if (signal.action === 'answer' && signal.sdp && rtcRef.current) {
            await rtcRef.current
              .setRemoteDescription(new RTCSessionDescription(signal.sdp))
              .catch(() => {});
          } else if (signal.action === 'ice' && signal.candidate && rtcRef.current) {
            await rtcRef.current
              .addIceCandidate(new RTCIceCandidate(signal.candidate))
              .catch(() => {});
          } else if (
            (signal.action === 'reject' || signal.action === 'end') &&
            current?.callId === signal.callId
          ) {
            cleanupCallMedia();
            setActiveCall(null);
          }
          break;
        }
      }
    });

    transport.connect();
    return () => {
      unsubscribe();
      transport.disconnect();
      cleanupCallMedia();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peerId]);

  useEffect(() => {
    if (activeCall?.status !== 'connected') return;
    const timer = window.setInterval(() => {
      setCallElapsedSec((s) => s + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [activeCall?.status]);

  const selectedMessages = useMemo(
    () => (selectedPeerId ? messagesByPeer[selectedPeerId] || [] : []),
    [messagesByPeer, selectedPeerId]
  );

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [selectedMessages.length, selectedPeerId]);

  const selectedPeer = useMemo(
    () => peers.find((p) => p.id === selectedPeerId) || null,
    [peers, selectedPeerId]
  );

  const openChatWithPeer = (id: string) => {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
    setSelectedPeerId(id);
    setUnreadByPeer((prev) => ({ ...prev, [id]: 0 }));
  };

  const handleSaveDeviceName = () => {
    const clean = draftName.trim().slice(0, 40);
    if (!clean) {
      setDraftName(deviceName);
      setEditingName(false);
      return;
    }
    setDeviceName(clean);
    setEditingName(false);
    transportRef.current?.rename(clean);
  };

  const handleRefreshScan = () => {
    setScanning(true);
    transportRef.current?.rescan();
    window.setTimeout(() => setScanning(false), 1200);
  };

  const pushLocalMessage = (msg: ChatMessage) => {
    setMessagesByPeer((prev) => ({
      ...prev,
      [msg.peerId]: [...(prev[msg.peerId] || []), msg],
    }));
    transportRef.current?.sendMessage(msg.peerId, msg);
  };

  const handleSendText = () => {
    if (!selectedPeer) return;
    const clean = draftText.trim();
    if (!clean) return;

    const msg: ChatMessage = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      peerId: selectedPeer.id,
      senderId: peerId,
      senderName: deviceName,
      kind: 'text',
      text: clean,
      timestamp: Date.now(),
      status: 'sending',
      fromSelf: true,
    };
    setDraftText('');
    transportRef.current?.sendTypingState(selectedPeer.id, 'idle');
    pushLocalMessage(msg);
  };

  const handleTextChange = (value: string) => {
    setDraftText(value);
    if (!selectedPeer) return;
    transportRef.current?.sendTypingState(selectedPeer.id, value.trim() ? 'typing' : 'idle');
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = window.setTimeout(() => {
      if (selectedPeer) {
        transportRef.current?.sendTypingState(selectedPeer.id, 'idle');
      }
    }, 1800);
  };

  const startVoiceRecording = async () => {
    if (!selectedPeer || isRecording) return;
    setErrorBanner(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      recordingCancelledRef.current = false;
      recordingStartedAtRef.current = Date.now();
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (recordingTimerRef.current) {
          clearInterval(recordingTimerRef.current);
          recordingTimerRef.current = null;
        }
        setIsRecording(false);
        setRecordingSec(0);
        if (selectedPeer) {
          transportRef.current?.sendTypingState(selectedPeer.id, 'idle');
        }

        if (recordingCancelledRef.current || !selectedPeer) return;
        const blob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        if (blob.size < 128) return;

        const durationSec = Math.max(
          1,
          Math.round((Date.now() - recordingStartedAtRef.current) / 1000)
        );
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = typeof reader.result === 'string' ? reader.result : '';
          if (!dataUrl) return;
          const msg: ChatMessage = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            peerId: selectedPeer.id,
            senderId: peerId,
            senderName: deviceName,
            kind: 'audio',
            audioDataUrl: dataUrl,
            audioDurationSec: durationSec,
            timestamp: Date.now(),
            status: 'sending',
            fromSelf: true,
          };
          pushLocalMessage(msg);
        };
        reader.readAsDataURL(blob);
      };

      recorder.start(200);
      setIsRecording(true);
      setRecordingSec(0);
      transportRef.current?.sendTypingState(selectedPeer.id, 'recording');
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSec((s) => s + 1);
      }, 1000);
    } catch {
      setErrorBanner('No se pudo acceder al micrófono. Verifica los permisos del dispositivo.');
    }
  };

  const stopVoiceRecording = (cancel: boolean) => {
    recordingCancelledRef.current = cancel;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const handleFileSelect = (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file || !selectedPeer) return;

    if (file.size > 25 * 1024 * 1024) {
      setErrorBanner('El archivo supera 25 MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      const msg: ChatMessage = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        peerId: selectedPeer.id,
        senderId: peerId,
        senderName: deviceName,
        kind: 'file',
        fileName: file.name,
        fileSize: file.size,
        fileMime: file.type || 'application/octet-stream',
        fileDataUrl: dataUrl,
        timestamp: Date.now(),
        status: 'sending',
        fromSelf: true,
      };
      pushLocalMessage(msg);
    };
    reader.readAsDataURL(file);
  };

  const handleStartCall = () => {
    if (!selectedPeer || activeCall) return;
    const callId = `call-${Date.now()}`;
    setActiveCall({
      callId,
      peerId: selectedPeer.id,
      peerName: selectedPeer.name,
      direction: 'outgoing',
      status: 'ringing',
    });
    startRingtone();
    transportRef.current?.sendCallSignal({
      callId,
      toId: selectedPeer.id,
      action: 'ring',
    });
  };

  const handleAcceptCall = async () => {
    if (!activeCall) return;
    stopRingtone();
    transportRef.current?.dismissCallNotification();
    setActiveCall({ ...activeCall, status: 'connected', startedAt: Date.now() });
    try {
      await createPeerConnection(activeCall.peerId, activeCall.callId);
      transportRef.current?.sendCallSignal({
        callId: activeCall.callId,
        toId: activeCall.peerId,
        action: 'accept',
      });
    } catch {
      setErrorBanner('Activa el micrófono para contestar la llamada Wi-Fi.');
      transportRef.current?.sendCallSignal({
        callId: activeCall.callId,
        toId: activeCall.peerId,
        action: 'reject',
      });
      cleanupCallMedia();
      setActiveCall(null);
    }
  };

  const handleRejectOrEndCall = (action: 'reject' | 'end') => {
    if (!activeCall) return;
    transportRef.current?.sendCallSignal({
      callId: activeCall.callId,
      toId: activeCall.peerId,
      action,
    });
    cleanupCallMedia();
    setActiveCall(null);
  };

  const handleToggleMute = () => {
    if (!localStreamRef.current) return;
    const nextMuted = !callMuted;
    localStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setCallMuted(nextMuted);
  };

  const formatTime = (ts: number) =>
    new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const showSidebar = isDesktop || !selectedPeer;
  const showMain = isDesktop || Boolean(selectedPeer);

  return (
    <div className="h-full w-full bg-[#F5F7F7] dark:bg-[#0A1110] text-slate-900 dark:text-slate-100 flex flex-row overflow-hidden">
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* Device List Sidebar */}
      {showSidebar && (
        <aside className="w-full lg:w-[340px] xl:w-[370px] h-full flex flex-col bg-white dark:bg-[#101B19] border-r border-slate-200/80 dark:border-slate-800/80 shrink-0">
          <header className="pt-safe px-4 h-16 flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <AppIconThumb size="sm" />
              <span className="text-lg font-bold font-display tracking-tight whitespace-nowrap truncate">
                NexoLAN
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleRefreshScan}
                aria-label="Buscar equipos"
                className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <RefreshCw className={`w-5 h-5 ${scanning ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => setDark((d) => !d)}
                aria-label={dark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
                className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                {dark ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
              </button>
            </div>
          </header>

          {/* Local Device Name Editor */}
          <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800/70 bg-slate-50/70 dark:bg-slate-900/40">
            {editingName ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSaveDeviceName();
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  maxLength={40}
                  autoFocus
                  placeholder="Nombre de este equipo"
                  className="flex-1 min-h-[40px] px-3 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="submit"
                  aria-label="Guardar nombre"
                  className="min-h-[40px] min-w-[40px] rounded-xl bg-emerald-600 text-white flex items-center justify-center hover:bg-emerald-700"
                >
                  <Check className="w-4 h-4" />
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setDraftName(deviceName);
                  setEditingName(true);
                }}
                className="w-full min-h-[44px] flex items-center justify-between gap-3 text-left group"
              >
                <div className="min-w-0">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Tu nombre en el Wi-Fi
                  </p>
                  <p className="text-sm font-semibold truncate">{deviceName}</p>
                </div>
                <span className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-400 group-hover:text-emerald-600 group-hover:bg-emerald-50 dark:group-hover:bg-emerald-950/40 transition-colors">
                  <Pencil className="w-4 h-4" />
                </span>
              </button>
            )}
          </div>

          {/* Network Status Line */}
          <div className="px-4 py-2.5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800/60">
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  socketConnected ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span>
                {socketConnected ? 'Conectado al Wi-Fi' : 'Conectando...'}
              </span>
            </div>
            <span className="tabular-nums">
              {peers.length} {peers.length === 1 ? 'equipo' : 'equipos'}
            </span>
          </div>

          {/* Peers List */}
          <div className="flex-1 overflow-y-auto">
            {peers.length === 0 ? (
              <div className="px-6 py-16 text-center flex flex-col items-center">
                <div className="w-14 h-14 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400 mb-4">
                  <Wifi className="w-6 h-6" />
                </div>
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  Buscando equipos en este Wi-Fi
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 max-w-[240px] leading-relaxed">
                  Los dispositivos con NexoLAN en el mismo Wi-Fi aparecerán aquí automáticamente.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {peers.map((peer) => {
                  const list = messagesByPeer[peer.id] || [];
                  const lastMsg = list[list.length - 1];
                  const unread = unreadByPeer[peer.id] || 0;
                  const active = peer.id === selectedPeerId;
                  const typingState = peerTyping[peer.id];

                  let previewText = `${peer.ip} · Tocar para chatear`;
                  if (typingState === 'recording') {
                    previewText = 'Grabando audio...';
                  } else if (typingState === 'typing') {
                    previewText = 'Escribiendo...';
                  } else if (lastMsg) {
                    previewText =
                      lastMsg.kind === 'text'
                        ? lastMsg.text || ''
                        : lastMsg.kind === 'audio'
                          ? `Nota de voz · ${formatDuration(lastMsg.audioDurationSec || 0)}`
                          : `Archivo · ${lastMsg.fileName || 'Adjunto'}`;
                  }

                  return (
                    <li key={peer.id}>
                      <button
                        type="button"
                        onClick={() => openChatWithPeer(peer.id)}
                        className={`w-full min-h-[68px] px-4 py-3 flex items-center gap-3 text-left transition-colors ${
                          active
                            ? 'bg-emerald-50/90 dark:bg-emerald-950/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <DeviceAvatar kind={peer.deviceKind} active={active} />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold truncate">{peer.name}</span>
                            {lastMsg && (
                              <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                                {formatTime(lastMsg.timestamp)}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-2 mt-0.5">
                            <span
                              className={`text-xs truncate ${
                                typingState && typingState !== 'idle'
                                  ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {previewText}
                            </span>
                            {unread > 0 && (
                              <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-emerald-600 text-white text-[11px] font-semibold tabular-nums flex items-center justify-center shrink-0">
                                {unread}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      )}

      {/* Main Conversation Pane */}
      {showMain && (
        <main className="flex-1 h-full flex flex-col min-w-0 bg-[#F5F7F7] dark:bg-[#0A1110]">
          {!selectedPeer ? (
            <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
              <AppIconThumb size="lg" />
              <h1 className="text-xl font-bold font-display tracking-tight mt-5 text-balance max-w-sm">
                Selecciona un equipo para chatear
              </h1>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-2 max-w-sm leading-relaxed">
                Pulsa cualquier nombre de la lista para enviar mensajes, notas de voz, archivos o llamar por Wi-Fi local.
              </p>
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <header className="pt-safe px-3 sm:px-5 h-16 bg-white dark:bg-[#101B19] border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSelectedPeerId(null)}
                    aria-label="Volver a equipos"
                    className="lg:hidden min-h-[44px] min-w-[44px] -ml-1 rounded-xl flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  <DeviceAvatar kind={selectedPeer.deviceKind} active />
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold font-display truncate">
                      {selectedPeer.name}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {peerTyping[selectedPeer.id] === 'recording'
                        ? 'Grabando nota de voz...'
                        : peerTyping[selectedPeer.id] === 'typing'
                          ? 'Escribiendo...'
                          : `${selectedPeer.ip} · Wi-Fi local`}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleStartCall}
                  aria-label="Llamar por Wi-Fi"
                  className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 flex items-center gap-2 text-sm font-medium transition-colors shrink-0"
                >
                  <Phone className="w-4 h-4" />
                  <span className="hidden sm:inline">Llamar</span>
                </button>
              </header>

              {errorBanner && (
                <div className="px-4 py-2.5 bg-rose-50 dark:bg-rose-950/60 border-b border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-200 text-xs flex items-center justify-between gap-3">
                  <span>{errorBanner}</span>
                  <button
                    type="button"
                    onClick={() => setErrorBanner(null)}
                    className="font-medium underline shrink-0"
                  >
                    Cerrar
                  </button>
                </div>
              )}

              {/* Messages Feed */}
              <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-3">
                {selectedMessages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center py-12">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                      Chat con {selectedPeer.name}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Envía un mensaje, nota de voz o archivo al instante.
                    </p>
                  </div>
                ) : (
                  selectedMessages.map((msg) => {
                    const isImage = msg.kind === 'file' && msg.fileMime?.startsWith('image/');
                    return (
                      <div
                        key={msg.id}
                        className={`flex ${msg.fromSelf ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[85%] sm:max-w-[70%] rounded-2xl px-4 py-2.5 shadow-xs ${
                            msg.fromSelf
                              ? 'bg-emerald-600 text-white rounded-br-md'
                              : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200/70 dark:border-slate-700/70 rounded-bl-md'
                          }`}
                        >
                          {msg.kind === 'text' && (
                            <p className="text-[15px] leading-relaxed whitespace-pre-wrap break-words">
                              {msg.text}
                            </p>
                          )}

                          {msg.kind === 'audio' && msg.audioDataUrl && (
                            <AudioMessagePlayer
                              src={msg.audioDataUrl}
                              durationSec={msg.audioDurationSec}
                              fromSelf={msg.fromSelf}
                            />
                          )}

                          {msg.kind === 'file' && msg.fileDataUrl && (
                            <div className="space-y-2">
                              {isImage && (
                                <img
                                  src={msg.fileDataUrl}
                                  alt={msg.fileName || 'Imagen recibida'}
                                  referrerPolicy="no-referrer"
                                  className="rounded-xl max-h-64 w-auto object-cover"
                                />
                              )}
                              <a
                                href={msg.fileDataUrl}
                                download={msg.fileName || 'archivo'}
                                className={`flex items-center gap-3 p-2.5 rounded-xl transition-colors ${
                                  msg.fromSelf
                                    ? 'bg-white/15 hover:bg-white/25 text-white'
                                    : 'bg-slate-100 dark:bg-slate-700/60 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                                }`}
                              >
                                <div className="w-10 h-10 rounded-lg bg-black/10 dark:bg-white/10 flex items-center justify-center shrink-0">
                                  <FileText className="w-5 h-5" />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <p className="text-xs font-medium truncate">
                                    {msg.fileName || 'Archivo'}
                                  </p>
                                  <p
                                    className={`text-[11px] tabular-nums ${
                                      msg.fromSelf
                                        ? 'text-emerald-50/80'
                                        : 'text-slate-500 dark:text-slate-400'
                                    }`}
                                  >
                                    {formatFileSize(msg.fileSize)}
                                  </p>
                                </div>
                                <Download className="w-4 h-4 shrink-0" />
                              </a>
                            </div>
                          )}

                          <div
                            className={`flex items-center justify-end gap-1 mt-1 text-[10px] tabular-nums ${
                              msg.fromSelf
                                ? 'text-emerald-100/90'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            <span>{formatTime(msg.timestamp)}</span>
                            {msg.fromSelf && (
                              <span>
                                {msg.status === 'delivered' ? (
                                  <CheckCheck className="w-3.5 h-3.5 inline" />
                                ) : msg.status === 'failed' ? (
                                  <span className="text-rose-200">No enviado</span>
                                ) : (
                                  <Check className="w-3.5 h-3.5 inline" />
                                )}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Bottom Input / Voice Composer */}
              <footer className="pb-safe px-3 sm:px-5 py-3 bg-white dark:bg-[#101B19] border-t border-slate-200/80 dark:border-slate-800/80 shrink-0">
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={handleFileSelect}
                />

                {isRecording ? (
                  <div className="flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => stopVoiceRecording(true)}
                      aria-label="Cancelar grabación"
                      className="min-h-[44px] min-w-[44px] rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 flex items-center justify-center hover:bg-rose-100"
                    >
                      <Trash2 className="w-5 h-5" />
                    </button>
                    <div className="flex-1 flex items-center gap-3 px-4 min-h-[44px] rounded-2xl bg-slate-100 dark:bg-slate-800">
                      <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
                      <span className="text-sm font-medium">Grabando audio</span>
                      <span className="ml-auto font-mono text-sm tabular-nums text-slate-600 dark:text-slate-300">
                        {formatDuration(recordingSec)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => stopVoiceRecording(false)}
                      aria-label="Enviar nota de voz"
                      className="min-h-[44px] min-w-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center gap-2 font-medium text-sm"
                    >
                      <Send className="w-4 h-4" />
                      <span className="hidden sm:inline">Enviar</span>
                    </button>
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSendText();
                    }}
                    className="flex items-center gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      aria-label="Adjuntar archivo"
                      className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
                    >
                      <Paperclip className="w-5 h-5" />
                    </button>

                    <input
                      type="text"
                      value={draftText}
                      onChange={(e) => handleTextChange(e.target.value)}
                      placeholder="Escribe un mensaje..."
                      className="flex-1 min-h-[44px] px-4 rounded-2xl bg-slate-100 dark:bg-slate-800/90 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />

                    {draftText.trim() ? (
                      <button
                        type="submit"
                        aria-label="Enviar mensaje"
                        className="min-h-[44px] min-w-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center transition-transform active:scale-95 shrink-0"
                      >
                        <Send className="w-5 h-5" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={startVoiceRecording}
                        aria-label="Grabar nota de voz"
                        className="min-h-[44px] min-w-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center transition-transform active:scale-95 shrink-0"
                      >
                        <Mic className="w-5 h-5" />
                      </button>
                    )}
                  </form>
                )}
              </footer>
            </>
          )}
        </main>
      )}

      {activeCall && (
        <CallOverlay
          call={activeCall}
          elapsedSec={callElapsedSec}
          muted={callMuted}
          onAccept={handleAcceptCall}
          onReject={() => handleRejectOrEndCall('reject')}
          onEnd={() => handleRejectOrEndCall('end')}
          onToggleMute={handleToggleMute}
        />
      )}
    </div>
  );
}
