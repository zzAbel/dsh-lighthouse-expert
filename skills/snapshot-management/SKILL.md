---
name: lighthouse-snapshot-management
description: |
  Lighthouse 快照与镜像管理。用于查询、创建、重命名系统盘快照，查询镜像；
  删除/回滚快照、创建/删除自定义镜像当前需引导到控制台。
  触发场景：用户提到"快照"、"snapshot"、"镜像"、"image"、"回滚"、"备份系统盘"。
user-invocable: true
---

> 未登录时请用户使用对话中的腾讯云登录卡片；侧栏仅作为可选账号管理入口。不要索要或展示授权码、令牌、密钥。
> 本文工具名在 DSH 中按 lighthouse_<云端工具名> 注册；特殊映射：describe_instances → lighthouse_list_instances。
> 以当前会话实际注册的工具及 schema 为准；固定工具没有的能力，先用 lighthouse_infra_search_apis 查找腾讯云 API（覆盖全部产品，如 SSL 证书、DNSPod），查询类直接执行、变更类经宿主审批；确实没有接口时再如实说明并给控制台入口。可用 lighthouse_list_cloud_tools 查询固定能力。修改操作必须经过宿主审批，高风险操作还需针对对象及影响获得二次确认。


# 快照与镜像

管理 Lighthouse 实例的系统盘快照，查询镜像。

## 支持的操作

按当前 Lighthouse 插件 实际提供的工具列出。**能力以本会话 `tools/list` 为准**：表中"当前不可用"的操作若后续出现对应工具，再按工具 schema 使用。

| 操作 | 风险 | 工具 | 说明 |
|------|:----:|------|------|
| 查询快照 | 🟢 | `describe_snapshots` | 支持按 `SnapshotIds` 精确查询，列表默认 20 条需分页 |
| 查询快照可执行的操作 | 🟢 | `describe_snapshots_denied_actions` | 返回被禁止的操作及原因（如关联实例已隔离时不能回滚），用户问"为什么不能回滚 / 删除"时先查它 |
| 查询资源配额 | 🟢 | `describe_general_resource_quotas` | `ResourceNames=["SNAPSHOT"]`，创建前确认快照配额是否已满 |
| 创建快照 | 🟡 | `create_instance_snapshot` | 为实例**系统盘**创建快照 |
| 重命名快照 | 🟡 | `modify_snapshot_attribute` | 仅修改属性，**不能用于删除** |
| 查询镜像 | 🟢 | `describe_blueprints` | 系统镜像、自定义镜像、共享镜像 |
| 删除快照 | 🔴 | 动态 API `DeleteSnapshots` | 需二次确认与审批，见下方「删除与回滚快照、自定义镜像」 |
| 回滚快照 | 🔴 | 动态 API `ApplyInstanceSnapshot` | 实例须已停止，需二次确认与审批 |
| 创建 / 删除自定义镜像 | 🟡 / 🔴 | 动态 API `CreateBlueprint` / `DeleteBlueprints` | 需审批，删除前确认未被使用 |

删除、回滚快照与自定义镜像通过动态 API 执行，流程见下方「删除与回滚快照、自定义镜像」；用户更愿意自己操作时给 [轻量应用服务器控制台](https://console.cloud.tencent.com/lighthouse/snapshot) 入口。

## ID 格式

| 类型 | 格式 | 示例 |
|------|------|------|
| 快照 ID | `lhsnap-` + 8 位 | `lhsnap-4ccwavrf` |
| 磁盘 ID | `lhdisk-` + 8 位 | `lhdisk-j6g8x0m9` |
| 镜像 ID | `lhbp-` + 8 位 | `lhbp-nspvqrsg` |

ID 一律从查询结果获取，不臆造。

## 快照列表字段

`describe_snapshots` 返回表格，主要列：

| 列 | 说明 |
|----|------|
| Snapshot State | 快照状态，见下表 |
| Percent | 创建进度（0–100） |
| Latest Operation | 最近一次操作，如 `CreateInstanceSnapshot`、`ApplyInstanceSnapshot`（回滚） |
| LatestOperationState | 最近一次操作结果：`SUCCESS` / `FAILED` / `OPERATING` |
| CreatedTime | UTC 时间（`Z` 结尾），展示前 +8 小时 |
| Disk Usage / Disk Id / Disk Size | 磁盘类型（`SYSTEM_DISK`）、磁盘 ID、容量 GB |

## 快照状态

| 字段 | 值 | 说明 |
|------|----|------|
| Snapshot State | `NORMAL` | **可用**（就绪状态，实测已有快照均为此值） |
| Snapshot State | `CREATING` / `ROLLBACKING` | 创建中 / 回滚中（中间状态） |
| LatestOperationState | `SUCCESS` / `OPERATING` / `FAILED` | 最近一次操作成功 / 执行中 / 失败 |

> 遇到表中没有的状态值，按原值告诉用户，不要猜测含义。

## 创建前须知

- 每个地域免费快照上限 = 实例数 × 2，**最多 20 个**；**存储型套餐实例不支持创建快照**
- 销毁实例时会同步删除该实例的全部快照
- 快照通常 5 分钟内创建完成，过程中无需关机；内存中未落盘的数据不会进入快照，重要业务建议先停写或在低峰期做

## 创建快照

1. `describe_instances` 获取实例 ID 与地域，确认是用户要的实例
2. 先用 `describe_general_resource_quotas`（`ResourceNames=["SNAPSHOT"]`）确认该地域快照配额：
   返回 `Resource Quota Available` 为 0 时**创建一定会被拒绝**，告诉用户需先在控制台删除旧快照，不要反复重试
3. 用户确认后调用 `create_instance_snapshot`（`SnapshotName` 可选，最长 60 字符）
4. 记下返回的快照 ID，用 `describe_snapshots` + `SnapshotIds=[该 ID]` 轮询：
   - `Snapshot State=NORMAL` 且 `LatestOperationState=SUCCESS`（`Percent=100`）→ **完成**
   - `LatestOperationState=FAILED` → **失败**，如实报告，不自动重试
   - `CREATING` / `OPERATING` → 继续等待，间隔 15–30 秒，参考 `Percent` 告诉用户进度
   - 超过 **20 分钟**仍未完成 → 停止轮询，告诉用户快照仍在创建、可稍后再查，不要无限等待
   - 查询报错 ≠ 快照不存在，先重试查询，不要据此重新创建（会产生重复快照）

创建快照期间不影响实例运行。

## 删除与回滚快照、自定义镜像（动态 API）

通过 `lighthouse_infra_call_api` 执行，`service: lighthouse`、`version: 2020-03-24`，`region` 传资源所在地域；参数不确定时先 `lighthouse_infra_describe_api`。每次调用都经宿主审批，以复查结果为准，不要声称已完成。

**回滚快照**（🔴）`ApplyInstanceSnapshot`（`InstanceId`、`SnapshotId`）：
1. `describe_snapshots` 确认快照属于该实例、状态为 NORMAL，并告知快照创建时间；`describe_snapshots_denied_actions` 确认回滚未被禁止
2. 说明影响：系统盘会恢复为快照时刻的数据，**之后写入的数据全部丢失且不可恢复**；配额允许时建议先为当前系统盘再建一个快照
3. 实例必须为 STOPPED：未停止时按 `lighthouse-instance-management` 的停止流程处理（同样需要确认），不擅自停机
4. 得到用户针对该实例与快照的明确确认后提交；轮询 `describe_snapshots` / `describe_instances` 直到回滚完成，再提醒用户按需开机

**删除快照**（🔴）`DeleteSnapshots`（`SnapshotIds`）：
1. 列出要删除的快照 ID、名称、所属实例、创建时间；`describe_snapshots_denied_actions` 确认可删除
2. 说明删除后无法恢复、不能再用于回滚；只删用户点名的快照，不按条件批量清理
3. 确认后提交，再用 `describe_snapshots` 复查已不存在

**自定义镜像**：创建 `CreateBlueprint`（🟡，`BlueprintName` 必填，`InstanceId` 指定来源实例；建议关机后制作以保证数据一致，`ForcePowerOff` 会强制关机，传之前须用户同意）；
删除 `DeleteBlueprints`（🔴，`BlueprintIds`，删除前确认没有正在用它创建或重装的实例）。完成后用 `describe_blueprints` 复查。

## 安全规则

- 🟡 创建、重命名前先确认目标实例 / 快照
- 🔴 删除、回滚不可逆：先说明影响并获得用户针对该快照的明确确认，宿主审批后再执行
- 快照只覆盖**系统盘**；用户有数据盘时提醒数据盘需单独备份（`describe_disk_backups` / `create_disk_backup`）
