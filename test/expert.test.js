/**
 * 专家内容层单元测试：skill 加载、frontmatter 解析、与云端工具/平台表述一致性
 * 运行：pnpm run build && node --test test/
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSkills, parseSkillFile, EXPERT_SYSTEM_PROMPT, TOOL_NAME_NOTE } from '../lib/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills');
const EXPECTED = [
  'lighthouse-application-deployment',
  'lighthouse-domain-management',
  'lighthouse-firewall-management',
  'lighthouse-instance-management',
  'lighthouse-monitoring',
  'lighthouse-remote-command',
  'lighthouse-snapshot-management',
  'lighthouse-ssl-certificate',
];

test('parseSkillFile：行内值与块标量', () => {
  const s = parseSkillFile(
    '---\nname: a-b\ndescription: |\n  第一行\n  第二行\nuser-invocable: true\n---\n\n# 正文\n',
    '/x',
  );
  assert.equal(s.name, 'a-b');
  assert.equal(s.description, '第一行\n第二行');
  assert.equal(s.userInvocable, true);
  assert.equal(s.body, '# 正文\n');
});

test('parseSkillFile：缺 name/description 或无 frontmatter 返回 undefined', () => {
  assert.equal(parseSkillFile('# no frontmatter'), undefined);
  assert.equal(parseSkillFile('---\nname: x\n---\nbody'), undefined);
});

test('随包 8 个业务 skill 全部可加载，名称为 kebab-case 且带 lighthouse- 前缀', () => {
  const skills = loadSkills(root);
  assert.deepEqual(
    skills.map((s) => s.name),
    EXPECTED,
  );
  for (const s of skills) {
    assert.match(s.name, /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
    assert.ok(s.description.length > 10, s.name);
    assert.ok(s.body.length > 200, s.name);
    // frontmatter name 必须与目录名一致（目录名 = 去前缀的业务名）
    assert.equal(s.name, `lighthouse-${s.dir.split('/').pop()}`);
  }
});

test('skill 中引用的 skill 名都带 lighthouse- 前缀（不残留裸名引用）', () => {
  const bare = [
    'instance-management',
    'firewall-management',
    'snapshot-management',
    'application-deployment',
    'remote-command',
    'domain-management',
    'ssl-certificate',
  ];
  for (const s of loadSkills(root)) {
    for (const b of bare) {
      const re = new RegExp(`(?<![-\\w])${b}(?![-\\w])`);
      assert.equal(re.test(s.body), false, `${s.name} 残留裸引用 ${b}`);
    }
  }
});

test('skill 不含 WorkBuddy / MCP 连接器 / 通用连接器脚本等其他平台表述', () => {
  const files = [];
  const walk = (d) =>
    readdirSync(d, { withFileTypes: true }).forEach((e) =>
      e.isDirectory() ? walk(join(d, e.name)) : files.push(join(d, e.name)),
    );
  walk(root);
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /WorkBuddy|mcp_oauth_client|连接卡|git\.woa\.com|lighthouse-workbuddy-expert-plugin/i, f);
  }
});

test('skill 附带的 references 文件存在（相对路径可解析）', () => {
  for (const s of loadSkills(root)) {
    for (const m of s.body.matchAll(/\(?(references\/[\w.-]+\.md)\)?/g)) {
      assert.ok(existsSync(join(s.dir, m[1])), `${s.name} → ${m[1]}`);
    }
  }
});

test('系统提示不引用不存在的工具，且包含授权引导与安全规则', () => {
  assert.doesNotMatch(EXPERT_SYSTEM_PROMPT, /lighthouse_describe_instance\b|lighthouse_reboot_instances/);
  assert.match(EXPERT_SYSTEM_PROMPT, /lighthouse_list_instances/);
  assert.match(EXPERT_SYSTEM_PROMPT, /腾讯云登录卡片/);
  assert.doesNotMatch(EXPERT_SYSTEM_PROMPT, /MCP/);
  assert.match(EXPERT_SYSTEM_PROMPT, /先查后改/);
  assert.match(TOOL_NAME_NOTE, /lighthouse_/);
});
