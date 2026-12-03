# PR 助理运行说明

本助理监测指定飞书群中的 GitHub PR 链接，核对 GitHub 状态后自动 Approve，不做代码审查或合并。先完成 dry-run，再开启真实批准。

以下命令从项目根目录执行。日常使用走第 1—6 节；全容器演练走第 1、3、8 节。字段细节统一见[接入配置](../技术方案/接入配置.md)，无需手工复制或替换源码。

## 1. 准备项目

需要 Node.js 24；本机运行还需要 PostgreSQL 17 和飞书 CLI。已有 nvm 时：

```bash
cd /Users/tt/workspace/hou_ge
nvm install 24
nvm use
node --version
npm ci
npm run config:init
```

其他机器将 `cd` 后的路径换成实际检出目录。确认 Node 显示 `v24...`。`config:init` 创建或补充 `config/integrations.local.json`，保留已有值并生成缺失的 Web 口令；已有对象缺少的其他子字段仍需按字段说明补齐。

## 2. 准备数据库：选择一种方式

### 2.1 使用已有 PostgreSQL（本机已有服务时优先）

准备独立的 `hou_ge` 登录账号和业务库。下面以本机管理员 `tt` 为例；其他机器换成实际管理员账号。不要让应用使用管理员账号或测试库。

```bash
psql -h 127.0.0.1 -p 5432 -U tt -d postgres
```

进入 `psql` 后，先用 `\du hou_ge` 和 `\l hou_ge` 查看账号、库是否存在。仅在不存在时执行对应创建命令：

```text
CREATE ROLE hou_ge LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password hou_ge
CREATE DATABASE hou_ge OWNER hou_ge;
\q
```

`\password` 会提示输入两次密码。已有账号时使用已知密码，需重置时再单独执行 `\password hou_ge`；已有库应确认 `hou_ge` 有建表及建 schema 权限。

将本地配置中的 `runtime.databaseUrl` 填为：

```text
postgres://hou_ge:你设置的密码@127.0.0.1:5432/hou_ge
```

密码中的 URL 特殊字符需编码。验证连接：

```bash
psql -h 127.0.0.1 -p 5432 -U hou_ge -d hou_ge -W -c 'SELECT current_user, current_database();'
```

检查两列均为 `hou_ge`。配置文件只描述连接，不会自动创建账号或数据库。

### 2.2 使用 Docker 数据库（本机练习）

先启动 Docker Desktop/daemon，确认 `docker version` 同时有 Client 和 Server。检查端口：

```bash
lsof -nP -iTCP:5432 -sTCP:LISTEN
```

已有 PostgreSQL 占用 5432 时，可使用上面的已有服务；若仍要另开容器，将 `deploy/docker-compose.yml` 的数据库端口映射改为 `127.0.0.1:55432:5432`，本机连接地址也改用 55432，避免停掉已有数据库。

```bash
docker compose -f deploy/docker-compose.yml up -d postgres
docker compose -f deploy/docker-compose.yml exec postgres pg_isready -U hou_ge -d hou_ge
```

确认显示 accepting connections。当前 Compose 初始化账号、库均为 `hou_ge`，练习密码固定为 `hou_ge_dev`；本机配置使用 `postgres://hou_ge:hou_ge_dev@127.0.0.1:5432/hou_ge`，端口按实际映射调整。

## 3. 填写接入配置

在编辑器打开 `config/integrations.local.json`，按顺序填写：

1. 飞书 `appId`、`appSecret`、至少一个真实群 ID 到 `chatIds`。默认免入群方案为 `identity="user"`、`messageSource.mode="search"`，需在同一操作系统账号下为同一应用执行 `lark-cli auth login --scope "search:message"`。bot/events 方案则需机器人入群、群消息权限及订阅 `im.message.receive_v1`。详情见[飞书接入](../技术方案/接入配置.md#2-飞书字段)。
2. 按[GitHub Token 创建与更换](./GitHub%20Token%20创建与更换.md)填写 `github.auth.token`，首次将 `github.repositories` 限定为允许测试的仓库。
3. 核对第 2 节准备的数据库地址，保存 `runtime.webToken` 用于网页登录。本机 `runtime.host` 使用 `127.0.0.1`，API 端口默认 18317。
4. 首次保持 `model.enabled=false`、`feishu.notifications.chatId=""`。模型和通知后续按需开启。

完整类型、必填项、环境变量与修改生效方式见[配置字段说明](../技术方案/接入配置.md)。真实配置已被 Git 忽略，不填入示例文件、文档或聊天。

## 4. 迁移与诊断

```bash
npm install -g @larksuite/cli@1.0.98
npm run db:migrate
npm run doctor
npm run build:web
```

| 检查 | 应看到的结果 |
| --- | --- |
| 迁移 | 首次显示 `Applied ...sql`；重复执行不重复应用 |
| doctor | `Database OK`、正确的 `GitHub identity`、各关注群 `Feishu readable`，身份和 source 与配置一致 |
| Web 构建 | 构建成功并生成 `apps/web/dist` |

doctor 不提交批准，也不完整验证仓库写权限或实时消息覆盖。任一步失败先处理错误，再继续启动。

## 5. 启动与演练

两个终端都先进入同一项目目录并执行 `nvm use`。如使用 `HOU_GE_CONFIG`，两边须指定同一文件。

终端 A：

```bash
cd /Users/tt/workspace/hou_ge
nvm use
npm run start:api
```

终端 B：

```bash
cd /Users/tt/workspace/hou_ge
nvm use
APPROVE_ENABLED=0 SEND_FEISHU=0 npm run start:worker
```

访问 `http://127.0.0.1:18317`，输入 `runtime.webToken`。确认 API 显示监听地址，worker 显示正确 GitHub 身份及 `DRY-RUN`，events 模式还应显示 CLI ready。

1. user/search 首次启动后等待进入下一分钟，再在关注群发送 `请 approve 完整GitHub-PR链接`，检查记录为 dry-run，GitHub 没有增加批准。
2. 发送普通 PR 链接、列表外仓库及重复消息，核对是否符合规则。
3. 测试已合并、已关闭、草稿和自己创建的 PR，应分别跳过；检查来源、身份、版本与原因。
4. 暂停助理或排除 PR，确认相应请求跳过；恢复后可手动重新处理目标请求。

首次启动前的历史不批准；重启使用保存的游标补拉。新提交需要新的群消息携带该 PR 链接。已入库的新修订会阻止旧修订继续执行；**目前未完整接入消息撤回事件，撤回消息不能保证取消排队动作，需在 Web 暂停或排除 PR。** 暂停返回前可能等待已开始的外部写入结束，已提交的批准不会自动撤销。

## 6. 开启真实批准

在终端 B 按 Ctrl+C 停止原 worker，再启动：

```bash
APPROVE_ENABLED=1 SEND_FEISHU=0 npm run start:worker
```

确认日志为 LIVE，使用他人创建且允许测试的 PR 发送一条新请求，核对 GitHub 上的批准身份、commit 与 review ID。重复请求应记录已处理，不重复批准。Approve 不代表代码审查、合并或交付。

需要飞书通知时，先核对 `feishu.notifications.chatId`，再重启 worker：

```bash
APPROVE_ENABLED=1 SEND_FEISHU=1 npm run start:worker
```

恢复演练时，停止原 worker，再按第 5 节以两个开关均为 `0` 启动。仅保留一个 worker。

### 6.1 macOS 长期运行：launchd

完成前面的演练后，本机长期运行使用用户级 LaunchAgent。worker 在当前用户登录后自动启动，进程退出后由 launchd 拉起；电脑休眠或关机期间不处理任务。API 和 PostgreSQL 仍按各自方式运行。

首次安装先进入项目并执行 `nvm use`。明确选择审批和通知模式，例如真实审批、关闭通知：

```bash
APPROVE_ENABLED=1 SEND_FEISHU=0 npm run worker:install
```

演练使用 `APPROVE_ENABLED=0 SEND_FEISHU=0`。安装只生成托管配置，不启动服务。需要先检查生成结果时，在安装命令末尾加 `-- --dry-run`，预览保存在 `.run/worker/LaunchAgent.preview.plist`。

首次接管前，正常停止另一终端、旧后台进程或容器里的 worker，并确认进程退出。托管命令不会自动终止未托管实例；数据库锁被占用时会提示查看状态。之后统一使用：

| 命令 | 行为 |
| --- | --- |
| `npm run worker:start` | 启用登录启动，启动并等待当前 PID 获得锁和发布就绪心跳；已经运行时返回原实例状态 |
| `npm run worker:stop` | 禁用登录启动并正常停止；下次 `worker:start` 恢复 |
| `npm run worker:restart` | 先停止并等待原进程退出，再按保存的模式启动 |
| `npm run worker:status` | 查看托管进程、数据库锁、历史心跳、审批/通知模式和飞书读取状态 |
| `npm run worker:logs` | 输出最近日志并持续跟随；Ctrl+C 只退出查看 |
| `npm run worker:uninstall` | 停止并卸载托管配置，保留日志、业务数据和接入配置 |

状态中的心跳和飞书结果是最近一次上报；未匹配当前托管 PID 或锁已释放时会明确标注历史状态，避免将上一个实例的健康状态当作当前状态。启动就绪表示进程持锁并完成 worker 初始化，飞书能否成功读取仍需查看其独立状态。启动等待超时后 LaunchAgent 仍会继续尝试启动，可查看日志排查或使用 `worker:stop` 停止重试。

本地安装设置保存在被 Git 忽略的 `config/worker.local.json`，仅包含项目、Node/CLI/接入配置路径和两个模式开关。启动固定使用安装时的 Node 24 路径、工作目录和 CLI 搜索路径，不依赖终端的 nvm 初始化。飞书继续使用同一 macOS 用户的 CLI 凭证。真实接入凭据保留在原配置与 CLI 凭证存储，不复制进 plist。

LaunchAgent 位于 `~/Library/LaunchAgents/com.hou-ge.worker.<项目路径摘要>.plist`，日志位于 `.run/worker/stdout.log` 和 `.run/worker/stderr.log`。安装配置、plist 和新日志限制为当前用户可读写。日志持续追加，按本机运维安排归档；旧启动方式的日志文件保留。退出重试间隔为 30 秒，正常停止给进程最多 180 秒退出；停止命令超时不会启动替代实例。数据库单实例锁继续防止不同入口同时处理任务。

更改审批或通知开关，先停止，再重新安装并启动：

```bash
npm run worker:stop
APPROVE_ENABLED=0 SEND_FEISHU=0 npm run worker:install
npm run worker:start
```

以后仅给 `worker:start` / `worker:restart` 临时设置环境变量不会改变保存的模式。升级 Node、变更 CLI 安装路径、移动项目或更换接入配置路径时也需停止后重新安装。移动项目前先在旧路径执行 `worker:uninstall`，避免旧路径的登录任务继续尝试启动。业务接入配置的热更新规则保持不变。

托管后直接对 worker 发送信号可能触发自动拉起，日常停止统一使用 `worker:stop`。手动删除业务历史前同样先执行 `worker:stop`，保持 API 可用，删除完成后执行 `worker:start`。

## 7. 报告与异常恢复

飞书消息读取遇到 CLI `network/transport` 错误时，先按 1、3、7 秒加少量随机延迟重试，最多重试 3 次；该机制只用于消息搜索与历史读取。授权、权限及消息格式错误不会这样重试，发送通知和批准 PR 也不会因该机制自动重发。重试耗尽后，保留原游标，等待下轮轮询补拉。

升级到包含 `010_review_reliability.sql` 的版本后，启动 API 和 worker 前必须先执行 `npm run db:migrate`。通知首次发送与未知结果核对分别限批；核对失败会退避，达到上限或原目标未知时进入 `manual_review`。可在“报告 → 通知结果待核对”查看标识和原目标，并到原飞书会话核实；系统不会自动重发未知结果。新报告及绑定目标的通知意图同事务保存：若记录异常缺失，重试仅恢复为人工核对，不自动发送。旧报告的原始通知意图未知，升级不会按当前配置自动补发历史通知。

Web 单独显示飞书读取状态：失败时展示失败时间、连续失败轮数和错误详情；所有关注群完整轮询成功后显示“已恢复”，历史异常保留在详情中。心跳正常不会解除读取失败告警，飞书恢复也不会清除其他后台错误。

各群独立推进读取游标：一个群读取失败后仍继续读取其他关注群，失败群保留进度等待下轮重试。只要有群失败，整轮状态仍显示失败，不会被其他群的成功覆盖。

搜索或历史读取发现消息 ID 后，再按最多 50 条一批读取原始消息快照，以毫秒级创建时间判断首次监测边界，用原始更新时间区分编辑修订。原始详情缺失或不完整时保留游标，不退回分钟时间处理。正文和时间取自同一个快照；消息删除按空修订处理，仍只在数据库中保存 PR 链接和必要来源元数据。

升级时先执行 `npm run db:migrate`，新增迁移 `007_message_metadata.sql`。旧消息首次补齐精确元数据时保留原来源和动作 ID，不为未变化的旧请求重新排队。已完成的 `approved/already-approved` 请求不能因重放而再次批准；需有新来源请求。来源修订入库与最终批准共用来源锁，已入库的失效修订会阻止旧来源执行。

若出现 `lookup open.feishu.cn: no such host`，在 worker 所在机器检查 `dscacheutil -q host -a name open.feishu.cn`（macOS）或 `nslookup open.feishu.cn`，再运行 `npm run doctor` 验证实际消息读取。持续失败时排查 DNS、网络切换和 VPN；对比其他经网络管理员允许的 DNS 后再调整，不把服务 IP 写死到 hosts。

PR 助理的“统计”按上海时间的来源接收日期，对当前仍保留的已识别 PR 按仓库和编号去重，并按 GitHub PR 创建者汇总；它不是仓库全部新建 PR 的统计。创建者未知的 PR 单独计数。手动删除历史后，实时统计只覆盖现存明细。点击创建者可查看包含其 PR 的来源记录，一条来源包含多个 PR 时会同时展示其他关联结果。

使用创建者统计前执行 `npm run db:migrate` 应用 `008_pr_authors.sql`，然后按当前部署方式重新启动 API 和 worker；启动 worker 前确认保存的演练／真实批准模式。新查询的 PR 会保存创建者信息。统计页的“补全历史作者”仅在手动确认后按批读取 GitHub，每次最多处理 100 个有动作记录的 PR；可继续执行下一批。无动作记录、无权限或无法访问的 PR 仍显示未知，补全中断可重试。

报告可在 Web 生成，也可运行：

```bash
npm run report -- daily
npm run report -- weekly --previous
npm run report -- monthly --previous
```

`daily|weekly|monthly` 不带 `--previous` 为当前周期截至现在，带参数为完整上一周期。worker 按上海时区每日 08:00、周一 08:00、每月 1 日 08:00 生成上一周期报告；停机错过的周期手动补生成。报告区分请求消息、唯一 PR 和批准动作；PR 状态与遗留清单为生成时快照。

`executing/uncertain` 表示结果未核对，先在 Web 核对远端，或使用真实动作 ID：

```bash
npm run resolve-action -- 123
```

仍无法确认时保持原状态。只有人工确认该次写入没有发送后，才停止 worker、标记可重试并重放指定消息：

```bash
npm run resolve-action -- 123 --confirmed-not-sent
npm run replay -- --message-id om_真实消息ID
```

然后按第 5 节或第 6 节，以明确的演练／真实模式重启 worker。普通失败或演练记录可从 Web 重试；已成功的同一来源不能靠重放反复批准。

历史“未触发”来源也可按消息 ID 重放，使用当前链接识别规则。若来源群已移出关注范围，会补记“已跳过 / outside-groups”，不读取或批准该 PR；不会自动恢复旧群监控。

配置变更后的生效方式见[配置修改与 Web](../技术方案/接入配置.md#8-配置修改与-web)。

## 8. 全容器演练（替代本机运行）

先完成第 1、3 节；数据库由 Compose 创建，无需在宿主机执行第 4 节或安装 CLI。确认 Docker 可用、数据库端口可用，并停止宿主机上的 API/worker。

在本地配置中将数据库地址设为 `postgres://hou_ge:hou_ge_dev@postgres:5432/hou_ge`、`runtime.host` 设为 `0.0.0.0`、端口设为 18317。容器访问数据库始终使用内部服务名 `postgres` 和端口 5432。

```bash
docker compose -f deploy/docker-compose.yml --profile app build
docker compose -f deploy/docker-compose.yml up -d postgres
docker compose -f deploy/docker-compose.yml --profile app run --rm api npm run db:migrate
docker compose -f deploy/docker-compose.yml --profile app run --rm api npm run doctor
APPROVE_ENABLED=0 SEND_FEISHU=0 docker compose -f deploy/docker-compose.yml --profile app up -d api worker
docker compose -f deploy/docker-compose.yml logs --tail 100 worker
```

按第 5 节完成演练。需要真实批准时，使用明确开关重新创建 worker 容器：

```bash
APPROVE_ENABLED=1 SEND_FEISHU=0 docker compose -f deploy/docker-compose.yml --profile app up -d --force-recreate worker
```

当前 Compose 是 bot 模式的本机练习配置；user/search 凭证存储未接入容器，请先采用本机运行。长期使用前，首次初始化时需让 `services.postgres.environment.POSTGRES_PASSWORD` 与本地配置的数据库密码一致；修改后的真实密码不要提交 Git。已有数据卷时需先在 PostgreSQL 中修改角色密码，仅修改 Compose 不会改变原密码，也不要删除数据卷解决连接失败。

网页默认仅绑定宿主机 `127.0.0.1:18317`。远程访问可在自己电脑建立隧道：`ssh -N -L 18317:127.0.0.1:18317 user@实际服务器`，再访问本机 18317 端口。

## 9. 开发验证与备份

数据库测试使用独立且库名以 `_test` 结尾的库，以有建库权限的本机用户执行；连接地址改成实际测试账号：

```bash
createdb hou_ge_test
TEST_DATABASE_URL=postgres://你的本机用户@127.0.0.1:5432/hou_ge_test npm test
npm run typecheck
npm run build:web
```

不提供 `TEST_DATABASE_URL` 时数据库测试会 SKIP。测试使用模拟的 GitHub、飞书和通知，不替代真实接入验收；验证范围见[验证记录](../验证记录/PR审查助理.md)。开发网页可用 `npm run dev:web`，访问 `http://127.0.0.1:18173`；代理读取本地配置中的 API 端口，修改配置后需重启开发服务。

容器数据库备份示例：

```bash
mkdir -p backups
docker compose -f deploy/docker-compose.yml exec -T postgres pg_dump -U hou_ge -d hou_ge -Fc > backups/hou_ge.dump
```

备份含群消息，已被 Git 忽略。升级前备份；恢复验证使用独立库，不能直接覆盖业务库。

### 9.1 后台手动删除数据

业务历史仅手动删除，不配置自动保留天数，也不会在升级时清理数据。pg-boss 内部任务仍按既有队列规则维护。

首次升级此功能时，先按本节备份并停止 API/worker，再在项目根目录执行：

```bash
npm run db:migrate
npm run build:web
```

迁移会应用 `006_manual_deletion.sql`，增加来源去重标记表及查询索引，不会删除业务记录。之后启动 API；若准备立即清理数据，先保持 worker 停止，完成下列步骤后再按第 5／6 节恢复原有模式。容器部署按第 8 节重新构建并更新应用。

| 页面类别 | 手动处理内容 | 保留或跳过的内容 |
| --- | --- | --- |
| 已结束的 PR 历史 | 同一来源消息的全部修订、识别、动作及已投递任务 | 活跃、待处理、执行中、待核对、有事项关联的来源；保留已删除消息的来源哈希 |
| 周期报告 | 报告正文与事实快照 | 尚有未发送通知的报告；不自动随 PR 来源删除 |
| 已发送通知正文 | 清空正文与错误信息 | 通知记录、发送状态、远端标识及去重键；待发送和结果未知通知 |
| 已投递任务记录 | 删除已发送到队列的 outbox 记录 | 未投递记录；不直接清理 pg-boss 内部任务 |

1. 在后台打开“数据清理”，选择截止日期（上海时间当天零点，不含当天）和数据类别，点击“预览删除范围”。预览不会删除数据。
2. 查看可删除数量及受保护来源数。PR 历史关联删除链接、全部修订、识别、动作及已投递任务；报告须单独选择，通知类别仅清空已发送正文与错误信息。每次最多 500 条来源消息、500 份报告、500 条通知正文和 500 条独立已投递任务；来源关联任务另计。
3. 自行备份后停止 worker。Mac 托管使用 `npm run worker:stop`；终端前台运行时使用 `Ctrl+C`；Compose 运行时使用 `docker compose -f deploy/docker-compose.yml stop worker`。仅在 Web 暂停助理不等于停止 worker。
4. 保持 API 运行，刷新后台确认 worker 已停止；预览超过十分钟或数据发生变化时重新预览。输入“删除”，点击确认按钮，只执行本次预览。
5. 完成后查看实际删除数量；若还有数据，需再次手动预览、确认。Mac 托管执行 `npm run worker:start` 恢复保存的模式；其他方式按原来的演练或真实模式重新启动 worker，相关开关按前文配置。

例如选择 `2026-10-01`，只考虑上海时间 `2026-10-01 00:00:00` 之前的数据，不包含 10 月 1 日当天。PR 来源还会检查其全部修订、处理记录和投递时间；仅消息发送得早，但近期有编辑或处理的，仍可能受保护。报告同时检查生成时间与周期结束时间，通知按创建时间、outbox 按投递时间筛选。

活跃 PR、未处理/执行中/待核对记录、未投递任务、未发通知、有关联事项的来源会跳过。来源删除保留少量哈希以防旧消息重投；通知保留去重标识，避免再次发送。这些标识不含被清除正文。配置、游标、暂停和排除设置保留，远端 GitHub 批准和飞书消息不撤销。

历史明细删除后不可从后台恢复，新报告只能统计现存明细；未选择删除的报告快照和自行保存的备份仍可能包含历史内容。删除后数据库文件不一定立即缩小，释放空间可供后续写入复用。

## 10. 常见错误

| 现象 | 处理 |
| --- | --- |
| `role "hou_ge" does not exist` | 按第 2.1 节创建角色；确认连接的是预期数据库实例 |
| `database "hou_ge" does not exist` | 创建业务库并执行迁移 |
| `password authentication failed` | 核对角色密码、连接地址及 URL 编码；容器已有卷按第 8 节处理 |
| 数据库或 API 端口占用 | 使用已有服务，或同步调整端口映射和连接地址 |
| `Invalid configuration fields` | 按报错字段补齐配置，检查 JSON 类型；不要覆盖已有凭据 |
| CLI 找不到／读群失败 | 检查 `feishu.cliPath`、应用发布、权限与群访问；不自动改用用户身份 |
| `token_missing` / `no access token available for bot` | 当前后端会自动获取并注入 bot 令牌；确认使用修复后的代码，核对同一应用的 App ID／App Secret，再运行 doctor；无需用户 OAuth 登录 |
| `230002: Bot/User can NOT be out of the chat` | bot 历史读取要求机器人在群内。免入群请使用 user/search，并完成同一应用的用户搜索授权；不能只给 bot 开通 search:message。详见接入配置第 2.3 节 |
| GitHub 403/404 | 检查实际身份、目标仓库范围、组织审批及 Pull requests 写权限 |
| `Another worker is already running` | 先用 `npm run worker:status` 核对；Mac 托管统一用 `worker:start` / `worker:restart`；首次接管需先停止另一终端或容器中的旧实例 |
| 手动删除提示“请先停止 worker” | 停止实际 worker 进程或容器，保持 API 运行，再刷新页面；仅暂停审批不满足条件 |
| 删除预览已过期或数据已变化 | 重新预览并核对数量，再输入“删除”；旧预览不能用于删除下一批 |
| 较早的 PR 来源仍不可删除 | 检查 PR 是否已关闭/合并、是否有新修订或近期处理、未确认结果、未投递任务、未发通知或事项关联 |

## 11. 查看消息与 PR 处理日志

重启 worker 后，`[Feishu]` 打印每轮读取以及每条消息的入库/跳过结果；`[PR]` 打印识别、目标核对和最终处理状态。使用 `message=` 关联同一飞书消息，使用 `event=` 关联其修订和队列任务。日志不打印完整消息正文。

- `消息已入库并排队`：仅保存提取的 PR 链接与来源元数据，等待状态检查；若链接已移除，仅记录空正文的失效修订。
- `重复消息，无需重复处理`：重叠窗口再次读到已入库修订，不重复排队。
- `无有效PR链接或重复失效修订，不保存聊天正文`：普通聊天、仓库/issue 链接及无效 PR 编号不入库、不排队；已保存来源的链接移除修订去重后也会跳过。
- `早于首次监测时间`：历史边界过滤，不触发审批。
- `status=ignored`：当前消息没有有效 GitHub PR 链接。
- PR 目标直接从当前消息提取，不依赖模型推断或之前的消息。
- `处理结果 ... status=dry-run`：完成目标核对，未实际批准。
- `处理结果 ... status=skipped/failed/uncertain`：查看同一行 `reason=`；`uncertain` 先核对远端，不能直接重发。

演练请在关注群发送新的 `请 approve https://github.com/实际组织/实际仓库/pull/实际编号`。普通仓库地址不是 PR 地址；有效 PR 链接即触发状态检查，不要求 approve 字样。重启不会重新执行已去重的旧消息。

2026-10-19 规则更新：当前消息只要包含有效 GitHub PR 链接即检查，分享、问句、引用或否定措辞均不阻止链接触发。暂停/排除请使用 Web 控制。既有 ignored 消息不会因重启重新排队，发送新链接消息即可。

2026-10-19 存储更新：新接收消息只保存有效 PR 的规范链接及群、消息、发送者、时间等必要标识，不保存周围聊天正文。普通消息不入库、不排队；移除已保存消息中的 PR 链接，仅留下空正文修订，阻止旧请求执行。此次更新不自动删除已有消息正文或报告快照；重启 worker 后对新接收数据生效。

## 12. 自定义模型服务地址

在 `config/integrations.local.json` 的 `model` 中配置：

```json
{
  "enabled": true,
  "provider": "anthropic",
  "baseUrl": "https://gateway.example/anthropic",
  "modelId": "claude-sonnet-4-6",
  "apiKey": "填写服务密钥",
  "timeoutSeconds": 90
}
```

地址为兼容 Anthropic Messages 的 API 基础路径，后端会追加 `/v1/messages`；不要填写完整消息接口。留空或省略 `baseUrl` 使用默认地址。模型名须为当前 PI 目录支持的模型。配置完成后生成一份新报告验证；模型仅整理报告，不参与 PR 批准。已有报告可能直接复用，不重新调用模型。

### OpenAI 或兼容服务

```json
{
  "enabled": true,
  "provider": "openai",
  "baseUrl": "https://你的服务地址/v1",
  "modelId": "服务提供的模型名称",
  "apiKey": "服务密钥",
  "timeoutSeconds": 90
}
```

使用 Chat Completions 协议，地址自动追加 `/chat/completions`。官方 OpenAI 可省略 baseUrl（默认 `https://api.openai.com/v1`）；自定义服务须支持流式 Chat Completions。当前适配器设置最大输出 4096 token，服务模型需支持该参数。模型只用于报告整理。2026-10-19 已用本地配置的 OpenAI 兼容服务和 deepseek-v4-flash 完成真实连通测试，约 1.08 秒返回“连接成功”；此结果不代表所有模型或服务均通过验证。

## 13. 提交与忽略范围

建议提交根工程文件、后端与前端源码、契约、SQL 迁移、回归测试、部署文件、`config/integrations.example.json` 和正式文档。测试文件属于可重复验证的项目代码；临时测试脚本、截图和测试库导出不提交。实施计划 `docs/superpowers/plans/` 可按团队约定选择。

`.gitignore` 排除本地 JSON 配置及副本、`.env` 系列（示例除外）、本地 CLI 凭证目录、依赖、构建结果、覆盖率、日志、备份、运行目录及编辑器临时文件；`.dockerignore` 同时排除这些本地内容，文档也不进入镜像。数据库迁移 `.sql` 和 lockfile 保留提交。默认 Compose 密码仅用于本地练习，真实配置保持在忽略文件中。

提交前检查：

```bash
git status --short
git check-ignore config/integrations.local.json
git diff --cached --name-only
git diff --cached --check
```

按具体文件暂存，不强制添加忽略文件；忽略规则不会自动移除已经被 Git 跟踪的秘密文件。用户授权凭证保存在本机 CLI 存储，不放入项目或镜像。
