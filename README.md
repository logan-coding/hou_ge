# PR 审查助理

发现指定飞书群中的 GitHub PR 链接，核对 GitHub 状态后自动 Approve。支持 Web 记录、暂停与排除、异常核对、日／周／月报告；PR 目标直接按当前消息链接提取。

- [运行指南](./docs/操作指南/PR审查助理运行.md)：环境、数据库、配置、演练、真实批准和恢复步骤。
- [Mac 后台托管](./docs/操作指南/PR审查助理运行.md#61-macos-长期运行launchd)：登录后启动、退出后重启，统一管理 worker 状态和日志。
- [后台手动删除](./docs/操作指南/PR审查助理运行.md#91-后台手动删除数据)：选择类别和截止日期、预览、输入“删除”确认；执行前停止 worker。
- [配置说明](./docs/技术方案/接入配置.md)：全部字段、GitHub token 创建与生效方式。
- [文档索引](./docs/README.md)：产品需求和技术设计。
- [验证记录](./docs/验证记录/PR审查助理.md)：已完成检查与待验证边界。

运行需要 Node.js 24；默认 dry-run。真实配置保存在被 Git 忽略的 `config/integrations.local.json`，用 `npm run config:init` 初始化。按运行指南完成数据库准备和演练，再开启真实批准。

本机 API 默认使用 `http://127.0.0.1:18317`；开发前端通过 `npm run dev:web` 启动，访问 `http://127.0.0.1:18173`，代理会读取本地配置的 API 端口。API 已在运行时无需再次启动。

Mac 长期运行使用 `npm run worker:start`、`worker:stop`、`worker:restart`、`worker:status`、`worker:logs`。首次须按托管指南执行 `worker:install` 并明确审批、通知开关；后续使用保存的模式。`start:worker` 保留作终端前台演练入口。

当前实现不做代码审查或合并；工作事项跟进助理仍处于设计阶段。

当前默认采用飞书 `user/search`：同一应用完成用户授权后定时搜索指定群，机器人无需入群。消息内有有效 GitHub PR 链接即检查状态，不要求 approve 字样；仅保存规范 PR 链接与必要来源元数据。已关闭、已合并、草稿、本人 PR 以及范围外目标会跳过。

普通聊天不入库、不排队，含 PR 链接的消息也不保存周围聊天正文。业务历史不自动清理，由后台“数据管理”按范围手动删除；已发送通知仅清空正文与错误，必要去重标识保留。未完成或结果待核对的来源受到保护，报告快照和备份另行处理。

大模型只用于报告文字整理，支持 Anthropic Messages 和 OpenAI Chat Completions，可配置 `model.baseUrl`；PR 检查与批准不调用模型。详细配置见运行指南第 12 节。

提交源码、迁移、配置模板、测试、部署文件和正式文档；不提交真实接入配置、环境变量文件、CLI 凭证、构建产物、日志或数据库备份。`docs/superpowers/plans/` 为实施过程记录，可按团队需要保留。
