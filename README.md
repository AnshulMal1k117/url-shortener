# url-shortener

Minimal Express URL shortener backed by three sharded Redis instances using the `redis` v4 client API.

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

## API

- `POST /shorten` — Request body: `{ "url": "https://example.com", "ttl": 3600 }` (`ttl` optional, positive integer in seconds, default `3600`). Returns `201` with `{ shortId, shortUrl, ttl }`.
- `GET /:shortId` — Redirects (`302`) to the stored URL, or returns `404` if missing/expired.

## Tests

```bash
npm test
```
