require('dotenv').config();
const express = require('express');
const redis = require('redis');
const shortid = require('shortid');

const DEFAULT_PORT = 3000;
const DEFAULT_TTL_SECONDS = 3600;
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
    if (typeof value !== 'string' || !value.trim()) {
        return false;
    }
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

function parseTtl(value) {
    if (value === undefined || value === null) {
        return DEFAULT_TTL_SECONDS;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        return null;
    }
    return value;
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

function createApp({ store, baseUrl } = {}) {
    if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
        throw new Error('A store with get() and set() methods is required');
    }

    const app = express();
    app.use(express.json());

    app.post('/shorten', async (req, res) => {
        const { url, ttl } = req.body || {};

        if (!isValidHttpUrl(url)) {
            return res.status(400).json({ error: 'A valid http(s) URL is required' });
        }

        const ttlSeconds = parseTtl(ttl);
        if (ttlSeconds === null) {
            return res.status(400).json({ error: 'TTL must be a positive integer in seconds' });
        }

        const shortId = shortid.generate();
        try {
            await store.set(shortId, url, ttlSeconds);
            const resolvedBaseUrl = (baseUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
            return res.status(201).json({
                shortId,
                shortUrl: `${resolvedBaseUrl}/${shortId}`,
                ttl: ttlSeconds,
            });
        } catch (err) {
            console.error('Failed to store shortened URL:', err.message);
            return res.status(500).json({ error: 'Internal server error' });
        }
    });

    app.get('/:shortId', async (req, res) => {
        const { shortId } = req.params;
        try {
            const url = await store.get(shortId);
            if (!url) {
                console.log(`Cache miss for key: ${shortId}`);
                return res.status(404).json({ error: 'URL not found' });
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

function startServer() {
    const port = Number(process.env.PORT) || DEFAULT_PORT;
    const baseUrl = process.env.BASE_URL || `http://localhost:${port}`;
    const clients = createRedisClients(process.env);
    const store = createRedisStore(clients);
    const app = createApp({ store, baseUrl });

    const server = app.listen(port, () => {
        console.log(`Server is running on port ${port}`);
    });

    const shutdown = () => {
        server.close(async () => {
            try {
                await store.close();
            } catch (err) {
                console.error('Error closing Redis connections:', err.message);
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
    getShardIndex,
    isValidHttpUrl,
    parseTtl,
    createRedisClients,
    createRedisStore,
    createApp,
    startServer,
};
