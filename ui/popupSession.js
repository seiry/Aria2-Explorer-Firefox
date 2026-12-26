const KEY_PREFIX = chrome.extension.inIncognitoContext ? 'private' : 'normal';

export const PAGE_KEY = `${KEY_PREFIX}PopupPage`;
export const DRAFT_KEY = `${KEY_PREFIX}PopupNewTaskDraft`;
