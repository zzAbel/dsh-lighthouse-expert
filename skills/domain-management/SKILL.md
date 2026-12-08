---
name: lighthouse-domain-management
description: |
  域名与 DNS 解析管理（基于 DNSPod）。用于查询账号下的域名与解析记录，把域名（含子域名）
  解析到轻量实例或其他地址，以及巡检域名与解析是否正常（未生效、记录冲突、已停用）。
  触发场景：用户提到"域名"、"解析"、"DNS"、"绑定域名"、"把域名指向服务器"、"子域名"、"www"、
  "A 记录"、"AAAA"、"IPv6 解析"、"CNAME"、"域名打不开"、"解析不生效"、"域名到期"、"域名巡检"。
user-invocable: true
---

> 未登录时请用户使用对话中的腾讯云登录卡片；侧栏仅作为可选账号管理入口。不要索要或展示授权码、令牌、密钥。
> 本文工具名在 DSH 中按 lighthouse_<云端工具名> 注册；特殊映射：describe_instances → lighthouse_list_instances。
> 以当前会话实际注册的工具及 schema 为准；固定工具没有的能力，先用 lighthouse_infra_search_apis 查找腾讯云 API（覆盖全部产品，如 SSL 证书、DNSPod），查询类直接执行、变更类经宿主审批；确实没有接口时再如实说明并给控制台入口。可用 lighthouse_list_cloud_tools 查询固定能力。修改操作必须经过宿主审批，高风险操作还需针对对象及影响获得二次确认。


# 域名与解析管理

通过 DNSPod 接口管理域名与解析记录，把域名解析到轻量实例或任意地址。HTTPS 证书见 `lighthouse-ssl-certificate`；
网站的 Nginx `server_name` 配置见 `lighthouse-application-deployment`；端口放行见 `lighthouse-firewall-management`。

## 能力边界（先说清再动手）

- 域名与解析基于 **DNSPod**（`dnspod/2021-03-23`）。域名必须托管在当前账号的 DNSPod（或已接入 DNSPod 解析），
  否则无法在此操作，只能引导用户到域名注册商或 DNSPod 控制台处理。
- 只是把域名指向轻量实例：走「工作流程一」，建一条 A 记录指向实例公网 IP。
- 服务器迁移、IP 变更后：直接更新 A 记录的记录值（`lighthouse_modify_record`），不必删了重建。
- 未登录腾讯云或工具缺失时：如实说明暂时无法查询或修改解析，引导用户使用对话卡片登录腾讯云；
  仍可回答通用问题（备案要求、如何修改 DNS 服务器），但不编造域名、记录或任何 ID。

## 固定工具（优先使用）

常用 DNSPod 操作已注册为固定工具，查询类直调、变更类经宿主审批：

| 工具 | 对应接口 | 说明 |
|------|---------|------|
| `lighthouse_describe_domain_list` | `DescribeDomainList` | 域名列表，`Keyword` 过滤、`Offset`/`Limit`（上限 3000）分页 |
| `lighthouse_describe_record_list` | `DescribeRecordList` | 解析记录列表，可按 `SubDomain`/`RecordType` 过滤 |
| `lighthouse_create_record` | `CreateRecord` | 新增记录；`SubDomain` 不传默认 `@` |
| `lighthouse_modify_record` | `ModifyRecord` | 修改记录；`SubDomain` 不传会改为 `@`、`Status` 不传会重新启用 |
| `lighthouse_modify_record_status` | `ModifyRecordStatus` | 启用/停用（`Status: ENABLE`/`DISABLE`） |
| `lighthouse_delete_record` | `DeleteRecord` | 删除记录（数字 `RecordId`，不可恢复） |

## 动态 API（固定工具没有的能力）

把域名加入/移出 DNSPod（`CreateDomain`/`DeleteDomain`）、解析套餐与线路详情等：
查询用 `lighthouse_infra_read_api`（直接执行），变更用 `lighthouse_infra_call_api`（宿主审批），
`service: dnspod`、`version: 2021-03-23`；参数不确定时先 `lighthouse_infra_describe_api`。

## 核心概念与 ID

| 概念 | 格式 | 来源 |
|------|------|------|
| 域名 | `example.com`（不带协议、路径、`www`） | `DescribeDomainList`，不臆造 |
| 记录 ID | 数字 `RecordId` | `DescribeRecordList`，不臆造；与任何 `lhdr-`/`lhdo-` ID 不可互换 |
| 主机记录 | `@` / `www` / `api` … | `@` 表示主域名本身，接口参数名为 `SubDomain` |
| 记录类型 | `A` / `AAAA` / `CNAME` / `MX` / `TXT` … | 以解析需求而定；IPv6 地址用 `AAAA` |
| 线路 | `RecordLine`，一般为 `默认` | 不确定时先看同域名现有记录 |
| 状态 | `Status: ENABLE` / `DISABLE` | `DISABLE` 的记录不生效 |

同一子域名同一线路同类记录应只指向一个地址；多值解析（如双 IP）需明确用户意图后再建多条。

## 查询规则（必须）

1. **确认托管** — `lighthouse_describe_domain_list`（`Keyword` 传主域名），核对 `Name` 完全相等；搜不到说明域名不在当前账号的 DNSPod（或只有共享权限），如实说明，不臆造记录
2. **读记录** — `lighthouse_describe_record_list`（`Domain` 必填，可加 `SubDomain` / `RecordType`，`Limit` 最大 3000）拿到 `RecordId`、`Name`、`Type`、`Line`、`Value`、`TTL`、`Status`；新增前也先查，避免同名同类型冲突
3. **分页**：`DescribeDomainList` 默认 20 条（`Limit` 上限 3000），首次 `Offset=0` 拉全，读返回的总数量，未拉全则继续翻页
4. **失败不等于空**：查询报错、未授权或返回异常时，如实说明失败，**不能当成"没有域名 / 没有解析"**
5. 拉全或核对总数之前，不对"有几个域名、某域名有哪些解析、解析是否冲突"下结论

## 工作流程一：把域名解析到实例（最常见）

1. **定位实例** — `describe_instances` 确认目标实例的 `InstanceId`、地域、公网 IP；有多台且用户未指定时先确认
2. **确认托管** — `lighthouse_describe_domain_list` 按主域名确认域名在当前账号 DNSPod；不在则引导用户先接入解析，不继续
3. **查重** — `lighthouse_describe_record_list`（`Domain` + `SubDomain` + `RecordType: A`）检查目标子域名：
   - 已指向同一实例 IP → 不重复创建，直接告知
   - 已指向**其他 IP** → 说明冲突，确认是否改绑（用 `lighthouse_modify_record` 改记录值，而不是删了重建）
4. **创建** — 确认后 `lighthouse_create_record`：必填 `Domain`、`RecordType: A`、`RecordLine`（一般 `默认`）、`Value`（实例公网 IP）、`SubDomain`（不传即 `@`）；用户未特别说明时常见做法是同时建 `@` 和 `www`
5. **复查** — 再次 `lighthouse_describe_record_list` 确认新记录 `Status: ENABLE`、`Value` 与实例公网 IP 一致
6. **交付与提醒**：
   - 解析生效需要时间（按 TTL，常见 600 秒，受本地缓存影响），不把"刚创建"说成"已可访问"
   - **中国内地地域**实例用域名对外提供网站服务需完成 ICP 备案，未备案时 80/443 访问可能被拦截；中国香港及境外地域无需备案
   - 网站访问还需：Web 服务的 `server_name` 包含该域名、防火墙放行 80/443（轻量默认通常已放行 IPv4，以查询为准）
   - 需要 HTTPS → 转 `lighthouse-ssl-certificate`

**创建结果不确定时**（超时、报错但可能已生效）：先查询是否已存在该子域名记录，再决定是否重试，避免产生重复记录。

## 工作流程二：修改与改绑

- **改记录值 / 改子域名 / 换线路**：`lighthouse_modify_record`，必填 `Domain`、`RecordId`、`RecordType`、`RecordLine`、`Value`；
  **`SubDomain` 不传会被改成 `@`、`Status` 不传会重新启用已停用的记录**，只改一个字段时其余字段按查询结果原值回传
- **改绑到另一台实例**：直接把 A 记录的 `Value` 改为新实例公网 IP 并复查；旧实例下线时提醒用户核对其余解析
- **临时停用**：`lighthouse_modify_record_status`，`Status` 显式传 `ENABLE` / `DISABLE`；不想删记录时优先用它

## 工作流程三：域名与解析巡检（🟢 只读）

用户问"我的域名都正常吗 / 为什么打不开 / 有没有快到期的"时：

1. 拉全 `DescribeDomainList` 与各域名的 `DescribeRecordList`
2. 按下表分级汇总，**先列有问题的**，正常项只给数量：

| 健康度 | 判定 |
|:------:|------|
| 🔴 | 用户报告打不开的站点，其记录 `DISABLE`、不存在，或指向的实例已关机/公网 IP 已变化 |
| 🟠 | 同一子域名同线路同类型存在多条记录指向不同地址；站点记录指向的实例已销毁 |
| 🟡 | 记录 TTL 异常（过短/过长）；站点在用域名未做显式解析（依赖泛解析等） |
| 🟢 | 记录 `ENABLE` 且指向现存实例的正确公网 IP |

3. 每个问题项给出：域名 / 子域名、指向的地址、问题、建议动作。巡检只读，不顺手修改任何记录
4. 域名到期信息以 DNSPod 返回的 `Grade`/到期字段或注册商为准，接口没有时如实说明，引导用户到控制台确认

## 删除

- **删除解析记录**（🟡）：先展示主机记录、类型、值，说明删除后该地址将无法访问，确认后 `lighthouse_delete_record`（不可恢复，用数字 `RecordId`）并复查已查不到该记录。
- 用户要退还或销毁实例时，提醒其处理指向该实例的解析记录，避免域名指向已失效的地址。

## 时间与生效

- 解析按 `TTL` 生效（常见 600 秒）；本地 DNS 缓存可能进一步延迟，向用户说明"几分钟内生效"
- `MX` / `NS` / `CAA` 影响邮件、解析托管和证书签发，改动前说明后果
- 可用记录类型和最小 TTL 以域名套餐为准，失败时按返回说明，不反复重试

## 常见问题

| 现象 | 原因 | 处理 |
|------|------|------|
| 解析已创建但域名打不开 | 未生效 / 记录 `DISABLE` / 未备案 / 防火墙未放行 / Web 服务未监听或 `server_name` 不含该域名 | 依次排查：记录状态与值 → TTL 等待 → 备案 → 防火墙 → 实例上 `ss -tlnp` |
| 记录存在但指向别处 | 历史记录未清理，或多条同类记录 | 拉全该子域名记录核对，确认后删除多余记录 |
| 只有 IPv6 访问异常 | 记录为 `AAAA`，但实例未放行 IPv6 或服务未监听 IPv6 | 检查防火墙 IPv6 规则与服务监听地址 |
| `DescribeDomainList` 搜不到域名 | 域名不在当前账号 DNSPod 或仅有共享权限 | 引导用户到 DNSPod/注册商处理，不臆造记录 |
| 找不到某子域名的解析 | 未拉全分页或查错域名 | 拉全后按 `SubDomain` 精确核对 |

## 汇报规范

- 用"已把 www.example.com 解析到服务器 1.2.3.4"这类运维语言，不罗列内部接口名与参数
- 只处理用户明确指定的域名，不批量改动账号下其他域名
- 中文域名按用户提供的原样传入与展示
