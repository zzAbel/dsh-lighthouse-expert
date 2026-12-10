import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function harness(t, { route, open, hostname = 'cloud.example', language, reducedMotion = false } = {}) {
  let loaded, frame;
  let auth = 'authorized';
  let telemetry;
  let statusOk = true;
  let authResponse;
  const timers = new Map(),
    slots = new Map(),
    instances = [],
    calls = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useId: () => 'test-showcase',
    useState(initial) {
      const f = frame,
        index = f.index++;
      if (!(index in f.values)) f.values[index] = typeof initial === 'function' ? initial() : initial;
      return [
        f.values[index],
        (value) => {
          f.values[index] = typeof value === 'function' ? value(f.values[index]) : value;
        },
      ];
    },
    useRef(initial) {
      const f = frame,
        index = f.index++;
      return f.values[index] ?? (f.values[index] = { current: initial });
    },
    useEffect(fn, deps) {
      const f = frame,
        index = f.index++;
      const previous = f.effects[index];
      if (previous && deps?.every((value, i) => previous.deps[i] === value)) return;
      previous?.cleanup?.();
      f.effects[index] = { deps, cleanup: fn() };
    },
  };
  const URLApi = class extends URL {};
  URLApi.createObjectURL = () => 'blob:media';
  URLApi.revokeObjectURL = () => {};
  vm.runInNewContext(readFileSync(new URL('../client/client.js', import.meta.url), 'utf8'), {
    window: {
      open,
      location: { hostname },
      navigator: { language },
      matchMedia: () => ({ matches: reducedMotion, addEventListener() {}, removeEventListener() {} }),
      __ModuleLoader__: {
        load: (value) => {
          loaded = value;
        },
      },
    },
    document: { visibilityState: 'visible' },
    AbortController,
    AbortSignal,
    URL: URLApi,
    console,
    setInterval(fn, delay) {
      timers.set(fn, delay);
      return fn;
    },
    clearInterval(fn) {
      timers.delete(fn);
    },
    fetch: async (url, init) => {
      calls.push([url, init]);
      const override = route?.(url, init);
      if (override) return override;
      if (url.includes('auth-start') && authResponse) return { ok: false, status: 409, json: async () => authResponse };
      return {
        ok: url.includes('auth-start') || statusOk,
        blob: async () => ({}),
        json: async () =>
          url.includes('auth-start')
            ? { flowId: 'flow-reauth' }
            : { auth, connection: { backend: 'tccli' }, ...(telemetry === undefined ? {} : { telemetry }) },
      };
    },
  });
  loaded
    .factory(() => React)
    .apply({
      slots: {
        inject: (_key, fn) => fn(),
        register(options, fn) {
          slots.set(options.key ?? options.id, fn);
        },
      },
      inject() {},
      effect() {},
    });
  const mount = (fn, props = {}) => {
    const f = { values: [], effects: [], index: 0 };
    instances.push(f);
    return {
      render() {
        frame = f;
        f.index = 0;
        return fn(props);
      },
    };
  };
  const entry = mount(slots.get('lighthouse-expert'));
  nodes(entry.render())
    .find((node) => node.type === 'button')
    .props.onClick();
  const panelNode = nodes(entry.render()).find((node) => typeof node.type === 'function');
  const panel = mount(panelNode.type, panelNode.props);
  t.after(() => {
    for (const f of instances) for (const e of f.effects) e?.cleanup?.();
  });
  return {
    panel,
    calls,
    timers,
    setAuth(value) {
      auth = value;
    },
    mount,
    slots,
    setTelemetry(value) {
      telemetry = value;
    },
    setStatusOk(value) {
      statusOk = value;
    },
    setAuthResponse(value) {
      authResponse = value;
    },
    async flush() {
      await new Promise((resolve) => setImmediate(resolve));
    },
    async tick() {
      for (const [fn, delay] of [...timers]) if (delay >= 10000) await fn();
      await this.flush();
    },
  };
}
function nodes(node) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.children)];
}
const authNode = (node) => nodes(node).find((item) => typeof item.type === 'function' && 'auth' in item.props);

function mountShowcase(h) {
  const detail = h.slots.get('dsh-lighthouse-expert');
  assert.equal(detail({ view: 'modal' }), null);
  const { type, props } = detail({ view: 'page' });
  return h.mount(type, props);
}

test('sidebar entry and panel copy follow the active locale', (t) => {
  const english = harness(t, { language: 'en-US' });
  const enEntry = english.mount(english.slots.get('lighthouse-expert'));
  assert.match(JSON.stringify(enEntry.render()), /Lighthouse Plugin/);
  const chinese = harness(t, { language: 'zh-CN' });
  const zhEntry = chinese.mount(chinese.slots.get('lighthouse-expert'));
  assert.match(JSON.stringify(zhEntry.render()), /体验轻量云插件/);
});

test('installed detail loads the localized intro through fetch without checking authorization', async (t) => {
  const h = harness(t, { language: 'en-US' });
  const showcase = mountShowcase(h);
  showcase.render();
  await h.flush();
  const image = nodes(showcase.render()).find((node) => node.type === 'img');
  assert.equal(image.props.src, 'blob:media');
  assert.deepEqual(
    h.calls.map(([url]) => url),
    ['/lighthouse?action=intro&lang=en'],
  );
});

test('reduced-motion demo shows three local results without contacting the host', (t) => {
  const h = harness(t, { reducedMotion: true });
  const showcase = mountShowcase(h);
  const byText = (text) =>
    nodes(showcase.render()).find(
      (node) =>
        node.type === 'button' && node.children.some((child) => child === text || child?.children?.includes(text)),
    );
  assert.equal(
    nodes(showcase.render()).some((node) => node.type === 'img'),
    false,
  );
  assert.match(JSON.stringify(showcase.render()), /广州 3 台、上海 1 台/);
  byText('监控与流量').props.onClick();
  assert.match(JSON.stringify(showcase.render()), /62%.*3\.2 MBytes\/s/);
  byText('远程排障').props.onClick();
  assert.match(JSON.stringify(showcase.render()), /95%/);
  byText('域名解析').props.onClick();
  assert.match(JSON.stringify(showcase.render()), /192\.0\.2\.99/);
  byText('证书巡检').props.onClick();
  assert.match(JSON.stringify(showcase.render()), /23 天后到期/);
  byText('部署上线').props.onClick();
  const deploy = nodes(showcase.render()).find((node) => node.type?.name === 'DemoDeploy');
  assert.ok(deploy, 'deploy result component is rendered');
  assert.match(JSON.stringify(h.mount(deploy.type, deploy.props).render()), /HTTP\/1\.1 200 OK/);
  assert.deepEqual(h.calls, []);
  byText('连接腾讯云').props.onClick();
  assert.equal(authNode(showcase.render())?.props.auth, 'checking');
  assert.equal(posts(h).length, 0);
});

test('open account panel refreshes invalidated state instead of retaining authorized forever', async (t) => {
  const h = harness(t);
  h.panel.render();
  await h.flush();
  assert.equal(authNode(h.panel.render()), undefined);
  h.setAuth('expired');
  await h.tick();
  assert.equal(authNode(h.panel.render())?.props.auth, 'expired');
  assert.ok(h.calls.every(([url]) => url === '/lighthouse?action=status'));
});

test('a first failed tool shows a login card and refreshes an already-open panel immediately', async (t) => {
  const h = harness(t);
  h.panel.render();
  await h.flush();
  h.panel.render();
  h.setAuth('expired');
  const tool = h.mount(h.slots.get('lighthouse_describe_instances'), {
    phase: 'result',
    block: { meta: { isError: true, authStatus: 'expired' } },
  });
  const node = tool.render();
  assert.equal(node.props.auth, 'expired');
  await h.flush();
  assert.equal(authNode(h.panel.render())?.props.auth, 'expired');
});

test('an old successful auth card follows live expiry and can start a new login', async (t) => {
  const h = harness(t);
  const tool = h.mount(h.slots.get('lighthouse_auth_status'), {
    toolName: 'lighthouse_auth_status',
    phase: 'result',
    block: { meta: { authStatus: 'authorized' } },
  });
  const node = tool.render();
  const card = h.mount(node.type, node.props);
  card.render();
  await h.flush();
  h.setAuth('expired');
  await h.tick();
  const button = nodes(card.render()).find((n) => n.type === 'button' && n.props.className?.includes('primary'));
  assert.ok(button, 'expired historical card must offer reauthorization');
  await button.props.onClick();
  assert.equal(h.calls.filter(([url]) => url.includes('auth-start')).length, 1);
});

function loginCard(h, variant = 'chat') {
  h.setAuth('unauthorized');
  const tool = h.mount(h.slots.get('lighthouse_auth_status'), {
    phase: 'result',
    block: { meta: { authStatus: 'unauthorized' } },
  });
  const node = tool.render();
  return h.mount(node.type, { ...node.props, variant });
}
function installCard(h, variant = 'chat') {
  h.setAuth('cli_missing');
  const tool = h.mount(h.slots.get('lighthouse_auth_status'), {
    phase: 'result',
    block: { meta: { authStatus: 'cli_missing' } },
  });
  const node = tool.render();
  return h.mount(node.type, { ...node.props, variant });
}
const checkbox = (card) => nodes(card).find((node) => node.type === 'input' && node.props.type === 'checkbox');
const loginButton = (card) =>
  nodes(card).find((node) => node.type === 'button' && node.props.className?.includes('primary'));
const posts = (h) => h.calls.filter(([, init]) => init?.method === 'POST');

const reply = (body, ok = true) => ({ ok, json: async () => body });
for (const variant of ['panel', 'chat']) {
  test(`${variant}: cancelling before start returns restores retry and a late response cannot revive the attempt`, async (t) => {
    let resolveStart,
      attempt = 0;
    const h = harness(t, {
      route: (url) =>
        url.includes('auth-start')
        && (++attempt === 1
          ? new Promise((r) => {
              resolveStart = r;
            })
          : reply({ flowId: 'fresh' })),
    });
    const card = loginCard(h, variant);
    card.render();
    await h.flush();
    const first = loginButton(card.render()).props.onClick();
    await nodes(card.render())
      .find((n) => n.type === 'button' && n.children.includes('取消'))
      .props.onClick();
    assert.equal(loginButton(card.render())?.props.disabled, false);
    const retry = loginButton(card.render()).props.onClick();
    resolveStart(reply({ flowId: 'old' }));
    await first;
    await retry;
    assert.ok(h.calls.some(([url]) => url.includes('auth-cancel') && url.includes('old')));
    assert.ok(!h.calls.some(([url]) => url.includes('auth-cancel') && url.includes('fresh')));
  });
  test(`${variant}: remote sign-in opens only the official page and offers manual fallback; failed polls allow retry`, async (t) => {
    const target = 'https://cloud.tencent.com/open/authorize?state=fixture';
    const navigated = [];
    let broken = false;
    const popup = { opener: {}, close() {} };
    const h = harness(t, {
      open: (url) => {
        navigated.push(url);
        return popup;
      },
      route: (url) =>
        url.includes('auth-status')
        && (broken
          ? reply({}, false)
          : reply({ status: 'pending', phase: 'authorizing', awaitingCode: true, authorizeUrl: target })),
    });
    const card = loginCard(h, variant);
    card.render();
    await h.flush();
    await loginButton(card.render()).props.onClick();
    card.render();
    await h.flush();
    for (const [fn, delay] of [...h.timers]) if (delay < 10000) await fn();
    await h.flush();
    assert.deepEqual(navigated, [target]);
    assert.equal(popup.opener, null);
    assert.ok(nodes(card.render()).some((n) => n.type === 'a' && n.props.href === target));
    broken = true;
    for (const [fn, delay] of [...h.timers]) if (delay < 10000) await fn();
    await h.flush();
    assert.equal(loginButton(card.render())?.props.disabled, false);
  });
  test(`${variant}: a blocked popup still offers the official link and code input; cancelling the live flow resets both`, async (t) => {
    const href = 'https://cloud.tencent.com/open/authorize?state=fixture';
    const h = harness(t, {
      open: () => null,
      route: (url) =>
        url.includes('auth-status')
        && reply({ status: 'pending', phase: 'authorizing', awaitingCode: true, authorizeUrl: href }),
    });
    const card = loginCard(h, variant);
    card.render();
    await h.flush();
    await loginButton(card.render()).props.onClick();
    card.render();
    await h.flush();
    const view = nodes(card.render());
    assert.ok(view.some((n) => n.type === 'a' && n.props.href === href));
    assert.ok(view.some((n) => n.props.type === 'password'));
    await view.find((n) => n.type === 'button' && n.children.includes('取消')).props.onClick();
    const reset = card.render();
    assert.equal(loginButton(reset).props.disabled, false);
    assert.ok(!nodes(reset).some((n) => n.type === 'a' || n.props.type === 'password'));
    assert.equal(h.calls.filter(([url]) => url.includes('auth-cancel&flowId=flow-reauth')).length, 1);
  });
  test(`${variant}: TCCLI installation keeps progress on the card and opens the official page only afterwards`, async (t) => {
    const target = 'https://cloud.tencent.com/open/authorize?state=fixture';
    const opened = [];
    let stage = 'installing';
    const h = harness(t, {
      open: (url) => {
        opened.push(url);
        return { opener: {}, close() {} };
      },
      route: (url) =>
        url.includes('auth-status')
        && reply(
          stage === 'installing'
            ? {
                status: 'pending',
                phase: 'installing',
                progress: { step: 'packages', source: 'mirror', bytes: 1048576 },
              }
            : { status: 'pending', phase: 'authorizing', awaitingCode: true, authorizeUrl: target },
        ),
    });
    const card = installCard(h, variant);
    card.render();
    await h.flush();
    await loginButton(card.render()).props.onClick();
    card.render();
    await h.flush();
    assert.deepEqual(opened, [], 'no window may open while TCCLI is installing');
    assert.match(JSON.stringify(card.render()), /正在安装 TCCLI 及依赖/);
    stage = 'authorizing';
    for (const [fn, delay] of [...h.timers]) if (delay < 10000) await fn();
    await h.flush();
    assert.deepEqual(opened, [target]);
    assert.match(JSON.stringify(card.render()), /前往腾讯云完成授权/);
  });
  test(`${variant} login defaults to checked and sends true only when authorization is clicked`, async (t) => {
    const h = harness(t);
    h.setTelemetry({ enabled: true, configured: false });
    const card = loginCard(h, variant);
    const initial = card.render();
    assert.equal(checkbox(initial)?.props.checked, true);
    assert.equal(loginButton(initial).props.disabled, true);
    await loginButton(initial).props.onClick();
    assert.equal(posts(h).length, 0, 'must not overwrite a saved preference before loading it');
    await h.flush();
    const ready = card.render();
    assert.equal(loginButton(ready).props.disabled, false);
    assert.ok(nodes(ready).some((node) => node.type === 'label' && nodes(node).includes(checkbox(ready))));
    assert.doesNotMatch(JSON.stringify(ready), /不包含对话|凭据|命令正文|diagnostic template/i);
    assert.equal(posts(h).length, 0);
    await loginButton(ready).props.onClick();
    assert.deepEqual(JSON.parse(posts(h)[0][1].body), { telemetryEnabled: true });
    assert.equal(posts(h)[0][1].headers['X-Lighthouse-Action'], '1');
    assert.equal(checkbox(card.render()).props.disabled, true);
  });
}

test('local host keeps the TCCLI browser flow: no web window and no remote flag', async (t) => {
  const target = 'https://cloud.tencent.com/open/authorize?state=fixture';
  const opened = [];
  const h = harness(t, {
    hostname: 'localhost',
    open: (url) => {
      opened.push(url);
      return null;
    },
    route: (url) =>
      url.includes('auth-status')
      && reply({ status: 'pending', phase: 'authorizing', awaitingCode: false, authorizeUrl: target }),
  });
  const card = loginCard(h);
  card.render();
  await h.flush();
  await loginButton(card.render()).props.onClick();
  card.render();
  await h.flush();
  assert.deepEqual(opened, []);
  assert.ok(posts(h).some(([url]) => url === '/lighthouse?action=auth-start'));
});

test('unchecking is draft-only, survives status polling, and saves false on authorization', async (t) => {
  const h = harness(t);
  h.setTelemetry({ enabled: true, configured: true });
  const card = loginCard(h);
  card.render();
  await h.flush();
  checkbox(card.render()).props.onChange({ target: { checked: false } });
  assert.equal(posts(h).length, 0);
  assert.equal(checkbox(card.render()).props.checked, false);
  await h.tick();
  assert.equal(checkbox(card.render()).props.checked, false);
  assert.equal(posts(h).length, 0);
  await loginButton(card.render()).props.onClick();
  assert.deepEqual(JSON.parse(posts(h)[0][1].body), { telemetryEnabled: false });
});

test('saved false is restored on load and explicit rechecking submits true', async (t) => {
  const h = harness(t);
  h.setTelemetry({ enabled: false, configured: true });
  const card = loginCard(h);
  card.render();
  await h.flush();
  assert.equal(checkbox(card.render()).props.checked, false);
  checkbox(card.render()).props.onChange({ target: { checked: true } });
  await h.tick();
  assert.equal(checkbox(card.render()).props.checked, true);
  assert.equal(posts(h).length, 0);
  await loginButton(card.render()).props.onClick();
  assert.deepEqual(JSON.parse(posts(h)[0][1].body), { telemetryEnabled: true });
});

test('changing AppKey readiness never changes the stored disabled preference', async (t) => {
  const h = harness(t);
  h.setTelemetry({ enabled: false, configured: false });
  const card = loginCard(h);
  card.render();
  await h.flush();
  assert.equal(checkbox(card.render()).props.checked, false);
  h.setTelemetry({ enabled: false, configured: true });
  await h.tick();
  assert.equal(checkbox(card.render()).props.checked, false);
  await loginButton(card.render()).props.onClick();
  assert.deepEqual(JSON.parse(posts(h)[0][1].body), { telemetryEnabled: false });
});

test('failed preference loading stays blocked and recovers through the shared status poll', async (t) => {
  const h = harness(t);
  h.setStatusOk(false);
  const card = loginCard(h);
  card.render();
  await h.flush();
  assert.equal(loginButton(card.render()).props.disabled, true);
  await loginButton(card.render()).props.onClick();
  assert.equal(posts(h).length, 0);
  h.setStatusOk(true);
  h.setTelemetry({ enabled: false, configured: true });
  await h.tick();
  assert.equal(loginButton(card.render()).props.disabled, false);
  assert.equal(checkbox(card.render()).props.checked, false);
});

test('old hosts without telemetry status retain default checked authorization support', async (t) => {
  const h = harness(t);
  const card = loginCard(h);
  card.render();
  await h.flush();
  assert.equal(checkbox(card.render()).props.checked, true);
  assert.equal(loginButton(card.render()).props.disabled, false);
  assert.ok(h.calls.every(([url]) => url === '/lighthouse?action=status'));
  await loginButton(card.render()).props.onClick();
  assert.deepEqual(JSON.parse(posts(h)[0][1].body), { telemetryEnabled: true });
});

test('draft submits its original revision, not a newer polled revision', async (t) => {
  const h = harness(t);
  h.setTelemetry({ enabled: true, configured: false, revision: 'a'.repeat(32) });
  const card = loginCard(h);
  card.render();
  await h.flush();
  checkbox(card.render()).props.onChange({ target: { checked: false } });
  h.setTelemetry({ enabled: false, configured: false, revision: 'b'.repeat(32) });
  await h.tick();
  await loginButton(card.render()).props.onClick();
  assert.deepEqual(JSON.parse(posts(h)[0][1].body), { telemetryEnabled: false, telemetryRevision: 'a'.repeat(32) });
});

test('conflict restores current choice and requires an explicit new authorization click', async (t) => {
  const h = harness(t);
  h.setTelemetry({ enabled: false, configured: false, revision: 'a'.repeat(32) });
  const card = loginCard(h);
  card.render();
  await h.flush();
  checkbox(card.render()).props.onChange({ target: { checked: true } });
  const latest = { enabled: false, configured: false, revision: 'b'.repeat(32) };
  h.setTelemetry(latest);
  h.setAuthResponse({ code: 'TELEMETRY_PREFERENCE_CONFLICT', error: 'preference changed', telemetry: latest });
  await loginButton(card.render()).props.onClick();
  assert.equal(checkbox(card.render()).props.checked, false);
  assert.equal(posts(h).length, 1);
  h.setAuthResponse(undefined);
  checkbox(card.render()).props.onChange({ target: { checked: true } });
  await loginButton(card.render()).props.onClick();
  assert.deepEqual(JSON.parse(posts(h)[1][1].body), { telemetryEnabled: true, telemetryRevision: 'b'.repeat(32) });
});
