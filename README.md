# ClipCut

Turn long videos into vertical 9:16 clips with active-speaker framing, synced word-level captions, and fast server-side or in-browser exports.

## Quickstart (Phase 1 Standalone Server + Worker)

Start Redis, the Fastify + BullMQ API server, and the native FFmpeg render worker:

```bash
# 1. Optional: create a root .env file with S3/R2 credentials for upload & render jobs
cp server/.env.example .env

# 2. Build and start redis, api, and worker-node
docker compose up --build
```

Run detached and inspect logs if preferred:

```bash
docker compose up --build -d
docker compose logs -f api worker-node
```

Verify the API is healthy:

```bash
curl http://localhost:8080/v1/health
```

Connect the ClipCut frontend to this server by setting `VITE_API_BASE_URL=http://localhost:8080` (or entering `http://localhost:8080` in the app's **Cloud** / **Local Helper** server settings).

## Stop & Clean Up

```bash
docker compose down
# Include -v to also clear the persisted Redis volume
docker compose down -v
```

## Notes

- **Object storage (`S3_*`)**: The `api` and `worker-node` services boot and pass health checks without `S3_*` credentials. To execute full multipart uploads and rendered MP4 downloads, populate `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` in `.env` (Cloudflare R2, AWS S3, or any S3-compatible bucket with CORS allowing `PUT` and exposing `ETag`).
- **Worker rendering**: `worker-node` ships with native `ffmpeg`, `fontconfig`, Liberation, DejaVu, Inter, FreeFont, and Noto Color Emoji fonts for `libass` caption rendering.
- **No external server required**: Leave `VITE_API_BASE_URL` unset to stay in private **Browser** export mode.
