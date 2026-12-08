FROM crew-trial-backend-harness:node26
USER root
RUN npm install --global @anthropic-ai/claude-code@2.1.337 \
    && npm cache clean --force \
    && mkdir -p /login /bot/projects /bot/workspace \
    && ln -s /bot/projects /login/projects \
    && chown -R 10001:10001 /login /bot
ENV CLAUDE_CONFIG_DIR=/login \
    DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1 \
    ENABLE_TOOL_SEARCH=false \
    MCP_TIMEOUT=10000 \
    MCP_TOOL_TIMEOUT=120000
USER 10001:10001
WORKDIR /bot/workspace
