FROM oven/bun:1.3-alpine

WORKDIR /app
COPY load-test.ts /app/load-test.ts

ENTRYPOINT ["bun", "run", "/app/load-test.ts"]
