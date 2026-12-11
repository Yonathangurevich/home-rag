# glibc image: sqlite-vec and onnxruntime-node ship prebuilt binaries for glibc, not musl (alpine)
FROM node:22-bookworm-slim

WORKDIR /app

# copy the manifests first, so the npm ci layer is cached until dependencies change:
COPY package.json package-lock.json ./

# devDependencies stay in: tsx runs the app and typescript is used by npm test:
RUN npm ci

COPY tsconfig.json ./
COPY src/ ./src/

# DATA_DIR holds rag.db and models/; HOST 0.0.0.0 so the port mapping can reach the app:
ENV DATA_DIR=/data \
    HOST=0.0.0.0 \
    PORT=4000 \
    ENVIRONMENT=production

# the node user (uid 1000) must own the data folder, or the app cannot write rag.db:
RUN mkdir -p /data && chown node:node /data

# drop root for the app process:
USER node

# the data folder lives outside the image, so rebuilds keep the DB and the model:
VOLUME /data

EXPOSE 4000

# slim has no curl, so the check uses node itself; the first start downloads and loads the model, hence the long start-period:
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# call the local tsx binary directly: npx may try the network, and there is no build step:
CMD ["./node_modules/.bin/tsx", "src/app.ts"]
