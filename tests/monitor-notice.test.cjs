const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');
const { PluginTranslationRuntime } = require('@getpaseo/plugin/client/host');
const load = Module._load;
let locale = 'zh-CN';
const runtime = new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });
let state = [];
let cursor = 0;
Module._load = function(name, ...args) {
  if (name === '@getpaseo/plugin/client/ui') return { Icon: 'Icon' };
  if (name === '@getpaseo/plugin/client') return { ...load.call(this, name, ...args), useTranslation: (messages) => ({ locale, t: (key, ...options) => runtime.t(messages, key, ...options) }) };
  if (name === 'react-native') return { Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View', StyleSheet: { create: (styles) => styles } };
  if (name === 'react') return { ...load.call(this, name, ...args), useState: (initial) => { const index = cursor++; if (!(index in state)) state[index] = initial; return [state[index], (update) => { state[index] = typeof update === 'function' ? update(state[index]) : update; }]; } };
  return load.call(this, name, ...args);
};
let parseMonitorNotice, MonitorNotice;
try { ({ parseMonitorNotice, MonitorNotice } = require('../client/MonitorNotice.tsx')); } finally { Module._load = load; }

const text = '[Artideck] document/test in /project has new comments.\nUse the adeck:artifacts skill: read them ...';

test('仅折叠以官方标记开头的通知，保留完整原文', () => {
  assert.deepEqual(parseMonitorNotice(text), { text });
  for (const message of ['普通消息', `引用：${text}`, '[Artideck]', '[Artideck]test']) {
    assert.equal(parseMonitorNotice(message), undefined);
  }
});

test('通知默认折叠，悬停显示箭头，点击展开原文并可再次收起', () => {
  state = [];
  locale = 'zh-CN';
  const data = parseMonitorNotice(text);
  const props = { item: { data }, theme: { colors: { surface1: '#222', border: '#333', foreground: '#fff', foregroundMuted: '#aaa' } } };
  const render = () => { cursor = 0; return MonitorNotice(props); };
  const button = (tree) => tree.props.children[0].props.children;
  const icon = (tree) => button(tree).props.children[0].props.children.props.children;
  let tree = render();
  assert.equal(button(tree).props.accessibilityLabel, 'Artideck · 反馈通知');
  assert.equal(tree.props.children[1], false);
  assert.equal(button(tree).props.accessibilityState.expanded, false);
  assert.equal(icon(tree).props.name, 'Wrench');
  tree.props.onPointerEnter();
  tree = render();
  assert.equal(icon(tree).props.name, 'ChevronRight');
  tree.props.onPointerLeave();
  button(tree).props.onPress();
  tree = render();
  const details = tree.props.children[1].props.children.props.children;
  assert.equal(details.props.children, data.text);
  assert.equal(details.props.selectable, true);
  assert.equal(button(tree).props.accessibilityState.expanded, true);
  assert.equal(icon(tree).props.name, 'ChevronRight');
  locale = 'en';
  tree = render();
  assert.equal(button(tree).props.accessibilityLabel, 'Artideck · Feedback notification');
  assert.equal(button(tree).props.accessibilityState.expanded, true);
  assert.equal(tree.props.children[1].props.children.props.children.props.children, data.text);
  locale = 'fr';
  assert.equal(button(render()).props.accessibilityLabel, 'Artideck · Feedback notification');
  button(tree).props.onPress();
  assert.equal(render().props.children[1], false);
});
