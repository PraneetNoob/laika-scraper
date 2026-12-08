FROM node:24-bookworm-slim
ENV NODE_ENV=production LAIKA_DATA_DIR=/app/var
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=node:node src ./src
COPY --chown=node:node config ./config
COPY --chown=node:node data ./data
RUN mkdir -p /app/var && chown node:node /app/var
USER node
VOLUME ["/app/var"]
STOPSIGNAL SIGTERM
CMD ["node", "src/worker.js", "--loop"]
