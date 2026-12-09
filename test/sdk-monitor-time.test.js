import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';

const runtimeUrl = new URL('../lib/cloud-core/runtime.js', import.meta.url).href;
for (const timezone of ['UTC', 'Asia/Shanghai', 'America/Los_Angeles']) {
  test(`monitor time parsing is explicit and validated in ${timezone}`, () => {
    const script = `
      import assert from 'node:assert/strict';
      import { CloudRuntime } from ${JSON.stringify(runtimeUrl)};
      const calls = [];
      const runtime = new CloudRuntime({ transport: async request => { calls.push(request); return {} }, region:'ap-guangzhou', readonly:true, timeoutMs:20000 });
      const base = {InstanceId:'lhins-test',Indicators:['CPU利用率']};
      for (const [start,end] of [
        ['2026-11-23 07:39:08','2026-11-23 08:39:08'],
        ['2026-11-23T07:39:08','2026-11-23T08:39:08'],
        ['2026-11-23T07:39:08Z','2026-11-23T08:39:08Z'],
        ['2026-11-23T15:39:08+08:00','2026-11-23T16:39:08+08:00'],
        ['2026-11-22T23:39:08-08:00','2026-11-23T00:39:08-08:00']
      ]) {
        await runtime.call('get_monitor_data',{...base,StartTime:start,EndTime:end});
        assert.equal(calls.at(-1).params.StartTime,'2026-11-23T07:39:08.000Z');
        assert.equal(calls.at(-1).params.EndTime,'2026-11-23T08:39:08.000Z');
      }
      await runtime.call('get_monitor_data',{...base,StartTime:'2024-02-29T23:59:59.123Z',EndTime:'2024-03-01T00:59:59.123Z'});
      assert.equal(calls.at(-1).params.StartTime,'2024-02-29T23:59:59.123Z');
      await runtime.call('get_monitor_data',{...base,EndTime:'2026-11-23 08:39:08'});
      assert.equal(calls.at(-1).params.StartTime,'2026-11-23T02:39:08.000Z');
      const before = calls.length;
      for (const invalid of ['2026-02-29T07:39:08Z','2026-11-31 07:39:08','2026-13-23T07:39:08Z','2026-11-23T24:00:00Z','2026-11-23T07:60:00Z','2026-11-23T07:39:08+24:00','2026-11-23','11/23/2026 07:39:08','garbage']) {
        await assert.rejects(() => runtime.call('get_monitor_data',{...base,StartTime:invalid,EndTime:'2026-11-23T08:39:08Z'}),/INVALID_TIME_FORMAT/);
        await assert.rejects(() => runtime.call('get_monitor_data',{...base,StartTime:'2026-11-23T07:39:08Z',EndTime:invalid}),/INVALID_TIME_FORMAT/);
      }
      await assert.rejects(() => runtime.call('get_monitor_data',{...base,StartTime:'2026-11-23T08:39:08Z',EndTime:'2026-11-23T07:39:08Z'}),/INVALID_TIME_RANGE/);
      await assert.rejects(() => runtime.call('get_monitor_data',{...base,StartTime:'2026-10-01T07:39:08Z',EndTime:'2026-11-23T08:39:08Z'}),/INVALID_TIME_RANGE/);
      assert.equal(calls.length,before);
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, TZ: timezone },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });
}
