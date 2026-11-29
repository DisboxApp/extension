// Downloads Discord attachments for the Disbox web app. Discord's CDN does not allow web pages
// to read attachments from another site, but the extension can, thanks to its host permissions.
//
// Protocol (fields added after version 1.0.0 are optional for the caller):
//   { message: {} }      -> { installed: true, version, capabilities }
//   { message: { url } } -> { data: "data:<type>;base64,…", size, contentType }
//                           or { error: "<code>", status? } (never a `data` key on failure)

/** Features advertised in the handshake. */
export const CAPABILITIES = ['fetch-v2'];

/** Pages that may use the extension (the manifest's externally_connectable also enforces this). */
const TRUSTED_ORIGINS = ['https://disboxapp.github.io'];

/** Origins that serve Discord attachments. Any other URL is refused. */
export const ATTACHMENT_ORIGINS = ['https://cdn.discordapp.com', 'https://media.discordapp.net'];

/** Disbox splits files into chunks of at most 25 MB (10 MB since 2024). */
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

const FETCH_TIMEOUT_MS = 2 * 60_000;
const MIME_TYPE = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/;

function parseUrl(value) {
    try {
        const url = new URL(value);
        // Opaque origins (sandboxed frames, data: URLs) all serialize to "null" and must never match.
        return url.origin === 'null' ? null : url;
    } catch {
        return null;
    }
}

/**
 * Accepts the Disbox site and local development servers (http or https, any port).
 * @param {{ origin?: string, url?: string }} sender
 */
export function isAllowedSender(sender) {
    const url = parseUrl(sender?.origin ?? sender?.url ?? '');
    if (!url) {
        return false;
    }
    if (TRUSTED_ORIGINS.includes(url.origin)) {
        return true;
    }
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname === 'localhost';
}

/** @param {unknown} value */
export function isAllowedAttachmentUrl(value) {
    const url = typeof value === 'string' ? parseUrl(value) : null;
    return url !== null && ATTACHMENT_ORIGINS.includes(url.origin);
}

function bytesToBase64(bytes) {
    if (typeof bytes.toBase64 === 'function') {
        return bytes.toBase64();
    }
    // Build the binary string in slices: spreading a whole chunk would overflow the call stack.
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
}

function getMimeType(contentType) {
    const essence = (contentType ?? '').split(';')[0].trim().toLowerCase();
    return MIME_TYPE.test(essence) ? essence : 'application/octet-stream';
}

async function download(url, fetchImpl) {
    let response;
    try {
        response = await fetchImpl(url, {
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
    } catch (error) {
        return { error: error?.name === 'TimeoutError' ? 'timeout' : 'network' };
    }
    if (response.url && !isAllowedAttachmentUrl(response.url)) {
        return { error: 'url-not-allowed' };
    }
    if (!response.ok) {
        // Expired or deleted attachments answer 403/404 with an error page, which must not be
        // returned as file data.
        return { error: 'http', status: response.status };
    }
    if (Number(response.headers.get('Content-Length')) > MAX_ATTACHMENT_BYTES) {
        return { error: 'too-large' };
    }
    let bytes;
    try {
        bytes = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
        return { error: error?.name === 'TimeoutError' ? 'timeout' : 'network' };
    }
    if (bytes.length > MAX_ATTACHMENT_BYTES) {
        return { error: 'too-large' };
    }
    const contentType = getMimeType(response.headers.get('Content-Type'));
    return { data: `data:${contentType};base64,${bytesToBase64(bytes)}`, size: bytes.length, contentType };
}

/**
 * Handles a message from a web page and resolves to the response to send back.
 * @param {unknown} request
 * @param {{ origin?: string, url?: string }} sender
 * @param {{ version?: string, fetchImpl?: typeof fetch }} [options]
 */
export async function handleMessage(request, sender, { version, fetchImpl = fetch } = {}) {
    if (!isAllowedSender(sender)) {
        return { error: 'forbidden' };
    }
    const message = request?.message;
    if (message === null || typeof message !== 'object') {
        return { error: 'bad-request' };
    }
    // As in version 1.0.0, a message without a URL is the presence check.
    if (!message.url) {
        return { installed: true, version, capabilities: CAPABILITIES };
    }
    if (!isAllowedAttachmentUrl(message.url)) {
        return { error: 'url-not-allowed' };
    }
    return download(message.url, fetchImpl);
}
