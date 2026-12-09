import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import ToolsService from '@deepseek-ai/dsh-tools';
import * as plugin from '../lib/index.js';
import { checkUpdate, compareVersions } from '../lib/adapters/dsh/update-check.js';

test('plugin never exposes secret entry routes or reads external credential records, and bundles the setup skill', async () => {
  const ctx = new Context();
  ctx.provide('systemPrompt');
  ctx.set('systemPrompt', { section() {}, register() {}, add() {}, tools() {} });
  ctx.plugin(ToolsService);
  const routes = [],
    skills = [];
  ctx.provide('webServer');
  ctx.set('webServer', {
    register(r) {
      routes.push(r);
    },
  });
  ctx.provide('skills');
  ctx.set('skills', {
    register(s) {
      skills.push(s);
      return () => {};
    },
  });
  let secretReads = 0;
  ctx.provide('credentials');
  ctx.set('credentials', {
    readRecord() {
      secretReads++;
      throw new Error('must not read');
    },
  });
  const fork = ctx.plugin(plugin, { timeoutMs: 100, region: 'ap-guangzhou' });
  await new Promise((r) => setImmediate(r));
  assert.equal(
    routes.some((r) => r.path === '/lighthouse/accounts'),
    false,
  );
  assert.ok(ctx.tools.get('lighthouse_check_update'));
  assert.ok(ctx.tools.get('lighthouse_start_instances'));
  const updateSkill = skills.find((s) => s.name === 'lighthouse-plugin-update');
  assert.match(updateSkill?.content ?? '', /升级来源仅为 zzAbel\/dsh-lighthouse-expert 的 GitHub Release/);
  assert.ok(skills.some((s) => s.name === 'lighthouse-tccli-setup' && s.invocation.userInvocable === false));
  assert.equal(secretReads, 0);
  await fork.dispose();
});
const redirect = (version) => ({
  status: 302,
  url: '',
  headers: {
    get: (name) =>
      name === 'location' ? `https://github.com/zzAbel/dsh-lighthouse-expert/releases/tag/${version}` : null,
  },
});
test('official source reads the release tag redirect and compares versions', async () => {
  const source = 'https://github.com/zzAbel/dsh-lighthouse-expert/releases/latest';
  const newer = await checkUpdate(async () => redirect('v99.0.0'), source);
  assert.equal(newer.status, 'update-available');
  assert.equal(newer.candidate, '99.0.0');
  const older = await checkUpdate(async () => redirect('v0.0.1'), source);
  assert.equal(older.status, 'up-to-date');
  assert.equal(
    (await checkUpdate(async () => ({ status: 404, url: '', headers: { get: () => null } }), source)).status,
    'unavailable',
  );
  assert.equal((await checkUpdate(async () => redirect('nightly'), source)).status, 'unavailable');
  assert.equal(
    (
      await checkUpdate(async () => {
        throw new Error('offline');
      }, source)
    ).status,
    'unavailable',
  );
});
test('a followed release page still yields its tag, and a rate-limited API response stays unavailable', async () => {
  const source = 'https://github.com/zzAbel/dsh-lighthouse-expert/releases/latest';
  const followed = await checkUpdate(
    async () => ({
      status: 200,
      url: 'https://github.com/zzAbel/dsh-lighthouse-expert/releases/tag/v99.0.0',
      headers: { get: () => null },
    }),
    source,
  );
  assert.equal(followed.status, 'update-available');
  const limited = await checkUpdate(async () => ({ status: 403, url: '', headers: { get: () => null } }), source);
  assert.equal(limited.status, 'unavailable');
  assert.match(limited.reason, /403/);
});
test('version comparison follows semver including prerelease order', () => {
  assert.ok(compareVersions('0.6.0-rc.8', '0.6.0-rc.7') > 0);
  assert.ok(compareVersions('1.0.0', '1.0.0-rc.1') > 0);
  assert.ok(compareVersions('0.2.7', '0.6.0-rc.7') < 0);
  assert.ok(compareVersions('0.6.0', '0.6.0-rc.1') > 0);
  assert.equal(compareVersions('0.2.7', 'v0.2.7'), 0);
});
