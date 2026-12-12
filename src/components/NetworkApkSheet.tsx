import { Check, Copy, Smartphone, Wifi, X } from 'lucide-react';
import { useState } from 'react';
import type { NetworkInfo } from '../types/chat';
import { isAndroidApkRuntime } from '../lib/lanTransport';

interface NetworkApkSheetProps {
  open: boolean;
  onClose: () => void;
  networkInfo: NetworkInfo | null;
  notificationsEnabled: boolean;
  onRequestNotifications: () => void;
}

export function NetworkApkSheet({
  open,
  onClose,
  networkInfo,
  notificationsEnabled,
  onRequestNotifications,
}: NetworkApkSheetProps) {
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  if (!open) return null;

  const isApk = isAndroidApkRuntime();
  const primaryAddress = networkInfo?.addresses?.[0];
  const lanUrl = primaryAddress ? `http://${primaryAddress}:${networkInfo?.port ?? 3000}` : null;

  const copyText = (val: string) => {
    navigator.clipboard?.writeText(val).then(() => {
      setCopiedUrl(val);
      setTimeout(() => setCopiedUrl(null), 1800);
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl max-h-[88dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-3" />
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200/80 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <img
              src="/src/assets/images/nexolan_app_icon_1797101598304.jpg"
              alt="Icono de NexoLAN"
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-xl object-cover shrink-0"
            />
            <div>
              <h2 className="text-base font-semibold font-display">Red Wi-Fi y APK Android</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isApk ? 'Ejecutándose en modo nativo Android P2P' : 'Modo servidor local · Listo para compilar APK'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar panel"
            className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 text-sm">
          <div className="space-y-2">
            <div className="flex items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
              <Wifi className="w-4 h-4 text-emerald-600" />
              <span>Conexión directa en el mismo router</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Los teléfonos conectados al mismo Wi-Fi se descubren automáticamente por su nombre sin usar datos móviles ni internet.
            </p>
            {lanUrl && !isApk && (
              <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-slate-100 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                <span className="font-mono text-xs truncate">{lanUrl}</span>
                <button
                  type="button"
                  onClick={() => copyText(lanUrl)}
                  className="min-h-[36px] px-3 rounded-lg bg-white dark:bg-slate-700 text-xs font-medium flex items-center gap-1.5 border border-slate-200 dark:border-slate-600 shrink-0"
                >
                  {copiedUrl === lanUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedUrl === lanUrl ? 'Copiado' : 'Copiar'}</span>
                </button>
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-medium">Notificaciones de mensajes y llamadas</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {notificationsEnabled
                    ? 'Activas para avisos instantáneos y timbre'
                    : 'Permite notificaciones para recibir alertas en segundo plano'}
                </p>
              </div>
              {!notificationsEnabled && (
                <button
                  type="button"
                  onClick={onRequestNotifications}
                  className="min-h-[40px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium shrink-0"
                >
                  Activar
                </button>
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center gap-2 font-medium">
              <Smartphone className="w-4 h-4 text-emerald-600" />
              <span>Generar APK en GitHub</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Este proyecto incluye el código nativo Android en <span className="font-mono">android/</span> (servicio en segundo plano <span className="font-mono">LanMeshService.kt</span>, descubrimiento Wi-Fi mDNS y notificaciones push locales) junto al flujo automático de GitHub Actions.
            </p>
            <ol className="text-xs text-slate-600 dark:text-slate-400 space-y-1.5 list-decimal list-inside">
              <li>Sube este repositorio completo a GitHub.</li>
              <li>Abre la pestaña <span className="font-medium text-slate-800 dark:text-slate-200">Actions</span> y ejecuta <span className="font-mono">Build Android APK</span>.</li>
              <li>Descarga el archivo <span className="font-mono">NexoLAN-debug.apk</span> desde Artifacts e instálalo en tus teléfonos Android.</li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}
