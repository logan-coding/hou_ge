# 需求助理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 交付人工需求台账、材料整理及仅供参考的 AI 分析，确保只有人工命令能完成或重新打开需求。

**Architecture:** 新业务放在 `apps/backend/src/modules/requirements/`，使用新增 PostgreSQL 表、单安装 owner、事务内请求键去重与版本条件更新。材料和分析通过专属 outbox 任务由独立 pg-boss worker 消费，模型只返回经过严格验证的内容或分析；PR 的领取和清理明确限制到 PR 任务。

**Tech Stack:** Node.js 24、TypeScript、Fastify、PostgreSQL 17、pg-boss、Zod、PI、React/Vite、node:test。

---

### Task 1: 配置与基础隔离

**Files:** `apps/backend/src/config/load.ts`, `apps/backend/src/api/app.ts`, `apps/backend/src/entrypoints/{doctor,worker}.ts`, `apps/backend/src/runtime/jobs/worker.ts`, `apps/backend/src/services/data/manage.ts`, `apps/backend/tests/config.test.ts`.

- [x] 保留 v1 PR 配置含义；v2 使用 `features: {prApproval: boolean, requirements: boolean}`，仅启用 PR 时要求 `feishu` 和 `github`，模型仅在启用时要求密钥。
- [x] 添加无飞书/GitHub 的 v2 解析和脱敏测试，以及 PR 任务白名单测试；运行 `npm test`，确认原测试未退化。
- [x] PR worker 的 outbox 查询与 PR 手动清理均限制 `job_name = ANY(ARRAY['pr.process','report.generate','notify.deliver'])`；需求角色另行持有租约和运行状态。

### Task 2: 无模型人工台账

**Files:** Create `apps/backend/migrations/009_requirements.sql`, `packages/contracts/src/requirements.ts`, `apps/backend/src/modules/requirements/{index,routes}.ts`, `apps/backend/src/modules/requirements/commands/`, `apps/backend/src/modules/requirements/queries/`, `apps/backend/tests/requirements.integration.test.ts`.

- [x] 新增带 owner 复合外键的需求、材料、片段关联、事件、运行、建议、分析及请求去重表，不修改旧表；需求包含内容 JSON、人工保护、状态、人工进展、期限、完成元数据与版本。
- [x] 先编写 API 集成测试：普通创建默认 `todo`；PATCH 中 `status:'done'`、`completedAt`、`actor` 被拒绝；完成→重新打开→重放旧完成只产生一次完成事件；不同正文复用请求键和旧版本返回 409。
- [x] 用事务和请求键指纹实现创建、编辑、完成和重新打开；人工编辑过或清空的内容字段加入保护；实际进展或阻塞变化时才更新进展时间。
- [x] 实现 owner 过滤的有界清单、详情、材料与历史查询。运行 `TEST_DATABASE_URL=postgresql:///hou_ge_requirements_test npm test` 并确认通过。

### Task 3: 材料整理与分析任务

**Files:** Create `apps/backend/src/modules/requirements/{ai,jobs,repositories}/`, `apps/backend/src/entrypoints/requirements-worker.ts`, `apps/backend/tests/requirements.integration.test.ts`, `apps/backend/tests/requirements-ai.test.ts`; modify `apps/backend/src/runtime/pi/agent.ts` and package scripts.

- [x] 用严格 Zod schema 限制内容输出及引用，拒绝 `status`、`progress`、`dueOn`、完成字段和未知键；每条引用须确为该 owner 当前材料/快照中的原文。
- [x] 材料、运行和 outbox 同事务写入；处理器用尝试令牌和到期时间领取，网络调用期间不持有需求锁；应用时重查版本、终态及人工保护，并将冲突、模糊关联和重整理差异保存为建议。
- [x] 不借语义相似自动覆盖已有需求；只允许用户指定目标或明确唯一编号自动关联。持久化材料片段到目标的映射并保证重投不重复建单。
- [x] 内容分析和用户触发的进度分析使用保存的版本和事实快照；按上海日期计算逾期，保存结果不改需求；旧版本、旧日期或旧请求代次结果仅作历史。
- [x] 测试非法模型字段、伪造引用、并发人工编辑/完成、重复投递、租约失效、过期分析、模型关闭和 PR outbox 清理隔离。运行 `npm run typecheck && npm test`。

### Task 4: Web 与运行说明

**Files:** Create `apps/web/src/features/requirements/`, `config/requirements.example.json`, `docs/操作指南/工作事项跟进助理运行.md`; modify `apps/web/src/main.tsx`, `apps/web/src/style.css`, `package.json`, `apps/backend/package.json`.

- [x] 增加清单筛选、人工创建、材料提交与处理结果、详情编辑、建议确认、完成/重新打开、分析和历史；网络写入发送请求键，文本按 React 文本安全渲染。
- [x] 页面独立显示需求 worker 和 PR 状态，需求模式下不请求 PR 工作区接口；说明 v2 配置、迁移、独立 worker、模型关闭及数据保存边界。
- [x] 运行 `npm run typecheck`, `npm test`, `npm run build:web`，使用隔离数据库覆盖迁移、人工 CRUD、异步结果与重试；记录未完成的真实模型和授权样本验证。

## 实施与验证记录

- 需求模块按上述边界新增；既有 PR 模块和公共设施暂保留原路径，未做全仓目录迁移，以避免扩大既有业务改动。
- 使用独立 PostgreSQL 测试库、模拟模型和真实 pg-boss 验证；真实供应商、生产容量和授权材料样本仍需部署环境验收。
