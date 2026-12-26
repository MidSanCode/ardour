'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.readOnly = false;
    this.textContent = '';
  }
  appendChild(child) { this.children.push(child); return child; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  focus() { this.focused = true; }
  click() { if (!this.disabled && this.onclick) this.onclick(); }
  findText(text) {
    if (this.tagName === 'BUTTON' && this.textContent === text) return this;
    for (const child of this.children) {
      const found = child.findText(text);
      if (found) return found;
    }
    return null;
  }
  findTag(tag) {
    if (this.tagName === tag.toUpperCase()) return this;
    for (const child of this.children) {
      const found = child.findTag(tag);
      if (found) return found;
    }
    return null;
  }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 10));

async function main() {
  const calls = [];
  const bridge = {
    canPickLuaFiles: () => false,
    canSaveLuaFiles: () => false,
    call: async (method, params) => {
      calls.push([method, params]);
      if (method === 'lua.list') return { ok: true, capabilities: { run: true }, scripts: [] };
      if (method === 'lua.run') return { ok: true, output: '<script>42</script>', truncated: false };
      throw new Error('unexpected bridge call: ' + method);
    }
  };
  const root = new Element('div');
  const window = { ArdourBridge: bridge };
  const document = { createElement: tag => new Element(tag) };
  const source = fs.readFileSync(__dirname + '/lua-panel.js', 'utf8');
  vm.runInNewContext(source, { window, document, setTimeout });
  window.ArdourLuaPanel.mount(root, { close() {} });
  await tick();

  root.findText('New').click();
  const input = root.findTag('input');
  const textarea = root.findTag('textarea');
  input.value = 'sample.lua';
  input.oninput();
  textarea.value = "print('safe')";
  textarea.oninput();
  root.findText('Run').click();
  await tick();

  const run = calls.find(([method]) => method === 'lua.run');
  assert.equal(run[1].source, "print('safe')");
  const output = root.children[1].findTag('pre');
  assert.equal(output.textContent, '<script>42</script>');
  process.stdout.write('Lua panel smoke passed\n');
}

main().catch(error => {
  process.stderr.write(String(error && error.stack || error) + '\n');
  process.exitCode = 1;
});
