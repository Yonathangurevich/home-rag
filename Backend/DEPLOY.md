# Deploy Home RAG with Docker

This guide runs Home RAG in a Docker container. It works on your PC and on the NAS.

## What you need

- Docker with Compose v2 (`docker compose version` must work).
- The Backend folder of this repo.
- For the NAS: an x86_64 (amd64) CPU, about 1.5 GB of free RAM and 3 GB of disk.
  Measured on the PC: the image is 2.0 GB, the data folder 370 MB, and the running app uses about 280 MB of RAM.

## Run locally

1. Open a terminal in the `Backend` folder.
2. Make sure `.env` exists with the 4 keys (see below).
3. Build and start the container:

   ```
   docker compose up -d --build
   ```

4. Watch the logs. The first start downloads the model (about 310 MB). This can take a few minutes.

   ```
   docker compose logs -f
   ```

   Stop watching with `Ctrl+C`. The container keeps running.

5. Check the health endpoint:

   ```
   curl http://127.0.0.1:4000/health
   ```

   The answer is `{"status":"ok"}`. Until then, the container may still be loading the model.

## Deploy on the NAS

1. Copy the `Backend` folder to the NAS. Leave out `node_modules` and `data`.
2. In the copied folder, create a file named `.env` with these 4 keys:

   ```
   ENVIRONMENT=production
   PORT=4000
   MCP_TOKEN=<at least 32 characters>
   INGEST_TOKEN=<at least 32 characters, different from MCP_TOKEN>
   ```

   Make both tokens long random strings. For example, run `openssl rand -hex 32` twice.
   Do not add `HOST` or `DATA_DIR` to `.env`. The image sets them.
3. Optional: to keep the existing database and model, copy your local `data` folder (stop the local server first) to a shared folder on the NAS. Then add its path as a 5th line in the same `.env` (Compose reads it from there):

   ```
   HOME_RAG_DATA=/path/on/nas/home-rag-data
   ```

   Without this step, the NAS starts with an empty database and downloads the model (about 310 MB) once. Then send the docs again with `npm run send` in rag-tok, and the NAS embeds them in the background.

   The app runs as user id 1000 inside the container. The data folder must be writable by it. If the logs show a permission error on `/data`, run `sudo chown -R 1000:1000 /path/on/nas/home-rag-data` on the NAS.
4. Optional: to use another host port, set `HOME_RAG_PORT`. The default is 4000.
5. Start the container:

   ```
   docker compose up -d --build
   ```

6. Check `http://<nas-ip>:4000/health` from another device on your LAN.

## Update

1. Pull the latest code, for example with `git pull`.
2. Run the same command as before:

   ```
   docker compose up -d --build
   ```

The database and the model stay in the data folder. A rebuild does not delete them.

## Where the data lives

- Local: the `data` folder inside `Backend`.
- NAS: the folder you set in `HOME_RAG_DATA`. Without it, the `data` folder inside `Backend`.
- Inside the container, the data folder is mounted at `/data`. It holds:
  - `rag.db`: the database.
  - `models/`: the embedding model.

Do not delete this folder unless you want to start over.

## Check embed progress

Call the status endpoint with the `INGEST_TOKEN`:

```
curl -H "Authorization: Bearer <INGEST_TOKEN>" http://127.0.0.1:4000/api/docs/status
```

Use the same host and port as your setup. The answer shows how far the embedding has got.

## Troubleshooting

- The container restarts or exits: run `docker compose logs`. A missing or short token stops the app at start.
- `/health` does not answer for a few minutes on the first start: the model is still loading. Wait, then check the logs.
- Lines like `tokenizer.json: 99.8%` at every start are normal: they show the model being read from the data folder, not downloaded. The app also starts with no internet once the model is in the data folder.
- Port already in use: set `HOME_RAG_PORT` to another port and run the command again.
