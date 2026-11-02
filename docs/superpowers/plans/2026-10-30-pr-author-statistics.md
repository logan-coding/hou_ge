# PR Author Statistics Implementation Plan

**Goal:** Show daily and weekly unique PR counts by GitHub author for retained source records.

**Architecture:** Store author metadata on existing PR actions, aggregate distinct identified source refs over Shanghai time ranges, and link chart selections to the unified record list. Backfill historical author metadata only through an explicit bounded operation; preserve existing deletion behavior.

**Tech Stack:** PostgreSQL, Fastify, React, Luxon, TypeScript.

## Tasks

- [x] Add nullable author fields and capture them from successful PR reads without weakening approval checks.
- [x] Add bounded historical backfill and report unknown or inaccessible authors.
- [x] Aggregate distinct PRs by stable author ID and source receipt time; expose daily/weekly periods.
- [x] Add a statistics page with accessible chart, date controls, and record drill-down.
- [x] Test period boundaries, deduplication, unknown authors, backfill and responsive behavior. Dedicated PostgreSQL tests and mocked browser checks passed; the full suite has one pre-existing GitHub approval-body assertion failure.
