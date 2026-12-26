const url = new URLSearchParams(location.search).get('url') ?? '';

if (/^magnet:/i.test(url)) {
    await chrome.runtime.sendMessage({ type: 'DOWNLOAD', data: { url, filename: '', referrer: '' } });
}

if (history.length > 1) {
    history.back();
} else {
    const tab = await chrome.tabs.getCurrent();
    await chrome.tabs.remove(tab.id);
}
