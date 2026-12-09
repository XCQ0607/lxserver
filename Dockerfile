FROM node:22-alpine AS base

FROM --platform=$BUILDPLATFORM node:22-alpine AS builder
WORKDIR /source-code
RUN apk add --no-cache chromaprint || true
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build

FROM base AS deps
WORKDIR /deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund


FROM base AS final
WORKDIR /server

# 安装运行时依赖（chromaprint）并校验 Node >= 22.13（OpenList 备份依赖 node:sqlite），合并为单层减少镜像层数；
# ffmpeg 不默认打入镜像以保持轻量，开启 Subsonic 服务端转码后会自动下载至 /server/data/bin/ffmpeg 并持久化
RUN (apk add --no-cache chromaprint || echo "chromaprint apk not found, will use bundled binary") \
  && (node -e "const v=process.versions.node.split('.').map(Number); process.exit((v[0]>22||(v[0]===22&&v[1]>=13))?0:1)" \
      || { echo 'node >= 22.13 required for OpenList backup (node:sqlite)'; exit 1; })

COPY --from=deps /deps/node_modules ./node_modules
COPY --from=builder /source-code/server ./server
COPY --from=builder /source-code/public ./public
COPY --from=builder /source-code/config.js /source-code/index.js /source-code/package.json ./

VOLUME /server/data
EXPOSE 9527

# 默认限制 V8 老生代堆上限为 1024MB，为原生模块/Buffer/ffmpeg 预留缓冲空间，避免 2G-4G 低配宿主机 OOM；
# 可在运行时通过 -e NODE_OPTIONS='--max-old-space-size=2048' 覆盖
ENV DATA_PATH='/server/data' \
    LOG_PATH='/server/data/logs' \
    NODE_ENV='production' \
    PORT=9527 \
    BIND_IP='0.0.0.0' \
    NODE_OPTIONS='--max-old-space-size=1024'
# ENV PROXY_HEADER 'x-real-ip'
# ENV SERVER_NAME 'My Sync Server'
# ENV MAX_SNAPSHOT_NUM '10'
# ENV LIST_ADD_MUSIC_LOCATION_TYPE 'top'
# ENV LX_USER_user1 '123.123'
# ENV LX_USER_user2 '{ "password": "123.456", "maxSnapshotNum": 10, "list.addMusicLocationType": "top" }'
# ENV CONFIG_PATH '/server/data/config.js'
# ENV WEBDAV_URL ''
# ENV WEBDAV_USERNAME ''
# ENV WEBDAV_PASSWORD ''
# ENV SYNC_INTERVAL '60'
# ENV ENABLE_WEBPLAYER_AUTH 'false'
# ENV WEBPLAYER_PASSWORD '123456'
# ENV LOG_PATH '/server/logs'
# ENV DATA_PATH '/server/data'
# ENV PLAYER_ENABLE_AUTH 'true'
# ENV PLAYER_PASSWORD '123.456'

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-9527}/api/health" >/dev/null 2>&1 || exit 1

CMD [ "node", "index.js" ]
