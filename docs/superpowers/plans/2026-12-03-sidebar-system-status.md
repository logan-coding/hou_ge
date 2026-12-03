# 导航系统运行情况 Implementation Plan

**Goal:** 在导航左上角显示系统和已启用助理的实时运行状态。
**Architecture:** 从现有 settings 轮询数据构造侧栏状态，不发起额外请求；状态读取失败、后台未连接、未就绪、心跳过期及活动异常均不能显示正常。保留原详情与告警。
**Tech Stack:** React、TypeScript、Node test、CSS。

### Task 1: 侧栏状态
**Files:** Create `apps/web/src/SidebarStatus.tsx`, `apps/backend/tests/sidebar-status.test.ts`; modify `apps/web/src/main.tsx`, `apps/web/src/style.css`。
- [ ] 测试加载、读取失败、正常、停止、启动中、心跳过期、活动异常和功能开关。
- [ ] 使用现有 settings 的 worker、heartbeat 和 activeErrors 构造状态并展示在侧栏顶部。
- [ ] 添加深色导航布局样式，保持文字和颜色共同表达状态。
- [ ] 执行定向测试、类型检查和前端构建。
