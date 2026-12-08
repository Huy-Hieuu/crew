FROM node:26.14.0-bookworm-slim
RUN groupadd --gid 10001 crew && useradd --uid 10001 --gid 10001 --create-home crew
ENV HOME=/home/crew
USER 10001:10001
WORKDIR /home/crew
CMD ["node"]
