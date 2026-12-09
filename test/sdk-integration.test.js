import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply } from '../lib/index.js';
test('TCCLI host registers its fixed tools before login and rejects writes via readonly guard', async (t) => {
  const tools = new Map(),
    events = new Map(),
    guards = [],
    effects = [],
    disposers = [];
  t.after(async () => {
    for (const dispose of disposers.reverse()) await dispose();
  });
  const ctx = {
    tools: {
      register(t) {
        tools.set(t.name, t);
      },
      guard(fn) {
        guards.push(fn);
      },
    },
    on(name, fn) {
      events.set(name, fn);
    },
    inject() {},
    effect(fn, label) {
      effects.push(label);
      disposers.push(fn());
    },
  };
  apply(ctx, { timeoutMs: 20000, region: 'ap-guangzhou', readonly: true, backgroundUpdateCheck: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(tools.has('lighthouse_start_instances'));
  assert.ok(!tools.has('lighthouse_delete_instances'));
  assert.ok(tools.has('lighthouse_describe_instances'));
  assert.ok(tools.has('lighthouse_auth_status'));
  assert.deepEqual(effects, ['lighthouse-telemetry', 'lighthouse-tccli', 'lighthouse-update-check']);
  assert.equal(typeof events.get('tools/execute'), 'function');
  assert.equal(typeof events.get('tools/result'), 'function');
  assert.ok(guards.length);
  assert.ok(guards.some((guard) => guard({ name: 'lighthouse_start_instances', arguments: {} })));
  const decision = await events.get('tools/pre-execute')(
    { name: 'lighthouse_start_instances', arguments: {} },
    async () => ({ kind: 'allow' }),
  );
  assert.equal(decision.kind, 'deny');
});
