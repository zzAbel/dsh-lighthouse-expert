import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import * as plugin from '../lib/index.js';
test('first install uses OAuth + local SDK with writes routed to approval', () => {
  const config = plugin.Config({});
  assert.equal('backend' in config, false);
  assert.equal(config.readonly, false);
  assert.equal(config.region, 'ap-guangzhou');
});
test('readonly remains an honored override', () => {
  assert.equal(plugin.Config({ readonly: true }).readonly, true);
});
test('legacy backend and credential keys cannot select another execution path', () => {
  for (const legacy of [
    { backend: 'bridge' },
    { backend: 'mock' },
    { backend: 'hybrid' },
    { credentialSource: 'store', tccliProfile: 'x', accountId: 'x' },
  ]) {
    assert.doesNotThrow(() => plugin.Config(legacy));
  }
  const entry = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
  assert.doesNotMatch(entry, /config\.backend|createBridgeBackend|createMockBackend/);
  for (const removed of ['bridge.js', 'mock.js']) assert.equal(existsSync(new URL(`../lib/api/${removed}`, import.meta.url)), false, removed);
});
