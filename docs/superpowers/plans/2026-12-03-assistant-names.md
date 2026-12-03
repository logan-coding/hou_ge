# Assistant Display Names Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Consistently present the two assistants as “PR 助理” and “需求助理” in the Web application and documentation.

**Architecture:** Define the two display names in one Web module, and reuse them for navigation, titles, and login copy. Update readable documentation titles and link labels while retaining existing document file paths, API routes, queue names, and configuration keys for compatibility.

**Tech Stack:** TypeScript, React, Node.js test runner, Markdown, Vite.

---

### Task 1: Centralize the Web display names

**Files:**
- Create: `apps/web/src/assistantNames.ts`
- Modify: `apps/web/src/main.tsx`
- Create: `apps/backend/tests/assistant-names.test.ts`

- [x] **Write the failing regression test:**

```ts
import {test} from "node:test";
import assert from "node:assert/strict";
import {assistantNames} from "../../web/src/assistantNames.js";

test("assistant display names are consistent and concise",()=>{
  assert.deepEqual(assistantNames,{pr:"PR 助理",requirements:"需求助理"});
});
```

- [x] **Run:** `node --import tsx --test apps/backend/tests/assistant-names.test.ts`. Expect a missing-module failure.
- [x] **Create `apps/web/src/assistantNames.ts`:**

```ts
export const assistantNames={pr:"PR 助理",requirements:"需求助理"} as const;
```

- [x] **Import `assistantNames` in `main.tsx`.** Replace the PR and requirements title values, login description, and sidebar name labels with `assistantNames.pr` and `assistantNames.requirements`. Do not alter the existing routes or feature flags.
- [x] **Rerun the test**, and run `npm run typecheck` and `npm run build:web`; all must pass.

### Task 2: Update user-facing documentation without breaking links

**Files:**
- Modify: `README.md` and the affected Markdown files in `docs/产品需求/`, `docs/技术方案/`, `docs/操作指南/`, `docs/验证记录/`, `docs/README.md`, and the affected historical plan title.

- [x] Replace readable occurrences of “PR 审查助理” or “PR审查助理” with “PR 助理”; replace “工作事项跟进助理” with “需求助理”. Keep link destinations, backticked file paths, API names and historical data unchanged.
- [x] Update the README heading to `# 智能助理工作台` and identify both assistants in its introduction. Keep PR approval boundaries and requirements behavior unchanged.
- [x] Scan display text for old names, excluding Markdown destinations and backticked paths, and verify relative Markdown file destinations still resolve.

### Task 3: Verify the running Web application

**Files:**
- No persistent runtime configuration or database changes.

- [x] Inspect the existing local browser session and verify the sidebar displays both “PR 助理” and “需求助理”.
- [x] Open each workspace and verify its heading matches the corresponding name; do not submit data or interrupt workers.
- [x] Run `git diff --check`, `npm run typecheck`, `npm run build:web`, and the assistant-name regression test; record results without restarting the live PR worker.
