package com.nexolan.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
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
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var assetLoader: WebViewAssetLoader
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var batteryPromptScheduled = false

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

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#F5F7F7"))
        }
        setContentView(rootContainer)

        assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        initWebView()

        ContextCompat.startForegroundService(this, Intent(this, LanMeshService::class.java))
        requestNeededPermissions()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun initWebView() {
        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#F5F7F7"))
        }

        rootContainer.removeAllViews()
        rootContainer.addView(webView)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = true
            useWideViewPort = true
            loadWithOverviewMode = true
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_NO_CACHE
        }

        webView.addJavascriptInterface(NativeBridge(), "NexoLanNative")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val uri = request.url
                val host = uri.host ?: ""
                if (host == "appassets.androidplatform.net") {
                    val path = uri.path.orEmpty()
                    val resolvedUri = if (path.isEmpty() || path == "/") {
                        uri.buildUpon().path("/index.html").build()
                    } else {
                        uri
                    }
                    val resp = assetLoader.shouldInterceptRequest(resolvedUri)
                    if (resp != null) {
                        val lower = (resolvedUri.path ?: "").lowercase()
                        when {
                            lower.endsWith(".js") || lower.endsWith(".mjs") ->
                                resp.mimeType = "application/javascript"
                            lower.endsWith(".css") ->
                                resp.mimeType = "text/css"
                            lower.endsWith(".html") ->
                                resp.mimeType = "text/html"
                            lower.endsWith(".svg") ->
                                resp.mimeType = "image/svg+xml"
                            lower.endsWith(".json") ->
                                resp.mimeType = "application/json"
                        }
                    }
                    return resp
                }

                // Prevent offline DNS/TCP hangs for external requests (e.g. Google Fonts)
                if (uri.scheme == "http" || uri.scheme == "https") {
                    return WebResourceResponse(
                        "text/plain",
                        "utf-8",
                        ByteArrayInputStream(ByteArray(0))
                    )
                }

                return super.shouldInterceptRequest(view, request)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                LanMeshBus.flushPending()
                LanMeshBus.syncStateToUi()
                if (!batteryPromptScheduled) {
                    batteryPromptScheduled = true
                    webView.postDelayed({ requestBatteryExemptionOnce() }, 1200)
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    webView.postDelayed({
                        if (!isFinishing && !isDestroyed) {
                            webView.loadUrl("https://appassets.androidplatform.net/index.html")
                        }
                    }, 400)
                }
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: RenderProcessGoneDetail?
            ): Boolean {
                if (!isFinishing && !isDestroyed) {
                    initWebView()
                    return true
                }
                return false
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
        if (this::webView.isInitialized) {
            webView.onResume()
        }
        LanMeshBus.uiVisible = true
        ContextCompat.startForegroundService(this, Intent(this, LanMeshService::class.java))
        LanMeshBus.flushPending()
        LanMeshBus.syncStateToUi()
    }

    override fun onPause() {
        LanMeshBus.uiVisible = false
        if (this::webView.isInitialized) {
            webView.onPause()
        }
        super.onPause()
    }

    override fun onDestroy() {
        LanMeshBus.detachUi()
        if (this::webView.isInitialized) {
            webView.destroy()
        }
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (this::webView.isInitialized) {
            webView.evaluateJavascript(
                "(function(){ return window.__nexolanHandleBack ? window.__nexolanHandleBack() : false; })()"
            ) { result ->
                if (result != "true") {
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        moveTaskToBack(true)
                    }
                }
            }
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
        if (isFinishing || isDestroyed) return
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
