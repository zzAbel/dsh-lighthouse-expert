import assert from 'node:assert/strict';
import { test } from 'node:test';

const runtimeUrl = new URL('../lib/cloud-core/runtime.js', import.meta.url).href;

const oneHour = { StartTime: '2026-12-09T08:00:00+08:00', EndTime: '2026-12-09T09:00:00+08:00' };
const point = { DataPoints: [{ Timestamps: [Date.parse('2026-12-09T00:30:00Z')], Values: [12.5] }] };

test('单个指标参数被拒时按指标隔离，其余指标仍返回数据', async () => {
  const { CloudRuntime } = await import(runtimeUrl);
  const calls = [];
  const runtime = new CloudRuntime({
    transport: async (request) => {
      calls.push(request);
      if (request.params.MetricName === 'LighthouseOutratio') {
        throw Object.assign(new Error('CLOUD_API_InvalidParameterValue'), { code: 'InvalidParameterValue' });
      }
      return point;
    },
    region: 'ap-guangzhou',
    readonly: true,
    timeoutMs: 20000,
  });
  const result = await runtime.call('get_monitor_data', {
    InstanceId: 'lhins-test',
    Indicators: ['CPU利用率', '公网出带宽', '出带宽使用率'],
    ...oneHour,
  });
  assert.deepEqual(
    calls.map((call) => `${call.params.MetricName}@${call.params.Namespace}@${call.params.Period}`),
    ['CpuUsage@QCE/LIGHTHOUSE@60', 'LighthouseOuttraffic@QCE/LIGHTHOUSE@60', 'LighthouseOutratio@QCE/LIGHTHOUSE@60'],
  );
  assert.deepEqual(
    result.metrics.map((metric) => metric.indicator),
    ['CPU利用率', '公网出带宽'],
  );
  assert.deepEqual(
    result.failures.map((failure) => failure.indicator),
    ['出带宽使用率'],
  );
  assert.equal(result.failures[0].code, 'InvalidParameterValue');
  assert.match(result.note, /出带宽使用率/);
});

test('鉴权类错误仍然整体抛出，不被按指标吞掉', async () => {
  const { CloudRuntime } = await import(runtimeUrl);
  const calls = [];
  const runtime = new CloudRuntime({
    transport: async (request) => {
      calls.push(request);
      throw Object.assign(new Error('CLOUD_API_AuthFailure'), { code: 'AuthFailure' });
    },
    region: 'ap-guangzhou',
    readonly: true,
    timeoutMs: 20000,
  });
  await assert.rejects(
    () => runtime.call('get_monitor_data', { InstanceId: 'lhins-test', Indicators: ['公网出带宽'], ...oneHour }),
    /CLOUD_API_AuthFailure/,
  );
  assert.equal(calls.length, 1);
});

test('按指标收窄统计周期，超出可查跨度时给出结构化失败', async () => {
  const { CloudRuntime } = await import(runtimeUrl);
  const calls = [];
  const runtime = new CloudRuntime({
    transport: async (request) => {
      calls.push(request);
      return point;
    },
    region: 'ap-guangzhou',
    readonly: true,
    timeoutMs: 20000,
  });
  const result = await runtime.call('get_monitor_data', {
    InstanceId: 'lhins-test',
    Indicators: ['CPU利用率', '内存利用率'],
    StartTime: '2026-11-01T00:00:00+08:00',
    EndTime: '2026-12-01T00:00:00+08:00',
  });
  const cpu = result.failures.find((failure) => failure.indicator === 'CPU利用率');
  assert.equal(cpu.code, 'UNSUPPORTED_TIME_RANGE');
  assert.match(cpu.hint, /300s/);
  const memory = calls.find((call) => call.params.MetricName === 'MemUsage');
  assert.equal(memory.params.Period, 86400);
  assert.deepEqual(
    result.metrics.map((metric) => metric.indicator),
    ['内存利用率'],
  );
});
