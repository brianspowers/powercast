# ==========================================
# Build Stage
# ==========================================
FROM node:22-bookworm-slim AS builder

WORKDIR /app

# Install native dependencies required for compiling better-sqlite3
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Install dependencies
COPY package*.json ./
RUN npm ci

# Copy source and config
COPY tsconfig.json ./
COPY src/ ./src/

# Compile TypeScript
RUN npm run build

# Prune dev dependencies for production image
RUN npm prune --production

# ==========================================
# Production Runtime Stage
# ==========================================
FROM node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV DATABASE_PATH=/app/data/powercast.db

# Copy production node_modules & compiled JS
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY public ./public

# Create directory for persistent SQLite database
RUN mkdir -p /app/data

EXPOSE 3000
EXPOSE 3001

CMD ["node", "dist/index.js"]
