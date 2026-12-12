# GridWise: one container that runs the app against your own Confluent Cloud environment.
# Built and started by ./gridwise.sh (see README "Run it on your laptop").

FROM node:22-slim AS console
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl tini \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL -o /usr/local/bin/cloudflared \
      "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${TARGETARCH:-amd64}" \
 && chmod +x /usr/local/bin/cloudflared && cloudflared --version
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
COPY --from=console /src/frontend/dist frontend/dist
RUN mkdir -p runtime/uploads
ENV PYTHONUNBUFFERED=1 BUS=kafka PORT=8088 MCP_PORT=8765 SIM=on
EXPOSE 8088
ENTRYPOINT ["tini", "--", "python", "-m", "deploy.entrypoint"]
CMD ["serve"]
