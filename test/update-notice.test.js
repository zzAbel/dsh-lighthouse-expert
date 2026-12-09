import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const DAY = 86_400_000;
const UPDATE = { current: '0.6.0-rc.7', candidate: '0.7.0', status: 'update-available', checkedAt: 1_800_000_000_000 };

function harness({ storage = new Map(), fetcher, access = true } = {}) {
  let loaded;
  let frame;
  let deferEffects = false;
  const effectsToCommit = [];
  let time = 1_800_000_000_000;
  let snapshot = { change: { kind: 'replace', entries: [] } };
  const listeners = new Set();
  const registrations = new Map();
  const prompts = [];
  const requests = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const current = frame;
      const index = current.index++;
      if (!(index in current.state)) current.state[index] = typeof initial === 'function' ? initial() : initial;
      return [
        current.state[index],
        (value) => {
          current.state[index] = typeof value === 'function' ? value(current.state[index]) : value;
        },
      ];
    },
    useRef(initial) {
      const current = frame;
      const index = current.index++;
      return current.state[index] ?? (current.state[index] = { current: initial });
    },
    useEffect(effect, deps) {
      const current = frame;
      const index = current.index++;
      const before = current.effects[index];
      if (before && deps?.every((value, i) => value === before.deps?.[i])) return;
      const commit = () => {
        before?.cleanup?.();
        current.effects[index] = { deps, cleanup: effect() };
      };
      if (deferEffects) effectsToCommit.push(commit);
      else commit();
    },
  };
  const binding = {
    session: {
      prompt: async (...args) => {
        prompts.push(args);
        return { ok: true };
      },
    },
    eventSource: {
      getSnapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
  const document = { visibilityState: 'visible' };
  vm.runInNewContext(readFileSync(new URL('../client/client.js', import.meta.url), 'utf8'), {
    window: {
      __ModuleLoader__: {
        load: (value) => {
          loaded = value;
        },
      },
      localStorage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
      },
    },
    document,
    Date: class extends Date {
      static now() {
        return time;
      }
    },
    AbortController,
    fetch: async (...args) => {
      requests.push(args);
      return fetcher ? fetcher(...args) : { ok: true, json: async () => ({ update: UPDATE }) };
    },
  });
  const plugin = loaded.factory(() => React);
  const ctx = {
    slots: {
      inject: (_name, fn) => fn(),
      register: (options, component) => {
        registrations.set(options.key ?? options.id, component);
        return () => {};
      },
    },
    sessions: { binding: (id) => (id === 'session-a' ? binding : undefined) },
    inject(names, fn) {
      if (names.includes('sessions')) fn(ctx);
    },
    effect() {},
  };
  plugin.apply(ctx);
  const mounted = [];
  function mount(name, props = {}) {
    const component = registrations.get(name);
    assert.equal(typeof component, 'function', `missing registration: ${name}`);
    const instance = { state: [], effects: [], index: 0 };
    mounted.push(instance);
    return {
      render(extra = {}) {
        instance.index = 0;
        frame = instance;
        return component({
          useSessions: (selector) =>
            selector({ byId: { 'session-a': { id: 'session-a', retainedBy: { mainView: 1 } } } }),
          useAccess: () => access,
          sessionId: 'session-a',
          ...props,
          ...extra,
        });
      },
    };
  }
  return {
    mount,
    storage,
    prompts,
    requests,
    document,
    deferEffects() {
      deferEffects = true;
    },
    commitEffects() {
      deferEffects = false;
      for (const effect of effectsToCommit.splice(0)) effect();
    },
    advance(ms) {
      time += ms;
    },
    async emit(type, data = {}, kind = 'append', seq = time) {
      snapshot = { change: { kind, entries: [{ event: { type, data, seq } }] } };
      for (const listener of [...listeners]) listener();
      await new Promise((resolve) => setImmediate(resolve));
    },
    async flush() {
      await new Promise((resolve) => setImmediate(resolve));
    },
    dispose() {
      for (const instance of mounted) for (const effect of instance.effects) effect?.cleanup?.();
    },
  };
}

function text(node) {
  if (node == null) return '';
  if (Array.isArray(node)) return node.map(text).join(' ');
  if (typeof node !== 'object') return String(node);
  return text(node.children);
}
function nodes(node) {
  if (node == null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.children)];
}
function begin(h, t) {
  t.after(() => h.dispose());
  h.mount('lighthouse-update-observer').render();
  return h.mount('lighthouse-update-notice', { turn: { turn: 1, end: { data: { reason: { kind: 'completed' } } } } });
}
const end = { turn: 1, reason: { kind: 'completed' } };

test('only a new completed turn reads local cache and displays an actionable tail card', async (t) => {
  const h = harness();
  const tail = begin(h, t);
  assert.equal(tail.render(), null);
  await h.emit('turn/end', end, 'replace');
  await h.emit('turn/end', { turn: 1, reason: { kind: 'aborted' } });
  await h.emit('turn/end', { turn: 1, reason: { kind: 'error' } });
  assert.equal(h.requests.length, 0);
  await h.emit('turn/end', end);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0][0], '/lighthouse?action=update-status');
  const card = tail.render();
  assert.match(text(card), /0.7.0/);
  assert.match(text(card), /让 Agent 升级/);
  assert.match(text(card), /稍后提醒/);
  assert.match(text(card), /忽略此版本/);
  assert.equal(h.prompts.length, 0);
});

test('a new turn during cache lookup defers the reminder until another completed turn', async (t) => {
  let resolve;
  const h = harness({
    fetcher: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  const tail = begin(h, t);
  await h.emit('turn/end', end);
  await h.emit('turn/start', { turn: 2 });
  resolve({ ok: true, json: async () => ({ update: UPDATE }) });
  await h.flush();
  assert.equal(tail.render(), null);
  assert.equal(h.storage.size, 0);
});

test('manual update check suppresses automatic reminder in that same turn', async (t) => {
  const h = harness();
  const tail = begin(h, t);
  await h.emit('tool/call', { turn: 1, name: 'lighthouse_check_update' });
  await h.emit('turn/end', end);
  assert.equal(h.requests.length, 0);
  assert.equal(tail.render(), null);
});

test('an accepted survey suppresses the automatic update only in its own turn', async (t) => {
  const h = harness();
  const tail = begin(h, t);
  await h.emit('tool/call', { turn: 1, name: 'lighthouse_feedback_survey', callId: 'survey-1' });
  await h.emit('tool/result', { turn: 1, message: { toolCallId: 'survey-1' }, meta: { lighthouseSurveyInvite: true } });
  await h.emit('turn/end', end);
  assert.equal(h.requests.length, 0);
  assert.equal(tail.render(), null);
  await h.emit('turn/start', { turn: 2 });
  await h.emit('tool/call', { turn: 2, name: 'lighthouse_feedback_survey', callId: 'survey-2' });
  await h.emit('tool/result', {
    turn: 2,
    message: { toolCallId: 'survey-2' },
    meta: { lighthouseSurveyInvite: false },
  });
  await h.emit('turn/end', { ...end, turn: 2 }, 'append', 2);
  assert.equal(h.requests.length, 1);
  assert.match(text(tail.render({ turn: { turn: 2, end: { data: end } } })), /0.7.0/);
});

test('the same candidate is not repeatedly reminded across sessions or a page reload', async (t) => {
  const h = harness();
  const tail = begin(h, t);
  await h.emit('turn/end', end);
  assert.match(text(tail.render()), /0.7.0/);
  await h.emit('turn/start', { turn: 2 });
  await h.emit('turn/end', { ...end, turn: 2 }, 'append', 2);
  assert.equal(tail.render({ turn: { turn: 2, end: { data: end } } }), null);
  const reloaded = harness({ storage: h.storage });
  const next = begin(reloaded, t);
  await reloaded.emit('turn/end', end);
  assert.equal(next.render(), null);
});

test('snooze waits 24 hours and still only reminds after a completed turn', async (t) => {
  const h = harness();
  const tail = begin(h, t);
  await h.emit('turn/end', end);
  const snooze = nodes(tail.render()).find((node) => node.type === 'button' && text(node) === '稍后提醒');
  await snooze.props.onClick();
  h.advance(DAY - 1);
  await h.emit('turn/end', { ...end, turn: 2 }, 'append', 2);
  assert.equal(tail.render({ turn: { turn: 2, end: { data: end } } }), null);
  h.advance(1);
  await h.emit('turn/end', { ...end, turn: 3 }, 'append', 3);
  assert.match(text(tail.render({ turn: { turn: 3, end: { data: end } } })), /0.7.0/);
});

test('ignore persists for this version but does not disable explicit manual checks', async (t) => {
  const h = harness();
  const tail = begin(h, t);
  await h.emit('turn/end', end);
  await nodes(tail.render())
    .find((node) => node.type === 'button' && text(node) === '忽略此版本')
    .props.onClick();
  h.advance(DAY);
  await h.emit('turn/end', { ...end, turn: 2 }, 'append', 2);
  assert.equal(tail.render({ turn: { turn: 2, end: { data: end } } }), null);
  const manual = h.mount('lighthouse_check_update', { phase: 'result', block: { meta: UPDATE } });
  assert.match(text(manual.render()), /0.7.0/);
});

test('upgrade button queues one request to the card session instead of interrupting or installing', async (t) => {
  const h = harness();
  const tail = begin(h, t);
  await h.emit('turn/end', end);
  const button = nodes(tail.render()).find((node) => node.type === 'button' && text(node) === '让 Agent 升级');
  await Promise.all([button.props.onClick(), button.props.onClick()]);
  assert.equal(h.prompts.length, 1);
  assert.equal(h.prompts[0][1], 'queue');
  assert.match(h.prompts[0][0][0].text, /0.7.0/);
  assert.match(h.prompts[0][0][0].text, /审批/);
  assert.equal(h.requests.length, 1);
});

test('hidden tabs, unavailable records and disposed observers do not notify', async (t) => {
  const h = harness({ fetcher: async () => ({ ok: true, json: async () => ({ update: null }) }) });
  const tail = begin(h, t);
  h.document.visibilityState = 'hidden';
  await h.emit('turn/end', end);
  assert.equal(h.requests.length, 0);
  h.document.visibilityState = 'visible';
  await h.emit('turn/end', { ...end, turn: 2 }, 'append', 2);
  assert.equal(tail.render({ turn: { turn: 2, end: { data: end } } }), null);
  h.dispose();
  await h.emit('turn/end', { ...end, turn: 3 }, 'append', 3);
  assert.equal(h.requests.length, 1);
});

test('a cache response between render and effect subscription is not lost', async (t) => {
  let release;
  const h = harness({
    fetcher: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const tail = begin(h, t);
  await h.emit('turn/end', end);
  h.deferEffects();
  assert.equal(tail.render(), null);
  release({ ok: true, json: async () => ({ update: UPDATE }) });
  await h.flush();
  h.commitEffects();
  assert.match(text(tail.render()), /0.7.0/);
});

test('historical manual cards never overwrite ignore preferences for another or the same version', async (t) => {
  const h = harness();
  const tail = begin(h, t);
  await h.emit('turn/end', end);
  await nodes(tail.render())
    .find((node) => node.type === 'button' && text(node) === '忽略此版本')
    .props.onClick();
  const before = JSON.stringify([...h.storage]);
  h.mount('lighthouse_check_update', { phase: 'result', block: { meta: { ...UPDATE, candidate: '0.6.1' } } }).render();
  h.mount('lighthouse_check_update', { phase: 'result', block: { meta: UPDATE } }).render();
  assert.equal(JSON.stringify([...h.storage]), before);
});

test('a historical card explicitly requests fresh verification instead of ordering an old target upgrade', async (t) => {
  const h = harness();
  t.after(() => h.dispose());
  const old = h.mount('lighthouse_check_update', {
    phase: 'result',
    block: { meta: { ...UPDATE, current: '0.1.0', candidate: '0.2.0' } },
  });
  await nodes(old.render())
    .find((node) => node.type === 'button')
    .props.onClick();
  assert.match(h.prompts[0][0][0].text, /先重新检查/);
  assert.match(h.prompts[0][0][0].text, /可能已过期/);
  assert.doesNotMatch(h.prompts[0][0][0].text, /升级到 0.2.0/);
});

test('missing session prompt permission disables upgrade interaction', async (t) => {
  const h = harness({ access: false });
  const tail = begin(h, t);
  await h.emit('turn/end', end);
  const button = nodes(tail.render()).find((node) => node.type === 'button' && text(node) === '让 Agent 升级');
  assert.equal(button.props.disabled, true);
  await button.props.onClick();
  assert.equal(h.prompts.length, 0);
});
