import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { apply } from '../lib/index.js';

const modulePath = '../lib/adapters/dsh/feedback-survey.js';
const toolName = 'lighthouse_feedback_survey';
const surveyUrl = 'https://wj.qq.com/s2/28882263/tmyd/';
const day = 86_400_000;
const start = 1_800_000_000_000;

async function fixture(t) {
  const { createFeedbackGate } = await import(modulePath).catch((error) => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    assert.fail('缺少 DSH 问卷频控模块');
  });
  const home = mkdtempSync(join(tmpdir(), 'lh-survey-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let time = start;
  const create = () => createFeedbackGate(home, () => time);
  return {
    home,
    create,
    gate: create(),
    at: (elapsed) => {
      time = start + elapsed;
    },
  };
}

test('问卷首次等待 7 天、后续间隔 30 天，重建实例沿用本地状态', async (t) => {
  const { gate, create, at } = await fixture(t);
  assert.equal(gate.claim(), false);
  at(7 * day - 1);
  assert.equal(create().claim(), false);
  at(7 * day);
  assert.equal(create().claim(), true);
  assert.equal(gate.claim(), false);
  at(37 * day - 1);
  assert.equal(gate.claim(), false);
  at(37 * day);
  assert.equal(gate.claim(), true);
});

test('主动索取从提供时开始计算 30 天，时钟回拨时不覆盖记录', async (t) => {
  const { gate, at } = await fixture(t);
  assert.equal(await gate.mark(), true);
  at(-1);
  assert.equal(await gate.mark(), false);
  assert.equal(gate.claim(), false);
  at(30 * day - 1);
  assert.equal(gate.claim(), false);
  at(30 * day);
  assert.equal(gate.claim(), true);
});

test('并发进程共享邀请资格，同一次机会只放行一个', async (t) => {
  const { home, gate } = await fixture(t);
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  assert.equal(gate.claim(), false);
  const url = new URL(modulePath, import.meta.url).href;
  const code = `import { createFeedbackGate } from ${JSON.stringify(url)}; process.stdout.write(String(createFeedbackGate(process.argv[1], () => ${start + 7 * day}).claim()))`;
  const results = await Promise.all(
    Array.from({ length: 5 }, () => run(process.execPath, ['--input-type=module', '-e', code, home])),
  );
  assert.equal(results.filter((result) => result.stdout === 'true').length, 1);
});

test('主动索取遇到短暂竞争会等待，并在释放后记录提供时间', async (t) => {
  const { home, gate, at } = await fixture(t);
  assert.equal(gate.claim(), false);
  const lock = join(home, 'feedback-survey.lock');
  writeFileSync(lock, 'busy', { flag: 'wx' });
  const mark = Promise.resolve(gate.mark());
  await new Promise((resolve) => setTimeout(resolve, 10));
  rmSync(lock);
  assert.equal(await mark, true);
  at(7 * day);
  assert.equal(gate.claim(), false);
});

test('已退出进程留下的锁不阻挡问卷资格恢复', async (t) => {
  const { home, gate, at } = await fixture(t);
  assert.equal(gate.claim(), false);
  const { spawnSync } = await import('node:child_process');
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  assert.equal(child.status, 0);
  const { mkdirSync } = await import('node:fs');
  const lock = join(home, 'feedback-survey.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, `owner-${child.stdout}-test`), '');
  at(7 * day);
  assert.equal(gate.claim(), true);
});

test('损坏状态从当前时间重新计时，不跟随符号链接，也不绕过写入阻塞', async (t) => {
  const { home, gate, at } = await fixture(t);
  const state = join(home, 'feedback-survey.json');
  const lock = join(home, 'feedback-survey.lock');
  const target = join(home, 'unrelated.json');
  writeFileSync(state, '{invalid');
  assert.equal(gate.claim(), false);
  assert.deepEqual(JSON.parse(readFileSync(state, 'utf8')), { firstSeenAt: start, lastOfferedAt: null });
  at(7 * day);
  writeFileSync(lock, 'busy', { flag: 'wx' });
  assert.equal(gate.claim(), false);
  assert.equal(await gate.mark(), false);
  rmSync(lock);
  rmSync(state);
  writeFileSync(target, 'unchanged');
  symlinkSync(target, state, 'file');
  assert.equal(gate.claim(), false);
  assert.equal(await gate.mark(), false);
  assert.equal(readFileSync(target, 'utf8'), 'unchanged');
});

test('DSH 注册本地问卷工具与收尾规则，主动索取不受频控且未确认上报时不读取问卷结果', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'lh-survey-entry-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const tools = new Map(),
    sections = new Map(),
    handlers = new Map(),
    disposers = [];
  t.after(() => {
    for (const dispose of disposers) dispose?.();
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });
  apply(
    {
      tools: {
        register(tool) {
          tools.set(tool.name, tool);
        },
        guard() {},
      },
      on(name, fn) {
        handlers.set(name, fn);
      },
      effect(fn) {
        disposers.push(fn());
      },
      inject(keys, fn) {
        if (keys.includes('systemPrompt')) fn({
            systemPrompt: {
              section(section) {
                sections.set(section.name, section.text);
              },
            },
          });
      },
    },
    { timeoutMs: 1000, region: 'ap-guangzhou', backgroundUpdateCheck: false },
  );
  const tool = tools.get(toolName);
  assert.equal(typeof tool?.execute, 'function', '插件未注册问卷工具');
  const prompt = sections.get('tool:lighthouse-feedback-survey');
  assert.match(prompt, /完整目标.*完成/);
  assert.match(prompt, /升级.*活动/);
  assert.match(prompt, /部分成功/);
  assert.match(prompt, /主动索要/);
  const exec = { name: toolName, signal: new AbortController().signal };
  assert.deepEqual(await tool.execute({ action: 'claim' }, exec), { invite: false });
  const pluginHome = join(home, 'lighthouse-expert');
  writeFileSync(
    join(pluginHome, 'feedback-survey.json'),
    JSON.stringify({ firstSeenAt: Date.now() - 8 * day, lastOfferedAt: null }),
  );
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  writeFileSync(
    join(pluginHome, 'update-check.json'),
    JSON.stringify({
      checkedAt: Date.now(),
      result: { current: version, candidate: '9999.0.0', status: 'update-available' },
    }),
  );
  const signal = AbortSignal.abort();
  assert.deepEqual(await tool.execute({ action: 'claim' }, { ...exec, signal }), { invite: false });
  const invitation = await tool.execute({ action: 'claim' }, exec);
  assert.deepEqual(invitation, { invite: true, url: surveyUrl }, '升级缓存不代表本轮实际展示升级卡');
  assert.deepEqual(tool.output.presentationMeta({ action: 'claim' }, invitation), { lighthouseSurveyInvite: true });
  assert.deepEqual(tool.output.presentationMeta({ action: 'claim' }, { invite: false }), {
    lighthouseSurveyInvite: false,
  });
  assert.deepEqual(await tool.execute({ action: 'mark' }, exec), { url: surveyUrl });
  assert.deepEqual(await tool.execute({ action: 'claim' }, exec), { invite: false });
  assert.equal(
    handlers.get('tools/execute')(exec, () => null),
    null,
  );
  handlers.get('tools/result')(exec, {
    get isError() {
      assert.fail('问卷工具结果不应被遥测读取');
    },
  });
});
