FROM node:22-bookworm-slim
WORKDIR /app

COPY . .

ENV INKWELL_MODEL_DIR=/opt/inkwell-models
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libgomp1 python3-venv util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/inkwell-python \
    && /opt/inkwell-python/bin/pip install --no-cache-dir -r backend/requirements.txt \
    && /opt/inkwell-python/bin/python -m backend.install_models \
    && chmod -R a+rX /opt/inkwell-models \
    && npm ci --cache /tmp/inkwell-npm \
    && npm run build \
    && rm -rf /tmp/inkwell-npm .next/cache \
    && chmod -R a+rX /app \
    && chmod +x scripts/start-hosted.sh

ENV NODE_ENV=production INKWELL_PRIVATE_MODE=1 INKWELL_DATA_DIR=/var/data/inkwell SCAN_ENGINE_URL=http://127.0.0.1:8011 PORT=3000
EXPOSE 3000
ENTRYPOINT ["/app/scripts/start-hosted.sh"]
