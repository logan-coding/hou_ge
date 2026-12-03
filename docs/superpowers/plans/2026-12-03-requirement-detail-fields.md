# 需求详情字段调整 Implementation Plan

**Goal:** 需求详情显示添加时间，需求表单不再显示包含范围、不包含范围和验收标准。

**Architecture:** 使用已有 createdAt 字段与上海时区日期格式化；仅调整表单可见字段，保留原始数据、AI 建议和历史，防止保存时丢失。

**Tech Stack:** React、TypeScript、Node test。

### Task 1: 页面与数据安全

**Files:** Modify `apps/web/src/features/requirements/editor.ts`, `apps/web/src/features/requirements/RequirementsWorkspace.tsx`; Test `apps/backend/tests/requirements-web-api.test.ts`。

- [ ] 测试表单字段列表不含三个字段，编辑其他字段的补丁不包含已有的三个历史字段。
- [ ] 增加独立可见字段列表，仅供表单渲染；维持补丁与历史字段的数据结构。
- [ ] 在详情中用 `date(detail.requirement.createdAt)` 展示添加时间。
- [ ] 运行定向测试、类型检查和前端构建，确认通过。
