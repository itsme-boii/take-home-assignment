FROM node:22-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@12.23.0
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

# One image serves the API, the worker and the migration step; compose picks the command.
FROM build AS node
ENV NODE_ENV=production
USER node

FROM nginx:1.29-alpine AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
