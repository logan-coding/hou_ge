# Requirements Side Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Move “需求清单”, “人工新增”, and “录入材料” from the requirements content area into the left navigation under “需求助理”.

**Architecture:** The app shell owns the current requirements mode and renders a small navigation component with accessible selected states. The existing workspace retains its form, list, and asynchronous state; its navigation handle applies the same resets and request invalidation formerly performed by the in-page buttons. Internal transitions such as opening details and submitting material update the same shell mode so the active navigation stays synchronized.

**Tech Stack:** React, TypeScript, Node.js test runner, React server rendering, Vite.

---

### Task 1: Navigation contract and rendering tests

**Files:**
- Create: `apps/web/src/features/requirements/RequirementsNavigation.tsx`
- Create: `apps/backend/tests/requirements-navigation.test.ts`

- [x] Add a failing server-rendered test for the three labels and their active state:

```ts
for (const [mode,label] of [["list","需求清单"],["create","人工新增"],["input","录入材料"],["detail","需求清单"]] as const) {
  const html=renderToStaticMarkup(React.createElement(RequirementsNavigation,{mode,active:true,onNavigate:()=>{}}));
  assert.match(html,new RegExp(`aria-current="page"[^>]*>${label}</button>`));
}
```

- [x] Verify an inactive requirements workspace has no selected navigation item, and invoke each rendered button’s callback to verify the expected section is dispatched.
- [x] Run `node --import tsx --test apps/backend/tests/requirements-navigation.test.ts`; expect a missing-module failure.
- [x] Implement `RequirementSection` (`list | create | input`), `RequirementMode` (the three sections plus `detail`), and `RequirementsNavigation`. Render three `type="button"` elements with `nav-child`, `selected`, and `aria-current="page"` as appropriate. Map `detail` to the list item.

### Task 2: Move navigation into the app shell

**Files:**
- Modify: `apps/web/src/main.tsx`
- Modify: `apps/web/src/features/requirements/RequirementsWorkspace.tsx`
- Modify: `apps/web/src/style.css`
- Modify: `docs/操作指南/工作事项跟进助理运行.md`
- Test: `apps/backend/tests/requirements-navigation.test.ts`

- [x] Add server-rendered checks that each of `list`, `create`, and `input` renders its existing content, without the former `.req-nav` group.
- [x] Lift `mode` and `onModeChange` into the app shell. Pass them to `RequirementsWorkspace`; render `RequirementsNavigation` directly below the requirements assistant heading and move the “系统” group below both assistants.
- [x] Expose `navigate(section)` with `forwardRef`/`useImperativeHandle`. On each click increment the existing navigation sequence, clear selected requirement/input IDs, reset the new-item draft for `create`, and clear the selected material for `input`. On first entry from a PR page initialize the requested mode.
- [x] Keep internal detail/material navigation synchronized with the sidebar. Invalidate in-flight detail requests on unmount and avoid an older successful write switching the user back after a newer navigation.
- [x] Remove the old in-content `.req-nav` markup and its unused CSS selector; document the new sidebar entry points.
- [x] Run the new tests, `npm run typecheck`, and `npm run build:web`.

### Task 3: Verify the live application without modifying business data

**Files:**
- No runtime configuration, API, or database changes.

- [x] Open the existing Web application, confirm the three items appear only under “需求助理”, and check each item activates the expected content and selected state.
- [x] Navigate from PR to each requirements item and back. Exercise list/create/material switches without submitting records or calling the model.
- [x] Verify the existing workers are not restarted. Run `git diff --check` and report the test results.
