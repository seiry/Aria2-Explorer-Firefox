import { DRAFT_KEY, PAGE_KEY } from './popupSession.js';

const LIFETIME_AFTER_CLOSE_MS = 60_000;
const HEARTBEAT_MS = 5_000;

const ariaNg = document.getElementById('ariang');
const { [PAGE_KEY]: lastPage, [DRAFT_KEY]: lastDraft } = await chrome.storage.session.get([PAGE_KEY, DRAFT_KEY]);
const isRecent = !!lastPage && Date.now() - lastPage.seenAt < LIFETIME_AFTER_CLOSE_MS;
const hash = location.hash || (isRecent ? lastPage.hash : '');

function keepDraft(draft) {
    window.newTaskHost.draft = draft;
    return chrome.storage.session.set({ [DRAFT_KEY]: draft });
}

function keepPage() {
    const page = { hash: ariaNg.contentWindow.location.hash || hash, seenAt: Date.now() };
    return chrome.storage.session.set({ [PAGE_KEY]: page });
}

// Firefox closes the popup as soon as a file dialog opens, so files are opened from a tab.
async function openFileInTab(fileType, draft) {
    await keepDraft(draft);
    const [openerTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.tabs.create({
        url: chrome.runtime.getURL(`ui/open-file.html?openFile=${fileType}`),
        openerTabId: openerTab.id,
    });
    window.close();
}

window.newTaskHost = { keepDraft, openFileInTab };
await keepDraft(isRecent && !location.hash.startsWith('#!/new') ? lastDraft : null);
await keepPage();
setInterval(keepPage, HEARTBEAT_MS);
ariaNg.addEventListener('load', () => {
    keepPage();
    ariaNg.contentWindow.addEventListener('hashchange', keepPage);
});
ariaNg.src = 'ariang/index.html' + hash;
