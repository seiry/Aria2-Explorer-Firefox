import { DRAFT_KEY, PAGE_KEY } from './popupSession.js';

const { [DRAFT_KEY]: draft } = await chrome.storage.session.get(DRAFT_KEY);
await chrome.storage.session.remove([DRAFT_KEY, PAGE_KEY]);

window.newTaskHost = { draft, fileToOpen: new URLSearchParams(location.search).get('openFile') };
document.getElementById('ariang').src = 'ariang/index.html#!/new';
