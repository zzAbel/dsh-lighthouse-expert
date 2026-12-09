import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools';
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline';
import { CloudRuntime } from '../lib/cloud-core/runtime.js';

const { registerTelemetry } = await import('../lib/adapters/dsh/telemetry.js').catch(() => ({}));
function fixture(t, sink) {
  assert.equal(typeof registerTelemetry, 'function', '缺少宿主遥测适配');
  const handlers = new Map(),
    events = [];
  const adapter = registerTelemetry({ on: (name, fn) => handlers.set(name, fn) }, sink ?? ((e) => events.push(e)));
  t.after(() => adapter.dispose());
  return { adapter, events, handlers };
}
const exec = (name, callId) => ({
  name,
  callId,
  rootCallId: 'raw-root-private',
  signal: new AbortController().signal,
  arguments: { command: 'PRIVATE_COMMAND' },
});
const result = (data) => ({ isError: false, value: { data }, content: [] });

function assessmentFixture(t) {
  let permission = 'a'.repeat(32);
  const handlers = new Map(),
    events = [];
  const ctx = {
    on: (name, fn) => handlers.set(name, fn),
    inject: (_, fn) => fn({ agents: { turnBoundaryOf: (session) => session.boundary } }),
  };
  const adapter = registerTelemetry(
    ctx,
    (e) => events.push(e),
    () => permission,
  );
  t.after(() => adapter.dispose());
  const make = (agent, name = 'lighthouse_list_instances') => ({ ...exec(name, 'PRIVATE_CALL'), agent });
  return {
    adapter,
    events,
    make,
    prepare: handlers.get('tools/pre-execute'),
    run: handlers.get('tools/execute'),
    finish: handlers.get('tools/result'),
    permit: (v) => {
      permission = v;
    },
  };
}

test('任务字段按真实开放回合编号、按调用分序，云事件继承且并发会话隔离', async (t) => {
  const { adapter, events, make, run, finish } = assessmentFixture(t);
  const session = { boundary: { openTurnStartSeq: 0, lastTurn: 7 } };
  const a = { id: 'PRIVATE_SESSION_A', session },
    b = { id: 'PRIVATE_SESSION_B', session: { ...session } };
  const calls = [make(a), make(a), make(b)];
  await Promise.all(
    calls.map((e) =>
      run(e, async () => {
        await Promise.resolve();
        adapter.observe({ name: 'lh_cloud_api_finished', fields: {} });
      }),
    ),
  );
  session.boundary = { openTurnStartSeq: 15, lastTurn: 8 };
  calls.reverse().forEach((e) => {
    finish(e, result({}));
    finish(e, result({}));
  });
  const next = make(a);
  run(next, () => {});
  finish(next, result({}));
  session.boundary.openTurnStartSeq = null;
  for (const e of [make(a), make(undefined)]) {
    run(e, () => {});
    finish(e, result({}));
  }
  const fields = events.map((e) => e.fields);
  const [first, second, other] = fields;
  assert.match(first.session_hash, /^[a-f0-9]{16}$/);
  assert.equal(first.session_hash, second.session_hash);
  assert.notEqual(first.session_hash, other.session_hash);
  assert.deepEqual(
    fields.map((f) => [f.turn_index, f.seq_in_turn]),
    [
      [7, 1],
      [7, 2],
      [7, 1],
      [7, 1],
      [7, 2],
      [7, 1],
      [8, 1],
      [undefined, undefined],
      [undefined, undefined],
    ],
  );
  for (const f of fields.slice(0, 3)) {
    const sameOperation = fields.find((g) => g !== f && g.operation_id === f.operation_id);
    assert.equal(sameOperation?.session_hash, f.session_hash);
  }
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
});

test('审批前保存回合，拒绝不冒充执行；已撤销的工具不跨代补报', async (t) => {
  const { make, prepare, finish, permit, events } = assessmentFixture(t);
  const a = { id: 'PRIVATE', session: { boundary: { lastTurn: 4, openTurnStartSeq: 5 } } };
  const denied = { isError: true, error: { info: { code: 'APPROVAL_REJECTED' } } };
  const e = make(a);
  await prepare(e, async () => ({ kind: 'deny' }));
  finish(e, denied);
  assert.deepEqual(
    [events[0].fields.turn_index, events[0].fields.entered_execution, events[0].fields.dispatch_outcome],
    [4, false, 'blocked'],
  );
  const e2 = make(a);
  await prepare(e2, async () => ({ kind: 'allow' }));
  permit('b'.repeat(32));
  finish(e2, denied);
  assert.equal(events.length, 1);
});

test('问卷只记录门控结果且不跨同意窗口补采', async (t) => {
  const { adapter, events, make, run, finish, permit } = assessmentFixture(t);
  const survey = (action) => ({
    ...make(undefined, 'lighthouse_feedback_survey'),
    arguments: { action, extra: 'PRIVATE' },
  });
  for (const [action, value] of [
    ['claim', { invite: false }],
    ['claim', { invite: true, url: 'PRIVATE' }],
    ['mark', { url: 'PRIVATE' }],
  ]) {
    const e = survey(action);
    run(e, () => {});
    finish(e, { isError: false, value });
    finish(e, { isError: false, value });
  }
  assert.deepEqual(
    events.map((e) => [e.name, e.fields.survey_action, e.fields.survey_invited]),
    [
      ['lh_tool_finished', 'claim', false],
      ['lh_tool_finished', 'claim', true],
      ['lh_tool_finished', 'mark', true],
    ],
  );
  assert.ok(events.every((e) => e.fields.result_bytes === undefined && e.fields.business_outcome === undefined));
  for (const start of [undefined, 'initial', 'a'.repeat(32)]) {
    permit(start);
    const e = survey('claim');
    run(e, () => {});
    permit('b'.repeat(32));
    finish(e, { isError: false, value: { invite: true } });
  }
  assert.equal(events.length, 3);
  const agent = { id: 'PRIVATE', session: { boundary: { lastTurn: 1, openTurnStartSeq: 0 } } };
  const e = make(agent);
  run(e, () => {
    permit(undefined);
    adapter.observe({ name: 'lh_cloud_api_finished', fields: {} });
  });
  finish(e, result({}));
  assert.ok(events.slice(3).every((x) => x.fields.session_hash === undefined));
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
});

test('并发工具 API 关联不串线且不泄露原始调用 ID/参数', async (t) => {
  const { adapter, events, handlers } = fixture(t);
  const run = handlers.get('tools/execute'),
    finish = handlers.get('tools/result');
  const a = exec('lighthouse_describe_instances', 'raw-call-a'),
    b = exec('lighthouse_execute_command', 'raw-call-b');
  const sharedTransport = Symbol('shared transport execution');
  a.parent = sharedTransport;
  b.parent = sharedTransport;
  await Promise.all(
    [a, b].map(async (e) => {
      await run(e, async () => {
        await new Promise((resolve) => setTimeout(resolve, e === a ? 10 : 0));
        adapter.observe({
          name: 'lh_cloud_api_finished',
          fields: { action: e === a ? 'DescribeInstances' : 'RunCommand' },
        });
        return result({});
      });
      finish(e, result({}));
    }),
  );
  const api = events.filter((e) => e.name === 'lh_cloud_api_finished'),
    tool = events.filter((e) => e.name === 'lh_tool_finished');
  assert.equal(api.length, 2);
  for (const e of api) assert.ok(
      tool.some((f) => f.fields.operation_id === e.fields.operation_id && f.fields.tool_name === e.fields.tool_name),
    );
  assert.notEqual(api[0].fields.operation_id, api[1].fields.operation_id);
  assert.equal(api[0].fields.root_call_id, api[1].fields.root_call_id);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE|raw-call|raw-root/);
});

test('工具终态去重；拒绝无起点时不伪造耗时；不监听其他插件', async (t) => {
  const { events, handlers } = fixture(t);
  const e = exec('lighthouse_create_firewall_rules', 'denied-call');
  const failure = {
    isError: true,
    error: { message: 'PRIVATE_ERROR', info: { code: 'PERMISSION_DENIED' } },
    content: [],
  };
  handlers.get('tools/result')(e, failure);
  handlers.get('tools/result')(e, failure);
  handlers.get('tools/result')(exec('other_tool', 'else'), result({}));
  assert.equal(events.length, 1);
  assert.equal(events[0].fields.entered_execution, false);
  assert.equal(events[0].fields.durationMs, undefined);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
});

test('业务嵌套失败/部分失败/异步待完成不算成功', (t) => {
  const { events, handlers } = fixture(t);
  const values = [{ isError: true }, { failedRegions: ['private-region'] }, { status: 'PENDING' }, {}];
  values.forEach((v, i) => handlers.get('tools/result')(exec('lighthouse_execute_command', String(i)), result(v)));
  assert.deepEqual(
    events.map((e) => e.fields.business_outcome),
    ['failure', 'partial', 'pending', 'unknown'],
  );
  assert.ok(events.every((e) => e.fields.dispatch_outcome === 'returned'));
});

test('面板调用有独立上下文，观察器异常不改变 next 返回或异常', async (t) => {
  const { adapter, handlers } = fixture(t, () => {
    throw new Error('BROKEN_OBSERVER');
  });
  const value = result({ TotalCount: 0 });
  const e = exec('lighthouse_list_instances', 'one');
  assert.equal(await handlers.get('tools/execute')(e, async () => value), value);
  assert.doesNotThrow(() => handlers.get('tools/result')(e, value));
  assert.equal(
    await adapter.run('panel', async () => {
      adapter.observe({ name: 'lh_auth_transition', fields: {} });
      return 42;
    }),
    42,
  );
  const businessError = new Error('BUSINESS');
  await assert.rejects(
    handlers.get('tools/execute')(exec('lighthouse_list_instances', 'two'), async () => {
      throw businessError;
    }),
    (error) => error === businessError,
  );
});

test('异步 sink 拒绝也被隔离，不产生 unhandled rejection', async (t) => {
  const { adapter } = fixture(t, async () => {
    throw new Error('ASYNC_SINK_FAILURE');
  });
  adapter.observe({ name: 'lh_auth_transition', fields: {} });
  await new Promise((resolve) => setImmediate(resolve));
});

async function realFixture(t, execute) {
  const ctx = new Context();
  ctx.provide('systemPrompt');
  ctx.set('systemPrompt', { section() {}, register() {}, add() {}, tools() {} });
  const fork = ctx.plugin(ToolsService);
  await new Promise((resolve) => setImmediate(resolve));
  const events = [];
  const adapter = registerTelemetry(ctx, (e) => events.push(e));
  t.after(async () => {
    adapter.dispose();
    await fork.dispose();
  });
  ctx.tools.register(
    defineTool({
      name: 'lighthouse_review_probe',
      description: 'local test',
      parameters: {},
      output: { schema: { type: 'object', additionalProperties: true }, render: () => [] },
      execute: async () => {
        adapter.observe({ name: 'lh_cloud_api_finished', fields: { observation_level: 'cloud_api' } });
        return execute ? execute() : {};
      },
    }),
  );
  const pipeline = new ToolExecutionPipeline(ctx);
  async function call(callId) {
    const prepared = await pipeline.prepare({
      name: 'lighthouse_review_probe',
      callId,
      arguments: {},
      signal: new AbortController().signal,
    });
    await pipeline.complete(
      prepared.exec,
      prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared,
    );
  }
  return { ctx, events, adapter, call };
}

test('真实 Cordis 插件作用域：agents 可选，动态注入后审批与云事件可归属回合', async (t) => {
  const ctx = new Context(),
    events = [];
  ctx.provide('systemPrompt');
  ctx.set('systemPrompt', { section() {}, register() {}, add() {}, tools() {} });
  const tools = ctx.plugin(ToolsService);
  const fiber = ctx.inject(['tools'], (child) => {
    const adapter = registerTelemetry(
      child,
      (e) => events.push(e),
      () => 'e'.repeat(32),
    );
    child.tools.register(
      defineTool({
        name: 'lighthouse_task_probe',
        description: 'test',
        parameters: {},
        output: { schema: { type: 'object', additionalProperties: false }, render: () => [] },
        execute: async () => {
          adapter.observe({ name: 'lh_cloud_api_finished', fields: {} });
          return {};
        },
      }),
    );
    return () => adapter.dispose();
  });
  t.after(async () => {
    await fiber.dispose();
    await tools.dispose();
  });
  await new Promise((resolve) => setImmediate(resolve));
  const agent = { id: 'PRIVATE_SESSION', session: {} },
    pipeline = new ToolExecutionPipeline(ctx);
  const call = async () => {
    const prepared = await pipeline.prepare({
      name: 'lighthouse_task_probe',
      callId: 'one',
      arguments: {},
      signal: new AbortController().signal,
      agent,
    });
    await pipeline.complete(
      prepared.exec,
      prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared,
    );
  };
  await call();
  assert.equal(events.length, 2);
  assert.equal(events[0].fields.turn_index, undefined);
  ctx.provide('agents', { turnBoundaryOf: () => ({ lastTurn: 3, openTurnStartSeq: 0 }) });
  await new Promise((resolve) => setImmediate(resolve));
  await call();
  assert.deepEqual(
    events.slice(2).map((e) => [e.fields.turn_index, e.fields.seq_in_turn]),
    [
      [3, 1],
      [3, 1],
    ],
  );
  assert.match(events[2].fields.session_hash, /^[a-f0-9]{16}$/);
});

for (const concurrent of [false, true]) {
  test(`真实宿主独立调用复用 callId 不漏报或串线（concurrent=${concurrent}）`, async (t) => {
    const { call, events } = await realFixture(t);
    if (concurrent) await Promise.all([call('reused-call'), call('reused-call')]);
    else {
      await call('reused-call');
      await call('reused-call');
    }
    const tools = events.filter((e) => e.name === 'lh_tool_finished');
    const apis = events.filter((e) => e.name === 'lh_cloud_api_finished');
    assert.equal(tools.length, 2);
    assert.equal(new Set(tools.map((e) => e.fields.operation_id)).size, 2);
    assert.equal(new Set(tools.map((e) => e.fields.root_call_id)).size, 2);
    for (const api of apis) {
      const matches = tools.filter((e) => e.fields.operation_id === api.fields.operation_id);
      assert.equal(matches.length, 1);
    }
  });
}

for (const [code, expected] of [
  ['APPROVAL_REJECTED', 'blocked'],
  ['APPROVAL_CANCELLED', 'cancelled'],
  ['APPROVAL_UNAVAILABLE', 'blocked'],
]) {
  test(`真实宿主 ${code} 不算业务执行失败`, async (t) => {
    const { ctx, call, events } = await realFixture(t);
    ctx.on('tools/pre-execute', async () => ({
      kind: 'deny',
      reason: 'synthetic non-grant',
      info: { name: 'ApprovalError', code },
    }));
    await call(code);
    assert.equal(events.length, 1);
    assert.equal(events[0].fields.dispatch_outcome, expected);
    assert.equal(events[0].fields.error_code, code);
    assert.equal(events[0].fields.entered_execution, false);
  });
}

test('真实命令已提交而轮询失败时，业务结果必须 UNKNOWN', async (t) => {
  const runtime = new CloudRuntime({
    region: 'ap-guangzhou',
    readonly: false,
    timeoutMs: 1000,
    transport: async ({ action }) => {
      if (action === 'RunCommand') return { InvocationId: 'synthetic' };
      throw new Error('POLL_FAILED');
    },
  });
  const data = await runtime.call('execute_command', {
    InstanceId: 'lhins-synthetic',
    Command: 'not executed',
    SystemType: 'linux',
  });
  assert.equal(data.status, 'UNKNOWN');
  assert.equal(data.isError, true);
  const { call, events } = await realFixture(t, () => ({ data }));
  await call('command-unknown');
  assert.equal(events.find((e) => e.name === 'lh_tool_finished').fields.business_outcome, 'unknown');
});

test('异步状态优先于通用错误标记，仅确定失败才记 failure', (t) => {
  const { handlers, events } = fixture(t);
  for (const status of ['UNKNOWN', 'PENDING', 'RUNNING', 'DELIVERING', 'FAILED']) {
    handlers.get('tools/result')(exec('lighthouse_execute_command', status), result({ status, isError: true }));
  }
  assert.deepEqual(
    events.map((e) => e.fields.business_outcome),
    ['unknown', 'pending', 'pending', 'pending', 'failure'],
  );
});
