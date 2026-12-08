---
name: lighthouse-ssl-certificate
description: |
  Lighthouse HTTPS / SSL 证书配置。用于查询账号下的 SSL 证书列表与到期情况、代为申请腾讯云免费 DV 证书、部署用户自有证书、引导到腾讯云 SSL 证书控制台购买证书、
  或在实例上申请免费证书（Let's Encrypt）；配置 Nginx HTTPS 与 HTTP 跳转、巡检证书到期与续期、排查证书问题。
  触发场景：用户提到"证书"、"SSL"、"HTTPS"、"小绿锁"、"我的证书"、"证书列表"、"账号下的证书"、"上传证书"、"已有证书"、"购买证书"、"Let's Encrypt"、
  "免费证书"、"证书过期"、"证书续期"、"开启 https"、"网站不安全"、"证书申请失败"、"证书巡检"、"ERR_CERT"。
user-invocable: true
---

> 未登录时请用户使用对话中的腾讯云登录卡片；侧栏仅作为可选账号管理入口。不要索要或展示授权码、令牌、密钥。
> 本文工具名在 DSH 中按 lighthouse_<云端工具名> 注册；特殊映射：describe_instances → lighthouse_list_instances。
> 以当前会话实际注册的工具及 schema 为准；固定工具没有的能力，先用 lighthouse_infra_search_apis 查找腾讯云 API（覆盖全部产品，如 SSL 证书、DNSPod），查询类直接执行、变更类经宿主审批；确实没有接口时再如实说明并给控制台入口。可用 lighthouse_list_cloud_tools 查询固定能力。修改操作必须经过宿主审批，高风险操作还需针对对象及影响获得二次确认。


# HTTPS / SSL 证书

为解析到 Lighthouse 实例的域名开启 HTTPS。域名与解析见 `lighthouse-domain-management`。

## 能力边界（先读）

- **证书查询与免费 DV 证书申请（动态 API）**：账号下的证书列表与到期情况可直接查询（只读，无需审批）；用户确认后可代为申请腾讯云**免费 DV 证书**（写操作，需审批）。见下方「查询账号下的证书」「方案二补充」。
- **不代为购买、下单、支付**付费证书；删除证书等其他写操作需宿主审批。证书私钥不经过对话：控制台证书仍由用户下载 Nginx 格式后上传，本 skill 完成部署。
- 实例内的操作全部通过远程命令（`execute_command`）完成：配置用户上传的证书，或用 ACME 客户端申请免费证书，再配置 Nginx。
- **泛域名证书**（`*.example.com`）：免费方案需要 DNS 验证和 DNS 服务商 API 密钥，违反"不索要密钥"规则，本 skill 不做；
  需要泛域名时引导用户到腾讯云 SSL 证书控制台购买，或使用其已有的泛域名证书。
- 仅支持 Linux 实例。
- 未登录腾讯云时无法执行任何实例内操作：如实说明并引导使用对话卡片登录腾讯云；仍可先介绍三种证书来源和前置条件，不声称已检查或已配置。

## 证书来源选择（必须先做）

三种来源按以下优先级引导：**用户已有证书优先使用；没有时三种方案同时列出，由用户选择**。

| 优先级 | 方案 | 费用 | 证书类型 | 有效期与续期 | 需要用户做什么 | 适合 |
|:---:|------|------|---------|------------|--------------|------|
| 1 | **使用用户已有证书** | 已支付或已获取 | 以证书本身为准 | 以证书为准，**不会自动续期**，到期前需重新获取并上传 | 下载 Nginx 格式证书并上传到服务器 | 已在腾讯云或其他机构购买 / 申请过证书 |
| 2 | **到腾讯云 SSL 证书控制台购买**<br>https://console.cloud.tencent.com/ssl | 付费，以页面价格为准 | 可选多种品牌与类型，支持泛域名、OV / EV 等（以控制台在售产品为准） | 按所购产品；到期前需在控制台续费 / 重新签发并重新部署 | 在控制台下单、完成域名验证、下载后上传 | 正式业务、需要泛域名、需要企业 / 组织验证 |
| 3 | **免费证书（Let's Encrypt）自动申请** | 免费 | 域名验证（DV），可含多个域名，**不含泛域名** | 90 天，**自动续期** | 基本无需操作，确认后由我在服务器上完成 | 个人站点、测试环境、想快速开启 HTTPS |

### 引导规则

1. **先确认是否已有证书**：用户提到已有证书，或前置检查发现服务器上已有证书文件 / 有效证书时，**直接走方案一**，不再推荐其他方案。
   已有证书过期或不覆盖目标域名时，如实说明，再把三种方案列给用户选择。
2. **没有证书时三种方案一起列出**：按上表顺序展示，说明各自费用、有效期、续期方式和需要用户做的事，由用户选择。
   - 不得省略或刻意弱化免费方案，也不得夸大任一方案；如实说明免费证书的限制（90 天、DV、无泛域名、依赖 80 端口和备案）
   - 用户未选择前，不安装软件、不申请证书、不改 Nginx
3. **用户已明确选择时直接执行**：如用户直接说"用免费证书""帮我申请 Let's Encrypt"，直接走方案三；说"我去买一个"，走方案二。
4. 不评价价格、不推荐具体证书品牌或型号；购买细节以控制台页面为准。

列给用户时可参考（按实际情况调整，用运维语言，不罗列内部接口）：

> 你的域名还没有可用的证书，有三种方式开启 HTTPS：
> 1. **已有证书**：如果你在别处买过或申请过，下载 Nginx 格式上传到服务器，我来帮你配置。
> 2. **在腾讯云购买**：在 [SSL 证书控制台](https://console.cloud.tencent.com/ssl) 选购，支持泛域名和企业级证书；到期需续费并重新部署。
> 3. **免费证书**：我直接在服务器上申请 Let's Encrypt 证书并配置，有效期 90 天、自动续期，不支持泛域名，需要 80 端口可访问（中国内地实例还需域名已备案）。
>
> 你想用哪一种？

DSH 补充：方案二还可以选择由我代为申请腾讯云**免费 DV 证书**（有效期 3 个月、不自动续期、不含泛域名，申请需审批），列方案时作为方案二的免费选项一并说明，流程见「方案二补充」。

## 支持的操作

| 操作 | 风险 | 说明 |
|------|:----:|------|
| 前置检查 | 🟢 | 已有证书、解析、IPv6、防火墙、备案、Web 服务 |
| 查询账号下的证书 | 🟢 | SSL 证书控制台的证书列表、状态、到期时间，直接执行 |
| 证书巡检 | 🟢 | 线上证书到期时间、续期是否就绪 |
| 部署用户自有证书 | 🟡 | 用户上传证书文件后配置 Nginx（方案一） |
| 引导购买证书 | 🟢 | 提供控制台入口与购买后的部署步骤，不代为下单（方案二） |
| 代为申请免费 DV 证书 | 🟡 | 腾讯云 TrustAsia 免费证书，3 个月，需审批（方案二补充） |
| 申请免费证书并配置 HTTPS | 🟡 | Let's Encrypt，90 天，自动续期（方案三，certbot，回退 acme.sh） |
| HTTP 跳转 HTTPS | 🟡 | 80 → 443 |
| 续期演练 / 手动续期 | 🟡 | 仅免费证书 |

修改 Nginx、安装软件、调整防火墙前需用户确认。

## 远程命令约束（重要）

参数、结果判定、长任务处理的完整规则见 `lighthouse-remote-command`，本 skill 用到的要点：

- `execute_command` 需要 `Region`、`InstanceId`（从 `describe_instances` 获取）、`SystemType=Linux`；单条命令**最长 2048 字符**
- 约 60 秒内完成的命令直接返回结果；更久的会转为后台继续执行，返回"长时间运行任务"提示和任务 ID——**此时不要重复执行**同一命令
- 每次调用都是全新 shell：`cd`、环境变量不会带到下一次调用
- **调用成功 ≠ 命令成功**：命令失败时返回含 `status: FAILED`、`exitCode` 的 JSON；检查类命令失败不能当作"检查通过"
- 安装软件、申请证书耗时较长，统一用**后台执行 + 完成标记**：

```bash
# 启动（<命令> 替换为实际命令，其中不要出现单引号；整段 ≤ 2048 字符）
nohup bash -o pipefail -c '<命令>; echo "__EXIT__=$?"' > /tmp/ssl_setup.log 2>&1 &
```
```bash
# 轮询（间隔 15~30 秒重复执行，直到出现 __EXIT__）
tail -n 20 /tmp/ssl_setup.log; grep -q '__EXIT__' /tmp/ssl_setup.log && echo '[DONE]' || echo '[RUNNING]'
```

`__EXIT__=0` 才算成功；非 0 时按日志对照 `references/troubleshooting.md` 处理。不要在上一个任务未结束时再启动同类任务（包管理器会抢锁）。

## 前置检查

"适用"列标明该项对哪些方案必需；检查 1 决定走哪个方案，应最先执行。

| # | 检查项 | 适用 | 方式 | 不通过时 |
|---|--------|:----:|------|---------|
| 1 | **已有证书** | 全部 | `ls -l /etc/nginx/ssl/ 2>/dev/null; grep -rhoE 'ssl_certificate +[^;]+' /etc/nginx/ 2>/dev/null \| sort -u; certbot certificates 2>/dev/null; ls ~/.acme.sh 2>/dev/null; true` | 发现覆盖目标域名、未过期的证书 → 走方案一，或仅检查配置与续期；免费证书剩余 > 30 天时不重复申请。返回仅为 `执行成功` 表示**服务器上没有任何证书** |
| 2 | 域名解析已生效并指向本实例 | 全部 | 按 `lighthouse-domain-management` 的查询规则确认 A 记录 `Status: ENABLE` 且指向本实例；实例上 `getent ahostsv4 <域名>` 对比公网 IP | 先处理解析；未生效的域名不放进本次配置 |
| 3 | 中国内地地域已完成 ICP 备案 | 全部 | 依据实例地域，询问用户 | 未备案时网站访问可能被拦截，免费证书验证也会失败；先备案，或使用中国香港 / 境外地域实例 |
| 4 | 防火墙 443（方案三还需 80） | 全部 | `describe_firewall_rules` | 默认通常已放行 IPv4；缺失时转 `lighthouse-firewall-management` |
| 5 | Web 服务 | 全部 | `nginx -v; ss -tlnp \| grep -E ':80 \|:443 '` | 未装 Nginx 按 `lighthouse-application-deployment` 安装；80 / 443 被其他程序占用时先确认 |
| 6 | 面板 / 容器 | 全部 | `ls -d /www/server/panel 2>/dev/null; docker ps 2>/dev/null; true` | 宝塔等面板用其自带 SSL 功能；容器化 Nginx 在容器内配置，避免配置被覆盖 |
| 7 | 域名是否有 `AAAA`（IPv6）记录 | 全部 | 解析记录的类型 | 有 `AAAA` 时 Nginx 需 `listen [::]:443`（方案三还需 `[::]:80`），防火墙为对应端口放行 IPv6（`::/0`）；**Let's Encrypt 会优先走 IPv6 验证**，不满足会导致方案三失败 |
| 8 | 实例可访问 Let's Encrypt | 方案三 | `curl -sI https://acme-v02.api.letsencrypt.org/directory \| head -1` | 不通时如实说明，不反复重试，可改选方案一或二 |

## 方案一：部署用户自有证书（已有证书时优先）

适用于用户已有的证书，包括在腾讯云 SSL 证书控制台或其他机构购买 / 申请的证书。完整命令见 `references/nginx-https.md` 第 2 节。

1. **获取证书文件**：用户从证书来源处下载 **Nginx 格式**（证书文件含证书链，加私钥 `.key`）。
   在腾讯云购买的证书，到 [SSL 证书控制台](https://console.cloud.tencent.com/ssl) 的证书列表中下载
2. **用户自行上传**到实例（如 `/etc/nginx/ssl/`）：可用实例登录页（`describe_instance_login_url` 获取链接）或 scp。
   **不让用户把私钥粘贴到对话中**，也不代为生成、转发私钥
3. **校验**：证书包含目标域名、未过期、与私钥匹配，私钥权限 `600`；不匹配或不覆盖目标域名时如实告知，不强行配置
4. **备份并配置 Nginx**（确认后执行）：按 `references/nginx-https.md` 第 1 节模板，`nginx -t` 通过后重载
5. **验证**：`curl -sI https://<域名> | head -1`，并做一次证书巡检确认线上证书为新证书
6. **交付时明确告知到期日**：自有证书不会自动续期，到期前需重新获取并上传

## 方案二：引导到腾讯云 SSL 证书控制台购买

本专家**不代为下单、支付或申请**，只提供入口和后续部署：

1. 引导用户打开 **https://console.cloud.tencent.com/ssl** 选购证书；品牌、类型、价格、有效期以页面为准，不替用户做选择
2. 按控制台指引提交申请并完成**域名验证**。验证常需在域名解析中添加指定记录（如 TXT），
   域名解析托管在本账号 DNSPod 时，可按 `lighthouse-domain-management` 的 DNSPod 流程在审批后代为添加；解析在其他服务商时需用户按控制台提示自行添加
3. 证书签发后，用户在控制台下载 **Nginx 格式**并上传到实例
4. 用户告知已上传后，按**方案一**第 3 步起完成校验、配置与验证
5. 购买期间如需先让网站可用，可告知用户也可先用方案三临时开启 HTTPS，正式证书到位后再替换；是否这样做由用户决定

### 方案二补充：代为申请腾讯云免费 DV 证书（🟡 需审批）

证书由腾讯云签发（TrustAsia DV），**有效期 3 个月、不自动续期、不签发泛域名**；签发后仍由用户下载并上传，私钥不经过对话。

1. **确认域名**：与用户确认要签发的**完整域名**（如 `www.example.com`），多个子域名需分别申请；先确认域名解析已指向本实例（前置检查），否则签发后无站点可部署
2. **确认验证方式**：
   - 用 `lighthouse_describe_domain_list`（`Keyword` 传主域名）确认域名托管在本账号 DNSPod → `DvAuthMethod: "DNS_AUTO"`，提交时自动添加验证记录
   - 否则用 `DvAuthMethod: "DNS"`：把需要添加的 TXT 记录原样告诉用户；域名在本账号 DNSPod 时也可按 `lighthouse-domain-management` 的 DNSPod 流程代为添加
3. **提交申请**：`lighthouse_apply_certificate` 调 `ssl/2019-12-05/ApplyCertificate`，只传确认过的 `DomainName`、`DvAuthMethod` 和可识别的 `Alias`（如 `example.com-20261127`）。会消耗免费额度且有频率限制，提交前必须得到用户确认；失败时转述错误，不反复重试
4. **跟踪签发**：用 `lighthouse_describe_certificates`（`SearchKey` 传域名）或 `lighthouse_describe_certificate_detail`（`CertificateId`）查看状态与验证信息，均为只读、直接执行；签发通常需几分钟到几小时，期间不重复申请，`_dnsauth` 开头的验证记录不要删除
5. **下载与部署**：签发后由用户在 [SSL 证书控制台](https://console.cloud.tencent.com/ssl) 下载 **Nginx 格式**并上传到实例，再按**方案一**第 3 步起完成校验、配置与验证
6. **交付提醒**：告知到期日，到期前需重新申请并重新上传

## 方案三：申请免费证书（Let's Encrypt，自动）

私钥在实例上生成，**全程不经过对话**。一个站点申请一张证书，`-d` 只包含该站点、且已通过检查 2 的域名。

1. **备份配置**（确认后执行）
   ```bash
   cp -a /etc/nginx /etc/nginx.bak.$(date +%Y%m%d%H%M%S) && nginx -t
   ```
2. **确认 server 块**：存在监听 80、`server_name` 包含目标域名的配置（有 `AAAA` 时还需 `listen [::]:80`），模板见 `references/nginx-https.md`
3. **安装 certbot**（后台，套用上方模板）
   ```bash
   # Ubuntu / Debian
   nohup bash -o pipefail -c 'apt-get update && apt-get install -y certbot python3-certbot-nginx; echo "__EXIT__=$?"' > /tmp/ssl_setup.log 2>&1 &
   ```
   ```bash
   # CentOS / OpenCloudOS / TencentOS
   nohup bash -o pipefail -c 'yum install -y certbot python3-certbot-nginx; echo "__EXIT__=$?"' > /tmp/ssl_setup.log 2>&1 &
   ```
   完成后 `certbot --version` 验证。包不存在或安装失败 → 改用 acme.sh（`references/nginx-https.md` 第 3 节）
4. **申请并自动配置 HTTPS**（后台）
   ```bash
   nohup bash -o pipefail -c 'certbot --nginx -d example.com -d www.example.com --non-interactive --agree-tos --register-unsafely-without-email --redirect; echo "__EXIT__=$?"' > /tmp/ssl_setup.log 2>&1 &
   ```
   - 用户提供邮箱时用 `-m <邮箱>` 替换 `--register-unsafely-without-email`，可收到到期提醒；不编造邮箱
   - `--redirect` 同时配置 HTTP → HTTPS 跳转；用户不要跳转时去掉
5. **验证**
   ```bash
   nginx -t && certbot certificates && curl -sI https://example.com | head -1
   ```
6. **确认自动续期**
   ```bash
   (systemctl list-timers 2>/dev/null | grep -i certbot || crontab -l 2>/dev/null | grep -i certbot) && certbot renew --dry-run
   ```

申请失败时按 `references/troubleshooting.md` 排查，不要循环重试；排查后仍无法申请，可建议用户改用方案一或方案二。

## 查询账号下的证书（🟢 只读，直接执行）

用户说"我账号下的证书""证书列表""控制台里的证书""哪些证书快过期"时走本节；问"网站上的证书还剩多久"时走下方「证书巡检」（看实例上实际生效的证书）。
用户说已在腾讯云买过证书、准备走方案一时，也可先查本节确认有覆盖目标域名的有效证书。

1. 直接调用 `lighthouse_describe_certificates`（固定工具，对应 `ssl/2019-12-05/DescribeCertificates`）。只读查询，**不需要审批，也不需要先搜索接口**。
2. **分页**：`Limit` 最大 1000，传 `{"Offset": 0, "Limit": 1000}`；以返回的 `TotalCount` 判断是否还需 `Offset += 1000` 继续拉取，**拉全之前不对数量或分布下结论**。
3. **按需筛选**（减少数据量）：
   - 按域名：`SearchKey`（模糊匹配域名、证书 ID、备注）
   - 只看有效 / 已过期：`CertificateStatus: [1]` / `[3]`（1 = 已通过，3 = 已过期）
   - 快过期优先：`ExpirationSort: "ASC"`
4. **时间**：`CertBeginTime` / `CertEndTime` 是北京时间字符串（不带时区），直接按东八区展示，**不要再 +8 小时**。
5. **输出**：先说总数和查询范围；按下方「证书巡检」的健康度表**先列有问题的**（已颁发且 30 天内到期、已过期但域名可能仍在用）；再给状态分布；明细按用户需要列出或分页。用运维语言，不粘贴原始 JSON，不展示接口名。
6. 权限不足时如实说明当前授权无法查询 SSL 证书，给出 [SSL 证书控制台](https://console.cloud.tencent.com/ssl) 入口，不要重试。

## 证书巡检（🟢 只读）

用户问"证书还有多久过期 / 续期正常吗"时，在实例上检查线上实际生效的证书：

```bash
for d in example.com www.example.com; do r=$(echo | timeout 10 openssl s_client -servername "$d" -connect "$d:443" 2>/dev/null | openssl x509 -noout -issuer -enddate 2>/dev/null | tr '\n' ' '); echo "$d ${r:-N/A（未获取到证书）}"; done
```

`issuer` 用于区分来源（含 `Let's Encrypt` 为免费证书，其他为自有或购买证书）；`notAfter` 为 GMT 时间，换算为用户本地时区（东八区 +8 小时）后按下表汇总，**先列有问题的**：

| 健康度 | 判定 | 建议 |
|:------:|------|------|
| 🔴 | 已过期 / 剩余 < 7 天 / 无法获取证书 | 免费证书立即排查续期；自有或购买证书提醒用户尽快续费并重新上传 |
| 🟡 | 剩余 7 ~ 30 天 | 免费证书应已进入自动续期窗口，检查续期任务与 `--dry-run`；自有或购买证书提醒用户提前续费 |
| 🟢 | 剩余 > 30 天（免费证书还需续期任务存在） | 无需处理 |

## 交付

说明：已开启 HTTPS 的域名、证书来源（自有 / 腾讯云购买 / 免费）、到期日期（本地时区）、是否自动续期、是否已配置 HTTP 跳转。
自有和购买的证书要提醒到期需手动续费并重新部署。验证未通过前不说"已完成"；用运维语言描述，不粘贴大段日志。

## 注意事项

- 修改 Nginx 前必须备份，重载前必须 `nginx -t`；失败用备份恢复
- 不向用户索要、不在对话中展示任何 DNS API 密钥、云 API 密钥或证书私钥
- 不擅自删除旧证书文件或其他站点的配置；替换证书时保留旧文件直到新证书验证通过
- 免费证书申请失败先排查再重试，避免触发频率限制
- 首次配置完成后建议创建快照（`lighthouse-snapshot-management`），便于回滚

## 参考资料

- `references/nginx-https.md` — Nginx HTTPS 模板（含 IPv6）、自有证书部署与校验、acme.sh 回退（含国内镜像）
- `references/troubleshooting.md` — 申请 / 配置 / 访问三阶段的常见故障与处理
