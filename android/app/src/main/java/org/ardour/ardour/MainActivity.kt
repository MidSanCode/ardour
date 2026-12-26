package org.ardour.ardour

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets

/**
 * The Ardour Android UI: the shared JavaScript frontend (frontend/ at the top
 * of the repository, packaged as the "web" assets) in a WebView, talking to
 * the native engine through EngineBridge.
 */
class MainActivity : AppCompatActivity() {

    private var webView: WebView? = null
    private var pendingPick = 0
    private var pendingSave = 0
    private var saving: String? = null
    private var pickerBusy = false
    private var pendingLuaPick = 0
    private var pendingLuaSave = 0
    private var luaSavingSource: String? = null

    private companion object { const val MAX_LUA_BYTES = 256 * 1024 }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean("pickerBusy", pickerBusy)
        outState.putInt("pendingPick", pendingPick)
        outState.putInt("pendingSave", pendingSave)
        outState.putString("saving", saving)
        outState.putInt("pendingLuaPick", pendingLuaPick)
        outState.putInt("pendingLuaSave", pendingLuaSave)
        outState.putString("luaSavingSource", luaSavingSource)
        super.onSaveInstanceState(outState)
    }

    /* a sound file chosen by the user is copied into the cache, where the
     * engine can open it by path, and the path is handed to the page */
    private val openAudio = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val id = pendingPick
        Thread {
            val path = uri?.let { copyToCache(it) }
            runOnUiThread { pickerBusy = false; answerPick(id, path) }
        }.start()
    }

    /* an export the user wants to keep is copied out of the cache into the
     * place they pick (Downloads, Drive, ...); the engine only writes inside
     * the application's own directories */
    private val createFile = registerForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        val id = pendingSave
        val source = saving
        saving = null
        Thread {
            val where = if (uri != null && source != null && copyToDocument(source, uri)) uri.toString() else null
            runOnUiThread { pickerBusy = false; answerSave(id, where) }
        }.start()
    }

    /* Lua import/export use SAF only: no caller-supplied filesystem paths. */
    private val openLua = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val id = pendingLuaPick
        Thread {
            val result = uri?.let { readLuaDocument(it) }
            runOnUiThread {
                pickerBusy = false
                if (uri == null) answerLuaPick(id, null, null, null)
                else if (result == null) answerLuaPick(id, null, null, "Unable to read a valid Lua file (maximum 256 KiB UTF-8).")
                else answerLuaPick(id, result.first, result.second, null)
            }
        }.start()
    }

    private val createLua = registerForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri ->
        val id = pendingLuaSave
        val source = luaSavingSource
        luaSavingSource = null
        Thread {
            val where = if (uri != null && source != null && writeLuaDocument(uri, source)) uri.toString() else null
            runOnUiThread {
                pickerBusy = false
                answerLuaSave(id, where, if (uri != null && where == null) "Unable to write the Lua document." else null)
            }
        }.start()
    }

    private fun answerPick(id: Int, path: String?) {
        val arg = if (path == null) "null" else JSONObject.quote(path)
        webView?.evaluateJavascript("window.ArdourBridge && ArdourBridge.picked($id, $arg)", null)
    }

    private fun answerSave(id: Int, where: String?) {
        val arg = if (where == null) "null" else JSONObject.quote(where)
        webView?.evaluateJavascript("window.ArdourBridge && ArdourBridge.saved($id, $arg)", null)
    }

    private fun answerLuaPick(id: Int, name: String?, source: String?, error: String?) {
        val nameArg = name?.let { JSONObject.quote(it) } ?: "null"
        val sourceArg = source?.let { JSONObject.quote(it) } ?: "null"
        val errorArg = error?.let { JSONObject.quote(it) } ?: "null"
        webView?.evaluateJavascript("window.ArdourBridge && ArdourBridge.luaPicked($id,$nameArg,$sourceArg,$errorArg)", null)
    }

    private fun answerLuaSave(id: Int, where: String?, error: String? = null) {
        val arg = where?.let { JSONObject.quote(it) } ?: "null"
        val errorArg = error?.let { JSONObject.quote(it) } ?: "null"
        webView?.evaluateJavascript("window.ArdourBridge && ArdourBridge.luaSaved($id,$arg,$errorArg)", null)
    }

    private fun displayName(uri: Uri, fallback: String = "imported.wav"): String {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val name = c.getString(0)
                if (!name.isNullOrBlank()) return name.replace('/', '_')
            }
        }
        return fallback
    }

    private fun copyToCache(uri: Uri): String? = try {
        val dir = File(cacheDir, "imports").apply { mkdirs() }
        val out = File(dir, displayName(uri))
        contentResolver.openInputStream(uri)?.use { input ->
            out.outputStream().use { input.copyTo(it) }
        }
        out.absolutePath
    } catch (t: Throwable) {
        Log.w("Ardour", "cannot copy the chosen file: ${t.message}")
        null
    }

    private fun copyToDocument(path: String, uri: Uri): Boolean = try {
        val source = File(path)
        if (!source.isFile) {
            false
        } else {
            contentResolver.openOutputStream(uri, "wt")?.use { output ->
                source.inputStream().use { input -> input.copyTo(output) }
            }
            Log.i("Ardour", "saved $path to $uri")
            true
        }
    } catch (t: Throwable) {
        Log.w("Ardour", "cannot save the file: ${t.message}")
        false
    }

    private fun readLuaDocument(uri: Uri): Pair<String, String>? {
        return try {
            val name = displayName(uri, "imported.lua")
            if (!name.endsWith(".lua", ignoreCase = true)) return null
            val bytes = contentResolver.openInputStream(uri)?.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                var total = 0
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    if (total > MAX_LUA_BYTES) return null
                    out.write(buffer, 0, count)
                }
                out.toByteArray()
            } ?: return null
            val decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
            name to decoder.decode(ByteBuffer.wrap(bytes)).toString()
        } catch (t: Throwable) {
            Log.w("Ardour", "cannot read the chosen Lua file: ${t.message}")
            null
        }
    }

    private fun writeLuaDocument(uri: Uri, source: String): Boolean {
        return try {
            val encoder = StandardCharsets.UTF_8.newEncoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
            val encoded = encoder.encode(java.nio.CharBuffer.wrap(source))
            if (encoded.remaining() > MAX_LUA_BYTES) return false
            val bytes = ByteArray(encoded.remaining())
            encoded.get(bytes)
            contentResolver.openOutputStream(uri, "wt")?.use { it.write(bytes) } ?: return false
            true
        } catch (t: Throwable) {
            Log.w("Ardour", "cannot save the Lua file: ${t.message}")
            false
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        savedInstanceState?.let { state ->
            pickerBusy = state.getBoolean("pickerBusy")
            pendingPick = state.getInt("pendingPick")
            pendingSave = state.getInt("pendingSave")
            saving = state.getString("saving")
            pendingLuaPick = state.getInt("pendingLuaPick")
            pendingLuaSave = state.getInt("pendingLuaSave")
            luaSavingSource = state.getString("luaSavingSource")
        }

        /* the engine runs under a foreground service so that it survives the
         * screen going off and the user switching away; the service also owns
         * the audio focus */
        ContextCompat.startForegroundService(this, Intent(this, ArdourService::class.java))

        val host = (application as ArdourApplication).engine
        host.start()
        (application as ArdourApplication).midi

        val view = WebView(this)
        view.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        // android_asset remains readable with arbitrary file/content access disabled.
        view.settings.allowFileAccess = false
        view.settings.allowContentAccess = false
        view.settings.allowFileAccessFromFileURLs = false
        view.settings.allowUniversalAccessFromFileURLs = false
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean {
                val target = Uri.parse(url)
                val localFrontend = target.scheme == "file" && target.authority == null &&
                    target.path?.startsWith("/android_asset/web/") == true &&
                    target.pathSegments.none { it == ".." }
                return !localFrontend
            }
        }
        view.addJavascriptInterface(EngineBridge(host, { id ->
            runOnUiThread {
                if (pickerBusy) { answerPick(id, null); return@runOnUiThread }
                pickerBusy = true
                pendingPick = id
                try {
                    openAudio.launch(arrayOf("audio/*"))
                } catch (t: Throwable) {
                    pickerBusy = false
                    answerPick(id, null)
                }
            }
        }, { id, path, name ->
            runOnUiThread {
                if (pickerBusy) { answerSave(id, null); return@runOnUiThread }
                pickerBusy = true
                pendingSave = id
                saving = path
                try {
                    createFile.launch(name.ifEmpty { File(path).name })
                } catch (t: Throwable) {
                    pickerBusy = false
                    saving = null
                    answerSave(id, null)
                }
            }
        }, { id ->
            runOnUiThread {
                if (pickerBusy) { answerLuaPick(id, null, null, "Another file picker is active."); return@runOnUiThread }
                pickerBusy = true
                pendingLuaPick = id
                try { openLua.launch(arrayOf("text/*", "application/x-lua")) }
                catch (t: Throwable) {
                    pickerBusy = false
                    answerLuaPick(id, null, null, "Unable to open the Lua file picker.")
                }
            }
        }, { id, name, source ->
            runOnUiThread {
                if (pickerBusy) { answerLuaSave(id, null, "Another file picker is active."); return@runOnUiThread }
                val safeName = name.substringAfterLast('/').substringAfterLast('\\').take(200)
                    .let { if (it.endsWith(".lua", true)) it else "$it.lua" }
                if (source.length > MAX_LUA_BYTES || source.toByteArray(StandardCharsets.UTF_8).size > MAX_LUA_BYTES) {
                    answerLuaSave(id, null, "Lua source exceeds 256 KiB.")
                    return@runOnUiThread
                }
                pickerBusy = true
                pendingLuaSave = id
                luaSavingSource = source
                try { createLua.launch(safeName) }
                catch (t: Throwable) {
                    pickerBusy = false
                    luaSavingSource = null
                    answerLuaSave(id, null, "Unable to open the Lua save picker.")
                }
            }
        }), "ArdourNative")
        view.loadUrl("file:///android_asset/web/index.html")

        webView = view
        setContentView(view)

        /* recording needs the microphone; the engine opens its input when it
         * starts, so a grant takes effect the next time the app starts */
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED &&
            intent?.getBooleanExtra("smoketest", false) != true) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
        }

        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            intent?.getBooleanExtra("smoketest", false) != true) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 2)
        }

        if (intent?.getBooleanExtra("smoketest", false) == true) {
            SmokeTest.run(host, cacheDir) { passed -> if (passed) runOnUiThread { showViews() } }
        }
    }

    /**
     * After a passing smoke test: show the editor, the mixer, the piano roll
     * and a plugin's controls, and log
     * what the frontend drew for each, so CI can take a screenshot of both and
     * check that the views were filled in.
     */
    private fun showViews() {
        val handler = Handler(Looper.getMainLooper())
        val views = listOf("editor", "mixer", "roll", "plugin", "automation")
        views.forEachIndexed { i, name ->
            handler.postDelayed({
                webView?.evaluateJavascript("window.ArdourApp && ArdourApp.show('$name')", null)
                if (name == "editor") {
                    handler.postDelayed({
                        webView?.evaluateJavascript("window.ArdourApp && ArdourApp.selectLastRegion()", null)
                    }, 1500L)
                }
            }, 2000L + i * 8000L)
            handler.postDelayed({
                webView?.evaluateJavascript("window.ArdourApp ? ArdourApp.describe() : 'no frontend'") { value ->
                    Log.i("ArdourUI", "ARDOUR_UI $name $value")
                }
            }, 5000L + i * 8000L)
        }
    }

    override fun onDestroy() {
        webView?.destroy()
        webView = null
        super.onDestroy()
    }
}
