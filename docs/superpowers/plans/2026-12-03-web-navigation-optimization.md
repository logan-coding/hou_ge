# Web Navigation Optimization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Improve the grouped navigation of the two assistants, shorten menu labels, and keep the navigation usable on mobile without losing requirement drafts unexpectedly.

**Architecture:** A dedicated controlled sidebar component renders feature-gated, accessible assistant groups and short page labels. The app shell controls group expansion, a mobile drawer, current-page headings and navigation; the requirements workspace owns its draft-loss guard and exposes a navigation/leave interface to the shell. This changes presentation only and leaves existing API behavior and data ownership unchanged.

**Tech Stack:** React, TypeScript, CSS, Vite, Node.js test runner and React server rendering.

---

### Task 1: Test and implement the grouped sidebar

**Files:**
- Create: `apps/web/src/WorkspaceNavigation.tsx`
- Modify: `apps/web/src/features/requirements/RequirementsNavigation.tsx`
- Modify: `apps/backend/tests/requirements-navigation.test.ts`
- Create: `apps/backend/tests/workspace-navigation.test.ts`

- [x] Change the requirement-menu expectations to `清单`, `新增`, `材料` while retaining the existing section IDs and the active-list mapping for detail mode:

```ts
for (const [mode,label] of [["list","清单"],["create","新增"],["input","材料"],["detail","清单"]] as const) {
  const html=renderToStaticMarkup(React.createElement(RequirementsNavigation,{mode,active:true,onNavigate:()=>{}}));
  assert.match(html,new RegExp(`<button[^>]*aria-current="page"[^>]*>${label}</button>`));
}
```

- [x] Write a server-rendered sidebar test for feature-flag visibility, concise labels, `aria-expanded`, current-page accessibility, and separate system data cleanup. Verify that a disabled assistant and its menus are absent.
- [x] Run `node --import tsx --test apps/backend/tests/requirements-navigation.test.ts apps/backend/tests/workspace-navigation.test.ts`; confirm the tests fail before implementation.
- [x] Add the controlled `WorkspaceNavigation` component. It receives enabled features, worker status, active tab/mode, group expansion flags and callbacks; it renders PR labels `记录`, `统计`, `报告`, `设置`, requirement labels `清单`, `新增`, `材料`, and system entry `数据清理`. Add longer accessible names and keep the currently active group expanded.
- [x] Re-run the two tests and confirm they pass.

### Task 2: Protect requirement drafts during navigation

**Files:**
- Modify: `apps/web/src/features/requirements/editor.ts`
- Modify: `apps/web/src/features/requirements/RequirementsWorkspace.tsx`
- Create: `apps/backend/tests/requirements-draft-navigation.test.ts`

- [x] Add unit tests for empty/new drafts, changed existing drafts, material text and project input, including the list mode which has no unsaved form:

```ts
assert.equal(hasUnsavedRequirementChanges("create",emptyDraft,undefined,"",""),false);
assert.equal(hasUnsavedRequirementChanges("create",{...emptyDraft,content:{title:"草稿"}},undefined,"",""),true);
assert.equal(hasUnsavedRequirementChanges("input",emptyDraft,undefined,"材料",""),true);
assert.equal(hasUnsavedRequirementChanges("list",emptyDraft,undefined,"",""),false);
```

- [x] Run `node --import tsx --test apps/backend/tests/requirements-draft-navigation.test.ts`; confirm the missing export fails.
- [x] Implement `hasUnsavedRequirementChanges` using `buildDraftPatch` for an existing requirement, and the visible create/material fields for the other modes. Expose `confirmLeave(): boolean` and `navigate(section): boolean` on the workspace handle. Same-section navigation does not reset a draft. For an actual transition, prompt once before discarding dirty input; cancel leaves mode and fields unchanged.
- [x] Register `beforeunload` only while a form has unsaved content. Guard transitions from material results to a different requirement as well as sidebar and logout transitions. Confirm before saving appended material when the same detail page also contains unsaved edits.
- [x] Run the draft and navigation tests again and confirm they pass.

### Task 3: Integrate the shell, responsive layout, and documentation

**Files:**
- Modify: `apps/web/src/main.tsx`
- Modify: `apps/web/src/style.css`
- Modify: `apps/web/src/DataManagement.tsx`
- Modify: `docs/操作指南/工作事项跟进助理运行.md`

- [x] Render `WorkspaceNavigation`, default both groups to expanded, prevent collapsing the active group, and route menu/logout actions through the requirements leave guard. Render a parent assistant and descriptive current-page title in the content header.
- [x] Add a mobile menu trigger, accessible close button, backdrop and Escape handling. On mobile, hide the drawer from keyboard and assistive technology while closed; on desktop, keep the sidebar scrollable. Close the drawer and restore focus to the active item when resizing back to desktop. Preserve selected-state visibility and the existing feature flags.
- [x] Explain on the data-cleanup page that PR history, reports, sent notifications and delivered task records are in scope, while requirement records are not deleted. Update the usage guide to match the abbreviated menu labels.
- [x] Run `npm run typecheck`, `npm run build:web`, `npm test`, and `git diff --check`.
- [x] Exercise desktop and narrow-screen navigation with an isolated local API; verify collapse/expand, active groups, menu closing, each requirement page, cancelled/confirmed draft navigation, and no business-data writes.

**Verification:** Node 24, the dedicated `hou_ge_pr_assistant_test` PostgreSQL database, and a read-only mock API. Desktop and narrow-screen navigation, detail selection, drawer closing/resizing, and cancelling a draft-discard prompt were exercised without submitting business data. Independent URL routing remains outside this change.
