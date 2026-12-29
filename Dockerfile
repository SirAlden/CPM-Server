FROM node:22-alpine

WORKDIR /home/container

COPY package.json ./
COPY src ./src

RUN mkdir -p /home/container/data/pastes /home/container/data/static /home/container/data/deleted \
    && chown -R node:node /home/container

USER node

ENV HOST=0.0.0.0 \
    SERVER_PORT=8080 \
    DATA_DIR=/home/container/data

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${SERVER_PORT}/health" >/dev/null 2>&1 || exit 1

CMD ["node", "src/index.js"]
