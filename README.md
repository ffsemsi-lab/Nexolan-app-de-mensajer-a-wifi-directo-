# NexoLAN — Mensajería Wi-Fi Local sin Internet (Android APK)

Aplicación ligera de mensajería, notas de voz, envío de archivos y llamadas por red Wi-Fi local sin necesidad de internet ni datos móviles.

## Cómo generar el APK en GitHub

1. Sube este proyecto a un repositorio en GitHub (rama `main` o `master`).
2. Ve a la pestaña **Actions** en GitHub.
3. Selecciona el flujo **Build Android APK** (se ejecuta automáticamente al subir cambios o manualmente con **Run workflow**).
4. Al terminar, descarga el archivo **`NexoLAN-debug-apk`** desde la sección **Artifacts** e instálalo en los teléfonos Android conectados al mismo router Wi-Fi.

## Funciones nativas Android incluidas

- **Descubrimiento automático por Wi-Fi (`NsdManager` / mDNS `_nexolan._tcp.`)**: Detecta equipos cercanos en el mismo router sin internet.
- **Servicio en segundo plano (`LanMeshService.kt`)**: Mantiene el socket TCP local activo para recibir mensajes y llamadas incluso con la pantalla apagada.
- **Notificaciones Push locales**: Canales separados de alta prioridad para mensajes entrantes y llamadas Wi-Fi.
