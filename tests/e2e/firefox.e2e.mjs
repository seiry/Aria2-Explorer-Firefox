import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXTENSION_DIR = path.join(ROOT, 'build/firefox');
const ARTIFACTS_DIR = path.join(ROOT, 'tests/e2e/artifacts');
const FIREFOX = process.env.FIREFOX_BIN
    ?? '/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox';
const EXTENSION_UUID = '0d7b0a6e-6f1c-4a55-9d9e-2a7e0e2e2e01';
const BASE_URL = `moz-extension://${EXTENSION_UUID}`;
const STEP_TIMEOUT_MS = 15_000;
const BACKGROUND_IDLE_MS = 1_000;

const geckoId = JSON.parse(readFileSync(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8'))
    .browser_specific_settings.gecko.id;

function freePort() {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
        server.on('error', reject);
    });
}

async function startAria2(secret) {
    const port = await freePort();
    const dir = mkdtempSync(path.join(tmpdir(), 'a2e-e2e-'));
    const child = spawn('aria2c', [
        '--enable-rpc', `--rpc-listen-port=${port}`, `--rpc-secret=${secret}`,
        `--dir=${dir}`, '--no-conf', '--quiet', '--enable-dht=false', '--enable-dht6=false',
    ], { stdio: 'ignore' });
    const call = async (method, params = []) => {
        const response = await fetch(`http://127.0.0.1:${port}/jsonrpc`, {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: method, method, params: [`token:${secret}`, ...params] }),
        });
        const body = await response.json();
        if (body.error) throw new Error(`${method}: ${body.error.message}`);
        return body.result;
    };
    for (let attempt = 0; ; attempt++) {
        try {
            await call('aria2.getVersion');
            break;
        } catch (error) {
            if (attempt > 50) throw error;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }
    const stop = () => {
        child.kill();
        rmSync(dir, { recursive: true, force: true });
    };
    return { port, secret, call, stop };
}

async function addPausedTask(aria2, fileName) {
    return aria2.call('aria2.addUri', [[`http://127.0.0.1:9/${fileName}`], { out: fileName, pause: 'true' }]);
}

async function startMagnetSite() {
    const server = createHttpServer((request, response) => {
        const infoHash = request.url.slice(1);
        response.setHeader('content-type', 'text/html');
        response.end(`<title>${infoHash}</title>
            <a id="same-tab" href="magnet:?xt=urn:btih:${infoHash}&dn=a%20b%26c">same tab</a>
            <a id="new-tab" target="_blank" href="magnet:?xt=urn:btih:${infoHash}&dn=a%20b%26c">new tab</a>`);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${server.address().port}`, stop: () => server.close() };
}

async function waitForMagnetTask(aria2, infoHash) {
    const deadline = Date.now() + STEP_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const tasks = await aria2.call('aria2.tellActive');
        const task = tasks.find(task => task.infoHash === infoHash);
        if (task) return task;
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error(`timed out waiting for aria2 to receive the magnet link ${infoHash}`);
}

async function poll(page, description, predicate, arg) {
    const deadline = Date.now() + STEP_TIMEOUT_MS;
    let lastError;
    while (Date.now() < deadline) {
        try {
            const value = await page.evaluate(predicate, arg);
            if (value) return value;
        } catch (error) {
            // The extension page swaps realms while loading; evaluating then fails transiently.
            lastError = error;
        }
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error(`timed out waiting for ${description}${lastError ? ` (last error: ${lastError.message})` : ''}`);
}

async function openExtensionPage(page, pagePath) {
    const url = `${BASE_URL}/${pagePath}`;
    // Entering the extension process detaches the frame Puppeteer tracks, so goto never settles.
    page.goto(url).catch(() => {});
    await poll(page, `${pagePath} to load`,
        expected => location.href === expected && document.readyState === 'complete', url);
}

async function saveRpcInOptions(page, aria2, name) {
    await poll(page, 'the RPC form', () => !!document.querySelector('#rpcUrl-0'));
    await page.evaluate(({ name, url, secret }) => {
        document.querySelector('#name-0').value = name;
        document.querySelector('#rpcUrl-0').value = url;
        document.querySelector('#secretKey-0').value = secret;
    }, { name, url: `http://localhost:${aria2.port}/jsonrpc`, secret: aria2.secret });
    await page.click('#save');
    await poll(page, `options to export RPC port ${aria2.port} to AriaNg`,
        port => JSON.parse(localStorage.getItem('AriaNg.Options') || '{}').rpcPort === String(port), aria2.port);
}

async function waitForTask(page, fileName) {
    await poll(page, `AriaNg to list ${fileName}`,
        name => [...document.querySelectorAll('.task-table .task-name, .task-table a')]
            .some(element => element.textContent.includes(name)), fileName);
}

const ARIANG_PAGE_READY = {
    '#!/new': () => location.hash === '#!/new' && !!document.querySelector('#optionFilterGlobal'),
    '#!/settings/ariang': () => location.hash === '#!/settings/ariang'
        && document.querySelectorAll('.settings-table .row').length > 10,
    '#!/settings/aria2/basic': () => location.hash === '#!/settings/aria2/basic'
        && document.querySelectorAll('.settings-table .row').length > 3,
    '#!/status': ({ aria2Version }) => location.hash === '#!/status' && document.body.innerText.includes(aria2Version),
};

// Puppeteer's console and pageerror events do not fire for moz-extension pages, and AngularJS
// captured console.error at startup, so both are wrapped in the page.
async function recordPageErrors(page) {
    await page.evaluate(() => {
        window.e2ePageErrors = [];
        const consoleError = console.error.bind(console);
        console.error = (...args) => {
            window.e2ePageErrors.push(args.map(String).join(' '));
            consoleError(...args);
        };
        window.addEventListener('error', event => window.e2ePageErrors.push(event.message));
        const reportRejectedUrl = (element, url) => url?.startsWith('unsafe:')
            && window.e2ePageErrors.push(`rejected link in <${element.localName}>: ${url}`);
        document.querySelectorAll('[href], [src]').forEach(element =>
            reportRejectedUrl(element, element.getAttribute('href') ?? element.getAttribute('src')));
        new MutationObserver(records => records.forEach(({ target, attributeName, oldValue }) => {
            reportRejectedUrl(target, oldValue);
            reportRejectedUrl(target, target.getAttribute(attributeName));
        })).observe(document, { subtree: true, attributeOldValue: true, attributeFilter: ['href', 'ng-href', 'src'] });
        const log = angular.element(document.body).injector().get('$log');
        const logError = log.error;
        log.error = (...args) => {
            window.e2ePageErrors.push(args.map(String).join(' '));
            logError.apply(log, args);
        };
    });
}

async function visitAriaNgPages(page, aria2Version) {
    const sidebarHashes = await page.evaluate(() =>
        [...document.querySelectorAll('.sidebar-menu a[href^="#!/"]')].map(link => link.getAttribute('href')));
    for (const hash of new Set([...sidebarHashes, ...Object.keys(ARIANG_PAGE_READY)])) {
        await page.evaluate(target => { location.hash = target; }, hash);
        await poll(page, `AriaNg page ${hash} to render`,
            ARIANG_PAGE_READY[hash] ?? (({ hash }) => location.hash === hash && !!document.querySelector('[ng-view]')?.childElementCount),
            { hash, aria2Version });
        await page.screenshot({ path: path.join(ARTIFACTS_DIR, `ariang${hash.slice(2).replaceAll('/', '-')}.png`) });
    }
}

async function toggleTaskByClicking(page, hash, gid) {
    await page.evaluate(target => { location.hash = target; }, hash);
    const row = `.task-table-body [data-gid="${gid}"]`;
    await poll(page, `the task in ${hash} without the loading overlay`, ([hash, row]) => {
        const name = document.querySelector(`${row} .task-name`)?.getBoundingClientRect();
        return location.hash === hash && name
            && document.elementFromPoint(name.x + name.width / 2, name.y + name.height / 2)?.matches('.task-name');
    }, [hash, row]);
    for (const part of ['.task-name', '.progress']) {
        for (const selected of [true, false]) {
            await page.click(`${row} ${part}`);
            await new Promise(resolve => setTimeout(resolve, 300));
            const state = await page.evaluate(row => {
                const element = document.querySelector(row);
                return [element.dataset.selected === 'true', element.querySelector('input[type=checkbox]').checked];
            }, row);
            if (state.some(value => value !== selected)) {
                throw new Error(`clicking ${part} in ${hash} left [row, checkbox] at ${state}, expected ${selected}`);
            }
        }
    }
}

async function clickNewTask(page) {
    await page.evaluate(() => { location.hash = '#!/waiting'; });
    await poll(page, 'the task list', () => location.hash === '#!/waiting');
    await page.click('.navbar-toolbar a.toolbar .fa-plus');
    await poll(page, 'the New button to open the new-task page', ARIANG_PAGE_READY['#!/new']);
}

async function clickMagnetLink({ browser, options, site, aria2 }, { infoHash, link }) {
    const page = await browser.newPage();
    const url = `${site.url}/${infoHash}`;
    await page.goto(url);
    await page.evaluate(() => addEventListener('pagehide', () => { window.e2eLeftPage = true; }));
    const tabCount = await options.evaluate(() => chrome.tabs.query({}).then(tabs => tabs.length));
    await page.click(link);
    const task = await waitForMagnetTask(aria2, infoHash);
    if (task.bittorrent?.info?.name !== '[METADATA]a b&c' && !task.files[0].path.includes('a b&c')) {
        throw new Error(`the magnet link lost its parameters: ${JSON.stringify(task.files)}`);
    }
    await poll(page, `the page with the magnet link to be back after ${link}`, expected => location.href === expected, url);
    await poll(options, `the magnet handler tab to close after ${link}`,
        expected => chrome.tabs.query({}).then(tabs => tabs.length === expected), tabCount);
    return page;
}

function singleFileTorrent(fileName) {
    const pieceLength = 16384;
    const info = `d6:lengthi${pieceLength}e4:name${fileName.length}:${fileName}12:piece lengthi${pieceLength}e6:pieces20:${'x'.repeat(20)}e`;
    return `d4:info${info}e`;
}

async function openPopupPage(browser) {
    const popup = await browser.newPage();
    await openExtensionPage(popup, 'ui/popup.html');
    await poll(popup, 'AriaNg to render in the popup', () => {
        const view = document.getElementById('ariang').contentWindow;
        return view.location.hash.startsWith('#!/') && !!view.document.querySelector('[ng-view]')?.childElementCount;
    });
    return popup;
}

async function popupHash(popup) {
    return popup.evaluate(() => document.getElementById('ariang').contentWindow.location.hash);
}

async function goInPopup(popup, hash) {
    await popup.evaluate(target => { document.getElementById('ariang').contentWindow.location.hash = target; }, hash);
}

async function openNewTaskInPopup(popup) {
    await goInPopup(popup, '#!/new');
    await poll(popup, 'the new-task page in the popup',
        () => !!document.getElementById('ariang').contentDocument.querySelector('textarea[name="urls"]'));
}

async function typeInAriaNg(page, selector, value, eventName) {
    await page.evaluate(({ selector, value, eventName }) => {
        const view = document.getElementById('ariang').contentWindow;
        const input = view.document.querySelector(selector);
        input.value = value;
        input.dispatchEvent(new view.Event(eventName));
    }, { selector, value, eventName });
    await new Promise(resolve => setTimeout(resolve, 300));
}

const SPEED_LIMIT_INPUT = '[data-option-key="max-download-limit"] input';

async function waitForDraftInPopup(popup, expected) {
    await poll(popup, `the popup to show ${JSON.stringify(expected)}`, ({ expected, speedLimitInput }) => {
        const { document: view, location } = document.getElementById('ariang').contentWindow;
        return location.hash === '#!/new'
            && view.querySelector('textarea[name="urls"]')?.value === expected.urls
            && view.querySelector(speedLimitInput)?.value === expected.speedLimit;
    }, { expected, speedLimitInput: SPEED_LIMIT_INPUT });
}

async function togglePopupOptionFilter(popup) {
    await popup.evaluate(() => {
        const filter = document.getElementById('ariang').contentDocument.querySelector('#optionFilterGlobal');
        filter.click();
        filter.click();
    });
}

async function expirePopupSession(options) {
    await options.evaluate(async () => {
        const { normalPopupPage: page } = await chrome.storage.session.get('normalPopupPage');
        await chrome.storage.session.set({ normalPopupPage: { ...page, seenAt: page.seenAt - 60_000 } });
    });
}

async function checkPopupSession({ browser, options }) {
    const urls = 'http://127.0.0.1:9/draft.bin';
    let popup = await openPopupPage(browser);
    if (await popupHash(popup) === '#!/new') throw new Error('the popup opened the new-task page without a session');
    await openNewTaskInPopup(popup);
    await typeInAriaNg(popup, 'textarea[name="urls"]', urls, 'input');
    await typeInAriaNg(popup, SPEED_LIMIT_INPUT, '1M', 'change');
    await popup.close();

    popup = await openPopupPage(browser);
    await waitForDraftInPopup(popup, { urls, speedLimit: '1M' });
    await typeInAriaNg(popup, SPEED_LIMIT_INPUT, '2M', 'change');
    await togglePopupOptionFilter(popup);
    await waitForDraftInPopup(popup, { urls, speedLimit: '2M' });
    await goInPopup(popup, '#!/waiting');
    await poll(popup, 'the popup to leave the new-task page',
        () => !document.getElementById('ariang').contentDocument.querySelector('#file-holder'));
    await popup.close();

    popup = await openPopupPage(browser);
    if (await popupHash(popup) !== '#!/waiting') throw new Error('the popup did not return to the page it was closed on');
    await openNewTaskInPopup(popup);
    await waitForDraftInPopup(popup, { urls: '', speedLimit: '' });
    await popup.close();

    await expirePopupSession(options);
    popup = await openPopupPage(browser);
    if (await popupHash(popup) === '#!/new') throw new Error('the popup restored a session older than a minute');
    await popup.close();
}

// Firefox shows no file dialog under automation, so the chosen file is put into the input.
async function chooseTorrentInTab(options, torrentName, fileName) {
    await options.evaluate(({ torrentName, torrent }) => {
        const view = window.e2eOpenFileTab();
        const input = view.document.querySelector('#file-holder');
        input.addEventListener('click', event => {
            event.preventDefault();
            const files = new view.DataTransfer();
            files.items.add(new view.File([torrent], torrentName));
            input.files = files.files;
            input.dispatchEvent(new view.Event('change'));
        });
        view.document.querySelector('.new-task-file-prompt button').click();
    }, { torrentName, torrent: singleFileTorrent(fileName) });
}

async function checkTorrentFromPopup({ browser, options, aria2 }) {
    const popup = await openPopupPage(browser);
    await openNewTaskInPopup(popup);
    await typeInAriaNg(popup, SPEED_LIMIT_INPUT, '2M', 'change');
    await popup.evaluate(() =>
        document.getElementById('ariang').contentDocument.querySelector('[ng-click="openTorrent()"]').click());

    // The browser driver loses track of tabs the extension opens, so the options page reaches into the tab.
    await options.evaluate(() => {
        window.e2eOpenFileTab = () => chrome.extension.getViews({ type: 'tab' })
            .find(view => view.location.href.endsWith('/ui/open-file.html?openFile=torrent'))
            .document.getElementById('ariang').contentWindow;
    });
    await poll(options, 'the tab to ask for the torrent', () => {
        const { document: view } = window.e2eOpenFileTab();
        return !!view.querySelector('.new-task-file-prompt button') && view.querySelector('button[type="submit"]').disabled;
    });
    await chooseTorrentInTab(options, 'chosen.torrent', 'chosen.bin');
    await poll(options, 'the options of the chosen torrent', speedLimitInput => {
        const { document: view } = window.e2eOpenFileTab();
        return view.querySelector('.new-task-table input[readonly]')?.value === 'chosen.torrent'
            && view.querySelector(`.tab-pane.active ${speedLimitInput}`)?.value === '2M';
    }, SPEED_LIMIT_INPUT);
    await options.evaluate(() =>
        window.e2eOpenFileTab().document.querySelector('[ng-click="startDownload(true)"]').click());
    await poll(options, 'the tab to stay open and list the submitted torrent',
        () => window.e2eOpenFileTab().location.hash === '#!/waiting');

    const task = (await aria2.call('aria2.tellWaiting', [0, 100]))
        .find(task => task.bittorrent?.info?.name === 'chosen.bin');
    const speedLimit = task && (await aria2.call('aria2.getOption', [task.gid]))['max-download-limit'];
    if (speedLimit !== String(2 * 1024 * 1024)) throw new Error(`aria2 got the torrent with speed limit ${speedLimit}`);
}

async function main() {
    mkdirSync(ARTIFACTS_DIR, { recursive: true });
    const alpha = await startAria2('alpha-secret');
    const bravo = await startAria2('bravo-secret');
    const magnetSite = await startMagnetSite();
    const browser = await puppeteer.launch({
        browser: 'firefox',
        executablePath: FIREFOX,
        headless: process.env.HEADFUL ? false : true,
        // WebDriver BiDi refuses navigation to moz-extension:// pages without it.
        env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
        extraPrefsFirefox: {
            'extensions.webextensions.uuids': JSON.stringify({ [geckoId]: EXTENSION_UUID }),
            // Grants every site what the per-site "Always allow" prompt grants.
            'network.protocol-handler.external.magnet': true,
            'extensions.background.idle.timeout': BACKGROUND_IDLE_MS,
        },
    });
    let ariaNg;
    try {
        await addPausedTask(alpha, 'alpha-only.bin');
        const bravoGid = await addPausedTask(bravo, 'bravo-only.bin');

        await browser.installExtension(EXTENSION_DIR);
        const options = await browser.newPage();
        await openExtensionPage(options, 'options.html');
        await saveRpcInOptions(options, alpha, 'Alpha');

        ariaNg = await browser.newPage();
        await openExtensionPage(ariaNg, 'ui/ariang/index.html#!/waiting');
        await waitForTask(ariaNg, 'alpha-only.bin');
        console.log('ok   AriaNg shows the task of the RPC server saved in options (alpha)');

        await saveRpcInOptions(options, bravo, 'Bravo');
        await waitForTask(ariaNg, 'bravo-only.bin');
        console.log('ok   an already open AriaNg follows the RPC server re-saved in options (bravo)');

        const linkSelector = 'a[data-e2e-detail-link]';
        const href = await poll(ariaNg, 'a clickable task detail link', gid => {
            const link = [...document.querySelectorAll(`a[href*="task/detail/${gid}"]`)].find(anchor => {
                const rect = anchor.getBoundingClientRect();
                return anchor.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
            });
            link?.setAttribute('data-e2e-detail-link', '');
            return link?.getAttribute('href');
        }, bravoGid);
        if (!href.startsWith('#!/task/detail/')) throw new Error(`detail link was rewritten to ${href}`);
        await ariaNg.click(linkSelector);
        await poll(ariaNg, 'the task detail page',
            gid => location.hash === `#!/task/detail/${gid}`
                && document.body.innerText.includes('http://127.0.0.1:9/bravo-only.bin'), bravoGid);
        await ariaNg.screenshot({ path: path.join(ARTIFACTS_DIR, 'task-detail.png') });
        console.log(`ok   task detail opens at ${await ariaNg.evaluate(() => location.href)}`);

        const stoppedGid = await bravo.call('aria2.addUri',
            [['http://127.0.0.1:9/bravo-stopped.bin'], { out: 'bravo-stopped.bin', 'max-tries': '1' }]);
        await toggleTaskByClicking(ariaNg, '#!/waiting', bravoGid);
        await toggleTaskByClicking(ariaNg, '#!/stopped', stoppedGid);
        console.log('ok   clicking a task selects it and clicking again deselects it');

        const { version: aria2Version } = await bravo.call('aria2.getVersion');
        await recordPageErrors(ariaNg);
        await clickNewTask(ariaNg);
        console.log('ok   the New button opens the new-task page');
        await visitAriaNgPages(ariaNg, aria2Version);
        const pageErrors = await ariaNg.evaluate(() => window.e2ePageErrors);
        if (pageErrors.length) throw new Error(`AriaNg reported errors:\n${pageErrors.join('\n')}`);
        console.log('ok   AriaNg pages render without script errors or rejected links');

        await options.evaluate(() => chrome.storage.local.set({ integration: false }));
        await new Promise(resolve => setTimeout(resolve, 3 * BACKGROUND_IDLE_MS));
        const magnetContext = { browser, options, site: magnetSite, aria2: bravo };
        await clickMagnetLink(magnetContext, { infoHash: '1'.repeat(40), link: '#same-tab' });
        await clickMagnetLink(magnetContext, { infoHash: '2'.repeat(40), link: '#new-tab' });
        console.log('ok   Firefox hands magnet links to aria2 through the registered protocol handler');

        await options.evaluate(() => chrome.storage.local.set({ captureMagnet: true }));
        await poll(options, 'the magnet content script',
            () => chrome.scripting.getRegisteredContentScripts().then(scripts => scripts.length === 1));
        const page = await clickMagnetLink(magnetContext, { infoHash: '3'.repeat(40), link: '#same-tab' });
        if (await page.evaluate(() => window.e2eLeftPage)) throw new Error('the captured magnet link left the page');
        console.log('ok   magnet capture works while download capture is off and never leaves the page');

        await options.evaluate(() => chrome.storage.local.set({ webUIOpenStyle: 'popup' }));
        const popupUrl = await poll(options, 'the toolbar popup to point at the popup page',
            expected => chrome.action.getPopup({}).then(url => url === expected && url), `${BASE_URL}/ui/popup.html`);
        await openExtensionPage(ariaNg, `${popupUrl.slice(BASE_URL.length + 1)}#!/task/detail/${bravoGid}`);
        const frameSize = await poll(ariaNg, 'the popup to show the task detail', gid => {
            const frame = document.getElementById('ariang');
            const view = frame?.contentWindow;
            return view?.location.hash === `#!/task/detail/${gid}`
                && view.document.body.innerText.includes('http://127.0.0.1:9/bravo-only.bin')
                && `${frame.offsetWidth}x${frame.offsetHeight}`;
        }, bravoGid);
        if (frameSize !== '790x580') throw new Error(`popup frame is ${frameSize}`);
        await ariaNg.screenshot({ path: path.join(ARTIFACTS_DIR, 'popup-task-detail.png') });
        console.log('ok   the toolbar popup opens AriaNg at the requested task');

        await checkPopupSession({ browser, options });
        console.log('ok   the popup returns to its page and draft within a minute, and drops a discarded draft');

        await checkTorrentFromPopup({ browser, options, aria2: bravo });
        console.log('ok   opening a torrent from the popup continues in a tab up to the download');
    } catch (error) {
        if (ariaNg) await ariaNg.screenshot({ path: path.join(ARTIFACTS_DIR, 'failure.png') }).catch(() => {});
        throw error;
    } finally {
        await browser.close();
        alpha.stop();
        bravo.stop();
        magnetSite.stop();
    }
}

await main();
