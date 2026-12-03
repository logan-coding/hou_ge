# Requirements Web Activation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Make the requirements workspace available in the existing local Web installation without changing the legacy PR worker's configuration or interrupting it.

**Architecture:** Keep a v1 configuration PR-only by default. An explicit process-scoped environment variable derives a v2 configuration with both features enabled in memory, avoiding copied credentials and preserving the old worker's unmodified configuration. An optional ignored local launcher preference applies that opt-in to the standard development launcher; the independent requirements worker remains a separate process as documented.

**Tech Stack:** TypeScript, Node.js test runner, Python 3 unittest, PostgreSQL, React/Vite.

---

### Task 1: Explicit and isolated configuration opt-in

**Files:**
- Modify: `apps/backend/src/config/load.ts`
- Test: `apps/backend/tests/config.test.ts`

- [x] **Write a test** using a temporary valid v1 configuration. Verify no override keeps `{prApproval:true, requirements:false}`, setting `HOU_GE_ENABLE_REQUIREMENTS=1` yields a v2 in-memory configuration with both features enabled, and removing it returns to PR-only:

```ts
const legacy = loadConfig();
assert.deepEqual(featuresFor(legacy), {prApproval:true, requirements:false});
process.env.HOU_GE_ENABLE_REQUIREMENTS = "1";
const combined = loadConfig();
assert.equal(combined.schemaVersion, 2);
assert.deepEqual(featuresFor(combined), {prApproval:true, requirements:true});
delete process.env.HOU_GE_ENABLE_REQUIREMENTS;
assert.deepEqual(featuresFor(loadConfig()), {prApproval:true, requirements:false});
```

- [x] **Test fail-closed handling:** an invalid override value must fail; a v2 configuration explicitly disabling requirements must not be overridden. Restore the environment and remove the temporary files in `finally`.
- [x] **Run the test before implementation:** `node --import tsx --test apps/backend/tests/config.test.ts`. Expect the new opt-in assertions to fail.
- [x] **Implement the opt-in after validating the existing configuration:**

```ts
const override = process.env.HOU_GE_ENABLE_REQUIREMENTS;
if (override !== undefined && override !== "0" && override !== "1")
  throw new Error("HOU_GE_ENABLE_REQUIREMENTS must be 0 or 1");
if (override === "1") {
  if (result.data.schemaVersion === 1)
    return {...result.data, schemaVersion:2 as const,
      features:{prApproval:true, requirements:true}};
  if (!result.data.features.requirements)
    throw new Error("Requirements disabled in v2 configuration");
}
```

- [x] **Rerun the test** and expect all configuration tests to pass.

### Task 2: Persist the developer launcher's explicit local preference

**Files:**
- Modify: `start.py`
- Create: `tests/test_start.py`
- Modify: `README.md`
- Modify: `docs/操作指南/工作事项跟进助理运行.md`

- [x] **Test the preference with a temporary file:** absent means unchanged environment; `{"enableLegacyRequirements":true}` sets `HOU_GE_ENABLE_REQUIREMENTS=1`; false leaves it disabled; invalid JSON or unsupported fields fail; an explicit `HOU_GE_CONFIG` or explicit feature override takes precedence.
- [x] **Run the Python test before implementation:** `python3 -m unittest discover -s tests -p 'test_start.py'`. Expect failure because the helper does not exist.
- [x] **Implement `apply_local_development_options`** with strict JSON validation of the sole boolean `enableLegacyRequirements`, and call it after `npm_environment()` and before checking or stopping any listeners. Keep starting only API and Vite; it must not control either worker.
- [x] **Document the local opt-in, precedence, separate worker command, and the fact that using a newer worker is required for independent queue dispatch.** Preserve the documented v2 path and v1 defaults.
- [x] **Rerun** `python3 -m unittest discover -s tests -p 'test_start.py'`, `npm run typecheck`, `npm run build:web`, and the backend configuration test.

### Task 3: Activate and verify the current installation

**Files:**
- Create locally, Git-ignored: `config/start.local.json`, containing `{"enableLegacyRequirements":true}`.

- [x] Verify migrations 009 and 010 exist and inspect requirements queue counts without modifying data. Verify the existing PR worker remains healthy and note its PID and saved live mode.
- [x] Start the requirements worker with `HOU_GE_ENABLE_REQUIREMENTS=1` and the same local v1 configuration; verify its lease and readiness without submitting material or calling external services.
- [x] Restart only the project's verified API and Vite instances through `python3 start.py`; leave the separate PR worker unchanged.
- [x] Call `/api/settings` through both API and Vite using the existing token without printing it; expect both features enabled and both workers running. Read `/api/requirements`; expect HTTP 200.
- [x] Verify the actual Web navigation and empty requirements ledger in a browser. Confirm the PR worker still has its original PID and reports a fresh heartbeat. Do not create test business records or trigger model calls in the user's database.
