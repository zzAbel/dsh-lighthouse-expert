import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import ToolsService from '@deepseek-ai/dsh-tools';
import * as plugin from '../lib/index.js';
test('real Cordis and DSH ToolsService load SDK plugin and dispose registrations', async () => {
  const ctx = new Context();
  ctx.provide('systemPrompt');
  ctx.set('systemPrompt', { section() {}, register() {}, add() {}, tools() {} });
  ctx.plugin(ToolsService);
  const fork = ctx.plugin(plugin, { timeoutMs: 20000, region: 'ap-guangzhou', readonly: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(ctx.tools.get('lighthouse_start_instances'));
  assert.ok(ctx.tools.get('lighthouse_get_monitor_data'));
  const list = ctx.tools.get('lighthouse_list_instances');
  const payload = { instances: [{ instanceId: 'lhins-test', instanceName: 'fixture' }], note: 'ap-guangzhou only' };
  const rendered = list.output
    .render({}, payload)
    .map((x) => x.text)
    .join('\n');
  assert.ok(!rendered.includes('卡片已展示'));
  assert.ok(!rendered.includes('禁止清单'));
  assert.ok(!list.description.includes('6 mainstream'));
  assert.ok(ctx.tools.get('lighthouse_describe_instances').output.presentationMeta);
  assert.deepEqual(
    ctx.tools.get('lighthouse_describe_instances').output.presentationMeta({}, { data: { InstanceSet: [] } }),
    { data: { InstanceSet: [] } },
  );
  assert.equal(ctx.tools.get('lighthouse_delete_instances'), undefined);
  const denial = ctx.tools.checkGuards({ name: 'lighthouse_start_instances', arguments: {} });
  assert.ok(denial);
  await fork.dispose();
  assert.equal(ctx.tools.get('lighthouse_start_instances'), undefined);
  const writable = ctx.plugin(plugin, { timeoutMs: 20000, region: 'ap-guangzhou', readonly: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ctx.tools.checkGuards({ name: 'lighthouse_start_instances', arguments: {} }), undefined);
  await writable.dispose();
});

test('instance tool distinguishes failed, partial and successful empty regional queries', async (t) => {
  const ctx = new Context();
  ctx.provide('systemPrompt');
  ctx.set('systemPrompt', { section() {}, register() {}, add() {}, tools() {} });
  ctx.plugin(ToolsService);
  const fork = ctx.plugin(plugin, { timeoutMs: 20000, region: 'ap-guangzhou', backgroundUpdateCheck: false });
  t.after(() => fork.dispose());
  await new Promise((resolve) => setImmediate(resolve));
  const tool = ctx.tools.get('lighthouse_list_instances');
  const render = (value) =>
    tool.output
      .render({}, value)
      .map((block) => block.text)
      .join('\n');
  const failed = { instances: [], failedRegions: ['ap-guangzhou'], regionsQueried: [] };
  assert.match(render(failed), /查询失败.*ap-guangzhou/);
  assert.doesNotMatch(render(failed), /没有查到实例|0 台/);
  const partial = { ...failed, instances: [{ instanceId: 'lhins-partial', state: 'RUNNING' }] };
  assert.match(render(partial), /结果不完整.*ap-guangzhou/);
  assert.match(render(partial), /已取得 1 台/);
  assert.match(render(partial), /不能作为地域总数/);
  assert.doesNotMatch(render(partial), /共 1 台/);
  assert.match(render({ instances: [], regionsQueried: ['ap-guangzhou'] }), /ap-guangzhou.*无实例/);
});

test('instance tool summarizes by default but preserves IDs in requested detail pages and card metadata', async (t) => {
  const ctx = new Context();
  ctx.provide('systemPrompt');
  ctx.set('systemPrompt', { section() {}, register() {}, add() {}, tools() {} });
  ctx.plugin(ToolsService);
  const fork = ctx.plugin(plugin, { timeoutMs: 20000, region: 'ap-seoul', backgroundUpdateCheck: false });
  t.after(() => fork.dispose());
  await new Promise((resolve) => setImmediate(resolve));
  const tool = ctx.tools.get('lighthouse_list_instances');
  const instances = Array.from({ length: 51 }, (_, i) => ({
    instanceId: `lhins-fixture-${i + 1}`,
    instanceName: `fixture-${i + 1}`,
    publicIp: `192.0.2.${i + 1}`,
    state: i < 31 ? 'RUNNING' : 'SHUTDOWN',
  }));
  const payload = { instances, regionsQueried: ['ap-seoul'], failedRegions: [] };
  const render = (args) =>
    tool.output
      .render(args, payload)
      .map((block) => block.text)
      .join('\n');
  assert.match(render({}), /ap-seoul.*51 台/);
  assert.match(render({}), /运行中 31 台/);
  assert.match(render({}), /已隔离 20 台/);
  assert.doesNotMatch(render({}), /lhins-fixture|192\.0\.2\./);
  assert.deepEqual(tool.output.presentationMeta({}, payload).instances, instances);
  assert.equal(tool.parameters.properties.detailPage.type, 'number');
  assert.match(render({ detailPage: 2 }), /第 2\/6 页/);
  assert.match(render({ detailPage: 2 }), /lhins-fixture-11\b/);
  assert.doesNotMatch(render({ detailPage: 2 }), /lhins-fixture-21\b/);
  assert.match(render({ detailPage: 7 }), /没有第 7 页/);
  assert.match(
    tool.output.render({ detailPage: 7 }, { ...payload, instances: [], totalCount: 51 })[0].text,
    /没有第 7 页/,
  );
  assert.doesNotMatch(render({ detailPage: 0 }), /lhins-fixture/);
});
