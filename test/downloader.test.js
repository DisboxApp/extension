import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { CAPABILITIES, handleMessage, isAllowedAttachmentUrl, isAllowedSender, MAX_ATTACHMENT_BYTES } from '../downloader.js';

const SITE = { origin: 'https://disboxapp.github.io', url: 'https://disboxapp.github.io/web/' };
const ATTACHMENT = 'https://cdn.discordapp.com/attachments/1/2/5_0?ex=1&is=2&hm=3&';

function fakeFetch(response) {
    const calls = [];
    const fetchImpl = async (url, options) => {
        calls.push({ url, options });
        if (response instanceof Error) {
            throw response;
        }
        return response;
    };
    return { calls, fetchImpl };
}

function decodeDataUrl(dataUrl) {
    const [header, payload] = dataUrl.split(',');
    return { header, bytes: new Uint8Array(Buffer.from(payload, 'base64')) };
}

describe('senders', () => {
    test('the Disbox site and local development servers are allowed', () => {
        for (const sender of [SITE, { origin: 'http://localhost:3000' }, { origin: 'https://localhost:5173' }, { url: 'http://localhost/web/' }]) {
            assert.equal(isAllowedSender(sender), true, JSON.stringify(sender));
        }
    });

    test('other pages are refused', async () => {
        for (const origin of ['http://disboxapp.github.io', 'https://disboxapp.github.io.evil.example', 'https://evil.example', 'https://localhost.evil.example', 'null', 'file:///C:/page.html', '']) {
            assert.equal(isAllowedSender({ origin }), false, origin);
            assert.deepEqual(await handleMessage({ message: {} }, { origin }), { error: 'forbidden' });
        }
        assert.equal(isAllowedSender(undefined), false);
    });
});

describe('presence check', () => {
    test('answers like version 1.0.0, plus the version and capabilities', async () => {
        const expected = { installed: true, version: '1.1.0', capabilities: CAPABILITIES };
        assert.deepEqual(await handleMessage({ message: {} }, SITE, { version: '1.1.0' }), expected);
        assert.deepEqual(await handleMessage({ message: { url: '' } }, SITE, { version: '1.1.0' }), expected);
    });

    test('malformed requests get an error instead of no answer', async () => {
        for (const request of [undefined, null, {}, { message: 'x' }, { message: null }]) {
            assert.deepEqual(await handleMessage(request, SITE), { error: 'bad-request' });
        }
    });
});

describe('downloads', () => {
    test('only Discord attachment URLs are fetched', async () => {
        const { calls, fetchImpl } = fakeFetch(new Response('x'));
        for (const url of ['http://cdn.discordapp.com/a', 'https://discordapp.com/api/webhooks/1/t', 'https://evil.example/a', 'https://cdn.discordapp.com.evil.example/a', 'javascript:alert(1)', 'data:text/plain,x', 42, { toString: () => ATTACHMENT }]) {
            assert.deepEqual(await handleMessage({ message: { url } }, SITE, { fetchImpl }), { error: 'url-not-allowed' }, String(url));
        }
        assert.equal(calls.length, 0);
        assert.equal(isAllowedAttachmentUrl('https://media.discordapp.net/attachments/1/2/a'), true);
        assert.equal(isAllowedAttachmentUrl('https://cdn.discordapp.com:443/attachments/1/2/a'), true);
    });

    test('returns the data as a data URL without credentials or referrer', async () => {
        const bytes = new Uint8Array(3 * 1024 * 1024 + 7).map((_, index) => (index * 31 + 7) & 255);
        const { calls, fetchImpl } = fakeFetch(new Response(bytes, { headers: { 'Content-Type': 'Application/Octet-Stream; charset=binary' } }));
        const result = await handleMessage({ message: { url: ATTACHMENT } }, SITE, { fetchImpl });
        assert.equal(result.size, bytes.length);
        assert.equal(result.contentType, 'application/octet-stream');
        const decoded = decodeDataUrl(result.data);
        assert.equal(decoded.header, 'data:application/octet-stream;base64');
        assert.deepEqual(decoded.bytes, bytes);
        assert.equal(calls[0].url, ATTACHMENT);
        assert.equal(calls[0].options.credentials, 'omit');
        assert.equal(calls[0].options.referrerPolicy, 'no-referrer');
        assert.ok(calls[0].options.signal instanceof AbortSignal);
    });

    test('an unusual content type falls back to application/octet-stream', async () => {
        const { fetchImpl } = fakeFetch(new Response('hi', { headers: { 'Content-Type': 'text/html,<script>' } }));
        const result = await handleMessage({ message: { url: ATTACHMENT } }, SITE, { fetchImpl });
        assert.equal(result.data, `data:application/octet-stream;base64,${Buffer.from('hi').toString('base64')}`);
    });

    test('HTTP errors are reported instead of being returned as file data', async () => {
        const { fetchImpl } = fakeFetch(new Response('This content is no longer available.', { status: 404 }));
        const result = await handleMessage({ message: { url: ATTACHMENT } }, SITE, { fetchImpl });
        assert.deepEqual(result, { error: 'http', status: 404 });
        assert.equal('data' in result, false);
    });

    test('network failures, timeouts and oversized responses are reported', async () => {
        assert.deepEqual(await handleMessage({ message: { url: ATTACHMENT } }, SITE, fakeFetch(new TypeError('Failed to fetch'))), { error: 'network' });
        const timeout = new DOMException('The operation timed out.', 'TimeoutError');
        assert.deepEqual(await handleMessage({ message: { url: ATTACHMENT } }, SITE, fakeFetch(timeout)), { error: 'timeout' });
        const large = new Response('x', { headers: { 'Content-Length': String(MAX_ATTACHMENT_BYTES + 1) } });
        assert.deepEqual(await handleMessage({ message: { url: ATTACHMENT } }, SITE, fakeFetch(large)), { error: 'too-large' });
    });

    test('a redirect to another site is refused', async () => {
        const response = new Response('x');
        Object.defineProperty(response, 'url', { value: 'https://evil.example/file' });
        assert.deepEqual(await handleMessage({ message: { url: ATTACHMENT } }, SITE, fakeFetch(response)), { error: 'url-not-allowed' });
    });
});

describe('manifest', () => {
    const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

    test('keeps the same identity and does not ask for new permissions', () => {
        assert.equal(manifest.manifest_version, 3);
        assert.equal(manifest.name, 'DisboxDownloader');
        assert.equal('key' in manifest, false);
        assert.equal('permissions' in manifest, false);
        assert.equal('optional_permissions' in manifest, false);
        // Version 1.0.0 had "*://*.discordapp.com/*" and "*://*.discord.com/*": only the scheme is narrowed.
        assert.deepEqual(manifest.host_permissions, ['https://*.discordapp.com/*', 'https://*.discord.com/*']);
        assert.ok(manifest.externally_connectable.matches.includes('https://disboxapp.github.io/*'));
        assert.ok(manifest.externally_connectable.matches.includes('http://localhost/*'));
        assert.equal(manifest.externally_connectable.ids, undefined);
    });

    test('references files that exist', () => {
        assert.equal(manifest.background.type, 'module');
        readFileSync(new URL(`../${manifest.background.service_worker}`, import.meta.url));
    });
});
