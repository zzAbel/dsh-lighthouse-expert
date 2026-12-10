import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
const file = new URL('../lib/cloud-core/runtime.js', import.meta.url);
const api = existsSync(file) ? await import(file.href) : {};
function runtime(transport, readonly = false) {
  return new api.CloudRuntime({
    credentials: { resolve: async () => ({ secretId: 'id', secretKey: 'key' }) },
    transport,
    region: 'ap-guangzhou',
    readonly,
    timeoutMs: 20000,
  });
}
test('unlisted API names cannot invoke transport or credential resolution', async () => {
  assert.equal(typeof api.CloudRuntime, 'function');
  let calls = 0;
  const rt = runtime(async () => {
    calls++;
    return {};
  });
  await assert.rejects(() => rt.call('delete_instances', {}), /UNSUPPORTED_CAPABILITY/);
  assert.equal(calls, 0);
});
test('read-only accounts refuse writes and unknown parameters fail closed', async () => {
  let calls = 0;
  const rt = runtime(async () => {
    calls++;
    return {};
  }, true);
  await assert.rejects(
    () => rt.call('start_instances', { Region: 'ap-guangzhou', InstanceIds: ['lhins-test'] }),
    /READONLY_ACCOUNT/,
  );
  await assert.rejects(
    () => rt.call('describe_instances', { Region: 'ap-guangzhou', Action: 'DeleteInstances' }),
    /INVALID_PARAMETER/,
  );
  assert.equal(calls, 0);
});
test('SDK routes fixed action and version, returns structured data, and never retries writes', async () => {
  const calls = [];
  const rt = runtime(async (request) => {
    calls.push(request);
    return { RequestId: 'req-1', TotalCount: 0, InstanceSet: [] };
  });
  const value = await rt.call('describe_instances', { Region: 'ap-guangzhou', Limit: 100 });
  assert.equal(calls[0].action, 'DescribeInstances');
  assert.equal(calls[0].service, 'lighthouse');
  assert.equal(value.TotalCount, 0);
  const write = runtime(async () => {
    calls.push('write');
    throw new Error('private secret body');
  });
  await assert.rejects(
    () => write.call('start_instances', { Region: 'ap-guangzhou', InstanceIds: ['lhins-test'] }),
    (error) => !error.message.includes('private secret'),
  );
  assert.equal(calls.filter((x) => x === 'write').length, 1);
});
test('region enumeration validates an empty payload and uses the default transport region', async () => {
  const calls = [];
  const rt = runtime(async (request) => {
    calls.push(request);
    return { RegionSet: [{ Region: 'ap-guangzhou' }] };
  }, true);
  const value = await rt.call('describe_regions', {});
  assert.equal(value.RegionSet[0].Region, 'ap-guangzhou');
  assert.equal(calls[0].region, 'ap-guangzhou');
  assert.equal(calls[0].action, 'DescribeRegions');
  assert.deepEqual(calls[0].params, {});
  await assert.rejects(() => rt.call('describe_regions', { Region: 'ap-guangzhou' }), /INVALID_PARAMETER/);
  await assert.rejects(() => rt.call('describe_regions', { Action: 'DeleteInstances' }), /INVALID_PARAMETER/);
  assert.equal(calls.length, 1);
});
test('regional tools retain default and explicit regions and required argument checks', async () => {
  const calls = [];
  const rt = runtime(async (request) => {
    calls.push(request);
    return {};
  });
  await rt.call('describe_instances', {});
  await rt.call('describe_instances', { Region: 'ap-shanghai' });
  assert.deepEqual(
    calls.map((c) => c.region),
    ['ap-guangzhou', 'ap-shanghai'],
  );
  assert.deepEqual(
    calls.map((c) => c.params),
    [{}, {}],
  );
  await assert.rejects(() => rt.call('describe_firewall_rules', {}), /INVALID_PARAMETER/);
  assert.equal(calls.length, 2);
});
test('all six monitor metrics route through QCE/LIGHTHOUSE without extra lookups', async () => {
  const calls = [];
  const points = { DataPoints: [{ Timestamps: [1], Values: [10] }] };
  const rt = runtime(async (request) => {
    calls.push(request);
    return points;
  });
  const indicators = ['CPU利用率', '内存利用率', '公网出带宽', '公网入带宽', '磁盘利用率', '出带宽使用率'];
  const value = await rt.call('get_monitor_data', {
    Region: 'ap-shanghai',
    InstanceId: 'lhins-test',
    Indicators: indicators,
    StartTime: '2026-11-23T00:00:00Z',
    EndTime: '2026-11-23T01:00:00Z',
  });
  const metrics = calls.filter((c) => c.action === 'GetMonitorData');
  assert.equal(metrics.length, 6);
  assert.ok(metrics.every((c) => c.service === 'monitor' && c.version === '2018-07-24' && c.region === 'ap-shanghai'));
  assert.deepEqual(
    metrics.map((c) => c.params.MetricName),
    ['CpuUsage', 'MemUsage', 'LighthouseOuttraffic', 'LighthouseIntraffic', 'DiskUsage', 'LighthouseOutratio'],
  );
  for (const request of metrics) {
    assert.equal(request.params.Namespace, 'QCE/LIGHTHOUSE');
    assert.deepEqual(request.params.Instances, [{ Dimensions: [{ Name: 'InstanceId', Value: 'lhins-test' }] }]);
    assert.equal(request.params.Period, 60);
    assert.equal(request.params.StartTime, '2026-11-23T00:00:00.000Z');
    assert.equal(request.params.EndTime, '2026-11-23T01:00:00.000Z');
  }
  assert.deepEqual(
    value.metrics.map((m) => m.indicator),
    indicators,
  );
  assert.ok(value.metrics.every((m) => m.data === points));
});
test('login URL is generated locally without accessing cloud credentials', async () => {
  const rt = runtime(async () => {
    throw new Error('must not request');
  });
  const value = await rt.call('describe_instance_login_url', { Region: 'ap-guangzhou', InstanceId: 'lhins-test' });
  assert.ok(value.url.includes('instanceId=lhins-test'));
});
test('firewall writes fetch a version and expand ALL before sending the write', async () => {
  const calls = [];
  const rt = runtime(async (request) => {
    calls.push(request);
    return request.action === 'DescribeFirewallRules' ? { FirewallVersion: 9 } : { RequestId: 'req' };
  });
  await rt.call('create_firewall_rules', {
    Region: 'ap-guangzhou',
    InstanceId: 'lhins-test',
    FirewallRules: [{ Protocol: 'ALL', Port: 'ALL', CidrBlock: '0.0.0.0/0' }],
  });
  assert.equal(calls[0].action, 'DescribeFirewallRules');
  assert.equal(calls[1].params.FirewallVersion, 9);
  assert.deepEqual(
    calls[1].params.FirewallRules.map((x) => x.Protocol),
    ['TCP', 'UDP'],
  );
});
test('monitoring maps supported metrics to fixed dimensions and returns raw points', async () => {
  const calls = [];
  const rt = runtime(async (request) => {
    calls.push(request);
    return { DataPoints: [{ Timestamps: [1], Values: [10] }] };
  });
  const value = await rt.call('get_monitor_data', {
    Region: 'ap-guangzhou',
    InstanceId: 'lhins-test',
    Indicators: ['CPU利用率'],
  });
  assert.equal(calls[0].service, 'monitor');
  assert.equal(calls[0].version, '2018-07-24');
  assert.equal(api.capabilities.find((c) => c.name === 'get_monitor_data').service, 'monitor');
  assert.equal(api.capabilities.find((c) => c.name === 'get_monitor_data').version, '2018-07-24');
  assert.equal(calls[0].action, 'GetMonitorData');
  assert.equal(calls[0].params.MetricName, 'CpuUsage');
  assert.equal(calls[0].params.Namespace, 'QCE/LIGHTHOUSE');
  assert.equal(value.metrics[0].indicator, 'CPU利用率');
});
test('remote command is submitted once and its output is decoded through task polling', async () => {
  const calls = [];
  const rt = runtime(async (request) => {
    calls.push(request);
    if (request.action === 'RunCommand') return { InvocationId: 'inv-test' };
    return {
      InvocationTaskSet: [
        {
          InvocationTaskId: 'inv-task',
          TaskStatus: 'SUCCESS',
          TaskResult: { ExitCode: 0, Output: Buffer.from('ok').toString('base64') },
        },
      ],
    };
  });
  const value = await rt.call('execute_command', {
    Region: 'ap-guangzhou',
    InstanceId: 'lhins-test',
    Command: 'uptime',
    SystemType: 'linux',
  });
  assert.equal(calls[0].action, 'RunCommand');
  assert.equal(calls[1].action, 'DescribeInvocationTasks');
  // TAT accepts InvocationTaskIds / Filters only; InvocationIds is not a request field.
  assert.deepEqual(calls[1].params, { Filters: [{ Name: 'invocation-id', Values: ['inv-test'] }], HideOutput: false });
  assert.equal(Buffer.from(calls[0].params.Content, 'base64').toString(), 'uptime');
  assert.equal(value.output, 'ok');
  assert.equal(value.isError, false);
});
