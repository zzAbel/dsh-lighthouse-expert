import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
function harness({ conversation = false, states = [], sessions } = {}) {
  let loaded,
    index = 0;
  const slots = new Map(),
    definitions = new Map();
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (v) => [index < states.length ? states[index++] : v, () => {}],
    useEffect() {},
    useRef: (v) => ({ current: v }),
  };
  vm.runInNewContext(source, {
    window: {
      __ModuleLoader__: {
        load: (x) => {
          loaded = x;
        },
      },
    },
  });
  const ctx = {
    slots: { inject: (_name, fn) => fn(), register: (opts, view) => slots.set(opts.key, view) },
    sessions,
    uiConversation: conversation ? { events: { register: (def) => definitions.set(def.kind, def) } } : undefined,
    inject: (names, fn) => names.every((k) => ctx[k]) && fn(ctx),
    effect(fn, name) {
      if (name !== 'lighthouse-style') fn();
    },
  };
  loaded.factory(() => React).apply(ctx);
  return { slots, definitions };
}
function tree(node) {
  if (node == null) return [];
  if (Array.isArray(node)) return node.flatMap(tree);
  if (typeof node !== 'object') return [node];
  if (typeof node.type === 'function') return tree(node.type(node.props));
  return [node, ...tree(node.children)];
}
const words = (nodes) => nodes.filter((n) => typeof n === 'string' || typeof n === 'number').join(' ');
const stamp = (minute) => `2026-12-01T00:0${minute}:00.000Z`;
const monitor = {
  tool: 'get_monitor_data',
  data: {
    instanceId: 'lhins-sample',
    region: 'ap-seoul',
    startTime: stamp(0),
    endTime: stamp(5),
    period: 60,
    metrics: [
      {
        indicator: 'CPU利用率',
        unit: '%',
        dataMap: { [stamp(0)]: 0, [stamp(1)]: 6, [stamp(4)]: 2 },
        missingPeriods: [{ start: stamp(2), end: stamp(3), points: 2 }],
      },
      { indicator: '公网入带宽', unit: 'MBytes/s', dataMap: {} },
    ],
  },
};
const result = (meta) => ({ phase: 'result', block: { meta } });
const event = (meta, seq, turn = 3) => ({
  type: 'tool/result',
  surfaceOp: 'append',
  seq,
  data: { turn, step: 1, message: { source: { callId: `call-${seq}` } }, meta },
});
function replay(def, events) {
  const groups = new Map();
  for (const e of events) {
    const hit = def.match[e.type]?.(e);
    if (!hit) continue;
    const m = { event: e, location: { kind: 'step', turn: e.data.turn, step: e.data.step } };
    const prev = groups.get(hit.id);
    const ctx = prev ?? { key: `${def.kind}:${hit.id}`, id: hit.id, start: m, current: new Map() };
    ctx.state = prev ? def.update(ctx, m) : def.start(ctx, m);
    groups.set(hit.id, ctx);
  }
  return [...groups.values()].map((ctx) => def.buildViewNode(ctx));
}
test('monitor result lives outside the tool group, replays from recorded metadata and keeps errors inline', () => {
  const { definitions, slots } = harness({ conversation: true });
  const def = definitions.get('lighthouse-monitor-view');
  assert.ok(def);
  const [node] = replay(def, [event(monitor, 8)]);
  assert.equal(node.groupTree, 'turn');
  assert.equal(node.anchorSeq, 8);
  assert.equal(
    tree(slots.get(node.kind)({ node })).some((n) => n.type === 'svg'),
    true,
  );
  assert.equal(
    tree(slots.get('lighthouse_get_monitor_data')({ ...result(monitor), callId: 'call-8' })).some(
      (n) => n.type === 'svg',
    ),
    false,
  );
  const bad = event(monitor, 9);
  bad.data.message.isError = true;
  assert.equal(replay(def, [bad]).length, 0);
});
test('expired or unauthorized Lighthouse results, including errors, stay visible once per turn without secrets', () => {
  const { definitions, slots } = harness({ conversation: true });
  const def = definitions.get('lighthouse-auth-view');
  assert.ok(def);
  const e = event(
    {
      kind: 'lighthouse-instances',
      authStatus: 'unauthorized',
      isError: true,
      message: 'private',
      authorizeUrl: 'private',
    },
    3,
    0,
  );
  e.data.message.source.kind = 'tool';
  e.data.message.isError = true;
  const other = structuredClone(e);
  other.data.message.source.name = 'another_plugin';
  const nested = {
    type: 'tool/ptc-dispatch',
    surfaceOp: 'append',
    seq: 4,
    data: {
      name: 'lighthouse_get_monitor_data',
      turn: 0,
      rootCallId: 'root',
      subCallId: 'sub',
      meta: { authStatus: 'expired' },
    },
  };
  const [node] = replay(def, [other, e, nested]);
  assert.equal(replay(def, [other]).length, 0);
  assert.equal(replay(def, [e, nested]).length, 1);
  assert.equal(node.groupTree, 'turn');
  assert.equal(node.anchorSeq, 3);
  assert.deepEqual(Object.keys(node.data), ['authStatus']);
  assert.equal(node.data.authStatus, 'expired');
  assert.match(words(tree(slots.get(node.kind)({ node }))), /重新登录/);
  assert.doesNotMatch(
    words(tree(slots.get('lighthouse_list_instances')({ ...result(e.data.meta), callId: 'call-3' }))),
    /登录腾讯云/,
  );
});
test('manual update needing an action is a durable chat node, without promoting routine checks or enabling unauthorized upgrades', () => {
  const { slots, definitions } = harness({ conversation: true, sessions: {} });
  const def = definitions.get('lighthouse-update-view');
  assert.ok(def);
  const meta = { kind: 'lighthouse-update', status: 'update-available', current: '1.0.0', candidate: '1.1.0' };
  const [node] = replay(def, [event(meta, 6), event({ ...meta, status: 'up-to-date' }, 7)]);
  assert.equal(node.groupTree, 'turn');
  assert.equal(node.anchorSeq, 6);
  const view = tree(slots.get(node.kind)({ node, sessionId: 'readonly', useAccess: () => false }));
  assert.ok(view.some((n) => n.type === 'button' && n.props.disabled));
  assert.equal(
    tree(slots.get('lighthouse_check_update')({ ...result(meta), callId: 'call-6' })).some((n) => n.type === 'button'),
    false,
  );
});
const curated = (rows) => ({
  kind: 'lighthouse-instances',
  instances: rows,
  totalCount: 91,
  regionsQueried: ['ap-seoul'],
  failedRegions: [],
});
const row = (i) => ({
  instanceId: `lhins-test${i}`,
  instanceName: `node-${i}`,
  state: i === 90 ? 'STOPPED' : 'RUNNING',
});
test('ten recorded pages and overlapping API results form one searchable inventory per turn', () => {
  const { definitions, slots } = harness({ conversation: true, states: [false, 'node-90', 'stopped'] });
  const def = definitions.get('lighthouse-inventory-view');
  assert.ok(def);
  const rows = Array.from({ length: 91 }, (_, i) => row(i));
  const pages = Array.from({ length: 10 }, (_, i) => event(curated(rows.slice(10 * i, 10 * i + 10)), i + 1));
  const raw = {
    region: 'ap-seoul',
    data: { InstanceSet: [{ InstanceId: 'lhins-test0', InstanceName: 'refreshed', InstanceState: 'RUNNING' }] },
  };
  const fixed = { ...raw, tool: 'describe_instances' };
  const dynamic = { ...raw, action: 'DescribeInstances', service: 'lighthouse', region: 'ap-tokyo' };
  const nodes = replay(def, [
    ...pages,
    pages[9],
    event(fixed, 11),
    event(dynamic, 12),
    event({ ...dynamic, service: 'cvm' }, 13),
    event(curated([]), 14),
    event(curated([row(0)]), 15, 4),
  ]);
  assert.equal(nodes.length, 2);
  const view = tree(slots.get(nodes[0].kind)({ node: nodes[0] }));
  assert.match(words(view), /92 台/);
  assert.match(words(view), /node-90/);
  assert.doesNotMatch(words(view), /node-89/);
  assert.ok(view.some((n) => n.type === 'input' && n.props.type === 'search'));
  assert.equal(
    tree(slots.get('lighthouse_list_instances')({ ...result(pages[0].data.meta), callId: 'call-1' })).some(
      (n) => n.props?.className === 'lex-list',
    ),
    false,
  );
  assert.match(words(tree(slots.get(nodes[1].kind)({ node: nodes[1] }))), /1 台/);
});
test('a targeted DescribeInstances response shows key-value details in the same inventory card', () => {
  const { definitions, slots } = harness({ conversation: true });
  const [node] = replay(definitions.get('lighthouse-inventory-view'), [
    event(curated([row(1)]), 1),
    event(
      {
        tool: 'describe_instances',
        region: 'ap-seoul',
        detailInstanceId: 'lhins-test1',
        data: { InstanceSet: [{ InstanceId: 'lhins-test1', PrivateAddresses: ['192.0.2.5'], CPU: 2, Memory: 4 }] },
      },
      2,
    ),
  ]);
  const view = tree(slots.get(node.kind)({ node }));
  assert.equal(view.filter((n) => n.type === 'dl').length, 1);
  assert.match(words(view), /内网 IP.*192\.0\.2\.5/);
});
test('nested dispatch joins native inventory using its host turn, historical dispatch stays scoped to its root', () => {
  const { definitions } = harness({ conversation: true });
  const dispatch = (meta, seq) => ({
    surfaceOp: 'append',
    type: 'tool/ptc-dispatch',
    seq,
    data: { rootCallId: 'root', subCallId: `root:ptc:${seq}`, name: 'lighthouse_list_instances', meta },
  });
  const nested = dispatch({ ...curated([row(2)]), lighthouseTurn: 3 }, 2);
  const [current, old] = replay(definitions.get('lighthouse-inventory-view'), [
    event(curated([row(1)]), 1),
    nested,
    dispatch(curated([row(3)]), 3),
    dispatch(curated([row(4)]), 4),
  ]);
  assert.equal(current.data.rows.size, 2);
  assert.equal(old.data.rows.size, 2);
});
test('complete regional retry clears failure but a single successful page does not', () => {
  const def = harness({ conversation: true }).definitions.get('lighthouse-inventory-view');
  const events = [
    event({ ...curated([]), regionsQueried: [], failedRegions: ['ap-seoul'] }, 1),
    event({ ...curated([row(2)]), detailPage: 1 }, 2),
  ];
  assert.equal(replay(def, events)[0].data.failed.size, 1);
  assert.equal(
    replay(def, [...events, event({ ...curated([row(1)]), completeRegion: true }, 3)])[0].data.failed.size,
    0,
  );
});
test('row actions queue read-only queries for the exact session, region and instance only on click', async () => {
  const sent = [];
  const sessions = {
    binding: (id) =>
      id === 'owner' && {
        session: {
          async prompt(parts, mode) {
            sent.push([parts[0].text, mode]);
            return { ok: true };
          },
        },
      },
  };
  const { definitions, slots } = harness({ conversation: true, sessions });
  const [node] = replay(definitions.get('lighthouse-inventory-view'), [
    event(curated([{ ...row(1), instanceName: 'same' }]), 1),
    event({ ...curated([{ ...row(2), instanceName: 'same' }]), regionsQueried: ['ap-tokyo'] }, 2),
  ]);
  const actions = (allowed, owner = 'owner') =>
    tree(
      slots.get(node.kind)({ node, sessionId: owner, useAccess: (key) => allowed && key === 'session/prompt' }),
    ).filter((n) => n.type === 'button' && /查看详情|查看监控/.test(words(tree(n.children))));
  const enabled = actions(true);
  assert.equal(enabled.length, 4);
  assert.equal(sent.length, 0);
  await enabled[0].props.onClick();
  await enabled[3].props.onClick();
  assert.equal(sent.length, 2);
  assert.match(sent[0][0], /lighthouse_describe_instances.*ap-seoul.*lhins-test1/);
  assert.match(sent[1][0], /lighthouse_get_monitor_data.*ap-tokyo.*lhins-test2/);
  assert.equal(sent[1][1], 'queue');
  for (const b of actions(false)) {
    assert.equal(b.props.disabled, true);
    await b.props.onClick();
  }
  assert.equal(sent.length, 2);
});
test('monitor view keeps zero and isolated samples, breaks gaps and shows peak time in UTC', () => {
  const view = harness().slots.get('lighthouse_get_monitor_data');
  const nodes = tree(view(result(monitor)));
  assert.equal(nodes.filter((n) => n.type === 'svg').length, 1);
  assert.equal(nodes.filter((n) => n.type === 'polyline').length, 1);
  assert.equal(nodes.filter((n) => n.type === 'circle').length, 1);
  assert.match(words(nodes), /lhins-sample/);
  assert.match(words(nodes), /6\s*%/);
  assert.match(words(nodes), /00:01:00/);
  assert.match(words(nodes), /UTC/);
  assert.match(words(nodes), /缺失/);
  const empty = tree(harness({ states: [1] }).slots.get('lighthouse_get_monitor_data')(result(monitor)));
  assert.match(words(empty), /未取得监控点/);
  assert.equal(
    empty.some((n) => n.type === 'svg'),
    false,
  );
});
