# url-shortener

Minimal Express URL shortener with a self-contained web UI, backed by three sharded Redis instances using the `redis` v4 client API (with an optional in-memory mode for local previews).

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and configure your server port, base URL, and three Redis shard hosts/ports.
3. Start the server:
   ```bash
   npm start
   ```
   For a zero-Redis local preview:
   ```powershell
   $env:USE_MEMORY_STORE="true"; npm start
   ```

## Routes

- `GET /` — Web UI for creating, copying, and tracking recent expiring short links (stored locally in `localStorage`).
- `GET /api/health` — Returns `{ status, store, defaultTtlSeconds, maxTtlSeconds }`.
- `POST /shorten` — Request body: `{ "url": "https://example.com", "ttl": 3600 }` (`ttl` optional, positive integer in seconds up to 365 days, default `3600`). Returns `201` with `{ shortId, shortUrl, originalUrl, ttl, expiresAt }`.
- `GET /:shortId` — Redirects (`302`) to the stored URL, or returns `404` (HTML for browsers, JSON for API clients) if missing/expired.

## Tests

```bash
npm test
```
