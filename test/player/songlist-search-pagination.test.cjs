const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function createElement(id) {
    const classes = new Set();
    return {
        id,
        value: '',
        innerText: '',
        textContent: '',
        innerHTML: '',
        disabled: false,
        style: {},
        classList: {
            add: (...cls) => cls.forEach(c => classes.add(c)),
            remove: (...cls) => cls.forEach(c => classes.delete(c)),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (classes.has(c)) classes.delete(c);
                    else classes.add(c);
                } else if (force) {
                    classes.add(c);
                } else {
                    classes.delete(c);
                }
            },
            contains: c => classes.has(c)
        },
        querySelector: () => null,
        scrollTo: () => {},
        contains: () => false
    };
}

function setupSongListManager(fetchImpl, settingsObj = { itemsPerPage: 20 }) {
    const elements = new Map();
    const getEl = id => {
        if (!elements.has(id)) elements.set(id, createElement(id));
        return elements.get(id);
    };
    const searchInput = getEl('songlist-search-input');
    const sourceSelect = getEl('songlist-source');
    sourceSelect.value = 'tx';
    const pagination = getEl('songlist-pagination');
    const pageInfo = getEl('songlist-page-info');
    const container = getEl('songlist-container');
    const grid = getEl('songlist-grid');

    const storage = new Map([['songlist-source', 'tx']]);
    const windowObj = {
        matchMedia: () => ({ matches: false }),
        localStorage: {
            getItem: k => storage.get(k) ?? null,
            setItem: (k, v) => storage.set(k, String(v))
        },
        getSourceName: s => s
    };

    const context = vm.createContext({
        window: windowObj,
        document: {
            getElementById: id => getEl(id),
            querySelectorAll: () => [],
            addEventListener: () => {}
        },
        localStorage: windowObj.localStorage,
        settings: settingsObj,
        fetch: fetchImpl,
        AbortController,
        setTimeout,
        clearTimeout,
        encodeURIComponent,
        console,
        getSourceName: windowObj.getSourceName
    });
    windowObj.fetch = fetchImpl;

    const code = fs.readFileSync('public/music/js/library/songlist_manager.js', 'utf8');
    vm.runInContext(code, context);

    return {
        manager: context.window.SongListManager,
        elements: { searchInput, sourceSelect, pagination, pageInfo, container, grid, getEl }
    };
}

test('single-source songlist search shows pagination and fetches requested pages', async () => {
    const requestedUrls = [];
    const { manager, elements } = setupSongListManager(async url => {
        requestedUrls.push(url);
        const parsed = new URL(url, 'http://localhost');
        const page = Number(parsed.searchParams.get('page') || '1');
        return {
            ok: true,
            status: 200,
            json: async () => ({
                list: [{ id: `pl-${page}-1`, name: `周杰伦歌单-${page}`, author: 'tester', total: 20, img: '' }],
                limit: 20,
                total: page === 1 ? 43810 : 0 // Simulate sources like wy that only return total on page 1
            })
        };
    });

    await manager.init();
    elements.searchInput.value = '周杰伦';
    await manager.search();

    assert.equal(elements.pagination.classList.contains('hidden'), false);
    assert.equal(elements.pageInfo.innerText, '第 1 / 2191 页 (43810 个)');
    assert.equal(elements.getEl('songlist-jump-page-input').value, '1');
    assert.ok(requestedUrls.some(u => u.includes('/songList/search?source=tx&text=%E5%91%A8%E6%9D%B0%E4%BC%A6&page=1')));

    await manager.changePage(1);
    assert.equal(elements.pagination.classList.contains('hidden'), false);
    assert.equal(elements.pageInfo.innerText, '第 2 / 2191 页 (43810 个)');
    assert.equal(elements.getEl('songlist-jump-page-input').value, '2');
    assert.ok(requestedUrls.some(u => u.includes('/songList/search?source=tx&text=%E5%91%A8%E6%9D%B0%E4%BC%A6&page=2')));

    elements.getEl('songlist-jump-page-input').value = '5';
    await manager.jumpToPage();
    assert.equal(elements.pageInfo.innerText, '第 5 / 2191 页 (43810 个)');
    assert.ok(requestedUrls.some(u => u.includes('/songList/search?source=tx&text=%E5%91%A8%E6%9D%B0%E4%BC%A6&page=5')));
});

test('aggregated (all) songlist search supports pagination across sources', async () => {
    const requestedUrls = [];
    const { manager, elements } = setupSongListManager(async url => {
        requestedUrls.push(url);
        const parsed = new URL(url, 'http://localhost');
        const source = parsed.searchParams.get('source');
        const page = Number(parsed.searchParams.get('page') || '1');
        return {
            ok: true,
            status: 200,
            json: async () => ({
                list: [{ id: `${source}-${page}`, name: `歌单-${source}-${page}`, author: 'tester', total: 10, img: '' }],
                limit: 20,
                total: source === 'tx' ? 100 : 40
            })
        };
    });

    elements.sourceSelect.value = 'all';
    await manager.changeSource();
    elements.searchInput.value = '周杰伦';
    await manager.search();

    assert.equal(elements.pagination.classList.contains('hidden'), false);
    assert.equal(elements.pageInfo.innerText, '第 1 / 5 页 (260 个)');
    assert.equal(elements.getEl('songlist-search-status-text').textContent, '全部 5/5 个音源成功，找到 260 条结果');

    await manager.goToPage(3);
    assert.equal(elements.pageInfo.innerText, '第 3 / 5 页 (260 个)');
    const page3Requests = requestedUrls.filter(u => u.includes('/songList/search?') && u.includes('&page=3'));
    assert.equal(page3Requests.length, 5);
});

test('songlist search respects settings.itemsPerPage limit', async () => {
    const requestedUrls = [];
    const { manager, elements } = setupSongListManager(async url => {
        requestedUrls.push(url);
        const parsed = new URL(url, 'http://localhost');
        const limit = Number(parsed.searchParams.get('limit') || '20');
        return {
            ok: true,
            status: 200,
            json: async () => ({
                list: [{ id: '1', name: '歌单1', author: 'tester', total: 10, img: '' }],
                limit,
                total: 250
            })
        };
    }, { itemsPerPage: 50 });

    await manager.init();
    elements.searchInput.value = '周杰伦';
    await manager.search();

    assert.ok(requestedUrls.some(u => u.includes('/songList/search?source=tx') && u.includes('&limit=50')));
    assert.equal(elements.pageInfo.innerText, '第 1 / 5 页 (250 个)');
});

test('songlist search in all-display mode uses append-more bar and hides page jump controls', async () => {
    const requestedUrls = [];
    const { manager, elements } = setupSongListManager(async url => {
        requestedUrls.push(url);
        const parsed = new URL(url, 'http://localhost');
        const page = Number(parsed.searchParams.get('page') || '1');
        return {
            ok: true,
            status: 200,
            json: async () => ({
                list: [
                    { id: `p${page}-1`, name: `歌单-${page}-1`, author: 'tester', total: 10, img: '' },
                    { id: `p${page}-2`, name: `歌单-${page}-2`, author: 'tester', total: 10, img: '' }
                ],
                limit: 50,
                total: 120
            })
        };
    }, { itemsPerPage: 'all' });

    await manager.init();
    elements.searchInput.value = '周杰伦';
    await manager.search();

    assert.equal(elements.getEl('btn-songlist-first').classList.contains('hidden'), true);
    assert.equal(elements.getEl('btn-songlist-prev').classList.contains('hidden'), true);
    assert.equal(elements.getEl('songlist-page-jump-container').classList.contains('hidden'), true);
    assert.equal(elements.getEl('btn-songlist-last').classList.contains('hidden'), true);
    assert.equal(elements.pageInfo.innerText, '已加载 2 / 120 个（全部显示）');
    assert.equal(elements.getEl('btn-songlist-next').disabled, false);

    await manager.changePage(1);
    assert.equal(elements.pageInfo.innerText, '已加载 4 / 120 个（全部显示）');
    assert.ok(requestedUrls.some(u => u.includes('/songList/search?source=tx') && u.includes('&page=2')));
});
