# 审查问题修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 修复审查发现的前端并发与重复提交、材料关联与建议、任务恢复、分页以及既有 PR 通知可靠性问题。

**Architecture:** 编辑器维护独立的基准快照，写操作成功后与刷新错误分离。材料整理按片段证据验证内部编号与稳定来源映射；关联和内容采纳分离，建议保留基准版本。队列运行状态与投递状态分别对账。材料与建议采用有界游标分页；PR 报告及通知意图事务落库，通知投递与核对分开。

**Tech Stack:** Node.js 24、TypeScript、React、Fastify、PostgreSQL、pg-boss、node:test。

---

## 文件与边界

- `apps/web/src/features/requirements/RequirementsWorkspace.tsx`：编辑快照、写后导航、候选建议和分页交互。
- `apps/web/src/features/requirements/editor.ts`：可测试的草稿基准与补丁生成纯函数。
- `apps/backend/src/modules/requirements/jobs/{process,worker}.ts`：片段验证、候选检索、稳定重整与运行对账。
- `apps/backend/src/modules/requirements/commands/proposals.ts`：关联与内容采纳分离、延迟建议落地。
- `apps/backend/src/modules/requirements/{queries/ledger,routes,rules/schema}.ts`：材料、建议、历史的游标查询与状态过滤。
- `apps/backend/src/services/{reminders/notify,reports/generate}.ts`：通知公平性与报告原子性。
- `apps/backend/migrations/010_review_reliability.sql`：通知核对计划与安全恢复所需索引。
- `apps/backend/tests/requirements*.test.ts`、`apps/backend/tests/pr-safety.integration.test.ts`：行为回归和故障注入。
- `docs/操作指南/工作事项跟进助理运行.md`：变更后的操作及恢复边界。

### Task 1: 编辑与创建

- [x] 增加编辑补丁回归：基准版本为 1 时，即使远端版本变为 2，草稿只改进展也必须产生 `{expectedVersion:1,progress:"新进展"}`，不得携带旧标题。
- [x] 以纯函数保存基准并生成差异：
  ```ts
  const patch = buildDraftPatch(baseRequirement, draft);
  assert.equal(patch.expectedVersion, baseRequirement.version);
  ```
- [x] 创建成功后先记录响应并切换详情；后续 GET 或列表刷新失败只显示“已保存，刷新失败”，不能重新执行 POST。
- [x] 运行 `npm run typecheck` 和 `npm run test -w @hou-ge/backend -- tests/requirements-web-api.test.ts`，验证成功。

### Task 2: 片段关联、重整和建议

- [x] 新增数据库回归：全文其他片段中的编号不能自动消解 ambiguous；超过 20 条候选时明确编号仍可解析；重整交换模型 fragmentId 不得产生跨事项建议。
- [x] 在片段 evidence 内识别带“需求”语义的唯一编号，只对 `existing` 且唯一有效的目标自动关联；显式目标仍由用户指定。新增需求前若编号未能安全解析则保留待确认。
- [x] 旧关联只在证据与已有来源唯一一致时复用；证据重叠或变化无法唯一判断时创建关联建议，不按模型 fragmentId 猜测目标。
- [x] 新增数据库回归：`link` 只创建来源关联，不更改已保护标题；随后通过独立内容建议和版本校验显式采纳。
- [x] 将待关联片段中的建议和待确认验收字段保存在关联建议内；确认关联或新建时，在同一事务生成目标内容建议。
- [x] 运行 `TEST_DATABASE_URL=postgresql:///hou_ge_review_fix_test ./node_modules/.bin/tsx --test apps/backend/tests/requirements.integration.test.ts`，验证通过。

### Task 3: 队列恢复

- [x] 新增真实 pg-boss 回归：`latest()` 暂时抛错后，运行不得无限停留在 `queued` 且阻止用户重试。
- [x] 对领取前配置错误原子标记 `waiting_configuration`；恢复循环检查已投递、超时排队且不存在有效 pg-boss 作业的运行，再以 outbox 幂等重新投递或标记可重试。
- [x] 验证并发恢复、晚到结果和重试不得重复建档；运行数据库集成测试。

### Task 4: 分页和待处理建议

- [x] 新增 101 条材料和 100 条已处理加一条待处理建议的回归；后续页必须可访问。
- [x] 为材料及建议接口增加稳定游标、上限和状态筛选：
  ```ts
  const query = z.object({limit:z.coerce.number().int().min(1).max(100).default(25),cursor:z.string().optional()});
  ```
- [x] 前端提供“加载更多”，待处理建议由服务端过滤；详情中的来源、事件和分析同样支持继续读取。
- [x] 运行数据库集成测试、`npm run typecheck`、`npm run build:web`。

### Task 5: 既有 PR 投递和报告

- [x] 新增数据库故障注入：最早 20 条未知通知不能阻塞第 21 条 pending；未知结果核对失败时不能盲目重发。
- [x] 拆分 pending 和待核对批次，使用持久化 `next_check_at`、`check_attempts` 及有限退避；到上限后标记人工核对。
- [x] 新增报告事务故障注入：通知 INSERT 失败时报告也回滚；重复生成同一周期仅保存一个报告和一条绑定原目标的通知意图。
- [x] 报告模型调用在事务外；事务中插入报告和通知。已存在的历史报告不根据当前目标自动补发。
- [x] 运行 `TEST_DATABASE_URL=postgresql:///hou_ge_review_fix_test npm test`，并确认无跳过、无失败。

### Task 6: 交付检查

- [x] 运行 `npm run typecheck`、`npm run build:web` 和完整独立数据库测试。
- [x] 运行双标签页并发、写后详情故障、分页和人工关联的浏览器验证；说明真实外部服务未验证。
- [x] 检查变更只涉及本计划相关文件，保留现有未提交改动；更新运行指南并清理测试资源。

## 验证记录（2026-12-03）

- 独立 PostgreSQL 测试库：完整测试 145 项通过、0 失败、0 跳过；另验证已有数据升级迁移、并发队列对账及未完成投递的保护。
- `npm run typecheck` 与 `npm run build:web` 通过；浏览器验证双页版本冲突、创建后读取故障、材料分页、历史分页入口和仅关联后独立采纳。
- 模型、飞书和 GitHub 使用模拟；未迁移生产数据库、重启生产服务或向真实飞书发送消息。历史异常需人工核查，不自动补发。
