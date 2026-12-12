import { Mic, MicOff, Phone, PhoneOff } from 'lucide-react';
import { formatDuration } from '../lib/audioUtils';

export interface ActiveCallState {
  callId: string;
  peerId: string;
  peerName: string;
  direction: 'incoming' | 'outgoing';
  status: 'ringing' | 'connected';
  startedAt?: number;
}

interface CallOverlayProps {
  call: ActiveCallState;
  elapsedSec: number;
  muted: boolean;
  onAccept: () => void;
  onReject: () => void;
  onEnd: () => void;
  onToggleMute: () => void;
}

export function CallOverlay({
  call,
  elapsedSec,
  muted,
  onAccept,
  onReject,
  onEnd,
  onToggleMute,
}: CallOverlayProps) {
  return (
    <div className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex flex-col items-center justify-between px-6 py-12 text-white">
      <div className="flex flex-col items-center text-center mt-8">
        <div className="w-24 h-24 rounded-3xl bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center mb-6">
          <Phone className="w-10 h-10 text-emerald-400" />
        </div>
        <h2 className="text-2xl font-semibold font-display tracking-tight">{call.peerName}</h2>
        <p className="text-sm text-slate-300 mt-2">
          {call.status === 'ringing'
            ? call.direction === 'incoming'
              ? 'Llamada Wi-Fi entrante · Sin internet'
              : 'Llamando por Wi-Fi local...'
            : `En llamada · ${formatDuration(elapsedSec)}`}
        </p>
      </div>

      <div className="flex items-center gap-6 mb-8">
        {call.status === 'ringing' && call.direction === 'incoming' ? (
          <>
            <button
              type="button"
              onClick={onReject}
              aria-label="Rechazar llamada"
              className="min-h-[56px] min-w-[56px] px-6 rounded-full bg-rose-600 hover:bg-rose-700 text-white font-medium flex items-center gap-2 transition-transform active:scale-95"
            >
              <PhoneOff className="w-5 h-5" />
              <span>Rechazar</span>
            </button>
            <button
              type="button"
              onClick={onAccept}
              aria-label="Contestar llamada"
              className="min-h-[56px] min-w-[56px] px-6 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-medium flex items-center gap-2 transition-transform active:scale-95"
            >
              <Phone className="w-5 h-5" />
              <span>Contestar</span>
            </button>
          </>
        ) : (
          <>
            {call.status === 'connected' && (
              <button
                type="button"
                onClick={onToggleMute}
                aria-label={muted ? 'Activar micrófono' : 'Silenciar micrófono'}
                className={`min-h-[56px] min-w-[56px] rounded-full flex items-center justify-center transition-colors ${
                  muted ? 'bg-white text-slate-900' : 'bg-white/15 text-white hover:bg-white/25'
                }`}
              >
                {muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
              </button>
            )}
            <button
              type="button"
              onClick={onEnd}
              aria-label="Finalizar llamada"
              className="min-h-[56px] min-w-[56px] px-6 rounded-full bg-rose-600 hover:bg-rose-700 text-white font-medium flex items-center gap-2 transition-transform active:scale-95"
            >
              <PhoneOff className="w-5 h-5" />
              <span>Colgar</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
