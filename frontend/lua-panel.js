/* Script library and console for hosts that advertise a Lua bridge. */
(function () {
  'use strict';

  function add(parent, tag, text, className) {
    var node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    parent.appendChild(node);
    return node;
  }

  function mount(root, options) {
    var bridge = window.ArdourBridge;
    var library = add(root, 'div', undefined, 'lua-library');
    var libraryTools = add(library, 'div', undefined, 'row');
    var picker = add(library, 'select');
    picker.setAttribute('aria-label', 'Scripts in the library');
    var workspace = add(root, 'div', undefined, 'lua-workspace');
    var name = add(workspace, 'input');
    name.placeholder = 'script-name.lua';
    name.setAttribute('aria-label', 'Script file name');
    name.autocomplete = 'off';
    var detail = add(workspace, 'p', '', 'hint');
    var source = add(workspace, 'textarea');
    source.setAttribute('aria-label', 'Lua source code');
    source.autocomplete = 'off';
    source.autocapitalize = 'off';
    source.spellcheck = false;
    var buttons = add(workspace, 'div', undefined, 'row');
    var feedback = add(workspace, 'p', '', 'lua-feedback');
    feedback.setAttribute('role', 'status');
    var confirmation = add(workspace, 'div', undefined, 'row lua-confirm');
    confirmation.hidden = true;
    var consoleTitle = add(workspace, 'h2', 'Output');
    var output = add(workspace, 'pre', '', 'lua-output');
    output.setAttribute('aria-labelledby', 'lua-output-title');
    output.setAttribute('aria-live', 'polite');
    consoleTitle.id = 'lua-output-title';
    var catalog = [], current = null, original = '', originalName = '', busy = false;
    var supported = {}, pending = null;

    function button(row, label, action) {
      var b = add(row, 'button', label);
      b.type = 'button';
      b.onclick = action;
      return b;
    }

    function dirty() { return source.value !== original || name.value !== originalName; }

    function sync() {
      var script = current;
      source.readOnly = busy || !!(script && !script.writable);
      name.readOnly = busy || !!script;
      picker.disabled = busy || !catalog.length;
      newButton.disabled = busy;
      importButton.disabled = busy;
      save.disabled = busy || !!(script && !script.writable) || !name.value.trim() || !dirty();
      run.disabled = busy || !supported.run || !source.value.trim() || !!(script && !script.runnable);
      remove.disabled = busy || !(script && script.writable);
      revert.disabled = busy || !dirty();
      exportFile.disabled = busy || !source.value.trim();
      copy.disabled = busy || !script;
    }

    function display(script, text, filename) {
      current = script;
      original = source.value = text || '';
      originalName = name.value = script ? (script.filename || script.name) : (filename || '');
      picker.value = script ? script.id : '';
      detail.textContent = script
        ? [script.type, script.writable ? 'My scripts' : 'Bundled · read-only', script.description].filter(Boolean).join(' · ')
        : 'Write or import a Lua script. Review its code before running it.';
      sync();
    }

    function ask(text, verb, action) {
      pending = action;
      confirmation.textContent = '';
      add(confirmation, 'span', text);
      var proceed = button(confirmation, verb, function () {
        var next = pending;
        clearConfirm();
        next();
      });
      button(confirmation, 'Cancel', clearConfirm);
      confirmation.hidden = false;
      proceed.focus();
    }

    function clearConfirm() { pending = null; confirmation.hidden = true; }

    function leave(action) {
      if (busy) return;
      if (!dirty()) { clearConfirm(); action(); }
      else ask('Discard changes to this script?', 'Discard', action);
    }

    function rpc(method, params) {
      return bridge.call(method, params).then(function (r) {
        if (!r || !r.ok) {
          if (r && r.output) output.textContent = r.output;
          throw new Error(r && r.error || 'The engine did not respond.');
        }
        return r;
      });
    }

    function work(label, fn) {
      if (busy) return;
      clearConfirm();
      busy = true;
      feedback.textContent = label;
      sync();
      // Let the WebView paint the pending state before a synchronous native call.
      setTimeout(function () {
        Promise.resolve().then(fn).then(function (text) {
          feedback.textContent = text || '';
        }).catch(function (err) {
          feedback.textContent = err.message || String(err);
        }).then(function () { busy = false; sync(); });
      }, 0);
    }

    function refresh() {
      return rpc('lua.list').then(function (r) {
        catalog = r.scripts || [];
        supported = r.capabilities || {};
        picker.textContent = '';
        add(picker, 'option', catalog.length ? 'Choose a script' : 'No scripts in the library').value = '';
        catalog.forEach(function (s) {
          add(picker, 'option', s.name + (s.writable ? '' : ' · bundled')).value = s.id;
        });
        if (current) picker.value = current.id;
        run.title = supported.run ? 'Run in an isolated Lua console (no session access)' : 'This engine cannot run Lua scripts';
      });
    }

    function open(id) {
      work('Opening script…', function () {
        return rpc('lua.get', { id: id }).then(function (r) {
          display(catalog.find(function (s) { return s.id === id; }), r.source);
        });
      });
    }

    function runResult(r) {
      output.textContent = (r.output || '(No output)') + (r.truncated ? '\n[Output truncated]' : '');
      return 'Script finished.';
    }

    var newButton = button(libraryTools, 'New', function () {
      leave(function () { display(null, '', ''); name.focus(); });
    });
    var importButton = button(libraryTools, 'Import…', function () {
      leave(function () {
        work('Waiting for a Lua file…', function () {
          return bridge.pickLuaFile().then(function (file) {
            if (!file) return;
            if (file.error) throw new Error(file.error);
            display(null, '', file.name);
            originalName = '';
            source.value = file.source;
            return 'Imported as a draft. Review it before running or saving.';
          });
        });
      });
    });
    var copy = button(buttons, 'Edit copy', function () {
      leave(function () {
        var draft = source.value;
        display(null, '', '');
        source.value = draft;
        sync();
        name.focus();
      });
    });
    var save = button(buttons, 'Save', function () {
      work('Saving script…', function () {
        var data = { source: source.value };
        if (current) data.id = current.id;
        else data.name = name.value.trim().replace(/\.lua$/i, '');
        return rpc('lua.save', data).then(function (r) {
          return refresh().then(function () {
            var id = r.id || (r.script && r.script.id) || data.id;
            var saved = catalog.find(function (s) { return s.id === id; });
            if (!saved) throw new Error('Saved script not found in the library.');
            display(saved, data.source);
            return 'Script saved.';
          });
        });
      });
    });
    var run = button(buttons, 'Run', function () {
      work('Running script…', function () {
        output.textContent = '';
        var data = {};
        if (current && !dirty()) data.id = current.id;
        else data.source = source.value;
        return rpc('lua.run', data).then(runResult).catch(function (err) {
          var details = err.output ? '\n' + err.output : '';
          output.textContent = 'Run failed: ' + err.message + details;
          throw err;
        });
      });
    });
    var revert = button(buttons, 'Revert', function () {
      leave(function () { source.value = original; name.value = originalName; sync(); });
    });
    var remove = button(buttons, 'Delete…', function () {
      ask('Delete this file from My scripts?', 'Delete', function () {
        work('Deleting script…', function () {
          return rpc('lua.delete', { id: current.id }).then(function () {
            display(null, '', '');
            return refresh().then(function () { return 'Script deleted.'; });
          });
        });
      });
    });
    var exportFile = button(buttons, 'Export…', function () {
      work('Waiting for an export destination…', function () {
        return bridge.saveLuaFile(name.value || 'script.lua', source.value).then(function (where) {
          if (where && where.error) throw new Error(where.error);
          return where ? 'Script exported.' : '';
        });
      });
    });
    button(buttons, 'Clear output', function () { output.textContent = ''; });
    add(workspace, 'p', 'The console runs standalone Lua. It cannot control the session or run desktop action, hook, or session scripts.', 'hint');
    importButton.hidden = !bridge.canPickLuaFiles || !bridge.canPickLuaFiles();
    exportFile.hidden = !bridge.canSaveLuaFiles || !bridge.canSaveLuaFiles();
    picker.onchange = function () {
      var id = picker.value;
      picker.value = current ? current.id : '';
      if (id) leave(function () { open(id); });
    };
    source.oninput = name.oninput = sync;

    display(null, '', '');
    work('Loading script library…', refresh);
    return {
      canClose: function () {
        if (busy) return false;
        if (!dirty()) return true;
        ask('Close without saving changes?', 'Discard and close', function () {
          source.value = original;
          name.value = originalName;
          options.close();
        });
        return false;
      }
    };
  }

  window.ArdourLuaPanel = { mount: mount };
})();
