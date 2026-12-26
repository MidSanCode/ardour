package org.ardour.ardour

import android.webkit.JavascriptInterface

/**
 * The bridge between the JavaScript frontend and the native engine.
 *
 * The frontend (frontend/ at the top of the repository, shared with the iOS
 * and browser builds) only knows one entry point, call(method, params), which
 * takes and returns JSON; frontend/bridge.js maps it onto whatever the host
 * provides.  The methods are documented in libs/android/engine_protocol.h.
 *
 * pickAudioFile(id) asks the host to let the user choose a sound file; the
 * answer arrives as ArdourBridge.picked(id, path) in the page, with path null
 * when nothing was chosen.
 *
 * saveFile(id, path, name) asks the host to copy a file the engine wrote (an
 * export) to a place the user picks; the answer arrives as
 * ArdourBridge.saved(id, uri), with uri null when the user cancelled.
 */
class EngineBridge(
    private val host: EngineHost,
    private val picker: (Int) -> Unit,
    private val saver: (Int, String, String) -> Unit,
    private val luaPicker: (Int) -> Unit,
    private val luaSaver: (Int, String, String) -> Unit
) {

    @JavascriptInterface
    fun call(method: String, params: String): String = host.call(method, params)

    @JavascriptInterface
    fun platform(): String = "android"

    @JavascriptInterface
    fun pickAudioFile(id: Int) = picker(id)

    @JavascriptInterface
    fun saveFile(id: Int, path: String, name: String) = saver(id, path, name)

    @JavascriptInterface
    fun pickLuaFile(id: Int) = luaPicker(id)

    @JavascriptInterface
    fun saveLuaFile(id: Int, name: String, source: String) = luaSaver(id, name, source)
}
