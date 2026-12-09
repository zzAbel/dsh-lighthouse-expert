import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import ToolsService from '@deepseek-ai/dsh-tools';
import * as plugin from '../lib/index.js';

async function fixture(config) {
  const ctx = new Context();
  ctx.provide('systemPrompt');
  ctx.set('systemPrompt', { section() {}, register() {}, add() {}, tools() {} });
  ctx.plugin(ToolsService);
  const fork = ctx.plugin(plugin, { timeoutMs: 500, region: 'ap-guangzhou', ...config });
  await new Promise((r) => setImmediate(r));
  return { ctx, fork };
}
const gate = (ctx, exec, next = { kind: 'allow' }) =>
  ctx.waterfall(ctx.tools, 'tools/pre-execute', exec, () => Promise.resolve(next));

test('write approval shows the real region, target and parameters instead of the configured region', async () => {
  const { ctx, fork } = await fixture({});
  const exec = {
    name: 'lighthouse_delete_firewall_rules',
    arguments: { Region: 'ap-beijing', InstanceId: 'lhins-a', FirewallRuleIds: ['r1'] },
    signal: new AbortController().signal,
  };
  const decision = await gate(ctx, exec);
  assert.equal(decision.kind, 'ask');
  assert.match(decision.reason, /ap-beijing/);
  assert.doesNotMatch(decision.reason, /ap-guangzhou/);
  assert.match(decision.reason, /lhins-a/);
  assert.match(decision.reason, /FirewallRuleIds/);
  const secret = await gate(ctx, {
    name: 'lighthouse_execute_command',
    arguments: { InstanceId: 'lhins-a', Command: 'uptime', token: 'must-not-leak' },
    signal: exec.signal,
  });
  assert.doesNotMatch(secret.reason, /must-not-leak/);
  await fork.dispose();
});

test('read calls are not turned into approval requests', async () => {
  const { ctx, fork } = await fixture({});
  const decision = await gate(ctx, {
    name: 'lighthouse_describe_instances',
    arguments: {},
    signal: new AbortController().signal,
  });
  assert.equal(decision.kind, 'allow');
  await fork.dispose();
});

test('readonly refuses writes in both the pre-execute policy and the tools guard', async () => {
  const { ctx, fork } = await fixture({ readonly: true });
  const exec = {
    name: 'lighthouse_start_instances',
    arguments: { InstanceIds: ['lhins-a'] },
    signal: new AbortController().signal,
  };
  const denied = await gate(ctx, exec);
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.info?.code, 'READONLY_ACCOUNT');
  assert.equal(ctx.tools.checkGuards(exec)?.info?.code, 'READONLY_ACCOUNT');
  assert.equal(
    ctx.tools.checkGuards({ name: 'lighthouse_describe_instances', arguments: {}, signal: exec.signal }),
    undefined,
  );
  await fork.dispose();
});
