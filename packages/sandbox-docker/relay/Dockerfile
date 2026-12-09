# The relay image of the closed sandbox network, built by ensureSandboxNetwork() from the package directory.
# It runs src/relay.ts with Node's type stripping and forwards only the routes given as arguments.
FROM node:26.14.0-bookworm-slim
COPY src/relay.ts /relay/relay.ts
RUN printf '{"type":"module"}\n' > /relay/package.json
USER 10001:10001
ENTRYPOINT ["node", "/relay/relay.ts"]
