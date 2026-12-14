# syntax=docker/dockerfile:1

FROM node:22-alpine AS deps
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.1.2 --activate

COPY package.json ./
RUN pnpm install --no-frozen-lockfile

FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.1.2 --activate

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ARG NEXT_PUBLIC_CHATBOT_WEB_URL=https://bot.550max.com/app
ARG NEXT_PUBLIC_CHATBOT_API_URL=https://bot.550max.com
ARG NEXT_PUBLIC_MAC_DOWNLOAD_URL=/releases/ChatBot-latest-darwin-arm64.dmg
ARG NEXT_PUBLIC_WIN_DOWNLOAD_URL=/releases/ChatBot-latest-win32-x64-Setup.exe

ENV NEXT_PUBLIC_CHATBOT_WEB_URL=${NEXT_PUBLIC_CHATBOT_WEB_URL} \
    NEXT_PUBLIC_CHATBOT_API_URL=${NEXT_PUBLIC_CHATBOT_API_URL} \
    NEXT_PUBLIC_MAC_DOWNLOAD_URL=${NEXT_PUBLIC_MAC_DOWNLOAD_URL} \
    NEXT_PUBLIC_WIN_DOWNLOAD_URL=${NEXT_PUBLIC_WIN_DOWNLOAD_URL} \
    NEXT_TELEMETRY_DISABLED=1

RUN ./node_modules/.bin/next build

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
    && adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/ >/dev/null 2>&1 || exit 1

CMD ["node", "server.js"]
