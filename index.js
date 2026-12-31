require('dotenv').config();
const path = require('path');
const express = require('express');
const redis = require('redis');
const shortid = require('shortid');

const DEFAULT_PORT = 3000;
const DEFAULT_TTL_SECONDS = 3600;
const MAX_TTL_SECONDS = 365 * 24 * 3600;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_SHARDS = [
    { host: '127.0.0.1', port: 6379 },
    { host: '127.0.0.1', port: 6380 },
    { host: '127.0.0.1', port: 6381 },
];

function getShardIndex(key, shardCount) {
    if (!Number.isInteger(shardCount) || shardCount <= 0) {
        throw new Error('shardCount must be a positive integer');
    }
    let sum = 0;
    for (let i = 0; i < key.length; i += 1) {
        sum += key.charCodeAt(i);
    }
    return sum % shardCount;
}

function isValidHttpUrl(value) {
    if (typeof value !== 'string') {
        return false;
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return false;
    }
    try {
        const parsed = new URL(trimmed);
        return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
    } catch {
        return false;
    }
}

function parseTtl(value) {
    if (value === undefined || value === null) {
        return DEFAULT_TTL_SECONDS;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > MAX_TTL_SECONDS) {
        return null;
    }
    return value;
}

function createMemoryStore() {
    const entries = new Map();
    return {
        mode: 'memory',
        entries,
        async set(key, value, ttlSeconds = DEFAULT_TTL_SECONDS) {
            entries.set(key, {
                value,
                ttl: ttlSeconds,
                expiresAt: Date.now() + ttlSeconds * 1000,
            });
        },
        async get(key) {
            const entry = entries.get(key);
            if (!entry) {
                return null;
            }
            if (Date.now() >= entry.expiresAt) {
                entries.delete(key);
                return null;
            }
            return entry.value;
        },
        async close() {
            entries.clear();
        },
    };
}

function createRedisClients(env = process.env) {
    return DEFAULT_SHARDS.map((fallback, index) => {
        const shardNum = index + 1;
        const host = env[`REDIS_HOST_${shardNum}`] || fallback.host;
        const port = Number(env[`REDIS_PORT_${shardNum}`]) || fallback.port;
        const client = redis.createClient({
            socket: { host, port },
        });
        client.on('error', (err) => {
            console.error(`Redis shard ${shardNum} error:`, err.message);
        });
        return client;
    });
}

function createRedisStore(clients) {
    if (!Array.isArray(clients) || clients.length === 0) {
        throw new Error('At least one Redis client is required');
    }

    const pendingConnections = new Map();

    async function ensureConnected(client) {
        if (client.isOpen) {
            return;
        }
        let connectPromise = pendingConnections.get(client);
        if (!connectPromise) {
            connectPromise = Promise.resolve(client.connect()).finally(() => {
                pendingConnections.delete(client);
            });
            pendingConnections.set(client, connectPromise);
        }
        await connectPromise;
    }

    function selectClient(key) {
        return clients[getShardIndex(key, clients.length)];
    }

    return {
        mode: 'redis',
        async set(key, value, ttlSeconds = DEFAULT_TTL_SECONDS) {
            const client = selectClient(key);
            await ensureConnected(client);
            await client.set(key, value, { EX: ttlSeconds });
        },

        async get(key) {
            const client = selectClient(key);
            await ensureConnected(client);
            return client.get(key);
        },

        async close() {
            await Promise.all(
                clients
                    .filter((client) => client.isOpen)
                    .map((client) => client.quit())
            );
        },
    };
}

function securityHeaders(req, res, next) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'"
    );
    next();
}

function createApp({ store, baseUrl } = {}) {
    if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
        throw new Error('A store with get() and set() methods is required');
    }

    const app = express();
    app.disable('x-powered-by');
    app.use(securityHeaders);
    app.use(express.json({ limit: '16kb' }));

    app.use((err, req, res, next) => {
        if (err && err.type === 'entity.parse.failed') {
            return res.status(400).json({ error: 'Invalid JSON request body' });
        }
        return next(err);
    });

    app.use(
        express.static(PUBLIC_DIR, {
            index: false,
            dotfiles: 'ignore',
            setHeaders(res, filePath) {
                if (filePath.endsWith('.html')) {
                    res.setHeader('Cache-Control', 'no-cache');
                } else {
                    res.setHeader('Cache-Control', 'public, max-age=300');
                }
            },
        })
    );

    app.get('/', (req, res) => {
        res.setHeader('Cache-Control', 'no-cache');
        return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
    });

    app.get('/favicon.ico', (req, res) => {
        return res.status(204).end();
    });

    app.get('/api/health', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).json({
            status: 'ok',
            store: store.mode || 'custom',
            defaultTtlSeconds: DEFAULT_TTL_SECONDS,
            maxTtlSeconds: MAX_TTL_SECONDS,
        });
    });

    app.post('/shorten', async (req, res) => {
        const { url, ttl } = req.body || {};
        const normalizedUrl = typeof url === 'string' ? url.trim() : '';

        if (!isValidHttpUrl(normalizedUrl)) {
            return res.status(400).json({ error: 'A valid http(s) URL is required' });
        }

        const ttlSeconds = parseTtl(ttl);
        if (ttlSeconds === null) {
            return res.status(400).json({
                error: `TTL must be a positive integer between 1 and ${MAX_TTL_SECONDS} seconds`,
            });
        }

        const shortId = shortid.generate();
        try {
            await store.set(shortId, normalizedUrl, ttlSeconds);
            const resolvedBaseUrl = (baseUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
            const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
            return res.status(201).json({
                shortId,
                shortUrl: `${resolvedBaseUrl}/${shortId}`,
                originalUrl: normalizedUrl,
                ttl: ttlSeconds,
                expiresAt,
            });
        } catch (err) {
            console.error('Failed to store shortened URL:', err.message);
            return res.status(500).json({ error: 'Internal server error' });
        }
    });

    app.get('/:shortId', async (req, res) => {
        const { shortId } = req.params;
        if (!shortId || shortId.length > 64) {
            return sendNotFound(req, res);
        }

        try {
            const url = await store.get(shortId);
            if (!url) {
                console.log(`Cache miss for key: ${shortId}`);
                return sendNotFound(req, res);
            }
            console.log(`Cache hit for key: ${shortId}`);
            return res.redirect(url);
        } catch (err) {
            console.error('Failed to retrieve shortened URL:', err.message);
            return res.status(500).json({ error: 'Internal server error' });
        }
    });

    return app;
}

function sendNotFound(req, res) {
    if (req.accepts(['json', 'html']) === 'html') {
        res.setHeader('Cache-Control', 'no-cache');
        return res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html'));
    }
    return res.status(404).json({ error: 'URL not found' });
}

function isMemoryStoreEnabled(env = process.env) {
    return String(env.USE_MEMORY_STORE || '').toLowerCase() === 'true';
}

function startServer() {
    const port = Number(process.env.PORT) || DEFAULT_PORT;
    const baseUrl = process.env.BASE_URL || `http://localhost:${port}`;
    const useMemory = isMemoryStoreEnabled(process.env);
    const store = useMemory ? createMemoryStore() : createRedisStore(createRedisClients(process.env));
    const app = createApp({ store, baseUrl });

    const server = app.listen(port, () => {
        console.log(`Server is running on port ${port} (${store.mode} store)`);
    });

    const shutdown = () => {
        server.close(async () => {
            try {
                await store.close();
            } catch (err) {
                console.error('Error closing store:', err.message);
            }
            process.exit(0);
        });
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    return server;
}

if (require.main === module) {
    startServer();
}

module.exports = {
    DEFAULT_PORT,
    DEFAULT_TTL_SECONDS,
    MAX_TTL_SECONDS,
    getShardIndex,
    isValidHttpUrl,
    parseTtl,
    createMemoryStore,
    createRedisClients,
    createRedisStore,
    createApp,
    startServer,
};
