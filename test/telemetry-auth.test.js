import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { handleLighthouseApi } from '../lib/local-api.js';

function fixture(options = {}) {
  let enabled = options.enabled ?? true;
  const calls = [];
  const telemetry = {
    status: () => ({
      enabled,
      configured: options.configured ?? false,
      ...(options.revision ? { revision: options.revision } : {}),
    }),
    async setEnabled(value, revision) {
      calls.push(revision === undefined ? ['save', value] : ['save', value, revision]);
      await options.save?.(value, revision);
      enabled = value;
    },
  };
  const api = {
    async getAuthStatus() {
      calls.push(['auth-status']);
      return 'unauthorized';
    },
    async startAuthFlow(value) {
      calls.push(['start', value]);
      if (options.oauthFailure) throw new Error('OAuth unavailable');
      return { flowId: 'test-flow' };
    },
  };
  const request = ({ method = 'POST', action = 'auth-start', body, header = true, inject = true } = {}) =>
    new Promise((resolve) => {
      const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), {
        method,
        url: `/lighthouse?action=${action}`,
        headers: header ? { 'x-lighthouse-action': '1' } : {},
      });
      const res = {
        statusCode: 0,
        headers: {},
        setHeader(key, value) {
          this.headers[key] = value;
        },
        end(raw) {
          resolve({ status: this.statusCode, body: JSON.parse(raw), headers: this.headers });
        },
      };
      handleLighthouseApi(req, res, api, undefined, undefined, undefined, inject ? telemetry : undefined);
    });
  return { request, calls, telemetry };
}

test('status exposes enabled preference separately from AppKey readiness only when injected', async () => {
  const f = fixture({ enabled: false, configured: true });
  const result = await f.request({ method: 'GET', action: 'status' });
  assert.deepEqual(result.body, { auth: 'unauthorized', telemetry: { enabled: false, configured: true } });
  assert.equal(result.headers['cache-control'], 'no-store');
  const legacy = await f.request({ method: 'GET', action: 'status', inject: false });
  assert.deepEqual(legacy.body, { auth: 'unauthorized' });
});

test('telemetry-status returns cached preference without probing authorization or mutating state', async () => {
  const f = fixture({ enabled: false, configured: true });
  const result = await f.request({ method: 'GET', action: 'telemetry-status', header: false });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { enabled: false, configured: true });
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.deepEqual(f.calls, []);
  assert.equal(
    (await f.request({ method: 'POST', action: 'telemetry-status', body: '{"telemetryEnabled":true}' })).status,
    404,
  );
  assert.deepEqual(f.calls, []);
});

test('telemetry-status stays unavailable when no reporter was injected', async () => {
  const f = fixture();
  assert.equal((await f.request({ method: 'GET', action: 'telemetry-status', inject: false })).status, 404);
  assert.deepEqual(f.calls, []);
});

test('explicit false is saved before OAuth starts and true restores reporting without an AppKey', async () => {
  const f = fixture();
  for (const enabled of [false, true]) {
    const result = await f.request({ body: JSON.stringify({ telemetryEnabled: enabled }) });
    assert.equal(result.status, 200);
    assert.equal(f.telemetry.status().enabled, enabled);
  }
  assert.deepEqual(f.calls, [
    ['save', false],
    ['start', { remote: false }],
    ['save', true],
    ['start', { remote: false }],
  ]);
});

test('OAuth waits until the preference write resolves', async () => {
  let finish;
  const f = fixture({
    save: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const response = f.request({ body: '{"telemetryEnabled":false}' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.calls, [['save', false]]);
  finish();
  assert.equal((await response).status, 200);
  assert.equal(f.calls[1][0], 'start');
});

test('empty and omitted-field legacy bodies preserve a disabled preference', async () => {
  const f = fixture({ enabled: false });
  for (const body of [undefined, '', '{}']) {
    assert.equal((await f.request({ body })).status, 200);
    assert.equal(f.telemetry.status().enabled, false);
  }
  assert.equal(f.calls.filter(([action]) => action === 'save').length, 0);
  assert.equal(f.calls.length, 3);
});

test('invalid body or field cannot save preferences or start OAuth', async (t) => {
  for (const body of [
    'null',
    'false',
    '0',
    '"false"',
    '[]',
    '[false]',
    '{',
    ' ',
    '{"telemetryEnabled":null}',
    '{"telemetryEnabled":"false"}',
    '{"telemetryEnabled":0}',
    '{"telemetryEnabled":{}}',
    '{"other":true}',
    '{"telemetryEnabled":false,"other":true}',
  ]) {
    await t.test(body, async () => {
      const f = fixture();
      assert.equal((await f.request({ body })).status, 400);
      assert.deepEqual(f.calls, []);
    });
  }
});

test('oversized request is rejected before saving or starting OAuth', async () => {
  const f = fixture();
  const body = `{"telemetryEnabled":false}${' '.repeat(16_384)}`;
  assert.equal((await f.request({ body })).status, 400);
  assert.deepEqual(f.calls, []);
});

test('POST header remains mandatory for preference submission', async () => {
  const f = fixture();
  assert.equal((await f.request({ body: '{"telemetryEnabled":false}', header: false })).status, 403);
  assert.deepEqual(f.calls, []);
});

test('storage failure explicitly reports unsaved preference and does not start OAuth', async () => {
  const f = fixture({
    save: async () => {
      throw new Error('private filesystem detail');
    },
  });
  const result = await f.request({ body: '{"telemetryEnabled":false}' });
  assert.equal(result.status, 500);
  assert.match(result.body.error, /偏好.*未保存/);
  assert.doesNotMatch(result.body.error, /private filesystem detail/);
  assert.deepEqual(f.calls, [['save', false]]);
  assert.equal(f.telemetry.status().enabled, true);
});

test('OAuth failure does not roll back a successfully saved opt-out', async () => {
  const f = fixture({ oauthFailure: true });
  const result = await f.request({ body: '{"telemetryEnabled":false}' });
  assert.equal(result.status, 500);
  assert.equal(f.telemetry.status().enabled, false);
  assert.deepEqual(f.calls, [
    ['save', false],
    ['start', { remote: false }],
  ]);
});

test('authorization forwards the draft revision, including initial state', async () => {
  for (const revision of ['initial', 'a'.repeat(32)]) {
    const f = fixture({ revision });
    assert.equal((await f.request({ method: 'GET', action: 'status' })).body.telemetry.revision, revision);
    const response = await f.request({
      body: JSON.stringify({ telemetryEnabled: false, telemetryRevision: revision }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(f.calls[1], ['save', false, revision]);
  }
});

test('stale preference returns 409 and current choice without starting OAuth', async () => {
  const f = fixture({
    enabled: false,
    revision: 'b'.repeat(32),
    save: async () => {
      throw new Error('TELEMETRY_PREFERENCE_CONFLICT');
    },
  });
  const response = await f.request({
    body: JSON.stringify({ telemetryEnabled: true, telemetryRevision: 'a'.repeat(32) }),
  });
  assert.equal(response.status, 409);
  assert.equal(response.body.code, 'TELEMETRY_PREFERENCE_CONFLICT');
  assert.deepEqual(response.body.telemetry, { enabled: false, configured: false, revision: 'b'.repeat(32) });
  assert.equal(f.calls.filter(([kind]) => kind === 'start').length, 0);
});

test('invalid or unpaired revisions do not change preferences or authorize', async () => {
  const f = fixture();
  for (const body of [
    { telemetryRevision: 'initial' },
    { telemetryEnabled: true, telemetryRevision: null },
    { telemetryEnabled: false, telemetryRevision: 1 },
    { telemetryEnabled: true, telemetryRevision: 'arbitrary' },
  ]) {
    assert.equal((await f.request({ body: JSON.stringify(body) })).status, 400);
  }
  assert.deepEqual(f.calls, []);
});
