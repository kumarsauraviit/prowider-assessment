FROM node:24-bookworm-slim
WORKDIR /app

# Prisma engines need OpenSSL on slim Debian images.
RUN apt-get update -y \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci

COPY prisma ./prisma
COPY tsconfig.json ./
COPY src ./src
RUN npx prisma generate

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=5000
EXPOSE 5000

# Apply migrations and seed idempotently when the container starts.
CMD ["sh", "-c", "npx prisma migrate deploy && node node_modules/tsx/dist/cli.mjs prisma/seed.ts && node node_modules/tsx/dist/cli.mjs src/index.ts"]
