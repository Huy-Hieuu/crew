# The sandbox image: the Agent Runner and the pinned Claude Code CLI (docs/trials/backend-claude-code.md).
# Built from the repository root: npm run image:build -w apps/agent-runner
# Dockerfile.dockerignore beside this file keeps the build context to the runner and the packages it imports.
FROM node:26.14.0-bookworm-slim

# The sandbox user has the uid and gid the Docker Sandbox Provider runs every sandbox with.
RUN groupadd --gid 10001 crew && useradd --uid 10001 --gid 10001 --create-home crew

# The CLI at the version the trial verified, with no automatic update.
# /login is the vendor login mount; its projects link keeps session transcripts on the bot volume, outside the login.
# A new bot volume mounted at /bot starts from this content, so the sandbox user owns it.
RUN npm install --global @anthropic-ai/claude-code@2.1.337 \
    && npm cache clean --force \
    && mkdir -p /login /bot/projects /bot/workspace \
    && ln -s /bot/projects /login/projects \
    && chown -R 10001:10001 /login /bot

WORKDIR /opt/crew

# Production dependencies of the runner's workspace only; the lock file of the whole repository pins them.
COPY package.json package-lock.json ./
COPY apps/agent-runner/package.json apps/agent-runner/
COPY packages/contracts/package.json packages/contracts/
COPY packages/backend-claude-code/package.json packages/backend-claude-code/
RUN npm ci --omit=dev --workspace apps/agent-runner --include-workspace-root=false --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force

COPY packages/contracts/src packages/contracts/src
COPY packages/contracts/schemas packages/contracts/schemas
COPY packages/backend-claude-code/src packages/backend-claude-code/src
COPY apps/agent-runner/src apps/agent-runner/src

ENV NODE_ENV=production \
    HOME=/home/crew \
    CLAUDE_CONFIG_DIR=/login \
    DISABLE_AUTOUPDATER=1

USER 10001:10001
CMD ["node", "apps/agent-runner/src/main.ts"]
