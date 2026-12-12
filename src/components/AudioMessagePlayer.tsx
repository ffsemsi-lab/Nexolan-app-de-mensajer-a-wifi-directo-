import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { formatDuration } from '../lib/audioUtils';

interface AudioMessagePlayerProps {
  src: string;
  durationSec?: number;
  fromSelf: boolean;
}

const WAVE_BARS = [35, 65, 90, 48, 82, 58, 95, 72, 42, 85, 64, 52, 78, 45, 70, 88, 54, 40];

export function AudioMessagePlayer({ src, durationSec = 0, fromSelf }: AudioMessagePlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentSec, setCurrentSec] = useState(0);
  const [totalSec, setTotalSec] = useState(durationSec);

  useEffect(() => {
    const audio = new Audio(src);
    audioRef.current = audio;

    const onLoaded = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setTotalSec(Math.round(audio.duration));
      }
    };
    const onTime = () => {
      setCurrentSec(Math.floor(audio.currentTime));
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : totalSec || 1;
      setProgress(Math.min(100, (audio.currentTime / dur) * 100));
    };
    const onEnded = () => {
      setPlaying(false);
      setProgress(0);
      setCurrentSec(0);
    };

    audio.addEventListener('loadedmetadata', onLoaded);
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('ended', onEnded);

    return () => {
      audio.pause();
      audio.removeEventListener('loadedmetadata', onLoaded);
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('ended', onEnded);
    };
  }, [src, totalSec]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      audio.pause();
      setPlaying(false);
    } else {
      audio.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };

  return (
    <div className="flex items-center gap-3 min-w-[200px] sm:min-w-[230px]">
      <button
        type="button"
        onClick={togglePlay}
        aria-label={playing ? 'Pausar nota de voz' : 'Reproducir nota de voz'}
        className={`min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center shrink-0 transition-transform active:scale-95 ${
          fromSelf
            ? 'bg-white/20 text-white hover:bg-white/30'
            : 'bg-emerald-600 text-white hover:bg-emerald-700'
        }`}
      >
        {playing ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
      </button>

      <div className="flex-1 flex flex-col gap-1.5">
        <div className="flex items-center gap-[3px] h-6">
          {WAVE_BARS.map((height, idx) => {
            const barPercent = ((idx + 1) / WAVE_BARS.length) * 100;
            const active = barPercent <= progress;
            return (
              <span
                key={idx}
                className={`w-[3px] rounded-full transition-colors ${
                  fromSelf
                    ? active
                      ? 'bg-white'
                      : 'bg-white/40'
                    : active
                      ? 'bg-emerald-600 dark:bg-emerald-400'
                      : 'bg-slate-300 dark:bg-slate-600'
                }`}
                style={{ height: `${Math.max(24, height)}%` }}
              />
            );
          })}
        </div>
        <span
          className={`text-[11px] font-mono tabular-nums ${
            fromSelf ? 'text-emerald-50/90' : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          {playing ? formatDuration(currentSec) : formatDuration(totalSec)}
        </span>
      </div>
    </div>
  );
}
