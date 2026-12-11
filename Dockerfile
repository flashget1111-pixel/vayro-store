FROM node:22-bookworm
ENV NODE_ENV=production PORT=7860 TRUST_PROXY=1 PREVIEW_BANNER=1 \
    PERSIST_DIR=/persist DB_FILE=/home/node/data/store.db UPLOAD_DIR=/home/node/data/uploads
WORKDIR /home/node/app
COPY --chown=node:node package*.json ./
RUN npm ci --omit=dev
COPY --chown=node:node . .
RUN mkdir -p /home/node/data && chown -R node:node /home/node
USER node
EXPOSE 7860
CMD ["bash", "deploy/entrypoint.sh"]
