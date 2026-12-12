package com.nexolan.app

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class DiscoveredPeer(
    val id: String,
    val name: String,
    val ip: String,
    val port: Int,
    val lastSeen: Long
)

object LanMeshBus {
    @Volatile
    var uiVisible: Boolean = false

    @Volatile
    var eventSink: ((String) -> Unit)? = null

    private val pendingEvents = ConcurrentLinkedQueue<String>()

    @Volatile
    private var serviceRef: LanMeshService? = null

    fun attachService(service: LanMeshService) {
        serviceRef = service
    }

    fun attachUi(sink: (String) -> Unit) {
        eventSink = sink
        flushPending()
        serviceRef?.syncStateToUi()
    }

    fun syncStateToUi() {
        serviceRef?.syncStateToUi()
    }

    fun detachUi() {
        eventSink = null
    }

    fun flushPending() {
        val sink = eventSink ?: return
        while (true) {
            val ev = pendingEvents.poll() ?: break
            sink(ev)
        }
    }

    fun startDiscovery(peerId: String, peerName: String) {
        serviceRef?.configureIdentity(peerId, peerName)
    }

    fun rename(peerName: String) {
        serviceRef?.renameLocalPeer(peerName)
    }

    fun sendPacket(jsonPayload: String) {
        serviceRef?.sendToPeer(jsonPayload)
    }

    fun emitToUi(jsonPayload: String, queueIfDetached: Boolean = false) {
        val sink = eventSink
        if (sink != null) {
            sink(jsonPayload)
        } else if (queueIfDetached) {
            if (pendingEvents.size > 200) {
                pendingEvents.poll()
            }
            pendingEvents.add(jsonPayload)
        }
    }
}

class LanMeshService : Service() {

    companion object {
        private const val PREFS_NAME = "nexolan_prefs"
        private const val KEY_PEER_ID = "peer_id"
        private const val KEY_PEER_NAME = "peer_name"
        private const val SERVICE_TYPE = "_nexolan._tcp."
        private const val LISTEN_PORT = 8765
        private const val BEACON_PORT = 8766
        private const val PEER_STALE_MS = 22_000L
        private const val CHANNEL_SERVICE = "nexolan_service"
        private const val CHANNEL_MESSAGES = "nexolan_messages_v2"
        private const val CHANNEL_CALLS = "nexolan_calls_v2"
        private const val NOTIF_SERVICE_ID = 1001
        private const val NOTIF_CALL_ID = 2002
    }

    private val executor = Executors.newCachedThreadPool()
    private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()
    private val peers = ConcurrentHashMap<String, DiscoveredPeer>()
    private val resolveQueue = ConcurrentLinkedQueue<NsdServiceInfo>()
    private val resolvingNow = AtomicBoolean(false)

    private var serverSocket: ServerSocket? = null
    private var udpSocket: DatagramSocket? = null
    private var multicastLock: WifiManager.MulticastLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var nsdManager: NsdManager? = null
    private var registrationListener: NsdManager.RegistrationListener? = null
    private var discoveryListener: NsdManager.DiscoveryListener? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private var localPeerId: String = ""
    private var localPeerName: String = ""
    private var nsdStarted = false
    private var running = false

    override fun onCreate() {
        super.onCreate()
        LanMeshBus.attachService(this)
        loadIdentity()
        createNotificationChannels()
        startForegroundCompat()
        acquireLocks()
        startTcpServer()
        startUdpBeacon()
        registerWifiNetworkWatcher()
        restartNsd()
        startMaintenanceLoop()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!running) {
            startTcpServer()
            startUdpBeacon()
        }
        if (!nsdStarted) {
            restartNsd()
        }
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Re-schedule service if user swipes the app away from recents
        val restartIntent = Intent(applicationContext, LanMeshService::class.java)
        val pending = PendingIntent.getService(
            applicationContext,
            1,
            restartIntent,
            PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
        )
        val alarm = getSystemService(Context.ALARM_SERVICE) as AlarmManager
        alarm.set(
            AlarmManager.ELAPSED_REALTIME_WAKEUP,
            SystemClock.elapsedRealtime() + 1000,
            pending
        )
        super.onTaskRemoved(rootIntent)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        running = false
        stopNsd()
        unregisterWifiWatcher()
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        try {
            udpSocket?.close()
        } catch (_: Exception) {
        }
        releaseLocks()
        scheduler.shutdownNow()
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun loadIdentity() {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val savedId = prefs.getString(KEY_PEER_ID, null)
        val savedName = prefs.getString(KEY_PEER_NAME, null)
        localPeerId = savedId ?: "android-${Build.MODEL.replace(" ", "")}-${System.currentTimeMillis() % 10000}"
        localPeerName = savedName ?: Build.MODEL ?: "Android"
        if (savedId == null || savedName == null) {
            prefs.edit()
                .putString(KEY_PEER_ID, localPeerId)
                .putString(KEY_PEER_NAME, localPeerName)
                .apply()
        }
    }

    private fun saveIdentity(peerId: String, peerName: String) {
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
            .putString(KEY_PEER_ID, peerId)
            .putString(KEY_PEER_NAME, peerName)
            .apply()
    }

    fun configureIdentity(peerId: String, peerName: String) {
        val changed = (peerId != localPeerId) || (peerName != localPeerName)
        localPeerId = peerId
        localPeerName = peerName
        saveIdentity(peerId, peerName)
        if (changed || !nsdStarted) {
            restartNsd()
        }
        broadcastUdpPresence()
        emitPeerList()
    }

    fun renameLocalPeer(peerName: String) {
        if (peerName == localPeerName) return
        localPeerName = peerName
        saveIdentity(localPeerId, peerName)
        restartNsd()
        broadcastUdpPresence()
    }

    fun syncStateToUi() {
        emitPeerList()
    }

    private fun createNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        val serviceChannel = NotificationChannel(
            CHANNEL_SERVICE,
            "Conexión Wi-Fi activa",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Mantiene NexoLAN conectado en segundo plano para recibir mensajes y llamadas"
            setShowBadge(false)
        }

        val msgSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val msgAudioAttr = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        val msgChannel = NotificationChannel(
            CHANNEL_MESSAGES,
            "Mensajes, audios y archivos Wi-Fi",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Notificaciones con sonido al recibir mensajes o audios"
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 220, 120, 220)
            setSound(msgSound, msgAudioAttr)
        }

        val callSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        val callAudioAttr = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        val callChannel = NotificationChannel(
            CHANNEL_CALLS,
            "Llamadas Wi-Fi entrantes",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Timbre y alerta prioritaria de llamadas Wi-Fi"
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 500, 300, 500, 300, 500)
            setSound(callSound, callAudioAttr)
        }

        mgr.createNotificationChannel(serviceChannel)
        mgr.createNotificationChannel(msgChannel)
        mgr.createNotificationChannel(callChannel)
    }

    private fun startForegroundCompat() {
        val openIntent = Intent(this, MainActivity::class.java)
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_SERVICE)
            .setSmallIcon(R.drawable.ic_notif_chat)
            .setContentTitle("NexoLAN conectado en Wi-Fi")
            .setContentText("Listo en segundo plano para mensajes y llamadas")
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .setSilent(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIF_SERVICE_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            )
        } else {
            startForeground(NOTIF_SERVICE_ID, notification)
        }
    }

    @Suppress("DEPRECATION")
    private fun acquireLocks() {
        val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        multicastLock = wifi?.createMulticastLock("NexoLANMulticastLock")?.apply {
            setReferenceCounted(false)
            acquire()
        }
        val wifiMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            WifiManager.WIFI_MODE_FULL_LOW_LATENCY
        } else {
            WifiManager.WIFI_MODE_FULL_HIGH_PERF
        }
        wifiLock = wifi?.createWifiLock(wifiMode, "NexoLANWifiLock")?.apply {
            setReferenceCounted(false)
            acquire()
        }
        val pm = applicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NexoLAN::BackgroundSocketLock")?.apply {
            setReferenceCounted(false)
            acquire()
        }
    }

    private fun releaseLocks() {
        try {
            if (multicastLock?.isHeld == true) multicastLock?.release()
        } catch (_: Exception) {
        }
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Exception) {
        }
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
    }

    private fun registerWifiNetworkWatcher() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val req = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .build()
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                scheduler.execute {
                    restartNsd()
                    broadcastUdpPresence()
                }
            }
        }
        networkCallback = cb
        try {
            cm.registerNetworkCallback(req, cb)
        } catch (_: Exception) {
        }
    }

    private fun unregisterWifiWatcher() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val cb = networkCallback ?: return
        try {
            cm.unregisterNetworkCallback(cb)
        } catch (_: Exception) {
        }
    }

    private fun startTcpServer() {
        if (running) return
        running = true
        executor.execute {
            try {
                val srv = ServerSocket(LISTEN_PORT)
                serverSocket = srv
                while (running) {
                    val client = srv.accept()
                    executor.execute { handleIncomingSocket(client) }
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun startUdpBeacon() {
        executor.execute {
            try {
                val sock = DatagramSocket(null).apply {
                    reuseAddress = true
                    broadcast = true
                    bind(InetSocketAddress(BEACON_PORT))
                }
                udpSocket = sock
                val buf = ByteArray(1024)
                while (running) {
                    val packet = DatagramPacket(buf, buf.size)
                    sock.receive(packet)
                    val msg = String(packet.data, 0, packet.length, Charsets.UTF_8)
                    val senderIp = packet.address?.hostAddress ?: continue
                    handleUdpBeaconPacket(msg, senderIp)
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun handleUdpBeaconPacket(raw: String, senderIp: String) {
        try {
            val json = JSONObject(raw)
            if (json.optString("type") != "nexolan:beacon") return
            val id = json.optString("id")
            val name = json.optString("name")
            val port = json.optInt("port", LISTEN_PORT)
            if (id.isBlank() || id == localPeerId) return

            val previous = peers[id]
            peers[id] = DiscoveredPeer(
                id = id,
                name = name.ifBlank { "Equipo Wi-Fi" },
                ip = senderIp,
                port = port,
                lastSeen = System.currentTimeMillis()
            )
            if (previous == null || previous.name != name || previous.ip != senderIp) {
                emitPeerList()
            }
        } catch (_: Exception) {
        }
    }

    private fun broadcastUdpPresence() {
        executor.execute {
            try {
                val payload = JSONObject().apply {
                    put("type", "nexolan:beacon")
                    put("id", localPeerId)
                    put("name", localPeerName)
                    put("port", LISTEN_PORT)
                }.toString().toByteArray(Charsets.UTF_8)

                val targets = getWifiBroadcastAddresses()
                var ds: DatagramSocket? = null
                try {
                    ds = DatagramSocket().apply { broadcast = true }
                    for (addr in targets) {
                        try {
                            ds.send(DatagramPacket(payload, payload.size, addr, BEACON_PORT))
                        } catch (_: Exception) {
                        }
                    }
                } finally {
                    try {
                        ds?.close()
                    } catch (_: Exception) {
                    }
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun getWifiBroadcastAddresses(): List<InetAddress> {
        val result = mutableListOf<InetAddress>()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                if (iface.isLoopback || !iface.isUp) continue
                for (ifaceAddr in iface.interfaceAddresses) {
                    val addr = ifaceAddr.address
                    val bcast = ifaceAddr.broadcast
                    if (addr is Inet4Address && bcast != null) {
                        result.add(bcast)
                    }
                }
            }
        } catch (_: Exception) {
        }
        if (result.isEmpty()) {
            try {
                result.add(InetAddress.getByName("255.255.255.255"))
            } catch (_: Exception) {
            }
        }
        return result
    }

    private fun startMaintenanceLoop() {
        scheduler.scheduleWithFixedDelay({
            if (!running) return@scheduleWithFixedDelay
            broadcastUdpPresence()
            val now = System.currentTimeMillis()
            var removed = false
            val iterator = peers.entries.iterator()
            while (iterator.hasNext()) {
                val entry = iterator.next()
                if (now - entry.value.lastSeen > PEER_STALE_MS) {
                    iterator.remove()
                    removed = true
                }
            }
            if (removed) {
                emitPeerList()
            }
        }, 1, 4, TimeUnit.SECONDS)
    }

    private fun handleIncomingSocket(socket: Socket) {
        socket.use { sock ->
            try {
                val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.UTF_8))
                val line = reader.readLine() ?: return
                val json = JSONObject(line)
                val type = json.optString("type")

                if (type == "message:send") {
                    val senderId = json.optString("senderId")
                    val senderName = json.optString("senderName", "Equipo Wi-Fi")
                    val senderIp = sock.inetAddress?.hostAddress
                    if (senderId.isNotBlank() && senderIp != null) {
                        peers[senderId] = DiscoveredPeer(
                            id = senderId,
                            name = senderName,
                            ip = senderIp,
                            port = LISTEN_PORT,
                            lastSeen = System.currentTimeMillis()
                        )
                        emitPeerList()
                    }

                    val msgObj = JSONObject().apply {
                        put("id", json.optString("id"))
                        put("senderId", senderId)
                        put("senderName", senderName)
                        put("toId", json.optString("toId"))
                        put("kind", json.optString("kind"))
                        put("text", json.opt("text"))
                        put("audioDataUrl", json.opt("audioDataUrl"))
                        put("audioDurationSec", json.opt("audioDurationSec"))
                        put("fileName", json.opt("fileName"))
                        put("fileSize", json.opt("fileSize"))
                        put("fileMime", json.opt("fileMime"))
                        put("fileDataUrl", json.opt("fileDataUrl"))
                        put("timestamp", json.optLong("timestamp"))
                    }
                    val forward = JSONObject().apply {
                        put("type", "message:receive")
                        put("message", msgObj)
                    }
                    LanMeshBus.emitToUi(forward.toString(), queueIfDetached = true)

                    if (!LanMeshBus.uiVisible) {
                        val kind = json.optString("kind", "text")
                        val preview = when (kind) {
                            "audio" -> "Nota de voz"
                            "file" -> "Archivo: ${json.optString("fileName", "adjunto")}"
                            else -> json.optString("text", "Nuevo mensaje")
                        }
                        showMessageNotification(senderName, preview, senderId)
                    }
                } else if (type == "call:signal") {
                    val fromId = json.optString("fromId")
                    val fromName = json.optString("fromName", "Equipo Wi-Fi")
                    val signal = JSONObject().apply {
                        put("callId", json.optString("callId"))
                        put("fromId", fromId)
                        put("fromName", fromName)
                        put("toId", json.optString("toId"))
                        put("action", json.optString("action"))
                        put("sdp", json.opt("sdp"))
                        put("candidate", json.opt("candidate"))
                    }
                    val forward = JSONObject().apply {
                        put("type", "call:signal")
                        put("signal", signal)
                    }
                    LanMeshBus.emitToUi(forward.toString(), queueIfDetached = true)

                    val action = json.optString("action")
                    if (action == "ring" && !LanMeshBus.uiVisible) {
                        showCallNotification(fromName, fromId)
                    } else if (action == "end" || action == "reject") {
                        dismissCallNotification()
                    }
                }
            } catch (_: Exception) {
            }
        }
    }

    fun sendToPeer(jsonPayload: String) {
        executor.execute {
            try {
                val json = JSONObject(jsonPayload)
                val targetId = json.optString("toId")
                val target = peers[targetId]
                if (target == null) {
                    if (json.optString("type") == "message:send") {
                        val ack = JSONObject().apply {
                            put("type", "message:ack")
                            put("id", json.optString("id"))
                            put("status", "failed")
                        }
                        LanMeshBus.emitToUi(ack.toString(), queueIfDetached = true)
                    }
                    return@execute
                }

                Socket().use { sock ->
                    sock.connect(InetSocketAddress(target.ip, target.port), 3500)
                    val writer = BufferedWriter(OutputStreamWriter(sock.getOutputStream(), Charsets.UTF_8))
                    writer.write(jsonPayload)
                    writer.newLine()
                    writer.flush()
                }

                if (json.optString("type") == "message:send") {
                    val ack = JSONObject().apply {
                        put("type", "message:ack")
                        put("id", json.optString("id"))
                        put("status", "delivered")
                    }
                    LanMeshBus.emitToUi(ack.toString(), queueIfDetached = true)
                }
            } catch (_: Exception) {
                try {
                    val json = JSONObject(jsonPayload)
                    if (json.optString("type") == "message:send") {
                        val ack = JSONObject().apply {
                            put("type", "message:ack")
                            put("id", json.optString("id"))
                            put("status", "failed")
                        }
                        LanMeshBus.emitToUi(ack.toString(), queueIfDetached = true)
                    }
                } catch (_: Exception) {
                }
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun processNextResolve() {
        if (!resolvingNow.compareAndSet(false, true)) return
        val next = resolveQueue.poll()
        if (next == null) {
            resolvingNow.set(false)
            return
        }
        val mgr = nsdManager
        if (mgr == null) {
            resolvingNow.set(false)
            return
        }
        mgr.resolveService(next, object : NsdManager.ResolveListener {
            override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                resolvingNow.set(false)
                processNextResolve()
            }

            override fun onServiceResolved(resolved: NsdServiceInfo) {
                val parts = resolved.serviceName.split("|")
                val ip = resolved.host?.hostAddress
                if (parts.size >= 3 && ip != null) {
                    val peerId = parts[1]
                    val peerName = parts[2]
                    peers[peerId] = DiscoveredPeer(
                        id = peerId,
                        name = peerName,
                        ip = ip,
                        port = resolved.port,
                        lastSeen = System.currentTimeMillis()
                    )
                    emitPeerList()
                }
                resolvingNow.set(false)
                processNextResolve()
            }
        })
    }

    private fun restartNsd() {
        stopNsd()
        val mgr = getSystemService(Context.NSD_SERVICE) as NsdManager
        nsdManager = mgr

        val safeName = localPeerName.replace("|", " ").take(24)
        val serviceName = "NX|$localPeerId|$safeName"

        val info = NsdServiceInfo().apply {
            this.serviceName = serviceName
            this.serviceType = SERVICE_TYPE
            this.port = LISTEN_PORT
        }

        val regListener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(serviceInfo: NsdServiceInfo) {
                nsdStarted = true
            }
            override fun onRegistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                nsdStarted = false
            }
            override fun onServiceUnregistered(serviceInfo: NsdServiceInfo) {}
            override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
        }
        registrationListener = regListener

        val discListener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(regType: String) {}
            override fun onServiceFound(service: NsdServiceInfo) {
                if (!service.serviceName.startsWith("NX|")) return
                if (service.serviceName.startsWith("NX|$localPeerId|")) return
                resolveQueue.add(service)
                processNextResolve()
            }

            override fun onServiceLost(service: NsdServiceInfo) {
                // Rely on UDP heartbeat staleness instead of transient mDNS hiccups
            }

            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }
        discoveryListener = discListener

        try {
            mgr.registerService(info, NsdManager.PROTOCOL_DNS_SD, regListener)
            mgr.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discListener)
            nsdStarted = true
        } catch (_: Exception) {
            nsdStarted = false
        }
    }

    private fun stopNsd() {
        nsdStarted = false
        val mgr = nsdManager ?: return
        try {
            registrationListener?.let { mgr.unregisterService(it) }
        } catch (_: Exception) {
        }
        try {
            discoveryListener?.let { mgr.stopServiceDiscovery(it) }
        } catch (_: Exception) {
        }
    }

    private fun emitPeerList() {
        val array = JSONArray()
        for (peer in peers.values) {
            array.put(
                JSONObject().apply {
                    put("id", peer.id)
                    put("name", peer.name)
                    put("deviceKind", "android")
                    put("ip", peer.ip)
                    put("port", peer.port)
                    put("connectedAt", peer.lastSeen)
                    put("lastSeen", peer.lastSeen)
                    put("isOnline", true)
                }
            )
        }
        val payload = JSONObject().apply {
            put("type", "peers:list")
            put("peers", array)
        }
        LanMeshBus.emitToUi(payload.toString(), queueIfDetached = false)
    }

    fun showMessageNotification(senderName: String, preview: String, peerId: String) {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("peerId", peerId)
        }
        val pi = PendingIntent.getActivity(
            this,
            peerId.hashCode(),
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notif = NotificationCompat.Builder(this, CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_notif_chat)
            .setContentTitle(senderName)
            .setContentText(preview)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()

        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.notify(peerId.hashCode(), notif)
    }

    fun showCallNotification(callerName: String, peerId: String) {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("peerId", peerId)
        }
        val pi = PendingIntent.getActivity(
            this,
            NOTIF_CALL_ID,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notif = NotificationCompat.Builder(this, CHANNEL_CALLS)
            .setSmallIcon(R.drawable.ic_notif_chat)
            .setContentTitle("Llamada Wi-Fi de $callerName")
            .setContentText("Pulsa para contestar en NexoLAN")
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setFullScreenIntent(pi, true)
            .setContentIntent(pi)
            .build()

        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.notify(NOTIF_CALL_ID, notif)
    }

    fun dismissCallNotification() {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.cancel(NOTIF_CALL_ID)
    }
}
