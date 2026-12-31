(() => {
    'use strict';

    const STORAGE_KEY = 'url_shortener_recent_v1';
    const MAX_HISTORY_ITEMS = 25;
    let maxTtlSeconds = 365 * 24 * 3600;
    let selectedPreset = '3600';
    let lastResult = null;
    let toastTimer = null;
    let copyResetTimer = null;

    const form = document.getElementById('shortenForm');
    const urlInput = document.getElementById('urlInput');
    const clearUrlBtn = document.getElementById('clearUrlBtn');
    const shortenBtn = document.getElementById('shortenBtn');
    const btnLabel = shortenBtn.querySelector('.btn-label');
    const btnSpinner = shortenBtn.querySelector('.btn-spinner');
    const urlError = document.getElementById('urlError');
    const ttlError = document.getElementById('ttlError');
    const ttlSummary = document.getElementById('ttlSummary');
    const customTtlRow = document.getElementById('customTtlRow');
    const customTtlValue = document.getElementById('customTtlValue');
    const customTtlUnit = document.getElementById('customTtlUnit');
    const chips = Array.from(document.querySelectorAll('.chip[data-ttl]'));
    const formError = document.getElementById('formError');
    const formErrorText = document.getElementById('formErrorText');

    const resultPanel = document.getElementById('resultPanel');
    const resultShortUrl = document.getElementById('resultShortUrl');
    const resultOriginalUrl = document.getElementById('resultOriginalUrl');
    const resultExpiry = document.getElementById('resultExpiry');
    const copyResultBtn = document.getElementById('copyResultBtn');
    const copyResultLabel = document.getElementById('copyResultLabel');
    const copyResultIcon = copyResultBtn.querySelector('.icon-copy');
    const checkResultIcon = copyResultBtn.querySelector('.icon-check');
    const openResultLink = document.getElementById('openResultLink');

    const historyEmpty = document.getElementById('historyEmpty');
    const historyList = document.getElementById('historyList');
    const historyCount = document.getElementById('historyCount');
    const clearHistoryBtn = document.getElementById('clearHistoryBtn');

    const storeStatus = document.getElementById('storeStatus');
    const storeStatusText = document.getElementById('storeStatusText');
    const toast = document.getElementById('toast');

    function isValidHttpUrl(value) {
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

    function formatDuration(seconds) {
        if (seconds < 60) {
            return `${seconds} second${seconds === 1 ? '' : 's'}`;
        }
        if (seconds % 86400 === 0) {
            const days = seconds / 86400;
            return `${days} day${days === 1 ? '' : 's'}`;
        }
        if (seconds % 3600 === 0) {
            const hours = seconds / 3600;
            return `${hours} hour${hours === 1 ? '' : 's'}`;
        }
        if (seconds % 60 === 0) {
            const minutes = seconds / 60;
            return `${minutes} minute${minutes === 1 ? '' : 's'}`;
        }
        if (seconds >= 86400) {
            const days = Math.round((seconds / 86400) * 10) / 10;
            return `${days}d`;
        }
        if (seconds >= 3600) {
            const hours = Math.round((seconds / 3600) * 10) / 10;
            return `${hours}h`;
        }
        const minutes = Math.round(seconds / 60);
        return `${minutes}m`;
    }

    function formatRelativeExpiry(expiresAtMs) {
        const diffMs = expiresAtMs - Date.now();
        if (diffMs <= 0) {
            return { text: 'Expired', expired: true };
        }
        const diffMinutes = Math.ceil(diffMs / 60000);
        if (diffMinutes < 60) {
            return { text: `${diffMinutes}m left`, expired: false };
        }
        const diffHours = Math.round(diffMs / 3600000);
        if (diffHours < 48) {
            return { text: `${diffHours}h left`, expired: false };
        }
        const diffDays = Math.round(diffMs / 86400000);
        return { text: `${diffDays}d left`, expired: false };
    }

    function formatTimestamp(isoString) {
        const date = new Date(isoString);
        if (Number.isNaN(date.getTime())) {
            return '';
        }
        return date.toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
        });
    }

    function getSelectedTtlSeconds() {
        if (selectedPreset !== 'custom') {
            return Number(selectedPreset);
        }
        const raw = Number(customTtlValue.value);
        const unit = Number(customTtlUnit.value);
        if (!Number.isFinite(raw) || raw <= 0 || !Number.isInteger(raw)) {
            return null;
        }
        const total = raw * unit;
        if (!Number.isInteger(total) || total <= 0 || total > maxTtlSeconds) {
            return null;
        }
        return total;
    }

    function updateTtlSummary() {
        const seconds = getSelectedTtlSeconds();
        if (seconds === null) {
            ttlSummary.textContent = 'Invalid duration';
            return;
        }
        ttlSummary.textContent = formatDuration(seconds);
    }

    function setFieldError(el, inputEl, message) {
        if (message) {
            el.textContent = message;
            el.hidden = false;
            if (inputEl) {
                inputEl.classList.add('is-invalid');
                inputEl.setAttribute('aria-invalid', 'true');
            }
        } else {
            el.textContent = '';
            el.hidden = true;
            if (inputEl) {
                inputEl.classList.remove('is-invalid');
                inputEl.removeAttribute('aria-invalid');
            }
        }
    }

    function setFormError(message) {
        if (message) {
            formErrorText.textContent = message;
            formError.hidden = false;
        } else {
            formErrorText.textContent = '';
            formError.hidden = true;
        }
    }

    function setLoading(loading) {
        shortenBtn.disabled = loading;
        btnLabel.textContent = loading ? 'Shortening' : 'Shorten';
        btnSpinner.hidden = !loading;
    }

    function showToast(message) {
        toast.textContent = message;
        toast.hidden = false;
        if (toastTimer) {
            clearTimeout(toastTimer);
        }
        toastTimer = setTimeout(() => {
            toast.hidden = true;
        }, 2200);
    }

    async function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } finally {
            document.body.removeChild(textarea);
        }
        if (!ok) {
            throw new Error('Clipboard copy failed');
        }
        return true;
    }

    function loadHistory() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) {
                return [];
            }
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) {
                return [];
            }
            return parsed.filter(
                (item) =>
                    item &&
                    typeof item.shortId === 'string' &&
                    typeof item.shortUrl === 'string' &&
                    typeof item.originalUrl === 'string' &&
                    typeof item.expiresAt === 'string'
            );
        } catch {
            return [];
        }
    }

    function saveHistory(items) {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)));
        } catch {
            // Ignore storage quota or privacy-mode errors.
        }
    }

    function addToHistory(entry) {
        const items = loadHistory().filter((item) => item.shortId !== entry.shortId);
        items.unshift(entry);
        saveHistory(items);
        renderHistory();
    }

    function removeFromHistory(shortId) {
        const items = loadHistory().filter((item) => item.shortId !== shortId);
        saveHistory(items);
        renderHistory();
    }

    function createSvgIcon(paths, size = 14, strokeWidth = 1.9) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('width', String(size));
        svg.setAttribute('height', String(size));
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', String(strokeWidth));
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');

        for (const def of paths) {
            const el = document.createElementNS('http://www.w3.org/2000/svg', def.tag);
            for (const [k, v] of Object.entries(def.attrs)) {
                el.setAttribute(k, v);
            }
            svg.appendChild(el);
        }
        return svg;
    }

    const COPY_ICON = [
        { tag: 'rect', attrs: { width: '14', height: '14', x: '8', y: '8', rx: '2', ry: '2' } },
        { tag: 'path', attrs: { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' } },
    ];
    const CHECK_ICON = [{ tag: 'path', attrs: { d: 'M20 6 9 17l-5-5' } }];
    const OPEN_ICON = [
        { tag: 'path', attrs: { d: 'M7 7h10v10' } },
        { tag: 'path', attrs: { d: 'M7 17 17 7' } },
    ];
    const TRASH_ICON = [
        { tag: 'path', attrs: { d: 'M3 6h18' } },
        { tag: 'path', attrs: { d: 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6' } },
        { tag: 'path', attrs: { d: 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2' } },
    ];

    function renderHistory() {
        const items = loadHistory();
        historyList.textContent = '';

        if (items.length === 0) {
            historyEmpty.hidden = false;
            historyList.hidden = true;
            historyCount.hidden = true;
            clearHistoryBtn.hidden = true;
            return;
        }

        historyEmpty.hidden = true;
        historyList.hidden = false;
        historyCount.textContent = String(items.length);
        historyCount.hidden = false;
        clearHistoryBtn.hidden = false;

        const fragment = document.createDocumentFragment();

        for (const item of items) {
            const expiryInfo = formatRelativeExpiry(new Date(item.expiresAt).getTime());

            const li = document.createElement('li');
            li.className = `history-item${expiryInfo.expired ? ' is-expired' : ''}`;

            const main = document.createElement('div');
            main.className = 'history-main';

            const topLine = document.createElement('div');
            topLine.className = 'history-top-line';

            const shortLink = document.createElement('a');
            shortLink.className = 'history-short';
            shortLink.href = item.shortUrl;
            shortLink.target = '_blank';
            shortLink.rel = 'noopener noreferrer';
            shortLink.textContent = item.shortUrl.replace(/^https?:\/\//, '');

            const badge = document.createElement('span');
            badge.className = `history-badge${expiryInfo.expired ? ' is-expired' : ''}`;
            badge.textContent = expiryInfo.text;
            badge.title = `Expires ${formatTimestamp(item.expiresAt)}`;

            topLine.appendChild(shortLink);
            topLine.appendChild(badge);

            const dest = document.createElement('p');
            dest.className = 'history-dest';
            dest.textContent = item.originalUrl;
            dest.title = item.originalUrl;

            main.appendChild(topLine);
            main.appendChild(dest);

            const actions = document.createElement('div');
            actions.className = 'history-actions';

            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'icon-btn';
            copyBtn.setAttribute('aria-label', `Copy ${shortLink.textContent}`);
            copyBtn.title = 'Copy short URL';
            copyBtn.appendChild(createSvgIcon(COPY_ICON));
            copyBtn.addEventListener('click', async () => {
                try {
                    await copyText(item.shortUrl);
                    copyBtn.classList.add('is-copied');
                    copyBtn.textContent = '';
                    copyBtn.appendChild(createSvgIcon(CHECK_ICON, 14, 2.2));
                    showToast('Copied to clipboard');
                    setTimeout(() => {
                        copyBtn.classList.remove('is-copied');
                        copyBtn.textContent = '';
                        copyBtn.appendChild(createSvgIcon(COPY_ICON));
                    }, 1600);
                } catch {
                    showToast('Copy failed. Select the link manually.');
                }
            });

            const openLink = document.createElement('a');
            openLink.className = 'icon-btn';
            openLink.href = item.shortUrl;
            openLink.target = '_blank';
            openLink.rel = 'noopener noreferrer';
            openLink.setAttribute('aria-label', `Open ${shortLink.textContent}`);
            openLink.title = 'Open short URL';
            openLink.appendChild(createSvgIcon(OPEN_ICON));

            const deleteBtn = document.createElement('button');
            deleteBtn.type = 'button';
            deleteBtn.className = 'icon-btn is-danger';
            deleteBtn.setAttribute('aria-label', `Remove ${shortLink.textContent} from history`);
            deleteBtn.title = 'Remove from history';
            deleteBtn.appendChild(createSvgIcon(TRASH_ICON));
            deleteBtn.addEventListener('click', () => {
                removeFromHistory(item.shortId);
            });

            actions.appendChild(copyBtn);
            actions.appendChild(openLink);
            actions.appendChild(deleteBtn);

            li.appendChild(main);
            li.appendChild(actions);
            fragment.appendChild(li);
        }

        historyList.appendChild(fragment);
    }

    function showResult(data) {
        lastResult = data;
        resultShortUrl.href = data.shortUrl;
        resultShortUrl.textContent = data.shortUrl.replace(/^https?:\/\//, '');
        openResultLink.href = data.shortUrl;
        resultOriginalUrl.textContent = data.originalUrl;
        resultOriginalUrl.title = data.originalUrl;
        resultExpiry.textContent = `Expires in ${formatDuration(data.ttl)} · ${formatTimestamp(data.expiresAt)}`;

        copyResultBtn.classList.remove('is-copied');
        copyResultLabel.textContent = 'Copy';
        copyResultIcon.hidden = false;
        checkResultIcon.hidden = true;
        resultPanel.hidden = false;
    }

    async function checkHealth() {
        try {
            const response = await fetch('/api/health', { cache: 'no-store' });
            if (!response.ok) {
                throw new Error('Health check failed');
            }
            const health = await response.json();
            if (Number.isInteger(health.maxTtlSeconds) && health.maxTtlSeconds > 0) {
                maxTtlSeconds = health.maxTtlSeconds;
            }
            storeStatus.classList.remove('is-online', 'is-memory', 'is-offline');
            if (health.store === 'memory') {
                storeStatus.classList.add('is-memory');
                storeStatusText.textContent = 'In-memory preview';
            } else if (health.store === 'redis') {
                storeStatus.classList.add('is-online');
                storeStatusText.textContent = 'Redis sharded';
            } else {
                storeStatus.classList.add('is-online');
                storeStatusText.textContent = 'Ready';
            }
        } catch {
            storeStatus.classList.remove('is-online', 'is-memory');
            storeStatus.classList.add('is-offline');
            storeStatusText.textContent = 'Status unavailable';
        }
    }

    urlInput.addEventListener('input', () => {
        const value = urlInput.value;
        clearUrlBtn.hidden = value.length === 0;
        setFormError('');
        if (!value.trim()) {
            setFieldError(urlError, urlInput, '');
            return;
        }
        if (isValidHttpUrl(value)) {
            setFieldError(urlError, urlInput, '');
        }
    });

    urlInput.addEventListener('blur', () => {
        const value = urlInput.value;
        if (value.trim() && !isValidHttpUrl(value)) {
            setFieldError(urlError, urlInput, 'Enter a complete URL starting with http:// or https://.');
        }
    });

    clearUrlBtn.addEventListener('click', () => {
        urlInput.value = '';
        clearUrlBtn.hidden = true;
        setFieldError(urlError, urlInput, '');
        setFormError('');
        urlInput.focus();
    });

    chips.forEach((chip) => {
        chip.addEventListener('click', () => {
            selectedPreset = chip.dataset.ttl;
            chips.forEach((other) => {
                const active = other === chip;
                other.classList.toggle('is-active', active);
                other.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
            const isCustom = selectedPreset === 'custom';
            customTtlRow.hidden = !isCustom;
            setFieldError(ttlError, customTtlValue, '');
            updateTtlSummary();
            if (isCustom) {
                customTtlValue.focus();
                customTtlValue.select();
            }
        });
    });

    [customTtlValue, customTtlUnit].forEach((el) => {
        el.addEventListener('input', () => {
            setFieldError(ttlError, customTtlValue, '');
            updateTtlSummary();
        });
        el.addEventListener('change', () => {
            setFieldError(ttlError, customTtlValue, '');
            updateTtlSummary();
        });
    });

    copyResultBtn.addEventListener('click', async () => {
        if (!lastResult) {
            return;
        }
        try {
            await copyText(lastResult.shortUrl);
            copyResultBtn.classList.add('is-copied');
            copyResultLabel.textContent = 'Copied';
            copyResultIcon.hidden = true;
            checkResultIcon.hidden = false;
            showToast('Short link copied');
            if (copyResetTimer) {
                clearTimeout(copyResetTimer);
            }
            copyResetTimer = setTimeout(() => {
                copyResultBtn.classList.remove('is-copied');
                copyResultLabel.textContent = 'Copy';
                copyResultIcon.hidden = false;
                checkResultIcon.hidden = true;
            }, 1800);
        } catch {
            showToast('Copy failed. Select the link manually.');
        }
    });

    clearHistoryBtn.addEventListener('click', () => {
        saveHistory([]);
        renderHistory();
        showToast('Recent links cleared');
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        setFormError('');

        const url = urlInput.value.trim();
        if (!url) {
            setFieldError(urlError, urlInput, 'Paste a destination URL to shorten.');
            urlInput.focus();
            return;
        }
        if (!isValidHttpUrl(url)) {
            setFieldError(urlError, urlInput, 'Enter a complete URL starting with http:// or https://.');
            urlInput.focus();
            return;
        }
        setFieldError(urlError, urlInput, '');

        const ttlSeconds = getSelectedTtlSeconds();
        if (ttlSeconds === null) {
            setFieldError(
                ttlError,
                customTtlValue,
                'Choose a whole number between 1 second and 365 days.'
            );
            customTtlValue.focus();
            return;
        }
        setFieldError(ttlError, customTtlValue, '');

        setLoading(true);
        try {
            const response = await fetch('/shorten', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url, ttl: ttlSeconds }),
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) {
                setFormError(payload.error || 'Could not shorten this URL. Check your input and try again.');
                return;
            }

            const entry = {
                shortId: payload.shortId,
                shortUrl: payload.shortUrl,
                originalUrl: payload.originalUrl || url,
                ttl: payload.ttl || ttlSeconds,
                expiresAt: payload.expiresAt || new Date(Date.now() + ttlSeconds * 1000).toISOString(),
                createdAt: new Date().toISOString(),
            };
            showResult(entry);
            addToHistory(entry);
        } catch {
            setFormError('Unable to reach the server. Confirm it is running and try again.');
        } finally {
            setLoading(false);
        }
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !formError.hidden) {
            setFormError('');
        }
    });

    updateTtlSummary();
    renderHistory();
    checkHealth();
})();
