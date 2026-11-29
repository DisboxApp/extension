import { handleMessage } from './downloader.js';

const { version } = chrome.runtime.getManifest();

// Messages from the Disbox web app (allowed pages are listed under externally_connectable).
chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
    (async () => {
        try {
            sendResponse(await handleMessage(request, sender, { version }));
        } catch (error) {
            console.error('DisboxDownloader: could not handle the message.', error);
            sendResponse({ error: 'internal' });
        }
    })();
    // Keep the message channel open until the asynchronous response is sent.
    return true;
});
