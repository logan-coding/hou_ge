# Local Ports Implementation Plan

**Goal:** Move the local API and development frontend to less commonly used ports.

**Architecture:** The API continues to use its configured runtime port; Vite reads the same configuration for its proxy and uses a fixed strict development port. Container mappings and operating instructions follow the new defaults.

**Tech Stack:** Node.js, Vite, Fastify, Docker Compose.

## Tasks

- [x] Update local and example runtime configuration, initialization defaults, and Vite proxy.
- [x] Update container mapping and user-facing instructions.
- [x] Restart only the API and frontend development server on the new ports.
- [x] Verify API health, frontend proxy, production build, and worker status.
