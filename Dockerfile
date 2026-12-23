FROM oven/bun:1.3-alpine

ARG GIT_COMMIT=unknown
ARG GIT_TAG=pa5
ENV GIT_COMMIT=${GIT_COMMIT}
ENV GIT_TAG=${GIT_TAG}
ENV NODE_ENV=production

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY tsconfig.json drizzle.config.ts ./
COPY src ./src

EXPOSE 3000
CMD ["bun", "run", "start"]
