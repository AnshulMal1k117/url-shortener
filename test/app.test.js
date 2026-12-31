const test = require('node:test');
const assert = require('node:assert/strict');
const {
    DEFAULT_TTL_SECONDS,
    MAX_TTL_SECONDS,
    getShardIndex,
    isValidHttpUrl,
    parseTtl,
    createMemoryStore,
    createRedisStore,
    createApp,
} = require('../index');

async function withServer(app, fn) {
    const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
        await fn(baseUrl);
    } finally {
        await new Promise((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
        });
    }
}

test('getShardIndex is deterministic and stays within bounds', () => {
    const idx1 = getShardIndex('abc123', 3);
    const idx2 = getShardIndex('abc123', 3);
    assert.equal(idx1, idx2);
    assert.ok(idx1 >= 0 && idx1 < 3);
    assert.throws(() => getShardIndex('abc', 0));
});

test('isValidHttpUrl accepts only http(s) URLs and trims whitespace', () => {
    assert.equal(isValidHttpUrl('https://example.com/path?a=1'), true);
    assert.equal(isValidHttpUrl('  http://localhost:8080  '), true);
    assert.equal(isValidHttpUrl('javascript:alert(1)'), false);
    assert.equal(isValidHttpUrl('ftp://example.com'), false);
    assert.equal(isValidHttpUrl('not-a-url'), false);
    assert.equal(isValidHttpUrl('   '), false);
});

test('parseTtl applies default and validates positive integers within bounds', () => {
    assert.equal(parseTtl(undefined), DEFAULT_TTL_SECONDS);
    assert.equal(parseTtl(null), DEFAULT_TTL_SECONDS);
    assert.equal(parseTtl(120), 120);
    assert.equal(parseTtl(MAX_TTL_SECONDS), MAX_TTL_SECONDS);
    assert.equal(parseTtl(MAX_TTL_SECONDS + 1), null);
    assert.equal(parseTtl(0), null);
    assert.equal(parseTtl(-5), null);
    assert.equal(parseTtl(12.5), null);
    assert.equal(parseTtl('60'), null);
});

test('createMemoryStore stores entries and expires them after TTL', async () => {
    const store = createMemoryStore();
    assert.equal(store.mode, 'memory');

    await store.set('live', 'https://example.com/live', 60);
    assert.equal(await store.get('live'), 'https://example.com/live');

    await store.set('stale', 'https://example.com/stale', 1);
    store.entries.get('stale').expiresAt = Date.now() - 10;
    assert.equal(await store.get('stale'), null);
    assert.equal(store.entries.has('stale'), false);

    await store.close();
    assert.equal(store.entries.size, 0);
});

test('GET / serves the web UI and static assets with security headers', async () => {
    const app = createApp({ store: createMemoryStore() });

    await withServer(app, async (baseUrl) => {
        const homeRes = await fetch(`${baseUrl}/`);
        assert.equal(homeRes.status, 200);
        assert.match(homeRes.headers.get('content-type') || '', /text\/html/);
        assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(homeRes.headers.get('x-frame-options'), 'DENY');
        assert.equal(homeRes.headers.get('x-powered-by'), null);
        assert.match(homeRes.headers.get('content-security-policy') || '', /default-src 'self'/);
        assert.equal(homeRes.headers.get('cache-control'), 'no-cache');

        const html = await homeRes.text();
        assert.match(html, /Shorten a link/);
        assert.match(html, /id="shortenForm"/);
        assert.match(html, /id="urlInput"/);
        assert.match(html, /id="historyList"/);
        assert.match(html, /\/styles\.css/);
        assert.match(html, /\/app\.js/);

        const cssRes = await fetch(`${baseUrl}/styles.css`);
        assert.equal(cssRes.status, 200);
        assert.match(cssRes.headers.get('content-type') || '', /text\/css/);

        const jsRes = await fetch(`${baseUrl}/app.js`);
        assert.equal(jsRes.status, 200);
        assert.match(jsRes.headers.get('content-type') || '', /javascript/);

        const faviconRes = await fetch(`${baseUrl}/favicon.ico`);
        assert.equal(faviconRes.status, 204);
    });
});

test('GET /api/health returns store mode and TTL limits', async () => {
    const app = createApp({ store: createMemoryStore() });

    await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/health`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const body = await res.json();
        assert.deepEqual(body, {
            status: 'ok',
            store: 'memory',
            defaultTtlSeconds: DEFAULT_TTL_SECONDS,
            maxTtlSeconds: MAX_TTL_SECONDS,
        });
    });
});

test('POST /shorten and GET /:shortId work end-to-end', async () => {
    const store = createMemoryStore();
    const app = createApp({ store, baseUrl: 'http://short.test' });

    await withServer(app, async (baseUrl) => {
        const shortenRes = await fetch(`${baseUrl}/shorten`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: '  https://example.com/hello  ', ttl: 120 }),
        });
        assert.equal(shortenRes.status, 201);
        const body = await shortenRes.json();
        assert.ok(body.shortId);
        assert.equal(body.shortUrl, `http://short.test/${body.shortId}`);
        assert.equal(body.originalUrl, 'https://example.com/hello');
        assert.equal(body.ttl, 120);
        assert.ok(!Number.isNaN(new Date(body.expiresAt).getTime()));
        assert.equal(store.entries.get(body.shortId).ttl, 120);

        const redirectRes = await fetch(`${baseUrl}/${body.shortId}`, { redirect: 'manual' });
        assert.equal(redirectRes.status, 302);
        assert.equal(redirectRes.headers.get('location'), 'https://example.com/hello');

        const apiMiss = await fetch(`${baseUrl}/does-not-exist`, {
            redirect: 'manual',
            headers: { accept: 'application/json' },
        });
        assert.equal(apiMiss.status, 404);
        assert.deepEqual(await apiMiss.json(), { error: 'URL not found' });

        const htmlMiss = await fetch(`${baseUrl}/does-not-exist`, {
            redirect: 'manual',
            headers: { accept: 'text/html,application/xhtml+xml' },
        });
        assert.equal(htmlMiss.status, 404);
        assert.match(htmlMiss.headers.get('content-type') || '', /text\/html/);
        assert.match(await htmlMiss.text(), /Link not found or expired/);
    });
});

test('POST /shorten validates input, malformed JSON, and store failures', async () => {
    const app = createApp({ store: createMemoryStore() });

    await withServer(app, async (baseUrl) => {
        const missing = await fetch(`${baseUrl}/shorten`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
        });
        assert.equal(missing.status, 400);

        const badJson = await fetch(`${baseUrl}/shorten`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{invalid-json',
        });
        assert.equal(badJson.status, 400);
        assert.deepEqual(await badJson.json(), { error: 'Invalid JSON request body' });

        const badScheme = await fetch(`${baseUrl}/shorten`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: 'ftp://example.com' }),
        });
        assert.equal(badScheme.status, 400);

        const badTtl = await fetch(`${baseUrl}/shorten`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: 'https://example.com', ttl: -1 }),
        });
        assert.equal(badTtl.status, 400);

        const overMaxTtl = await fetch(`${baseUrl}/shorten`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: 'https://example.com', ttl: MAX_TTL_SECONDS + 1 }),
        });
        assert.equal(overMaxTtl.status, 400);
    });

    const failingApp = createApp({
        store: {
            async set() {
                throw new Error('Redis down');
            },
            async get() {
                throw new Error('Redis down');
            },
        },
    });

    await withServer(failingApp, async (baseUrl) => {
        const postRes = await fetch(`${baseUrl}/shorten`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: 'https://example.com' }),
        });
        assert.equal(postRes.status, 500);

        const getRes = await fetch(`${baseUrl}/abc`);
        assert.equal(getRes.status, 500);
    });
});

test('createRedisStore uses redis v4 API and connects once per shard', async () => {
    function makeFakeClient() {
        const data = new Map();
        const calls = { connect: 0, set: [], get: [], quit: 0 };
        return {
            isOpen: false,
            calls,
            async connect() {
                calls.connect += 1;
                await new Promise((resolve) => setTimeout(resolve, 10));
                this.isOpen = true;
            },
            async set(key, value, options) {
                calls.set.push({ key, value, options });
                data.set(key, value);
            },
            async get(key) {
                calls.get.push(key);
                return data.get(key) ?? null;
            },
            async quit() {
                calls.quit += 1;
                this.isOpen = false;
            },
        };
    }

    const clients = [makeFakeClient(), makeFakeClient(), makeFakeClient()];
    const store = createRedisStore(clients);
    const key = 'alpha';
    const expectedClient = clients[getShardIndex(key, clients.length)];

    await Promise.all([
        store.set(key, 'https://example.com/1', 60),
        store.set(key, 'https://example.com/2', 90),
    ]);
    assert.equal(expectedClient.calls.connect, 1);
    assert.deepEqual(expectedClient.calls.set[0], {
        key,
        value: 'https://example.com/1',
        options: { EX: 60 },
    });

    const retrieved = await store.get(key);
    assert.ok(retrieved === 'https://example.com/1' || retrieved === 'https://example.com/2');
    assert.equal(expectedClient.calls.connect, 1);

    await store.close();
    assert.equal(expectedClient.calls.quit, 1);
});
