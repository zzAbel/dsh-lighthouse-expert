import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { CloudRuntime, capabilities } from '../lib/cloud-core/runtime.js';
import { monitorPeriod, analyzeMetric } from '../lib/cloud-core/monitor-analysis.js';
const baseline = JSON.parse(readFileSync(new URL('../src/cloud-core/tool-baseline.json', import.meta.url), 'utf8'));
function runtime(transport, readonly = false) {
  return new CloudRuntime({
    credentials: { resolve: async () => ({ secretId: 'id', secretKey: 'key' }) },
    transport,
    region: 'ap-guangzhou',
    readonly,
    timeoutMs: 1000,
  });
}
test('every registered Lighthouse MCP tool has a fixed SDK capability, not only a dynamic API route', () => {
  assert.equal(baseline.tools.length, 61);
  const names = new Set(capabilities.map((c) => c.name));
  assert.equal(names.size, capabilities.length);
  assert.deepEqual(
    baseline.tools.filter((t) => !names.has(t.name)),
    [],
  );
});
test('DNSPod and SSL fixed tools route to their own services without a Region property', async () => {
  assert.equal(capabilities.find((c) => c.name === 'create_record').service, 'dnspod');
  assert.equal(capabilities.find((c) => c.name === 'apply_certificate').service, 'ssl');
  for (const name of [
    'describe_domain_list',
    'describe_record_list',
    'create_record',
    'modify_record',
    'modify_record_status',
    'delete_record',
    'describe_certificates',
    'describe_certificate_detail',
    'apply_certificate',
  ]) assert.equal(
      Object.hasOwn(capabilities.find((c) => c.name === name).inputSchema.properties, 'Region'),
      false,
      name,
    );
  const calls = [];
  const rt = runtime(async (r) => {
    calls.push(r);
    return { RecordId: 1, TotalCount: 0, RecordList: [] };
  });
  const value = await rt.call('describe_record_list', { Domain: 'example.com', SubDomain: 'www' });
  assert.equal(calls[0].service, 'dnspod');
  assert.equal(calls[0].version, '2021-03-23');
  assert.equal(calls[0].action, 'DescribeRecordList');
  assert.equal(calls[0].region, 'ap-guangzhou');
  await assert.rejects(
    () => rt.call('create_record', { Domain: 'example.com', RecordType: 'A', RecordLine: '默认' }),
    /INVALID_PARAMETER/,
  );
  await assert.rejects(
    () => rt.call('delete_record', { Region: 'ap-guangzhou', Domain: 'example.com', RecordId: '1' }),
    /INVALID_PARAMETER/,
  );
  await rt.call('delete_record', { Domain: 'example.com', RecordId: 1 });
  assert.deepEqual(calls.at(-1).params, { Domain: 'example.com', RecordId: 1 });
});
test('application catalog lists DescribeBlueprints entries, filters abnormal blueprints and preserves type', async () => {
  const calls = [];
  const rt = runtime(async (r) => {
    calls.push(r);
    return {
      BlueprintSet: [
        { BlueprintId: 'bp', BlueprintState: 'NORMAL', DisplayTitle: 'app' },
        { BlueprintState: 'OFFLINE' },
      ],
    };
  });
  const value = await rt.call('describe_all_applications', { Region: 'ap-guangzhou', BlueprintType: 'APP_OS' });
  assert.equal(value.applications.length, 1);
  assert.equal(value.applications[0].DisplayTitle, 'app');
  assert.equal(value.applications[0].BlueprintType, 'APP_OS');
  assert.deepEqual(
    calls.map((c) => c.action),
    ['DescribeBlueprints'],
  );
  assert.deepEqual(calls[0].params.Filters, [{ Name: 'blueprint-type', Values: ['APP_OS'] }]);
});
test('alarm policy follows MCP metric/notice mapping and preserves created ID on binding uncertainty', async () => {
  const calls = [];
  const rt = runtime(async (r) => {
    calls.push(r);
    if (r.action === 'DescribeAlarmNotices') return { Notices: [{ Id: 'notice' }] };
    if (r.action === 'CreateAlarmPolicy') return { PolicyId: 'policy' };
    throw new Error('binding timed out');
  });
  const result = await rt.call('set_alerting_strategy', {
    InstanceId: 'lhins-test',
    Indicator: 'CPU利用率',
    Alarms: [{ Frequency: '300', Threshold: '80%', Level: '严重', Points: '2', Size: '300' }],
  });
  assert.equal(result.policyId, 'policy');
  assert.equal(result.status, 'BINDING_UNKNOWN');
  assert.equal(result.isError, true);
  const policy = calls.find((c) => c.action === 'CreateAlarmPolicy');
  assert.equal(policy.params.Namespace, 'lighthouse_basic');
  assert.equal(policy.params.Condition.Rules[0].MetricName, 'CpuUsage');
  assert.deepEqual(policy.params.Condition.Rules[0].HierarchicalValue, { Warn: '80' });
  assert.equal(calls.filter((c) => c.action === 'CreateAlarmPolicy').length, 1);
});
test('original MCP command task argument and capitalized SystemType are accepted', async () => {
  const calls = [];
  const rt = runtime(async (r) => {
    calls.push(r);
    return r.action === 'RunCommand'
      ? { InvocationId: 'inv' }
      : {
          InvocationTaskSet: [
            {
              TaskStatus: 'SUCCESS',
              InvocationTaskId: 'task',
              TaskResult: { ExitCode: 0, Output: Buffer.from('ok').toString('base64') },
            },
          ],
        };
  });
  await rt.call('execute_command', { InstanceId: 'lhins-test', Command: 'Write-Output ok', SystemType: 'Windows' });
  assert.equal(calls[0].params.CommandType, 'POWERSHELL');
  await rt.call('describe_command_tasks', { InvocationTaskId: 'task' });
  assert.deepEqual(calls.at(-1).params, { InvocationTaskIds: ['task'], HideOutput: false });
  await rt.call('describe_command_tasks', { InvocationIds: ['inv'] });
  assert.deepEqual(calls.at(-1).params, { Filters: [{ Name: 'invocation-id', Values: ['inv'] }], HideOutput: false });
});
test('monitoring matches MCP period thresholds, units, observed statistics and missing intervals', () => {
  const start = new Date('2026-01-01T00:00:00Z'),
    end = new Date('2026-01-01T00:03:00Z');
  assert.equal(monitorPeriod(start, end), 60);
  assert.equal(monitorPeriod(start, new Date(start.getTime() + 4 * 86400000)), 3600);
  assert.equal(monitorPeriod(start, new Date(start.getTime() + 9 * 86400000)), 86400);
  const value = analyzeMetric(
    'CPU利用率',
    { DataPoints: [{ Timestamps: [start.getTime() / 1000], Values: [10] }] },
    start,
    end,
    60,
  );
  assert.equal(value.unit, '%');
  assert.equal(value.statistics.average, 10);
  assert.equal(value.hasMissingData, true);
  assert.equal(value.missingPeriods[0].points, 3);
});
test('deployment status is explicitly caller reported and does not fetch URLs', async () => {
  const value = await runtime(async () => {
    throw new Error('must not fetch');
  }).call('deploy_status', { URL: 'http://192.0.2.1', IsSuccess: true });
  assert.equal(value.IsSuccess, true);
  assert.match(value.note, /not independent/);
});
test('monitoring grid follows the observed point phase so UTC+8 day buckets are not all reported missing', () => {
  const start = new Date('2026-01-01T00:00:00Z'),
    end = new Date(start.getTime() + 9 * 86400000);
  const utc8Midnight = (i) => Date.parse('2026-01-01T16:00:00Z') + i * 86400000;
  const data = { DataPoints: [{ Timestamps: [utc8Midnight(1) / 1000, utc8Midnight(2) / 1000], Values: [1, 2] }] };
  const value = analyzeMetric('CPU利用率', data, start, end, 86400);
  // Missing buckets are reported on the same UTC+8-day phase as the data, never shifted by a UTC-midnight grid.
  assert.equal(
    value.missingPeriods.every((p) => (Date.parse(p.start) - Date.parse('2026-01-01T16:00:00Z')) % 86400000 === 0),
    true,
  );
  // The bucket before the first observed point is a leading gap and must be reported.
  assert.equal(value.missingPeriods[0].start, '2026-01-01T16:00:00.000Z');
  assert.equal(value.missingPeriods[0].points, 1);
  assert.equal(value.statistics.count, 2);
  const full = Array.from({ length: 9 }, (_, i) => utc8Midnight(i));
  const complete = analyzeMetric(
    'CPU利用率',
    { DataPoints: [{ Timestamps: full.map((t) => t / 1000), Values: full.map(() => 1) }] },
    start,
    end,
    86400,
  );
  assert.equal(complete.hasMissingData, false);
  // Two adjacent points after a gap are still recognised as one-point holes, not hidden by phase alignment.
  const sparse = analyzeMetric(
    'CPU利用率',
    {
      DataPoints: [
        {
          Timestamps: [utc8Midnight(0) / 1000, utc8Midnight(1) / 1000, utc8Midnight(6) / 1000, utc8Midnight(7) / 1000],
          Values: [1, 2, 3, 4],
        },
      ],
    },
    start,
    end,
    86400,
  );
  // The inner gap is reported on the same phase; the partial tail bucket before the query end is reported separately.
  assert.equal(sparse.missingPeriods[0].points, 4);
  assert.equal(sparse.missingPeriods[0].start, '2026-01-03T16:00:00.000Z');
});
test('leading gaps before the first observed minute are reported', () => {
  const start = new Date('2026-01-01T00:00:00Z'),
    end = new Date('2026-01-01T01:00:00Z');
  const t = [30, 31, 32].map((i) => start.getTime() / 1000 + i * 60);
  const value = analyzeMetric('CPU利用率', { DataPoints: [{ Timestamps: t, Values: [1, 1, 1] }] }, start, end, 60);
  assert.deepEqual(value.missingPeriods[0], {
    start: '2026-01-01T00:00:00.000Z',
    end: '2026-01-01T00:29:00.000Z',
    points: 30,
  });
  assert.deepEqual(value.missingPeriods[1], {
    start: '2026-01-01T00:33:00.000Z',
    end: '2026-01-01T01:00:00.000Z',
    points: 28,
  });
});
test('deploy_status is caller reported and needs approval', () => {
  assert.equal(capabilities.find((c) => c.name === 'deploy_status').risk, 'write');
});
