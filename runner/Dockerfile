# The apps runner: workerd, run by a small Node supervisor that restarts it when it hangs.
# It holds no secrets but the one it shares with the gateway, and reaches only the gateway.
FROM node:24-bookworm-slim
# workerd loads the system's CA certificates at start, even with no outbound TLS.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /runner
COPY --chmod=0644 package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chmod=0644 host.js supervisor.mjs config.template.capnp ./
RUN mkdir -p /data && chown node:node /data
USER node
ENV APPS_DATA_DIR=/data LISTEN=*:8787 GATEWAY_ADDRESS=api:3100
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8787/__health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "supervisor.mjs"]
