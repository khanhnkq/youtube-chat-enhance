import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

const textNode = value => ({ nodeType: 3, textContent: value });
// Attribute shapes copied from live YouTube chat: Unicode emoji have alt (and optional src),
// channel/YouTube emotes have a name in alt, data-emoji-id, and a yt3.ggpht.com image src.
const emojiImg = (alt, emojiId = null, src = null, extraAttrs = {}) => ({
  nodeType: 1,
  tagName: 'IMG',
  childNodes: [],
  textContent: '',
  currentSrc: '',
  src: src || '',
  getAttribute: name => {
    if (name === 'alt') return alt;
    if (name === 'data-emoji-id') return emojiId;
    if (name === 'src') return src;
    return extraAttrs[name] ?? null;
  }
});
const channelEmoji = (name, src = null) => emojiImg(name, `UCkszU2WH9gy1mb0dV-11UJg/${name}`, src);
function span(children) {
  return {
    nodeType: 1,
    tagName: 'SPAN',
    childNodes: children,
    get textContent() { return children.map(child => child.textContent).join(''); },
    getAttribute: () => null
  };
}

function chatMessage({ id = 'ChwKGkNQYWJjZGVmZ2hpams', author = 'Viewer', parts = [], tag = 'yt-live-chat-text-message-renderer' } = {}) {
  const message = span(parts);
  const element = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    dataset: {},
    isConnected: true,
    reads: 0,
    message,
    getAttribute: name => (name === 'id' ? id : null),
    querySelector(selector) {
      if (selector === '#message') { element.reads++; return message; }
      if (selector === '#author-name') return { textContent: author };
      return null;
    },
    querySelectorAll: () => []
  };
  return element;
}

async function readerHarness() {
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  const posted = [];
  const warnings = [];
  let onMutations = null;
  const chatList = { isConnected: true, querySelectorAll: () => [] };
  const ctx = vm.createContext({
    console: { warn: (...args) => warnings.push(args) },
    Date: { now: () => now },
    setTimeout(fn, delay) { const id = ++nextTimer; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    chrome: { storage: {
      onChanged: { addListener() {} },
      local: { async get() { return { enableDanmaku: true }; }, async set() {}, async remove() {} }
    } },
    MutationObserver: class {
      constructor(callback) { onMutations = callback; }
      observe() {}
      disconnect() {}
    },
    document: {
      readyState: 'complete',
      head: { appendChild() {} },
      createElement: () => ({}),
      addEventListener() {},
      querySelector: () => chatList
    }
  });
  ctx.window = {
    location: { hash: '' },
    name: '',
    parent: { postMessage: data => posted.push(...data.batch) }
  };
  vm.runInContext(source('content/config.js'), ctx);
  vm.runInContext(source('content/runtime.js'), ctx);
  vm.runInContext(source('content/chat-iframe.js'), ctx);
  await settle();

  async function advance(ms) {
    const end = now + ms;
    while (true) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].fn();
      await settle();
    }
    now = end;
  }
  return {
    posted,
    warnings,
    advance,
    add: (...nodes) => onMutations([{ addedNodes: nodes }]),
    pendingTimers: () => timers.size
  };
}

test('a normal message is sent exactly once, even when YouTube reports the node again', async () => {
  const reader = await readerHarness();
  const element = chatMessage({ id: 'ChwKGkNQbm9ybWFsMDAwMQ', author: 'Lan', parts: [textNode('xin chào')] });
  reader.add(element);
  reader.add(element);
  await reader.advance(5_000);
  assert.equal(reader.posted.length, 1);
  assert.equal(reader.posted[0].id, 'ChwKGkNQbm9ybWFsMDAwMQ');
  assert.equal(reader.posted[0].author, 'Lan');
  assert.equal(reader.posted[0].text, 'xin chào');
  assert.equal(reader.pendingTimers(), 0);
});

test('text that YouTube fills in late is sent once and leaves no timer behind', async () => {
  const reader = await readerHarness();
  const element = chatMessage();
  reader.add(element);
  await reader.advance(200);
  assert.equal(reader.posted.length, 0);
  element.message.childNodes.push(textNode('đến muộn'));
  await reader.advance(5_000);
  assert.deepEqual(reader.posted.map(message => message.text), ['đến muộn']);
  assert.equal(reader.pendingTimers(), 0);
});

test('an image-only emoji message is sent from the image alt text on the first read', async () => {
  const reader = await readerHarness();
  const element = chatMessage({ parts: [emojiImg('😀'), emojiImg('👍')] });
  reader.add(element);
  await reader.advance(5_000);
  assert.deepEqual(reader.posted.map(message => message.text), ['😀👍']);
  assert.equal(element.reads, 1);
  assert.equal(reader.pendingTimers(), 0);
});

test('emoji keep their position between words, including inside nested nodes', async () => {
  const reader = await readerHarness();
  const element = chatMessage({
    parts: [textNode('hay quá '), emojiImg('🔥'), span([textNode(' lắm '), emojiImg('👍')])]
  });
  reader.add(element);
  await reader.advance(5_000);
  assert.deepEqual(reader.posted.map(message => message.text), ['hay quá 🔥 lắm 👍']);
});

test('channel emoji are sent as :name: so adjacent ones stay readable', async () => {
  const reader = await readerHarness();
  const element = chatMessage({
    parts: [channelEmoji('face-blue-smiling'), channelEmoji('face-red-heart-shape'), textNode(' gg')]
  });
  reader.add(element);
  await reader.advance(5_000);
  assert.deepEqual(reader.posted.map(message => message.text), [':face-blue-smiling::face-red-heart-shape: gg']);
  assert.equal(reader.pendingTimers(), 0);
});

test('an empty element that left the page is never read again', async () => {
  const reader = await readerHarness();
  const element = chatMessage();
  reader.add(element);
  await reader.advance(100);
  element.isConnected = false;
  const readsAtRemoval = element.reads;
  await reader.advance(60_000);
  assert.equal(element.reads, readsAtRemoval);
  assert.equal(reader.posted.length, 0);
  assert.equal(reader.pendingTimers(), 0);
});

test('an element that stays empty stops being re-read after a bounded number of tries', async () => {
  const reader = await readerHarness();
  const element = chatMessage();
  reader.add(element);
  await reader.advance(60_000);
  const reads = element.reads;
  assert.ok(reads > 1 && reads <= 12, `expected a small bounded number of reads, got ${reads}`);
  assert.equal(reader.pendingTimers(), 0);
  await reader.advance(60_000);
  assert.equal(element.reads, reads);
  assert.equal(reader.posted.length, 0);
});

test('messages that cannot be read are reported a few times, not once per message, and later ones still arrive', async () => {
  const reader = await readerHarness();
  for (let i = 0; i < 50; i++) {
    const broken = chatMessage();
    broken.querySelector = () => { throw new Error('YouTube changed the message markup'); };
    reader.add(broken);
  }
  reader.add(chatMessage({ parts: [textNode('vẫn tới')] }));
  await reader.advance(5_000);
  assert.equal(reader.warnings.length, 3);
  assert.match(String(reader.warnings[0][0]), /chat message parse/);
  assert.deepEqual(reader.posted.map(message => message.text), ['vẫn tới']);
  assert.equal(reader.pendingTimers(), 0);
});

test('a message without a YouTube id is sent with an empty id instead of an invented one', async () => {
  const reader = await readerHarness();
  reader.add(chatMessage({ id: '', parts: [textNode('không có id')] }));
  await reader.advance(5_000);
  assert.deepEqual(reader.posted.map(message => [message.id, message.text]), [['', 'không có id']]);
});

test('YouTube and channel emotes with image src preserve structured parts in order', async () => {
  const reader = await readerHarness();
  const ytEmote = channelEmoji('face-blue-smiling', 'https://yt3.ggpht.com/emote-smile=w48-h48-c-k-nd');
  const unicodeImg = emojiImg('🔥', null, '/s/gaming/emoji/7ff574f2/emoji_u1f525.svg');
  const element = chatMessage({
    parts: [textNode('  hay quá '), ytEmote, textNode(' '), unicodeImg, textNode('  ')]
  });
  reader.add(element);
  await reader.advance(5_000);
  assert.equal(reader.posted.length, 1);
  assert.equal(reader.posted[0].text, 'hay quá :face-blue-smiling: 🔥');
  assert.deepEqual(JSON.parse(JSON.stringify(reader.posted[0].parts)), [
    { type: 'text', value: 'hay quá ' },
    { type: 'emoji', src: 'https://yt3.ggpht.com/emote-smile=w48-h48-c-k-nd', alt: ':face-blue-smiling:' },
    { type: 'text', value: ' ' },
    { type: 'emoji', src: 'https://www.youtube.com/s/gaming/emoji/7ff574f2/emoji_u1f525.svg', alt: '🔥' }
  ]);
});

test('an emote image without alt text is still sent using its image src and tooltip fallback', async () => {
  const reader = await readerHarness();
  const tooltipOnly = emojiImg('', 'UC123/yt', 'https://yt3.ggpht.com/yt=w48-h48-c-k-nd', { 'shared-tooltip-text': ':yt:' });
  const srcOnly = emojiImg('', 'UC123/blank', 'https://yt3.ggpht.com/blank=w48-h48-c-k-nd');
  reader.add(chatMessage({ id: 'm1', parts: [tooltipOnly] }));
  reader.add(chatMessage({ id: 'm2', parts: [srcOnly] }));
  await reader.advance(5_000);
  assert.equal(reader.posted.length, 2);
  assert.equal(reader.posted[0].text, ':yt:');
  assert.deepEqual(JSON.parse(JSON.stringify(reader.posted[0].parts)), [
    { type: 'emoji', src: 'https://yt3.ggpht.com/yt=w48-h48-c-k-nd', alt: ':yt:' }
  ]);
  assert.equal(reader.posted[1].text, '');
  assert.deepEqual(JSON.parse(JSON.stringify(reader.posted[1].parts)), [
    { type: 'emoji', src: 'https://yt3.ggpht.com/blank=w48-h48-c-k-nd', alt: '' }
  ]);
});

test('already-colon-wrapped channel alt is not double-wrapped and non-https image src falls back to text', async () => {
  const reader = await readerHarness();
  const colonAlt = channelEmoji(':oops:', 'https://yt3.ggpht.com/oops=w48-h48-c-k-nd');
  const dataImg = emojiImg('😀', null, 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
  const badImg = emojiImg('bad', null, 'javascript:alert(1)');
  reader.add(chatMessage({ parts: [colonAlt, dataImg, badImg] }));
  await reader.advance(5_000);
  assert.equal(reader.posted.length, 1);
  assert.equal(reader.posted[0].text, ':oops:😀bad');
  assert.deepEqual(JSON.parse(JSON.stringify(reader.posted[0].parts)), [
    { type: 'emoji', src: 'https://yt3.ggpht.com/oops=w48-h48-c-k-nd', alt: ':oops:' },
    { type: 'text', value: '😀bad' }
  ]);
});
