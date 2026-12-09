import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTccliBackend } from '../lib/adapters/dsh/tccli-backend.js';

const config = { timeoutMs: 20000, region: 'ap-guangzhou' };
const auth = {
  getAuthStatus: async () => 'authorized',
  startAuthFlow: async () => ({ flowId: 'x', authorizeUrl: null }),
  pollAuthFlow: async () => ({ status: 'pending' }),
  cancelAuthFlow: async () => {},
  revokeAuth: async () => {},
  transport: async () => ({}),
  stop() {},
};

test('instance query paginates structured results and reports region failures', async () => {
  const calls = [];
  const runtime = {
    async call(name, args) {
      calls.push(args);
      if (args.Region === 'ap-beijing') throw new Error('CLOUD_API_FAILED');
      return {
        TotalCount: 2,
        InstanceSet: [{ InstanceId: `lhins-${args.Offset}`, InstanceName: 'example', InstanceState: 'RUNNING' }],
      };
    },
  };
  const backend = createTccliBackend(config, auth, false, runtime);
  const r = await backend.listInstances('ap-guangzhou');
  assert.equal(r.instances.length, 2);
  assert.equal(r.totalCount, 2, 'the service returns the same regional total on every page');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].Offset, 1);
  const failed = await backend.listInstances('ap-beijing');
  assert.ok(failed.note.includes('failed'));
  assert.equal(failed.regionsQueried.length, 0);
  assert.deepEqual(failed.failedRegions, ['ap-beijing']);
  assert.deepEqual(r.failedRegions, []);
});

test('detail page requests only that cloud page with the matching Offset and Limit', async () => {
  const calls = [];
  const rows = Array.from({ length: 51 }, (_, i) => ({
    InstanceId: `lhins-${i}`,
    InstanceName: `inst-${i}`,
    InstanceState: 'RUNNING',
  }));
  const runtime = {
    async call(_name, args) {
      calls.push({ Offset: args.Offset, Limit: args.Limit });
      return { TotalCount: rows.length, InstanceSet: rows.slice(args.Offset, args.Offset + args.Limit) };
    },
  };
  const backend = createTccliBackend(config, auth, false, runtime);

  const first = await backend.listInstances('ap-seoul', undefined, 1);
  assert.deepEqual(calls.at(-1), { Offset: 0, Limit: 10 }, '首页 Offset 必须为 0');
  assert.equal(first.instances.length, 10);
  assert.equal(first.totalCount, 51);
  assert.equal(first.instances[0].instanceId, 'lhins-0');

  calls.length = 0;
  const second = await backend.listInstances('ap-seoul', undefined, 2);
  assert.deepEqual(calls, [{ Offset: 10, Limit: 10 }], '第二页必须只取一次 Offset 10');
  assert.equal(second.instances[0].instanceId, 'lhins-10', '第二页不能与首页重复');
  assert.equal(second.totalCount, 51, '总页数依据 TotalCount 而非本页条数');

  const last = await backend.listInstances('ap-seoul', undefined, 6);
  assert.deepEqual(calls.at(-1), { Offset: 50, Limit: 10 });
  assert.equal(last.instances.length, 1);

  const beyond = await backend.listInstances('ap-seoul', undefined, 7);
  assert.deepEqual(calls.at(-1), { Offset: 60, Limit: 10 });
  assert.equal(beyond.instances.length, 0, '越界页返回空结果而不是回退到首页');
  assert.equal(beyond.totalCount, 51);
  assert.match(beyond.note, /Paged results follow the cloud order/);
});

test('non-positive or fractional pages fall back to the full listing', async () => {
  const calls = [];
  const runtime = {
    async call(_name, args) {
      calls.push({ Offset: args.Offset, Limit: args.Limit });
      return {
        TotalCount: 3,
        InstanceSet: [{ InstanceId: 'lhins-a' }, { InstanceId: 'lhins-b' }, { InstanceId: 'lhins-c' }],
      };
    },
  };
  const backend = createTccliBackend(config, auth, false, runtime);
  for (const page of [0, -1, 1.5, Number.NaN, undefined]) {
    calls.length = 0;
    const r = await backend.listInstances('ap-guangzhou', undefined, page);
    assert.deepEqual(calls[0], { Offset: 0, Limit: 100 }, `page=${page} 应走全量模式`);
    assert.equal(r.instances.length, 3);
    assert.equal(r.totalCount, 3);
  }
});

test('paged results deduplicate by instance ID and keep region failures visible', async () => {
  const runtime = {
    async call(_name, args) {
      if (args.Region === 'ap-beijing') throw new Error('CLOUD_API_FAILED');
      return { TotalCount: 2, InstanceSet: [{ InstanceId: 'lhins-x' }, { InstanceId: 'lhins-x' }] };
    },
  };
  const backend = createTccliBackend(config, auth, false, runtime);
  const ok = await backend.listInstances('ap-guangzhou', undefined, 1);
  assert.equal(ok.instances.length, 1, '同一页内的重复实例只保留一条');
  const failed = await backend.listInstances('ap-beijing', undefined, 1);
  assert.deepEqual(failed.failedRegions, ['ap-beijing']);
  assert.deepEqual(failed.instances, []);
});

test('tool catalog is fixed and authorization methods come from TCCLI', async () => {
  const backend = createTccliBackend(config, auth, false, {});
  const tools = await backend.listCloudTools();
  assert.ok(tools.some((t) => t.name === 'start_instances' && t.interactionType === 'accept'));
  assert.ok(!tools.some((t) => t.name === 'delete_instances'));
  assert.equal(backend.startAuthFlow, auth.startAuthFlow);
  assert.equal(backend.cancelAuthFlow, auth.cancelAuthFlow);
});

test('readonly runtime refuses writes before reaching TCCLI', async () => {
  let transported = 0;
  const backend = createTccliBackend(
    config,
    {
      ...auth,
      transport: async () => {
        transported++;
        return {};
      },
    },
    true,
  );
  await assert.rejects(backend.callCloudTool('start_instances', { InstanceIds: ['lhins-test'] }), /READONLY_ACCOUNT/);
  assert.equal(transported, 0);
});
