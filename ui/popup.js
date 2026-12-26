const KEY_PREFIX = chrome.extension.inIncognitoContext ? 'private' : 'normal';
const PAGE_KEY = `${KEY_PREFIX}PopupPage`;
const DRAFT_KEY = `${KEY_PREFIX}PopupNewTaskDraft`;
const LIFETIME_AFTER_CLOSE_MS = 60_000;
const HEARTBEAT_MS = 5_000;

const ariaNg = document.getElementById('ariang');
const { [PAGE_KEY]: lastPage, [DRAFT_KEY]: lastDraft } = await chrome.storage.session.get([PAGE_KEY, DRAFT_KEY]);
const isRecent = !!lastPage && Date.now() - lastPage.seenAt < LIFETIME_AFTER_CLOSE_MS;
const hash = location.hash || (isRecent ? lastPage.hash : '');
let newTaskDraft = isRecent && !location.hash.startsWith('#!/new') ? lastDraft : null;

async function storeDraft(draft) {
    try {
        await chrome.storage.session.set({ [DRAFT_KEY]: draft });
    } catch (error) {
        console.warn('The new task draft is too large to outlive the popup:', error);
        await chrome.storage.session.remove(DRAFT_KEY);
    }
}

function storePage() {
    const page = { hash: ariaNg.contentWindow.location.hash || hash, seenAt: Date.now() };
    return chrome.storage.session.set({ [PAGE_KEY]: page });
}

window.newTaskDraftStore = {
    load: () => newTaskDraft,
    save(draft) {
        newTaskDraft = draft;
        storeDraft(draft);
    },
};

if (!newTaskDraft) await chrome.storage.session.remove(DRAFT_KEY);
await storePage();
setInterval(storePage, HEARTBEAT_MS);
ariaNg.addEventListener('load', () => {
    storePage();
    ariaNg.contentWindow.addEventListener('hashchange', storePage);
});
ariaNg.src = 'ariang/index.html' + hash;
