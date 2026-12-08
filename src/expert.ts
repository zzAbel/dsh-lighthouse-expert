/**
 * 专家内容层：把「腾讯轻量云专家」的业务 skill 随插件注册给 DSH，并提供专家系统提示。
 *
 * - skill 文件在 `skills/<name>/SKILL.md`，在本仓库直接维护，随插件版本发行。
 * - 通过 `ctx.skills.register()` 以内存 skill 注册；宿主没有 skills 服务时静默跳过，不影响连接器功能。
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'

export interface ParsedSkill {
  name: string
  description: string
  userInvocable: boolean
  body: string
  dir: string
}

/** 云端工具名 → DSH 内工具名的约定，附在每个 skill 正文最前，让 skill 里的原始工具名可直接对应。 */
export const TOOL_NAME_NOTE = [
  '> **工具名约定**：本文中的云端工具名（如 `describe_instances`、`execute_command`）在 DSH 里以 `lighthouse_` 为前缀注册，',
  '> 例如 `lighthouse_execute_command`；实例列表对应精修工具 `lighthouse_list_instances`（只查询配置地域或通过 `region` 指定的地域）。',
  '> 实际可用工具以当前会话已注册的 `lighthouse_*` 工具为准，可调用 `lighthouse_list_cloud_tools` 查看。',
  '> 未授权时工具会返回引导文案：请用户通过对话卡片登录，不要索要授权码、令牌或密钥。',
  '',
].join('\n')

/** 解析 SKILL.md 的 frontmatter（仅支持 `key: value` 与 `key: |` 块标量，足够本仓 skill 使用）。 */
export function parseSkillFile(text: string, dir = ''): ParsedSkill | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!m) return undefined
  const fm: Record<string, string> = {}
  const lines = m[1]!.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]!)
    if (!kv) continue
    const [, key, rest] = kv
    if (rest === '|' || rest === '>') {
      const block: string[] = []
      while (i + 1 < lines.length && /^\s+\S|^\s*$/.test(lines[i + 1]!)) block.push(lines[++i]!.replace(/^\s{1,4}/, ''))
      fm[key!] = block.join(rest === '|' ? '\n' : ' ').trim()
    } else {
      fm[key!] = rest!.replace(/^["']|["']$/g, '').trim()
    }
  }
  if (!fm.name || !fm.description) return undefined
  return {
    name: fm.name,
    description: fm.description,
    userInvocable: fm['user-invocable'] !== 'false',
    body: m[2]!.replace(/^\s+/, ''),
    dir,
  }
}

/** 读取目录下全部 `<skill>/SKILL.md`。 */
export function loadSkills(root: string): ParsedSkill[] {
  if (!existsSync(root)) return []
  const out: ParsedSkill[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(root, entry.name)
    const file = join(dir, 'SKILL.md')
    if (!existsSync(file)) continue
    const parsed = parseSkillFile(readFileSync(file, 'utf8'), dir)
    if (parsed) out.push(parsed)
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** 默认 skills 目录：编译产物 `lib/` 的上一级 `skills/`（npm 包与 git 安装布局一致）。 */
export function defaultSkillsRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'skills')
}

interface SkillsService {
  register: (skill: Record<string, unknown>) => () => void
}

/** 注册专家 skill；返回已注册的 skill 名（宿主无 skills 服务时由 ctx.inject 保证不会调用）。 */
export function registerExpertSkills(ctx: Context, root = defaultSkillsRoot()): string[] {
  const skills = loadSkills(root)
  // Built-in setup skill (TCCLI install + login) ships next to the synced business skills, not inside them.
  if (root === defaultSkillsRoot()) skills.push(...loadSkills(join(root, '..', 'setup')))
  const names: string[] = []
  ctx.inject(['skills'], (c) => {
    const svc = (c as unknown as { skills: SkillsService }).skills
    for (const s of skills) {
      svc.register({
        name: s.name,
        description: s.description,
        invocation: { modelInvocable: true, userInvocable: s.userInvocable },
        source: 'bundled',
        resourceBase: { kind: 'directory', path: s.dir },
        content: s.body,
      })
      names.push(s.name)
    }
  })
  return skills.map((s) => s.name)
}

/** 随插件发布的共享专家规则；不访问网络或内部内容源。 */
export const EXPERT_SYSTEM_PROMPT = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'expert-prompt.txt'),
  'utf8',
)
