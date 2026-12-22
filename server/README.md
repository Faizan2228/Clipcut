# ClipCut Render Server (Optional Cloud Backend)

Minimal deployable backend implementing the exact API contract used by ClipCut's **Ephemeral Cloud** and **Local Helper** modes:

- `GET /v1/health`
- `POST /v1/uploads/init` (presigned R2/S3 multipart upload plan)
- `POST /v1/uploads/complete`
- `POST /v1/uploads/abort`
- `POST /v1/jobs` (idempotent BullMQ enqueue accepting `ClipManifest` + `words`)
- `GET /v1/jobs/:id`
- `POST /v1/jobs/:id/cancel`
- `DELETE /v1/jobs/:id/artifacts` (**Strict Purge**)

## Requirements

- Node.js 20+
- Redis (for BullMQ queue, idempotency keys, and job state)
- Cloudflare R2 or AWS S3 bucket (with CORS allowing `PUT` + exposed `ETag`)
- `ffmpeg` binary available on `PATH` in the worker container

## Setup

```bash
cd server
cp .env.example .env
# Fill in REDIS_URL, S3_*, CORS_ORIGIN, and optional WEBHOOK_URL / WEBHOOK_SECRET
npm install
npm run build
```

Run the API and worker (two processes or separate Railway/Fly/Render services):

```bash
npm run start:api
npm run start:worker
```

Then point the ClipCut frontend at your deployed API via `VITE_API_BASE_URL` or inside the in-app **Backend Settings** dialog.
