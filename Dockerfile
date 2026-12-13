FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt requirements-ai.txt ./
RUN python3 -m venv /opt/venv && /opt/venv/bin/pip install --no-cache-dir -r requirements.txt
RUN python3 -m venv /opt/ai-venv && /opt/ai-venv/bin/pip install --no-cache-dir -r requirements-ai.txt
ENV AKQUANT_PYTHON_BIN="/opt/ai-venv/bin/python"
ENV PATH="/opt/venv/bin:$PATH"
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY server ./server
COPY scripts ./scripts
COPY package.json ./
RUN mkdir data && chown node:node data
USER node
EXPOSE 3001
CMD ["node", "server/index.mjs"]
