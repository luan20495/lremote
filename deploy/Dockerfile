FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages packages
COPY apps/server apps/server
COPY apps/web apps/web
RUN npm install --no-audit --no-fund -w @lremote/protocol -w @lremote/core -w @lremote/server -w @lremote/web --include-workspace-root=false \
 && npm install --no-save --no-audit --no-fund typescript@5.9 @types/node@22 \
 && npm run build -w @lremote/protocol && npm run build -w @lremote/core && npm run build -w @lremote/server && npm run build -w @lremote/web \
 && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 TRUST_PROXY=1 DATA_DIR=/data WEB_DIR=/app/apps/web/dist
COPY --from=build /app /app
RUN mkdir /data && chown node /data
USER node
EXPOSE 8787
CMD ["node", "apps/server/dist/main.js"]
