import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function client(states = []) {
  let loaded;
  let stateIndex = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (v) => [stateIndex < states.length ? states[stateIndex++] : v, () => {}],
    useEffect() {},
    useRef: () => ({}),
  };
  vm.runInNewContext(readFileSync(new URL('../client/client.js', import.meta.url), 'utf8'), {
    window: {
      __ModuleLoader__: {
        load: (x) => {
          loaded = x;
        },
      },
    },
  });
  const plugin = loaded.factory((name) => {
    assert.equal(name, 'react');
    return React;
  });
  const registrations = new Map();
  const slots = {
    inject: (_name, fn) => fn(),
    register: (options, component) => {
      registrations.set(options.key, component);
      return () => {};
    },
  };
  plugin.apply({ slots, inject() {}, effect() {} });
  return registrations;
}
function text(node) {
  if (node == null) return '';
  if (Array.isArray(node)) return node.map(text).join(' ');
  if (typeof node !== 'object') return String(node);
  if (typeof node.type === 'function') return text(node.type(node.props));
  return text(node.children);
}
test('current DSH phase/block metadata renders curated instance cards without stringifying owner callbacks', () => {
  const view = client().get('lighthouse_list_instances');
  const owner = {
    phase: 'result',
    block: {
      meta: {
        instances: [
          {
            instanceId: 'lhins-test',
            instanceName: 'card-fixture',
            publicIp: '192.0.2.1',
            state: 'RUNNING',
            cpu: 2,
            memory: 2,
            zone: 'ap-guangzhou-1',
          },
        ],
        note: 'ap-guangzhou only',
      },
      content: [],
    },
  };
  owner.circular = owner;
  const rendered = text(view(owner));
  assert.ok(rendered.includes('card-fixture'));
  assert.ok(rendered.includes('192.0.2.1'));
  assert.ok(rendered.includes('ap-guangzhou only'));
});
test('SDK describe_instances uses the correct key and maps InstanceSet to cards', () => {
  const view = client().get('lighthouse_describe_instances');
  assert.equal(typeof view, 'function');
  const rendered = text(
    view({
      phase: 'result',
      block: {
        meta: {
          data: {
            TotalCount: 123,
            InstanceSet: [
              {
                InstanceId: 'lhins-test',
                InstanceName: 'sdk-card',
                PublicAddresses: ['192.0.2.2'],
                InstanceState: 'RUNNING',
                CPU: 2,
                Memory: 4,
                Zone: 'ap-guangzhou-1',
              },
            ],
          },
          tool: 'describe_instances',
        },
        content: [],
      },
    }),
  );
  assert.ok(rendered.includes('sdk-card'));
  assert.ok(rendered.includes('192.0.2.2'));
  assert.ok(rendered.includes('123'));
});
test('running and failed tool phases render useful summaries without a fake empty result', () => {
  const view = client().get('lighthouse_list_instances');
  assert.ok(text(view({ phase: 'start', block: { name: 'lighthouse_list_instances' } })).includes('查询中'));
  assert.ok(
    text(
      view({ phase: 'result', block: { isError: true, content: [{ type: 'text', text: 'request failed' }] } }),
    ).includes('request failed'),
  );
});
test('instance cards distinguish query failure, partial results and successful empty results', () => {
  const view = client().get('lighthouse_list_instances');
  const render = (meta) => text(view({ phase: 'result', block: { meta } }));
  const failed = { instances: [], failedRegions: ['ap-guangzhou'], regionsQueried: [] };
  assert.match(render(failed), /查询失败.*ap-guangzhou/);
  assert.doesNotMatch(render(failed), /0 台|未返回实例|无实例/);
  const partial = render({
    ...failed,
    instances: [{ instanceId: 'lhins-partial', instanceName: 'partial-fixture', state: 'RUNNING' }],
  });
  assert.match(partial, /结果不完整.*ap-guangzhou/);
  assert.match(partial, /已取得 1 台/);
  assert.match(partial, /partial-fixture/);
  assert.doesNotMatch(partial, /地域总数/);
  assert.match(render({ instances: [], failedRegions: [], regionsQueried: ['ap-guangzhou'] }), /ap-guangzhou.*无实例/);
});

test('long instance lists are collapsed behind an expand control and describe_instances uses the same card', () => {
  const list = Array.from({ length: 124 }, (_, i) => ({
    instanceId: `lhins-${i}`,
    instanceName: `node-${i}`,
    publicIp: `192.0.2.${i}`,
    state: i % 2 ? 'RUNNING' : 'STOPPED',
    cpu: 2,
    memory: 2,
    zone: 'ap-guangzhou-1',
  }));
  const meta = {
    data: {
      InstanceSet: list.map((x, i) => ({
        InstanceId: x.instanceId,
        InstanceName: x.instanceName,
        PublicAddresses: [x.publicIp],
        InstanceState: x.state,
        CPU: 2,
        Memory: 2,
        Zone: x.zone,
      })),
      TotalCount: 124,
    },
  };
  const view = client().get('lighthouse_describe_instances');
  assert.ok(view);
  const rendered = text(view({ phase: 'result', block: { meta } }));
  const shown = rendered.match(/node-\d+/g) || [];
  assert.equal(new Set(shown).size, 8);
  assert.ok(rendered.includes('展开全部 124 台'));
  assert.ok(rendered.includes('另有 116 台未显示'));
  assert.ok(rendered.includes('搜索'));
});

function elements(node) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.children)];
}

function authCard({ state = 'pending', poll = null, code = '', failure = '', auth = 'unauthorized' } = {}) {
  const view = client([state === 'pending' ? 'login-flow' : null, state, failure, poll, code, false]).get(
    'lighthouse_auth_status',
  );
  const card = view({ phase: 'result', block: { meta: { authStatus: auth } } });
  return card.type(card.props);
}

const authorizeUrl = 'https://cloud.tencent.com/open/authorize?state=ui-fixture';

test('pending authorization groups status and actions with one usable authorization link', () => {
  const card = authCard({ poll: { phase: 'authorizing', authorizeUrl } });
  const nodes = elements(card);
  assert.match(text(card), /等待腾讯云授权/);
  assert.doesNotMatch(text(card), /登录腾讯云/);
  const link = nodes.find((n) => n.type === 'a');
  assert.equal(link.props.href, authorizeUrl);
  assert.match(link.props.className, /lex-btn--primary/);
  assert.equal(link.props.rel, 'noopener noreferrer');
  const actions = nodes.find((n) => n.props?.className === 'lex-auth-card__actions');
  assert.ok(elements(actions).includes(link));
  assert.equal(elements(actions).filter((n) => n.type === 'button').length, 1);
  assert.match(text(actions), /取消/);
});

test('code flow has a labeled password input, equal-height submit action and no duplicate login button', () => {
  const card = authCard({ poll: { phase: 'authorizing', awaitingCode: true, authorizeUrl } });
  const nodes = elements(card);
  const input = nodes.find((n) => n.type === 'input');
  assert.equal(input.props.type, 'password');
  assert.equal(input.props.autoComplete, 'off');
  assert.ok(nodes.some((n) => n.type === 'label' && elements(n).includes(input)));
  assert.equal(nodes.find((n) => n.type === 'button' && text(n) === '提交验证码').props.disabled, true);
  assert.doesNotMatch(text(card), /登录腾讯云/);
  assert.match(text(card), /请勿发送到对话/);
});

test('installation, retry and success each expose only relevant actions', () => {
  const installing = authCard({ auth: 'cli_missing', poll: { phase: 'installing', progress: { step: 'packages' } } });
  assert.match(text(installing), /正在准备运行环境/);
  assert.equal(elements(installing).filter((n) => n.type === 'a').length, 0);
  assert.equal(elements(installing).filter((n) => n.type === 'button').length, 1);
  const failed = authCard({ state: 'error', failure: '网络暂时不可用' });
  assert.match(text(failed), /网络暂时不可用/);
  assert.equal(text(elements(failed).find((n) => n.type === 'button')), '重新登录');
  const success = authCard({ state: 'authorized' });
  assert.match(text(success), /已连接腾讯云/);
  assert.equal(elements(success).filter((n) => ['a', 'button'].includes(n.type)).length, 0);
});

test('untrusted authorization URLs never appear as a primary action', () => {
  const card = authCard({
    poll: { phase: 'authorizing', authorizeUrl: 'https://cloud.tencent.com.evil.example/open/authorize?state=x' },
  });
  assert.equal(elements(card).filter((n) => n.type === 'a').length, 0);
});

test('fixed and dynamic tools present the same compact conversation login card', () => {
  for (const name of [
    'lighthouse_auth_status',
    'lighthouse_list_instances',
    'lighthouse_infra_read_api',
    'lighthouse_infra_call_api',
  ]) {
    const card = client().get(name)({
      phase: 'result',
      block: { isError: true, meta: { authStatus: 'unauthorized', message: '登录后重试本次查询' } },
    });
    const rendered = card.type(card.props);
    assert.match(rendered.props.className, /lex-auth-card--chat/, name);
    assert.match(text(rendered), /腾讯云连接/);
    assert.match(text(rendered), /登录后重试本次查询/);
    assert.match(text(rendered), /写操作仍需审批/);
    assert.equal(elements(rendered).filter((n) => n.type === 'button').length, 1);
    assert.equal(elements(rendered).filter((n) => n.type === 'pre').length, 0);
    const panel = card.type({ ...card.props, variant: 'panel' });
    assert.doesNotMatch(panel.props.className, /lex-auth-card--chat/);
    assert.ok(!elements(panel).some((n) => n.props?.className === 'lex-auth-card__header'));
  }
});

test('authorized status renders a success card, not raw JSON or a new login action', () => {
  const view = client().get('lighthouse_auth_status');
  const result = view({ phase: 'result', block: { meta: { authStatus: 'authorized' } } });
  assert.equal(typeof result.type, 'function');
  const card = result.type(result.props);
  assert.match(text(card), /已连接腾讯云/);
  assert.match(text(card), /重新发起原操作/);
  assert.equal(elements(card).filter((n) => ['button', 'a', 'pre'].includes(n.type)).length, 0);
});

test('expired conversation authorization explains why re-login is needed', () => {
  const result = client().get('lighthouse_auth_status')({
    phase: 'result',
    block: { meta: { authStatus: 'expired' } },
  });
  const card = result.type(result.props);
  assert.match(text(card), /授权已过期/);
  assert.equal(text(elements(card).find((n) => n.type === 'button')), '重新登录');
});

test('authorized business results and errors retain their original tool views', () => {
  const view = client().get('lighthouse_list_instances');
  assert.match(
    text(
      view({
        phase: 'result',
        block: {
          meta: {
            authStatus: 'authorized',
            instances: [{ instanceId: 'lhins-fixture', instanceName: 'keep-instance-view', state: 'RUNNING' }],
          },
        },
      }),
    ),
    /keep-instance-view/,
  );
  const failed = view({
    phase: 'result',
    block: { isError: true, meta: { authStatus: 'authorized', message: 'request failed' } },
  });
  assert.equal(text(failed), 'request failed');
  const business = client().get('lighthouse_infra_read_api');
  assert.match(
    text(
      business({
        phase: 'result',
        block: { meta: { authStatus: 'authorized' }, content: [{ type: 'text', text: 'business output' }] },
      }),
    ),
    /business output/,
  );
  assert.match(
    text(business({ phase: 'result', block: { meta: { authStatus: 'authorized', TotalCount: 42 } } })),
    /TotalCount/,
  );
});

test('external authorization status changes use distinct React keys to reset stale state', () => {
  const view = client().get('lighthouse_auth_status');
  const success = view({ phase: 'result', block: { meta: { authStatus: 'authorized' } } });
  const expired = view({ phase: 'result', block: { meta: { authStatus: 'expired' } } });
  const sameExpired = view({ phase: 'result', block: { meta: { authStatus: 'expired' } } });
  assert.notEqual(success.props.key, expired.props.key);
  assert.equal(expired.props.key, sameExpired.props.key);
});
