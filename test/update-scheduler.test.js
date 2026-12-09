import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as updates from '../lib/adapters/dsh/update-check.js';

const DAY = 24 * 60 * 60 * 1000;
const CURRENT = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const RESULT = { current: CURRENT, status: 'update-available', candidate: '0.7.0', reason: 'New release' };

async function fixture(t, overrides = {}) {
  const home = await mkdtemp(join(tmpdir(), 'lighthouse-update-'));
  const statePath = join(home, 'update-check.json');
  let time = 1_800_000_000_000;
  let calls = 0;
  const timers = new Map();
  const warnings = [];
  const instances = [];
  const options = {
    statePath,
    now: () => time,
    random: () => 0,
    schedule(callback, delay) {
      const token = {};
      timers.set(token, { callback, at: time + delay });
      return () => timers.delete(token);
    },
    warn: (message) => warnings.push(message),
    check: async () => {
      calls += 1;
      return RESULT;
    },
    ...overrides,
  };
  function create(extra = {}) {
    const scheduler = updates.createUpdateScheduler({ ...options, ...extra });
    instances.push(scheduler);
    return scheduler;
  }
  t.after(async () => {
    await Promise.all(instances.map((instance) => instance.stop()));
    await rm(home, { recursive: true, force: true });
  });
  return {
    statePath,
    timers,
    warnings,
    create,
    calls: () => calls,
    now: () => time,
    async advance(ms) {
      time += ms;
      for (const [token, timer] of [...timers]) {
        if (timer.at <= time && timers.delete(token)) await timer.callback();
      }
    },
  };
}

test('cached update is available after restart without making another registry request', async (t) => {
  const f = await fixture(t);
  await f.create().checkNow();
  assert.deepEqual(await updates.readCachedUpdate(f.statePath, f.now()), { ...RESULT, checkedAt: f.now() });
  assert.equal(f.calls(), 1);
  assert.equal(await updates.readCachedUpdate(f.statePath, f.now() + 2 * DAY + 1), null);
});

test('cache refuses malformed, future, old-install and non-newer records', async (t) => {
  const f = await fixture(t);
  for (const state of [
    { result: RESULT },
    { result: RESULT, checkedAt: f.now() + 1 },
    { result: { ...RESULT, current: '0.2.6' }, checkedAt: f.now() },
    { result: { ...RESULT, candidate: '0.1.0' }, checkedAt: f.now() },
    { result: { ...RESULT, status: 'unavailable' }, checkedAt: f.now() },
    { result: { ...RESULT, candidate: '<script>' }, checkedAt: f.now() },
  ]) {
    await writeFile(f.statePath, JSON.stringify(state));
    assert.equal(await updates.readCachedUpdate(f.statePath, f.now()), null);
  }
  await writeFile(f.statePath, '{broken');
  assert.equal(await updates.readCachedUpdate(f.statePath, f.now()), null);
});

test('a restarted checker preserves the previous completed cache until its new check settles', async (t) => {
  const f = await fixture(t);
  const first = f.create();
  await first.checkNow();
  const checkedAt = f.now();
  await first.stop();
  await f.advance(DAY);
  let release;
  let entered;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const next = f.create({
    check: async () => {
      entered();
      return pending;
    },
  });
  const check = next.checkNow();
  await started;
  try {
    assert.deepEqual(await updates.readCachedUpdate(f.statePath, f.now()), { ...RESULT, checkedAt });
  } finally {
    release({ ...RESULT, status: 'up-to-date' });
    await check;
  }
  assert.equal(await updates.readCachedUpdate(f.statePath, f.now()), null);
});

test('official source defaults to the zzAbel GitHub release redirect', async () => {
  let requested;
  let init;
  await updates.checkUpdate(async (url, options) => {
    requested = String(url);
    init = options;
    throw new Error('offline');
  });
  assert.equal(requested, 'https://github.com/zzAbel/dsh-lighthouse-expert/releases/latest');
  assert.equal(init.redirect, 'manual');
});

test('background waits 30 seconds, then checks at most once every 24 hours', async (t) => {
  const f = await fixture(t);
  const scheduler = f.create();
  scheduler.start();
  scheduler.start();
  assert.equal(f.timers.size, 1);
  await f.advance(29_999);
  assert.equal(f.calls(), 0);
  await f.advance(1);
  assert.equal(f.calls(), 1);
  const state = JSON.parse(await readFile(f.statePath, 'utf8'));
  assert.equal(state.lastAttemptAt, f.now());
  assert.deepEqual(state.result, RESULT);
  await f.advance(DAY - 1);
  assert.equal(f.calls(), 1);
  await f.advance(1);
  assert.equal(f.calls(), 2);
});

test('startup jitter stays between 30 and 60 seconds', async (t) => {
  const f = await fixture(t, { random: () => 0.99999 });
  f.create().start();
  const [{ at }] = [...f.timers.values()];
  assert.ok(at - f.now() >= 30_000 && at - f.now() <= 60_000);
  await f.advance(30_000);
  assert.equal(f.calls(), 0);
  await f.advance(30_000);
  assert.equal(f.calls(), 1);
});

test('restart respects the persisted attempt and waits only the remaining interval', async (t) => {
  const f = await fixture(t);
  const first = f.create();
  first.start();
  await f.advance(30_000);
  await first.stop();
  await f.advance(DAY / 2);
  f.create().start();
  await f.advance(30_000);
  assert.equal(f.calls(), 1);
  await f.advance(DAY / 2 - 30_001);
  assert.equal(f.calls(), 1);
  await f.advance(1);
  assert.equal(f.calls(), 2);
});

test('failed attempts are persisted before the request and do not retry early', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const scheduler = f.create({
    check: async () => {
      const state = JSON.parse(await readFile(f.statePath, 'utf8'));
      assert.equal(state.lastAttemptAt, f.now());
      calls += 1;
      return { current: RESULT.current, status: 'unavailable', reason: 'offline' };
    },
  });
  scheduler.start();
  await f.advance(30_000);
  await f.advance(DAY - 1);
  assert.equal(calls, 1);
  await f.advance(1);
  assert.equal(calls, 2);
});

test('manual check bypasses cooldown and resets the next background deadline', async (t) => {
  const f = await fixture(t);
  const scheduler = f.create();
  scheduler.start();
  await f.advance(30_000);
  await f.advance(60_000);
  assert.deepEqual(await scheduler.checkNow(), RESULT);
  assert.equal(f.calls(), 2);
  await f.advance(DAY - 1);
  assert.equal(f.calls(), 2);
  await f.advance(1);
  assert.equal(f.calls(), 3);
});

test('manual checks during background cooldown preflight still execute once and reset the deadline', async (t) => {
  const f = await fixture(t);
  await writeFile(f.statePath, JSON.stringify({ lastAttemptAt: f.now() - 60_000 }));
  const scheduler = f.create();
  scheduler.start();
  const background = f.advance(30_000);
  const first = scheduler.checkNow();
  const second = scheduler.checkNow();
  assert.deepEqual(await first, RESULT);
  assert.deepEqual(await second, RESULT);
  await background;
  assert.equal(f.calls(), 1);
  assert.equal(JSON.parse(await readFile(f.statePath, 'utf8')).lastAttemptAt, f.now());
  await f.advance(DAY - 1);
  assert.equal(f.calls(), 1);
  await f.advance(1);
  assert.equal(f.calls(), 2);
});

test('manual checks during failed background storage preflight are not skipped', async (t) => {
  const f = await fixture(t);
  await writeFile(f.statePath, 'not a directory');
  const scheduler = f.create({ statePath: join(f.statePath, 'blocked.json') });
  scheduler.start();
  const background = f.advance(30_000);
  assert.deepEqual(await scheduler.checkNow(), RESULT);
  await background;
  assert.equal(f.calls(), 1);
});

test('manual and background requests share one in-flight check', async (t) => {
  const f = await fixture(t);
  let release;
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const scheduler = f.create({
    check: async () => {
      calls += 1;
      entered();
      return pending;
    },
  });
  scheduler.start();
  const background = f.advance(30_000);
  await started;
  const first = scheduler.checkNow();
  const second = scheduler.checkNow();
  release(RESULT);
  assert.deepEqual(await first, RESULT);
  assert.deepEqual(await second, RESULT);
  await background;
  assert.equal(calls, 1);
  assert.equal(f.timers.size, 1);
});

test('disabled background creates no timer but still allows manual checks', async (t) => {
  const f = await fixture(t, { enabled: false });
  const scheduler = f.create();
  scheduler.start();
  await f.advance(2 * DAY);
  assert.equal(f.calls(), 0);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(await scheduler.checkNow(), RESULT);
  assert.equal(f.calls(), 1);
  assert.equal(f.timers.size, 0);
});

test('stop clears the timer and aborts an in-flight request without rescheduling', async (t) => {
  const f = await fixture(t);
  let signal;
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const scheduler = f.create({
    check: async (abortSignal) => {
      signal = abortSignal;
      entered();
      await new Promise((resolve) => abortSignal.addEventListener('abort', resolve, { once: true }));
      return RESULT;
    },
  });
  scheduler.start();
  const background = f.advance(30_000);
  await started;
  await scheduler.stop();
  await background;
  assert.equal(signal.aborted, true);
  assert.equal(f.timers.size, 0);
  assert.equal(await scheduler.checkNow(), undefined);
  scheduler.start();
  await f.advance(2 * DAY);
  assert.equal(f.timers.size, 0);
  const state = JSON.parse(await readFile(f.statePath, 'utf8'));
  assert.equal(state.result, undefined);
});

test('stop before startup prevents the first request', async (t) => {
  const f = await fixture(t);
  const scheduler = f.create();
  scheduler.start();
  await scheduler.stop();
  await f.advance(DAY);
  assert.equal(f.calls(), 0);
  assert.equal(f.timers.size, 0);
});

test('corrupted state does not crash detection', async (t) => {
  const f = await fixture(t);
  await writeFile(f.statePath, '{broken');
  f.create().start();
  await f.advance(30_000);
  assert.equal(f.calls(), 1);
  assert.ok(f.warnings.length > 0);
});

test('future timestamps are normalized and defer background checks for at most a day', async (t) => {
  const f = await fixture(t);
  await writeFile(f.statePath, JSON.stringify({ lastAttemptAt: f.now() + 30 * DAY }));
  f.create().start();
  await f.advance(30_000);
  assert.equal(f.calls(), 0);
  assert.equal(JSON.parse(await readFile(f.statePath, 'utf8')).lastAttemptAt, f.now());
  await f.advance(DAY);
  assert.equal(f.calls(), 1);
});

test('storage failure skips background requests, throttles retries and preserves manual checks', async (t) => {
  const f = await fixture(t);
  const scheduler = f.create({ statePath: join(f.statePath, 'blocked.json') });
  await writeFile(f.statePath, 'not a directory');
  scheduler.start();
  await f.advance(30_000);
  assert.equal(f.calls(), 0);
  assert.ok(f.warnings.length > 0);
  const warnings = f.warnings.length;
  await f.advance(DAY - 1);
  assert.equal(f.warnings.length, warnings);
  assert.deepEqual(await scheduler.checkNow(), RESULT);
  assert.equal(f.calls(), 1);
});
