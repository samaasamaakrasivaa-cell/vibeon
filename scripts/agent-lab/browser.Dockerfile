# Test driver only. The application runs in a separate, untouched release image.
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-dejavu-core ca-certificates openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && node node_modules/@prisma/engines/scripts/postinstall.js
COPY prisma ./prisma
RUN node node_modules/prisma/build/index.js generate
WORKDIR /lab
COPY scripts/agent-lab/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY scripts/agent-lab/worker.cjs ./
ARG SCENARIO
COPY scripts/agent-lab/${SCENARIO} /lab/scenario.cjs
WORKDIR /app
USER node
CMD ["node","/lab/worker.cjs"]
