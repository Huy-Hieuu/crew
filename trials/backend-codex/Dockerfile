FROM crew-trial-backend-harness:node26
USER root
RUN npm install --global @openai/codex@0.174.0 && npm cache clean --force
RUN mkdir -p /trial /home/crew/bot /home/crew/login && chown -R 10001:10001 /home/crew/bot /home/crew/login
COPY src/run.ts /trial/run.ts
USER 10001:10001
WORKDIR /home/crew/bot
CMD ["node", "/trial/run.ts"]
