# 贡献说明

## 开发

Node.js >= 22。执行 `npm install --ignore-scripts`、`npm run check`。pnpm 用户可以使用现有 lockfile 安装。插件在安装和构建时只读取本仓库内容，不需要其他仓库权限。

## 内容维护

- `skills/`、`setup/` 与 `generated/expert-prompt.txt` 是本仓库直接维护的源文件，按 TCCLI 方案编写：工具名写实际注册的 `lighthouse_*` 名称，固定工具没有的能力通过动态 API（`lighthouse_infra_*`）完成。
- 本仓库不再从其他内容仓库同步。其他平台的专家内容若迁移到 TCCLI 方案，再另行设计共同维护方式。
- 修改 skill 后执行 `npm run check`；`test/expert.test.js` 会校验 skill 可加载、引用文件存在、不含其他平台表述。
- 不提交账号令牌、云密钥、私有链接或未获准公开的内容。

## 发布

内容随插件版本发行，运行时不拉取新内容。发布前必须验证类型检查、构建、单测、引用完整性、发行包和目标 DSH 宿主兼容性。来源版权与许可证必须审查并保留；仓库地址和发布主体未确定前不得将本地候选版宣称为正式公开发行。

原连接器基于 lanluohaisi/dsh-lighthouse-expert，保留原 MIT LICENSE。新增业务内容的公开授权另行核对，不因沿用插件许可证自动推定获得授权。
