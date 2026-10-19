FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN npm ci && npm install --global @larksuite/cli@1.0.98
COPY apps apps
COPY packages packages
COPY config/integrations.example.json config/integrations.example.json
RUN npm run typecheck && npm run build:web
CMD ["npm","run","start:api"]
