/*
 * The engine bridge of the shared frontend.
 *
 * One call: ArdourBridge.call(method, params) -> Promise of the reply object.
 * The methods and replies are those of libs/android/engine_protocol.h; this
 * file only knows how each host carries them:
 *
 *   Android  window.ArdourNative.call(method, json) -> json  (JavascriptInterface)
 *   iOS      window.webkit.messageHandlers.ardour.postMessage({id, method, params}),
 *            answered by the host with window.ArdourBridge.reply(id, json)
 *   browser  window.ArdourWasm.call(method, params) -> Promise (the wasm engine)
 *
 * ArdourBridge.pickFile() -> Promise of a path (or null) asks the host for a
 * sound file; Android answers with window.ArdourBridge.picked(id, path).
 */
(function () {
  'use strict';

  var pending = {};
  var nextId = 1;

  function parse(text) {
    try { return JSON.parse(text); }
    catch (e) { return { ok: false, error: 'bad reply from the engine: ' + text }; }
  }

  function host() {
    if (window.ArdourNative && typeof window.ArdourNative.call === 'function') return 'android';
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ardour) return 'ios';
    if (window.ArdourWasm && typeof window.ArdourWasm.call === 'function') return 'wasm';
    return 'none';
  }

  function call(method, params) {
    var json = JSON.stringify(params || {});
    switch (host()) {
      case 'android':
        return Promise.resolve(parse(window.ArdourNative.call(method, json)));
      case 'ios':
        return new Promise(function (resolve) {
          var id = nextId++;
          pending[id] = resolve;
          window.webkit.messageHandlers.ardour.postMessage({ id: id, method: method, params: json });
        });
      case 'wasm':
        return Promise.resolve(window.ArdourWasm.call(method, params || {}));
      default:
        return Promise.resolve({ ok: false, error: 'no engine host' });
    }
  }

  function reply(id, text) {
    var resolve = pending[id];
    if (resolve) {
      delete pending[id];
      resolve(typeof text === 'string' ? parse(text) : text);
    }
  }

  /* Lets the user choose a sound file; resolves to a path the engine can
   * open, or null.  Only the Android host can do this so far. */
  var picks = {};
  function pickFile() {
    if (host() === 'android' && typeof window.ArdourNative.pickAudioFile === 'function') {
      return new Promise(function (resolve) {
        var id = nextId++;
        picks[id] = resolve;
        window.ArdourNative.pickAudioFile(id);
      });
    }
    return Promise.resolve(null);
  }

  function picked(id, path) {
    var resolve = picks[id];
    if (resolve) {
      delete picks[id];
      resolve(path || null);
    }
  }

  function canPickFiles() {
    return host() === 'android' && typeof window.ArdourNative.pickAudioFile === 'function';
  }

  /* Lets the user choose where to put a file the engine wrote (an export);
   * resolves to where it went, or null.  Only the Android host can do this
   * so far - a browser has no file system to write to. */
  var saves = {};
  function saveFile(path, name) {
    if (!canSaveFiles()) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var id = nextId++;
      saves[id] = resolve;
      window.ArdourNative.saveFile(id, path, name || '');
    });
  }

  function saved(id, where) {
    var resolve = saves[id];
    if (resolve) {
      delete saves[id];
      resolve(where || null);
    }
  }

  function canSaveFiles() {
    return host() === 'android' && typeof window.ArdourNative.saveFile === 'function';
  }

  /* Lua TEXT is deliberately a separate SAF-only API: it never accepts a
   * filesystem path and the host never executes imported content. */
  var luaPicks = {};
  var luaSaves = {};
  function canPickLuaFiles() {
    return host() === 'android' && typeof window.ArdourNative.pickLuaFile === 'function';
  }

  function pickLuaFile() {
    if (!canPickLuaFiles()) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var id = nextId++;
      luaPicks[id] = resolve;
      try { window.ArdourNative.pickLuaFile(id); }
      catch (e) { delete luaPicks[id]; resolve({ error: 'Unable to open the Lua file picker.' }); }
    });
  }

  function luaPicked(id, name, source, error) {
    var resolve = luaPicks[id];
    if (resolve) {
      delete luaPicks[id];
      resolve(error ? { error: error } : (name == null || source == null ? null : { name: name, source: source }));
    }
  }

  function canSaveLuaFiles() {
    return host() === 'android' && typeof window.ArdourNative.saveLuaFile === 'function';
  }

  function saveLuaFile(name, source) {
    if (!canSaveLuaFiles()) return Promise.resolve(null);
    if (typeof name !== 'string' || typeof source !== 'string') return Promise.resolve(null);
    return new Promise(function (resolve) {
      var id = nextId++;
      luaSaves[id] = resolve;
      try { window.ArdourNative.saveLuaFile(id, name, source); }
      catch (e) { delete luaSaves[id]; resolve({ error: 'Unable to open the Lua save picker.' }); }
    });
  }

  function luaSaved(id, where, error) {
    var resolve = luaSaves[id];
    if (resolve) {
      delete luaSaves[id];
      resolve(error ? { error: error } : (where || null));
    }
  }

  window.ArdourBridge = { call: call, reply: reply, host: host, pickFile: pickFile, picked: picked, canPickFiles: canPickFiles,
    saveFile: saveFile, saved: saved, canSaveFiles: canSaveFiles,
    canPickLuaFiles: canPickLuaFiles, pickLuaFile: pickLuaFile, luaPicked: luaPicked,
    canSaveLuaFiles: canSaveLuaFiles, saveLuaFile: saveLuaFile, luaSaved: luaSaved };
})();
