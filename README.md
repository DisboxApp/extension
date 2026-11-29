# DisboxDownloader

The Disbox browser extension for Chrome and other Chromium-based browsers. It lets the [Disbox web app](https://disboxapp.github.io/web) download your files directly from Discord.

Discord's file servers do not let other websites read files, so without the extension the web app has to send downloads through a public proxy (allOrigins), which is slower and can see your files. With the extension installed, the web app asks the extension for each part of a file, and the extension downloads it from Discord and hands it back to the page.

## What it does and does not do

- It only answers the Disbox web app (`https://disboxapp.github.io/*`) and local development servers (`localhost`). Other websites and other extensions cannot talk to it.
- It only downloads Discord attachment URLs (`https://cdn.discordapp.com` and `https://media.discordapp.net`), without cookies and without a `Referer` header. Any other URL is refused.
- It stores nothing, has no user interface and sends no data anywhere else: downloaded parts stay in memory until they are handed to the page that asked for them.

## Permissions

| Permission | Why it is needed |
|---|---|
| Host access to `https://*.discordapp.com/*` | Discord stores your file parts on `cdn.discordapp.com`. Host access lets the extension read them, which web pages cannot do. |
| Host access to `https://*.discord.com/*` | Kept from version 1.0.0 for Discord's own domain, so that existing installations are not disabled by a permission change. |
| `externally_connectable` (`https://disboxapp.github.io/*`, `localhost`) | Lets the Disbox web app send download requests to the extension. This shows no permission warning. |

Version 1.1.0 only narrows these from `*://` (HTTP and HTTPS) to `https://`, so updating does not ask users to approve anything new.

## Messages

The web app calls `chrome.runtime.sendMessage(extensionId, request, callback)`:

| Request | Response |
|---|---|
| `{ message: {} }` | `{ installed: true, version, capabilities: ["fetch-v2"] }` |
| `{ message: { url } }` | `{ data: "data:<type>;base64,…", size, contentType }` |
| on failure | `{ error, status? }` with `error` one of `forbidden`, `bad-request`, `url-not-allowed`, `http` (with the HTTP `status`), `network`, `timeout`, `too-large`, `internal` |

Version 1.0.0 answered `{ installed: true }` and `{ data }`; those fields are unchanged, so older versions of the web app keep working. Failures used to get no answer at all, and expired links returned Discord's error page as file data. A failure never includes a `data` field, so older web apps fall back to the proxy as before.

## Development

Requirements: Node.js 22 or later (only for the tests; the extension itself has no build step).

```sh
npm test          # unit tests (node:test)
npm run check     # syntax check of the extension scripts
npm run package   # create disbox-extension.zip from the last commit, for the Chrome Web Store
```

To try local changes, open `chrome://extensions`, enable Developer mode, click **Load unpacked** and select this folder. An unpacked extension gets its own ID: build the web app with `VITE_EXTENSION_ID=<that ID>` so it talks to your copy instead of the Chrome Web Store version.

The package contains only `manifest.json`, `background.js` and `downloader.js` (development files are excluded in `.gitattributes`).
