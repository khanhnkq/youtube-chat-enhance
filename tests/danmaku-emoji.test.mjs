import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

function fakeElement(tagName) {
  const attributes = new Map();
  const children = [];
  const classNames = new Set();
  const styleProps = new Map();
  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    childNodes: children,
    attributes: [],
    parentNode: null,
    style: {
      setProperty(k, v) { styleProps.set(k, v); },
      getPropertyValue(k) { return styleProps.get(k) || ''; },
      removeProperty(k) { styleProps.delete(k); }
    },
    classList: {
      toggle(name, force) {
        if (force) classNames.add(name);
        else classNames.delete(name);
      },
      contains(name) { return classNames.has(name); }
    },
    get className() { return [...classNames].join(' '); },
    set className(value) {
      classNames.clear();
      for (const token of String(value).split(/\s+/).filter(Boolean)) classNames.add(token);
    },
    get firstChild() { return children[0] || null; },
    get textContent() {
      return children.map(child => child.textContent || '').join('');
    },
    set textContent(value) {
      children.length = 0;
      if (value) children.push(fakeTextNode(String(value)));
    },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    removeAttribute(name) { attributes.delete(name); },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentNode = el;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx === -1) children.push(child);
      else children.splice(idx, 0, child);
      return child;
    },
    replaceChildren(...next) {
      children.length = 0;
      for (const child of next) {
        child.parentNode = el;
        children.push(child);
      }
    },
    replaceWith(replacement) {
      if (!el.parentNode) return;
      const siblings = el.parentNode.childNodes;
      const idx = siblings.indexOf(el);
      if (idx !== -1) {
        replacement.parentNode = el.parentNode;
        siblings[idx] = replacement;
      }
    },
    remove() {
      if (!el.parentNode) return;
      const siblings = el.parentNode.childNodes;
      const idx = siblings.indexOf(el);
      if (idx !== -1) siblings.splice(idx, 1);
      el.parentNode = null;
    },
    animate(keyframes, options) {
      el.lastAnimation = { keyframes, options };
      return {
        onfinish: null,
        oncancel: null,
        pause() {},
        play() {},
        cancel() {}
      };
    }
  };
  return el;
}

function fakeTextNode(value) {
  return { nodeType: 3, textContent: value, parentNode: null };
}

function danmakuDomHarness() {
  const layer = fakeElement('div');
  const ctx = vm.createContext({
    window: {},
    performance: { now: () => 1000 },
    document: {
      createElement: tag => fakeElement(tag),
      createTextNode: value => fakeTextNode(value),
      querySelector: () => null
    },
    setTimeout,
    clearTimeout
  });
  vm.runInContext(source('content/runtime.js'), ctx);
  vm.runInContext(source('content/danmaku-engine.js'), ctx);
  const engine = ctx.window.ytDanmakuEngine;
  Object.assign(engine, {
    layer,
    layerWidth: 1000,
    layerHeight: 300,
    fontSize: 20,
    speed: 10,
    opacity: 0.8,
    videoEl: { paused: false },
    measureContext: {
      font: '',
      measureText: str => ({ width: str.length * 10 })
    }
  });
  engine.updateLayerStyle();
  engine.recalculateTracks();
  return { engine, layer };
}

test('Danmaku renders YouTube emote parts as inline <img> elements with accurate width measurement', () => {
  const { engine, layer } = danmakuDomHarness();
  engine.addComment({
    id: 'm1',
    text: 'hi :face-blue-smiling: gg',
    parts: [
      { type: 'text', value: 'hi ' },
      { type: 'emoji', src: 'https://yt3.ggpht.com/emote=w48-h48-c-k-nd', alt: ':face-blue-smiling:' },
      { type: 'text', value: ' gg' }
    ]
  });

  assert.equal(layer.childNodes.length, 1);
  const item = layer.childNodes[0];
  const body = item.childNodes.find(child => child.tagName === 'SPAN' && child.className === 'yt-danmaku-text');
  assert.ok(body, 'expected message content to be wrapped in .yt-danmaku-text');
  assert.equal(body.childNodes.length, 3);
  assert.equal(body.childNodes[0].textContent, 'hi ');
  assert.equal(body.childNodes[1].tagName, 'IMG');
  assert.equal(body.childNodes[1].className, 'yt-danmaku-emoji');
  assert.equal(body.childNodes[1].src, 'https://yt3.ggpht.com/emote=w48-h48-c-k-nd');
  assert.equal(body.childNodes[1].alt, ':face-blue-smiling:');
  assert.equal(body.childNodes[2].textContent, ' gg');

  // Text width = ('hi ' -> 30) + (' gg' -> 30) = 60; emoji width = fontSize*1.2 + 4 = 28 -> total 88.
  assert.equal(engine.tracks[0].w, 88);
  assert.equal(layer.style.getPropertyValue('--dm-opacity'), '0.8');
});

test('Danmaku falls back to alt text when an emoji image fails to load or has an unsafe URL', () => {
  const { engine, layer } = danmakuDomHarness();
  engine.addComment({
    id: 'm2',
    text: ':ok: :bad:',
    parts: [
      { type: 'emoji', src: 'https://yt3.ggpht.com/ok=w48-h48-c-k-nd', alt: ':ok:' },
      { type: 'text', value: ' ' },
      { type: 'emoji', src: 'javascript:alert(1)', alt: ':bad:' }
    ]
  });

  const item = layer.childNodes[0];
  const body = item.childNodes.find(child => child.className === 'yt-danmaku-text');
  assert.equal(body.childNodes[0].tagName, 'IMG');
  assert.equal(body.childNodes[2].nodeType, 3, 'unsafe URL must render as text instead of an image');
  assert.equal(body.childNodes[2].textContent, ':bad:');

  // Trigger image load failure fallback
  body.childNodes[0].onerror();
  assert.equal(body.childNodes[0].nodeType, 3);
  assert.equal(body.childNodes[0].textContent, ':ok:');
});

test('Danmaku accepts and renders an alt-less emoji-only message', () => {
  const { engine, layer } = danmakuDomHarness();
  engine.addComment({
    id: 'm3',
    text: '',
    parts: [{ type: 'emoji', src: 'https://yt3.ggpht.com/emote=w48-h48-c-k-nd', alt: '' }]
  });

  assert.equal(layer.childNodes.length, 1);
  const body = layer.childNodes[0].childNodes.find(child => child.className === 'yt-danmaku-text');
  assert.equal(body.childNodes.length, 1);
  assert.equal(body.childNodes[0].tagName, 'IMG');
  assert.equal(body.childNodes[0].src, 'https://yt3.ggpht.com/emote=w48-h48-c-k-nd');
});
