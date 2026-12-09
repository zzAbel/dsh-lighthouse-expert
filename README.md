# dsh-lighthouse-expert（🚀体验轻量云插件）

腾讯云轻量应用服务器（Lighthouse）运维专家（连接器 + 运维 skill）—— [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/)（DSH）插件。

安装后，可在 DSH WebUI 中直接管理你的腾讯云轻量应用服务器：

- **左侧导航入口**：授权引导（含能力介绍）→ 授权成功后展示可用操作与示例话术
- **对话式操作**：授权后约 61 项云运维工具（实例/防火墙/快照/云硬盘/监控告警/远程命令/DNSPod 域名解析/SSL 证书等）注册给 Agent，直接对话即可调用
- **专家能力**：随插件内置 8 个运维 skill（实例 / 防火墙 / 快照 / 监控 / 应用部署 / 远程命令 / 域名解析 / HTTPS 证书）和专家系统提示，Agent 按场景加载对应 skill，遵循「先查后改、二次确认、操作后复查」的运维规范；购买新实例时直接返回导购入口，无需授权
- **安全设计**：TCCLI 管理 OAuth 和续期；插件不读取凭据内容。已确认的只读调用可直接执行，写入和未分类操作需 DSH 审批；`readonly` 下拒绝执行。

## 功能与安全

### 能力范围

`src/cloud-core/capabilities.json` 提供 61 项固定业务工具：实例/地域/磁盘/配额查询、启动/改名/登录链接、防火墙与模板、快照/备份、云联网（CCN）关联、密钥对、镜像列表、告警策略、远程命令、监控、部署状态、DNSPod 域名解析（域名/记录查询与增删改停）、SSL 证书（列表/详情/免费 DV 申请）；另有动态 API 搜索/描述/调用工具，可检索随插件打包的腾讯云 API 元数据并调用其中的接口（实际可调用范围以 OAuth 授权为准）。固定工具不包含订单、购买、支付、销毁、重装、密码重置、快照删除/回滚；动态工具可调用的接口更多，但同样受 OAuth 权限和审批约束。

### 审批与安全

- 已核实只读的接口直接执行；写入与未分类接口都会弹宿主审批卡，卡上列出真实地域、实例和参数（凭据类字段已脱敏），确认后才执行。
- `readonly: true` 在本地拒绝一切写入。
- 云写入不自动重试；超时或结果不确定时返回调用/报告/策略 ID 让 Agent 继续查询，而不是重复提交。
- 动态工具不能携带鉴权字段（`SecretId`/`SecretKey`/`Token`/`SessionToken`/`Authorization`），路径、服务、版本、动作不能越权覆盖。
- 响应与错误只返回 `CLOUD_API_<错误码>` 或通用失败，不含密钥、令牌。

### 监控与诊断

监控走云监控 `QCE/LIGHTHOUSE` 命名空间，支持 CPU/内存/出入带宽/磁盘利用率/出带宽使用率六类指标，最长 30 天窗口；缺失数据不补零，也不推断宕机或 OOM。流量包余量用 `describe_instances_traffic_packages` 查询；实例自检通过远程命令（TAT）执行诊断命令。域名与解析固定注册 DNSPod 接口（查询直调、变更需审批）。

### 更新检测

用户询问版本时，`lighthouse-plugin-update` Skill 调用 `lighthouse_check_update`。只查询版本与更新来源状态，不安装、不执行 shell、不上报任何 query。更新源不可用时返回 `unavailable`，不会认定已是最新版。

正式更新源为 `https://github.com/zzAbel/dsh-lighthouse-expert/releases/latest`。插件从 GitHub 的重定向地址读取 Release 标签，与本地版本做 SemVer 比较（含 prerelease）：高于本地返回 `update-available`，否则返回 `up-to-date`。没有可识别的 Release 标签或请求失败时返回 `unavailable`。

后台检查开关 `backgroundUpdateCheck` 默认为 `true`，最多每 24 小时检查一次，结果保存在 `${DSH_HOME:-~/.dsh}/lighthouse-expert/update-check.json`。手动检查可绕过间隔。后台不弹窗、不自动升级。

仅在一轮对话正常结束后、且存在 48 小时内的有效检测记录时，才在回复末尾显示更新卡片。历史回放、报错、取消不提醒。

卡片提供“让 Agent 升级”“稍后提醒”“忽略此版本”，提醒偏好保存在当前浏览器的 localStorage。升级请求只排队提交，不直接安装；由 Agent 重新核实版本后走宿主审批流程，重启需另行确认。

### 环境要求

完整宿主需 DSH `0.2.2-rc.3`、Node >=24.9.0。

## 安装

已发布到 npm（包名 `dsh-lighthouse-expert`），推荐直接在 DSH WebUI 的插件安装框填入包名，或使用命令行：

```bash
# 在 DeepSeek Harness 0.2.2-rc.3 环境中（Node >=24.9.0）
dsh plugin --profile web add dsh-lighthouse-expert      # 不带版本号 = latest
# 需要锁定版本时：dsh plugin --profile web add dsh-lighthouse-expert@0.6.3
dsh web   # 启动 WebUI，侧栏底部操作区出现「🚀体验轻量云插件」入口
```

也可以继续用离线包（GitHub Release 上的 tgz）：

```bash
dsh plugin --profile web add https://github.com/zzAbel/dsh-lighthouse-expert/releases/download/v0.6.3/dsh-lighthouse-expert-0.6.3.tgz
```

**首次使用**：在对话卡片或侧栏点击「安装并授权」。插件优先复用已有兼容版本；需要安装时从官方 PyPI 按哈希安装 TCCLI 3.1.208.1。若宿主没有可用的 Python 3.10–3.12 与 venv/pip，则自动从 Astral GitHub Releases 下载并校验私有 Python 3.12，放在插件专属目录。不需要单独安装 Skill、Python 或运行命令，不改系统 PATH。TCCLI 打开浏览器，用户本人完成 OAuth 后重新发起原操作。私有 Python 兜底面向 Linux/macOS 的 x64/arm64，需宿主可访问 GitHub Releases 和 PyPI，且有 curl、tar 和可执行的插件目录。远程 DSH 与浏览器分离时，不通过对话传递授权数据。

> - 入口位置在侧栏底部操作区，具体排布随所在 DSH 环境自适应

## 工具

**精修工具（插件内置注册）**：

| 工具 | 说明 |
|---|---|
| `lighthouse_list_instances` | 查询实例列表（名称/IP/状态/规格/可用区） |
| `lighthouse_list_cloud_tools` | 能力清单（用户问“能做什么”时调用） |

**固定工具**：内置 61 项能力按 schema 注册为 `lighthouse_{name}`，只读接口直调，写入走审批。具体可用工具以当前注册的工具清单为准。

## 专家 skill

插件自带完整的运维 skill、参考资料及专家规则，内容随插件版本发行，运行时不再下载。

| Skill | 说明 |
|---|---|
| `lighthouse-instance-management` | 实例查询/启动/改名；国内站购买引导 |
| `lighthouse-firewall-management` | 防火墙规则查询/添加/删除 |
| `lighthouse-snapshot-management` | 快照查询/创建/重命名 |
| `lighthouse-monitoring` | CPU/内存/带宽指标、流量包 |
| `lighthouse-application-deployment` | Web 应用 / 运行环境 / Docker / Nginx 部署 |
| `lighthouse-remote-command` | 通过 TAT 在实例上执行命令 |
| `lighthouse-domain-management` | 域名与解析（DNSPod） |
| `lighthouse-ssl-certificate` | HTTPS 证书与续期 |

`skills/`、`setup/` 与 `generated/expert-prompt.txt` 在本仓库直接维护。贡献方式见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 目录结构

```
├── package.json            # dsh.bundle + dsh.client 声明
├── skills/                 # 8 个运维 skill（专家包业务内容，DSH 适配版）
├── cordis.patch.yml        # 发布用 patch 行（id: lighthouse-expert）
├── dev-cordis.yml          # 本地 --patch 快速验证模板
├── src/
│   ├── index.ts            # host：工具注册 + 写入审批策略 + /lighthouse 路由
│   ├── expert.ts           # 专家内容层：skill 加载/注册 + 专家系统提示
│   ├── api/
│   │   └── types.ts        # LighthouseApi 接口、授权状态与工具契约
│   ├── adapters/dsh/       # TCCLI 后端、动态 API 工具、更新检测
│   ├── cloud-core/         # 能力清单、TCCLI 执行与业务运行时、监控分析
│   ├── telemetry/          # 遥测：脱敏、事件与上报
│   └── local-api.ts        # 面板数据源 HTTP 路由（含 authorized → 动态注册钩子）
└── client/
    └── client.js           # 左侧导航入口 + 授权引导/能力介绍面板 + 对话卡片
```

## 配置

| 项 | 默认值 | 说明 |
|---|---|---|
| `readonly` | `false` | `true` 时本地拒绝一切云写入 |
| `timeoutMs` | `20000` | 请求超时（毫秒） |
| `region` | `ap-guangzhou` | 默认地域（实例不在该地域时对话中可让 Agent 指定其他地域） |

可在 profile 的 `cordis.patch.yml` 中覆盖（按 `id: lighthouse-expert` 匹配整行替换）。

## 本地开发

```bash
pnpm install && pnpm build
npx @deepseek-ai/dsh plugin --profile dev add <本仓库绝对路径>
npx @deepseek-ai/dsh --profile dev web
```

- 开发循环：`pnpm build --watch` 挂后台，改完重启 dsh web 即可
- `dev-cordis.yml` 的 `name` 必须指向编译产物 `lib/index.js`（NodeNext 风格 import 在 Node 原生加载 `.ts` 时不会映射回 `.ts`，直接指 src 会 `ERR_MODULE_NOT_FOUND`）
- TCCLI 在插件专属目录管理 OAuth profile，不使用用户默认 profile。可从侧栏登出；旧插件授权不迁移。

## 发版

`prepack` 会在发布时自动构建 `lib/`，不需要手动 `npm pack`：

```bash
npm version patch            # 或 minor / major，同步更新 package.json 与 git tag
npm publish                  # publishConfig 已指向 https://registry.npmjs.org/
git push --follow-tags
# 插件内更新检测读取 GitHub Releases 的 latest 标签，补一个只有标签的 Release 即可（无需上传 tgz）
gh release create v$(node -p "require('./package.json').version") --generate-notes
```

发布后，已安装的用户在面板填入 `dsh-lighthouse-expert` 即装最新版；DSH 也会通过 `dist-tags` 发现更高版本。

## host ↔ client 路由契约

```
GET  /lighthouse?action=status                → { auth }
GET  /lighthouse?action=list                  → { auth, instances[], markdown?, note?, failedRegions[] }
GET  /lighthouse?action=tools                 → { auth, tools[] }     ← 内置能力清单（含 interactionType/inputSchema）
POST /lighthouse?action=auth-start            → { flowId, authorizeUrl }
GET  /lighthouse?action=auth-status&flowId=   → { status, message? }
POST /lighthouse?action=auth-cancel&flowId=   → { status }
POST /lighthouse?action=revoke               → { auth }
```

## Roadmap

- [ ] i18n 多语言（接入 locale 服务）
- [ ] 实例启停之外的重启等更多实例操作

## License

[MIT](./LICENSE)
