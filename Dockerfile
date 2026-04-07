FROM node:22-slim AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src/ ./src/

RUN npm run build

# ---- runtime ----
FROM node:22-slim

RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        exiftool \
        ffmpeg && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist

RUN mkdir /output

VOLUME ["/output"]

ENTRYPOINT ["node", "dist/index.js", "--output", "/output"]
