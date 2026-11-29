# Production Dockerfile for Google Cloud Run (Node.js 22 + native node:sqlite)
FROM node:22-slim

WORKDIR /app

# Install all dependencies (including build tools vite/esbuild/tsx) before setting NODE_ENV=production
COPY package.json package-lock.json* ./
RUN npm install --include=dev --no-audit --no-fund

COPY . .
RUN npm run build && mkdir -p /app/data && chown -R node:node /app

ENV PORT=8080
ENV NODE_ENV=production

USER node
EXPOSE 8080

CMD ["node", "server.ts"]
