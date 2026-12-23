FROM node:20-alpine AS builder

WORKDIR /app

RUN apk add --no-cache python3 make g++
COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src

RUN npm run build && npm prune --omit=dev

FROM node:20-alpine

WORKDIR /app

# Copy production dependencies, including the compiled SQLite module.
COPY --from=builder /app/node_modules ./node_modules
COPY package*.json ./

# Copy built artifacts
COPY --from=builder /app/dist ./dist

# Create a data directory for the sqlite db
RUN mkdir -p /app/data

EXPOSE 3000

ENV NODE_ENV=production
ENV DB_PATH=/app/data/mappings.db

CMD ["node", "dist/index.js"]
