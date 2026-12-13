package com.nexolan.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null

    private val filePickerLauncher =
        registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
            filePathCallback?.onReceiveValue(uris.toTypedArray())
            filePathCallback = null
        }

    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ -> }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        requestNeededPermissions()
        requestBatteryExemptionOnce()
        ContextCompat.startForegroundService(this, Intent(this, LanMeshService::class.java))

        webView = WebView(this)
        setContentView(webView)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            mediaPlaybackRequiresUserGesture = false
        }

        webView.addJavascriptInterface(NativeBridge(), "NexoLanNative")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    request.grant(request.resources)
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                val mimeTypes = fileChooserParams?.acceptTypes
                    ?.filter { it.isNotBlank() }
                    ?.toTypedArray()
                    ?.takeIf { it.isNotEmpty() }
                    ?: arrayOf("*/*")
                filePickerLauncher.launch(mimeTypes)
                return true
            }
        }

        webView.setDownloadListener { url, _, contentDisposition, mimeType, _ ->
            try {
                if (url.startsWith("data:")) {
                    saveDataUriToDownloads(url, mimeType)
                } else if (url.startsWith("http://") || url.startsWith("https://")) {
                    val req = DownloadManager.Request(Uri.parse(url))
                    req.setMimeType(mimeType)
                    req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    val fileName = android.webkit.URLUtil.guessFileName(url, contentDisposition, mimeType)
                    req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                    val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                    dm.enqueue(req)
                }
            } catch (_: Exception) {
            }
        }

        LanMeshBus.attachUi { eventJson ->
            webView.post {
                val escaped = JSONObject.quote(eventJson)
                webView.evaluateJavascript(
                    "window.__nexolanNativeEvent && window.__nexolanNativeEvent($escaped);",
                    null
                )
            }
        }

        webView.loadUrl("https://appassets.androidplatform.net/index.html")
    }

    override fun onResume() {
        super.onResume()
        LanMeshBus.uiVisible = true
        ContextCompat.startForegroundService(this, Intent(this, LanMeshService::class.java))
        LanMeshBus.flushPending()
        LanMeshBus.syncStateToUi()
    }

    override fun onPause() {
        LanMeshBus.uiVisible = false
        super.onPause()
    }

    override fun onDestroy() {
        LanMeshBus.detachUi()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (this::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        } else {
            moveTaskToBack(true)
        }
    }

    private fun saveDataUriToDownloads(url: String, fallbackMime: String?) {
        val commaIdx = url.indexOf(',')
        if (commaIdx < 5) return
        val header = url.substring(5, commaIdx)
        val mime = header.substringBefore(';').ifBlank { fallbackMime ?: "application/octet-stream" }
        val ext = android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
        val fileName = if (ext != null) {
            "nexolan_${System.currentTimeMillis()}.$ext"
        } else {
            "nexolan_${System.currentTimeMillis()}"
        }
        val bytes = Base64.decode(url.substring(commaIdx + 1), Base64.DEFAULT)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            }
            val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return
            contentResolver.openOutputStream(uri)?.use { out ->
                out.write(bytes)
            }
        } else {
            val downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            File(downloadsDir, fileName).writeBytes(bytes)
        }
        Toast.makeText(this, "Guardado en Descargas", Toast.LENGTH_SHORT).show()
    }

    private fun requestNeededPermissions() {
        val perms = mutableListOf(Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            perms.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        val missing = perms.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            permissionLauncher.launch(missing.toTypedArray())
        }
    }

    @SuppressLint("BatteryLife")
    private fun requestBatteryExemptionOnce() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        val prefs = getSharedPreferences("nexolan_prefs", Context.MODE_PRIVATE)
        if (prefs.getBoolean("battery_prompted", false)) return
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        if (!pm.isIgnoringBatteryOptimizations(packageName)) {
            prefs.edit().putBoolean("battery_prompted", true).apply()
            try {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:$packageName")
                }
                startActivity(intent)
            } catch (_: Exception) {
            }
        }
    }

    inner class NativeBridge {
        @JavascriptInterface
        fun getDeviceInfo(): String {
            val prefs = getSharedPreferences("nexolan_prefs", Context.MODE_PRIVATE)
            var savedId = prefs.getString("peer_id", null)
            if (savedId.isNullOrBlank()) {
                savedId = "android-${Build.MODEL.replace(" ", "")}-${System.currentTimeMillis() % 10000}"
                prefs.edit().putString("peer_id", savedId).apply()
            }
            return JSONObject().apply {
                put("id", savedId)
                put("model", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
            }.toString()
        }

        @JavascriptInterface
        fun startDiscovery(peerId: String, peerName: String) {
            LanMeshBus.startDiscovery(peerId, peerName)
            LanMeshBus.flushPending()
        }

        @JavascriptInterface
        fun rescanPeers() {
            LanMeshBus.rescan()
        }

        @JavascriptInterface
        fun setDeviceName(name: String) {
            LanMeshBus.rename(name)
        }

        @JavascriptInterface
        fun sendMessage(jsonPayload: String) {
            LanMeshBus.sendPacket(jsonPayload)
        }

        @JavascriptInterface
        fun sendCallSignal(jsonPayload: String) {
            LanMeshBus.sendPacket(jsonPayload)
        }

        @JavascriptInterface
        fun showMessageNotification(senderName: String, preview: String, peerId: String) {
            // Handled automatically by LanMeshService when backgrounded
        }

        @JavascriptInterface
        fun showCallNotification(callerName: String, peerId: String) {
            // Handled automatically by LanMeshService when backgrounded
        }

        @JavascriptInterface
        fun dismissCallNotification() {
            // Cleared on foreground resume
        }

        @JavascriptInterface
        fun isBackgroundServiceRunning(): Boolean = true
    }
}
