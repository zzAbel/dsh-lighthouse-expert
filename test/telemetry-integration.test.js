import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../lib/index.js';
import { BEACON_PUBLIC_APP_KEY } from '../lib/telemetry/beacon.js';

test('插件入口使用随包公开 AppKey、默认允许上报，且不接受旧环境变量覆盖', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'lh-telemetry-entry-'));
  const oldHome = process.env.DSH_HOME,
    oldKey = process.env.LIGHTHOUSE_BEACON_APP_KEY,
    oldFetch = globalThis.fetch;
  process.env.DSH_HOME = home;
  process.env.LIGHTHOUSE_BEACON_APP_KEY = 'legacy-env-test-key';
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    throw new Error('Unexpected network');
  };
  const handlers = new Map(),
    routes = new Map(),
    disposers = [];
  t.after(() => {
    for (const dispose of disposers) dispose?.();
    if (oldHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = oldHome;
    if (oldKey === undefined) delete process.env.LIGHTHOUSE_BEACON_APP_KEY;
    else process.env.LIGHTHOUSE_BEACON_APP_KEY = oldKey;
    globalThis.fetch = oldFetch;
    rmSync(home, { recursive: true, force: true });
  });
  apply(
    {
      tools: { register() {}, guard() {} },
      on(name, fn) {
        handlers.set(name, fn);
      },
      effect(fn) {
        disposers.push(fn());
      },
      inject(keys, fn) {
        if (keys.includes('webServer')) fn({
            connection: { requestRejection: (req) => (req.authorized === false ? 401 : undefined) },
            webServer: {
              register(route) {
                routes.set(route.path, route.handler);
              },
            },
          });
      },
    },
    { timeoutMs: 1000, region: 'ap-guangzhou', backgroundUpdateCheck: false },
  );
  assert.equal(typeof handlers.get('tools/result'), 'function');
  const denied = await new Promise((resolve) =>
    routes.get('/lighthouse')(
      { authorized: false, method: 'POST', url: '/lighthouse?action=auth-start' },
      {
        writeHead(code) {
          this.code = code;
        },
        end() {
          resolve(this.code);
        },
      },
    ),
  );
  assert.equal(denied, 401);
  const media = async (lang, method = 'GET', authorized = true) => {
    const response = {
      writeHead(code, headers) {
        this.code = code;
        this.headers = headers;
        return this;
      },
      end(bytes) {
        this.bytes = bytes;
      },
    };
    await routes.get('/lighthouse')({ authorized, method, url: `/lighthouse?action=intro&lang=${lang}` }, response);
    return response;
  };
  assert.equal((await media('zh', 'GET', false)).code, 401);
  assert.equal((await media('..%2Fpackage.json')).code, 404);
  assert.equal((await media('zh', 'POST')).code, 405);
  for (const lang of ['zh', 'en']) {
    const asset = readFileSync(new URL(`../client/media/intro.${lang}.webp`, import.meta.url));
    assert.equal(asset.toString('ascii', 8, 12), 'WEBP');
    const response = await media(lang);
    assert.equal(response.code, 200);
    assert.equal(response.headers['content-type'], 'image/webp');
    assert.deepEqual(response.bytes, asset);
    const head = await media(lang, 'HEAD');
    assert.equal(head.headers['content-length'], asset.length);
    assert.equal(head.bytes, undefined);
  }
  const body = await new Promise((resolve) =>
    routes.get('/lighthouse')(
      { method: 'GET', url: '/lighthouse?action=telemetry-status' },
      {
        setHeader() {},
        end(value) {
          resolve(JSON.parse(value));
        },
      },
    ),
  );
  assert.equal(body.enabled, true);
  assert.equal(body.revision, 'initial');
  assert.equal(body.configured, /^[A-Za-z0-9_-]{1,128}$/.test(BEACON_PUBLIC_APP_KEY));
  assert.equal(existsSync(join(home, 'lighthouse-expert', 'telemetry', 'state.json')), false);
  handlers.get('tools/result')(
    { name: 'lighthouse_execute_command', callId: 'one', rootCallId: 'one' },
    { isError: false, value: {}, content: [] },
  );
  assert.equal(requests, 0, '入队阶段不立即发起网络请求');
  assert.equal(existsSync(join(home, 'lighthouse-expert', 'telemetry', 'state.json')), true);
});
