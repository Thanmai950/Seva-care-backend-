# syntax=docker/dockerfile:1
# The website is built from its own repository. Use another copy with --build-arg WEBSITE=<git address>#<branch>.
ARG WEBSITE=https://github.com/Thanmai950/Seva-care-frontend-angular-.git#main
FROM node:24-slim AS website
ARG WEBSITE
ADD ${WEBSITE} /website
WORKDIR /website
RUN npm ci --no-audit --no-fund && npm run build

FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .
COPY --from=website /website/dist/browser ./website
RUN mkdir .data && chown node .data
USER node
ENV NODE_ENV=production
EXPOSE 4000
CMD ["node_modules/.bin/tsx", "src/http/index.ts"]
