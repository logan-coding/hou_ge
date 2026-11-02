# Agent Workspace Implementation Plan

**Goal:** Provide an agent-oriented workspace with searchable PR history and existing safety controls.

**Architecture:** Query existing PR action rows without copying data. Keep PR-specific operations and deletion protections intact; present the PR agent as the first connected agent and the work-item agent as planned.

**Tech Stack:** Fastify, PostgreSQL, React, TypeScript.

## Tasks

- [x] Add a validated, parameterized paginated action query, including status, text and date filters.
- [ ] Cover query validation and database filtering with focused tests. Validation and query parameters are tested; PostgreSQL execution remains unverified without a test database.
- [x] Reorganize the web interface into overview, PR agent workspace and system data management.
- [x] Keep reports, source records, runtime controls and deletion workflows available.
- [ ] Run typecheck, tests and web build; verify the interface where a running backend is available. Typecheck and build passed; the existing GitHub test fails and browser verification remains open.

## Redesign

- [x] Make the connected agent's records the default view and group its related pages together.
- [x] Restore automatic updates and offer direct, meaningful status filtering without hiding record actions.
- [x] Keep server-side history search and pagination, with clear errors and no fabricated data.
- [x] Check desktop and mobile presentation, build, types, and focused tests. Browser checks used mocked API data; database integration remains unverified.

## Combined PR Lists

- [x] Place action and source lists under one PR navigation entry, retaining both record types.
- [x] Add bounded server-side source pagination without changing existing endpoints or data retention.
- [x] Remove redundant labels while retaining failure and destructive-operation warnings.
- [x] Verify API validation, browser navigation and pagination, types, and build. Browser used mocked API responses; PostgreSQL integration remains unverified.

## Unified List

- [x] Query source messages and their associated actions together, including sources with no actions.
- [x] Filter and paginate source records without dropping additional actions from a matching source.
- [x] Replace the two tabs with a single compact list and keep existing action safety controls.
- [x] Verify query validation, multi-action and no-action presentation, build, and responsive layout. The PostgreSQL integration test is present but skipped without a dedicated test database.
