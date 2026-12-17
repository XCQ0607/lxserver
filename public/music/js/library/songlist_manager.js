/**
 * Song List Manager for LX Music Web
 * Handles fetching, rendering and interactions for the "Song List" (Playlist) feature.
 */

window.SongListManager = (function () {
    const API_BASE = '/api/music';
    const escapeHtml = value => String(value ?? '').replace(/[&<>\"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', "'": '&#39;' }[char]));
    const jsArg = value => escapeHtml(JSON.stringify(String(value ?? '')));
    let currentState = {
        source: 'wy',
        viewMode: localStorage.getItem('songlist-view-mode') || 'grid', // 'grid' | 'row'
        tagId: '',
        tagName: '全部分类',
        sortId: 'hot',
        sortList: [{ name: '最热', id: 'hot' }], // Default for WY
        page: 1,
        total: 0,
        limit: 30,
        list: [],
        tags: [],
        hotTags: [],
        isSearch: false,
        searchText: '',
        searchTotalPages: 0,
        searchSourceTotals: {}
    };

    let detailState = {
        id: '',
        source: '',
        info: null,
        list: [],
        page: 1,
        total: 0,
        limit: 30
    };

    // Sort mode state
    let sortMode = false;
    let sortableInstance = null;
    // Working copy of list in sort mode (to avoid mutating detailState.list until save)
    let sortWorkList = [];

    let activeSearchAbortController = null;

    function cancelSearch() {
        if (activeSearchAbortController) {
            activeSearchAbortController.abort();
            activeSearchAbortController = null;
        }
        setSongListSearchStatus('搜索已取消，可修改关键词后重试', false);
    }

    function setSongListSearchStatus(message = '', loading = false) {
        const wave = document.getElementById('songlist-search-progress-wave');
        if (wave) wave.classList.toggle('is-active', !!loading);

        const status = document.getElementById('songlist-search-status');
        if (!status) return;
        status.classList.toggle('hidden', !message);

        const textEl = document.getElementById('songlist-search-status-text');
        if (textEl) textEl.textContent = message;

        const spinner = document.getElementById('songlist-search-status-spinner');
        if (spinner) spinner.style.display = loading ? 'inline-flex' : 'none';

        const cancelBtn = document.getElementById('songlist-search-cancel');
        if (cancelBtn) cancelBtn.classList.toggle('hidden', !loading);

        const homeBtn = document.getElementById('songlist-search-home-btn');
        if (homeBtn) homeBtn.classList.toggle('hidden', !message);
    }

    function returnHome() {
        if (activeSearchAbortController) {
            activeSearchAbortController.abort();
            activeSearchAbortController = null;
        }
        const searchInput = document.getElementById('songlist-search-input');
        if (searchInput) searchInput.value = '';
        setSongListSearchStatus('', false);
        const pagination = document.getElementById('songlist-pagination');
        if (pagination) pagination.classList.remove('hidden');
        loadList(1);
    }

    // Initialize
    async function init() {
        console.log('[SongList] Initializing...');

        // 优先从缓存读取
        const cachedSource = localStorage.getItem('songlist-source');
        if (cachedSource) {
            currentState.source = cachedSource;
            const sel = document.getElementById('songlist-source');
            if (sel) sel.value = cachedSource;
        }

        syncSourcePillsUI();
        updateViewModeUI();
        renderSortTabs();
        await loadTags();
        if (window.DislikeManager) window.DislikeManager.load();
        loadList();

        // Bind events that might not be in HTML attributes
        document.addEventListener('click', function (e) {
            const popup = document.getElementById('tag-selector-popup');
            const btn = document.getElementById('tag-selector-btn');
            if (popup && !popup.classList.contains('hidden')) {
                if (!popup.contains(e.target) && !btn.contains(e.target)) {
                    toggleTagSelector(false);
                }
            }
        });
    }

    // --- UI Helpers ---

    function toggleTagSelector(force) {
        const popup = document.getElementById('tag-selector-popup');
        const arrow = document.getElementById('tag-arrow');
        const isHidden = popup.classList.contains('hidden');
        const show = force !== undefined ? force : isHidden;

        if (show) {
            popup.classList.remove('hidden');
            setTimeout(() => {
                popup.classList.remove('opacity-0', 'translate-y-2');
                popup.classList.add('opacity-100', 'translate-y-0');
            }, 10);
            arrow.style.transform = 'rotate(180deg)';
            if (currentState.tags.length === 0) loadTags();
        } else {
            popup.classList.add('opacity-0', 'translate-y-2');
            popup.classList.remove('opacity-100', 'translate-y-0');
            arrow.style.transform = 'rotate(0deg)';
            setTimeout(() => popup.classList.add('hidden'), 300);
        }
    }

    function toggleExternalListModal(show) {
        const modal = document.getElementById('external-list-modal');
        const content = document.getElementById('external-list-modal-content');
        if (show) {
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            setTimeout(() => {
                content.classList.remove('scale-95', 'opacity-0');
                content.classList.add('scale-100', 'opacity-100');
            }, 10);
            // Default select current source
            document.getElementById('external-list-source').value = currentState.source;
            // Trigger entry check
            window.SongListManager.onExternalSourceChange();
        } else {
            content.classList.remove('scale-100', 'opacity-100');
            content.classList.add('scale-95', 'opacity-0');
            setTimeout(() => {
                modal.classList.remove('flex');
                modal.classList.add('hidden');
            }, 300);
        }
    }

    function toggleQQInputModal(show) {
        const modal = document.getElementById('qq-input-modal');
        const content = document.getElementById('qq-input-modal-content');
        if (show) {
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            setTimeout(() => {
                content.classList.remove('scale-95', 'opacity-0');
                content.classList.add('scale-100', 'opacity-100');
            }, 10);
        } else {
            content.classList.remove('scale-100', 'opacity-100');
            content.classList.add('scale-95', 'opacity-0');
            setTimeout(() => {
                modal.classList.remove('flex');
                modal.classList.add('hidden');
            }, 300);
        }
    }

    function toggleUserPlaylistModal(show) {
        const modal = document.getElementById('user-playlist-modal');
        const content = document.getElementById('user-playlist-modal-content');
        if (show) {
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            setTimeout(() => {
                content.classList.remove('scale-95', 'opacity-0');
                content.classList.add('scale-100', 'opacity-100');
            }, 10);
        } else {
            content.classList.remove('scale-100', 'opacity-100');
            content.classList.add('scale-95', 'opacity-0');
            setTimeout(() => {
                modal.classList.remove('flex');
                modal.classList.add('hidden');
            }, 300);
        }
    }

    // --- Data Fetching ---

    async function loadTags() {
        const source = currentState.source;
        if (source === 'all') {
            currentState.tags = [];
            currentState.hotTags = [];
            currentState.sortList = [{ name: '最热', id: 'hot' }];
            currentState.sortId = 'hot';
            renderSortTabs();
            renderTags();
            return;
        }
        try {
            const res = await fetch(`${API_BASE}/songList/tags?source=${source}`);
            const data = await res.json();
            currentState.tags = data.tags || [];
            currentState.hotTags = data.hotTags || [];
            currentState.sortList = data.sortList || [];
            if (currentState.sortList.length > 0 && !currentState.sortList.some(opt => String(opt.id) === String(currentState.sortId))) {
                currentState.sortId = currentState.sortList[0].id;
            }
            renderSortTabs();
            renderTags();
        } catch (e) {
            console.error('[SongList] Load tags failed:', e);
        }
    }

    async function loadList(page = 1) {
        if (activeSearchAbortController) {
            activeSearchAbortController.abort();
            activeSearchAbortController = null;
        }
        currentState.isSearch = false;
        currentState.searchText = '';
        currentState.searchTotalPages = 0;
        currentState.searchSourceTotals = {};
        setSongListSearchStatus('', false);
        const pagination = document.getElementById('songlist-pagination');
        if (pagination) pagination.classList.remove('hidden');

        currentState.page = page;
        const { source, tagId, sortId } = currentState;
        const container = document.getElementById('songlist-container');

        const spotlightEl = document.getElementById('songlist-spotlight');
        if (spotlightEl) spotlightEl.classList.add('hidden');
        container.innerHTML = Array.from({ length: 12 }, () => currentState.viewMode === 'row'
            ? `<div class="flex items-center gap-3.5 p-3 rounded-2xl t-bg-panel/60 border t-border-main animate-pulse"><div class="w-16 h-16 md:w-20 md:h-20 rounded-xl bg-gray-200 dark:bg-gray-800 flex-shrink-0"></div><div class="flex-1 space-y-2"><div class="h-4 bg-gray-200 dark:bg-gray-800 rounded w-3/4"></div><div class="h-3 bg-gray-200 dark:bg-gray-800 rounded w-1/2"></div><div class="h-3 bg-gray-200 dark:bg-gray-800 rounded w-1/3"></div></div></div>`
            : `<div class="animate-pulse"><div class="aspect-square rounded-2xl bg-gray-200 dark:bg-gray-800"></div><div class="mt-2.5 space-y-1.5"><div class="h-3.5 bg-gray-200 dark:bg-gray-800 rounded w-5/6"></div><div class="h-3 bg-gray-200 dark:bg-gray-800 rounded w-1/2"></div></div></div>`
        ).join('');

        try {
            if (source === 'all') {
                const sources = ['wy', 'tx', 'kg', 'kw', 'mg'];
                const promises = sources.map(s =>
                    fetch(`${API_BASE}/songList/list?source=${s}&tagId=${encodeURIComponent(tagId)}&sortId=${encodeURIComponent(sortId || 'hot')}&page=${page}`)
                        .then(r => r.json())
                        .then(d => (d.list || []).map(item => ({ ...item, source: s })))
                        .catch(e => {
                            console.warn(`[SongList] ${s} load failed:`, e);
                            return [];
                        })
                );
                const results = await Promise.all(promises);
                const combined = [];
                const maxLen = Math.max(...results.map(r => r.length), 0);
                for (let i = 0; i < maxLen; i++) {
                    for (const resList of results) {
                        if (resList[i]) combined.push(resList[i]);
                    }
                }
                currentState.list = combined;
                currentState.total = combined.length;
                currentState.limit = 30;
            } else {
                const url = `${API_BASE}/songList/list?source=${source}&tagId=${encodeURIComponent(tagId)}&sortId=${encodeURIComponent(sortId)}&page=${page}`;
                const res = await fetch(url);
                const data = await res.json();

                currentState.list = data.list || [];
                currentState.total = data.total || 0;
                currentState.limit = data.limit || 30;
            }

            renderList();
            updatePaginationUI();
        } catch (e) {
            console.error('[SongList] Load list failed:', e);
            container.innerHTML = typeof window.renderErrorState === 'function'
                ? window.renderErrorState({
                    title: '获取歌单失败',
                    subtitle: '请检查网络连接或稍后重试',
                    retryOnClick: 'window.SongListManager.retryList()',
                    wrapperClass: 'col-span-full py-16'
                })
                : `<div class="col-span-full py-20 text-center text-red-500">加载失败: ${escapeHtml(e.message)}</div>`;
        }
    }

    let activeDetailEventSource = null;
    let activeDetailElapsedTimer = null;
    let detailLoadStartTime = 0;

    function cleanupDetailStream() {
        if (activeDetailEventSource) {
            try { activeDetailEventSource.close(); } catch {}
            activeDetailEventSource = null;
        }
        if (activeDetailElapsedTimer) {
            clearInterval(activeDetailElapsedTimer);
            activeDetailElapsedTimer = null;
        }
    }

    function showDetailProgress(text, percent = null) {
        const wrap = document.getElementById('sl-detail-progress-wrap');
        if (!wrap) return;
        wrap.classList.remove('hidden');
        const textEl = document.getElementById('sl-detail-progress-text');
        const pctEl = document.getElementById('sl-detail-progress-percent');
        const barEl = document.getElementById('sl-detail-progress-bar');
        const iconEl = document.getElementById('sl-detail-progress-icon');
        if (textEl && text) textEl.textContent = text;
        if (iconEl) iconEl.className = 'fas fa-circle-notch fa-spin text-emerald-500 flex-shrink-0';
        if (typeof percent === 'number' && Number.isFinite(percent)) {
            const clamped = Math.max(0, Math.min(100, Math.round(percent)));
            if (pctEl) pctEl.textContent = `${clamped}%`;
            if (barEl) barEl.style.width = `${Math.max(4, clamped)}%`;
        } else {
            if (pctEl) pctEl.textContent = '解析中';
            if (barEl && (!barEl.style.width || barEl.style.width === '0%')) {
                barEl.style.width = '12%';
            }
        }
        if (!activeDetailElapsedTimer) {
            detailLoadStartTime = Date.now();
            const elapsedEl = document.getElementById('sl-detail-progress-elapsed');
            if (elapsedEl) elapsedEl.textContent = '0.0s';
            activeDetailElapsedTimer = setInterval(() => {
                const el = document.getElementById('sl-detail-progress-elapsed');
                if (el) {
                    el.textContent = `${((Date.now() - detailLoadStartTime) / 1000).toFixed(1)}s`;
                }
            }, 100);
        }
    }

    function hideDetailProgress() {
        if (activeDetailElapsedTimer) {
            clearInterval(activeDetailElapsedTimer);
            activeDetailElapsedTimer = null;
        }
        const wrap = document.getElementById('sl-detail-progress-wrap');
        if (wrap) wrap.classList.add('hidden');
    }

    function normalizeSongListItems(items) {
        return (items || []).map((song, idx) => {
            if (!song.id || song.id === 'undefined') {
                song.id = song.songmid || song.songId || song.hash || song.copyrightId || song.mid || song.mediaMid || `sl_${detailState.id}_${idx}`;
            }
            return song;
        });
    }

    function renderDetailErrorState(listContainer, message) {
        if (!listContainer) return;
        listContainer.innerHTML = typeof window.renderErrorState === 'function'
            ? window.renderErrorState({
                title: '获取歌单详情失败',
                subtitle: message || '请检查网络连接或稍后重试',
                retryOnClick: 'window.SongListManager.retryDetail()',
                wrapperClass: 'py-16'
            })
            : `<div class="text-center text-red-500 p-10">加载失败: ${escapeHtml(message || '未知错误')}</div>`;
    }

    async function loadDetail(id, source, page = 1) {
        detailState.id = id;
        detailState.source = source;
        detailState.page = page;

        const detailView = document.getElementById('songlist-detail-view');
        const listContainer = document.getElementById('sl-detail-list');

        if (page === 1) {
            cleanupDetailStream();
            detailView.classList.remove('hidden');
            setTimeout(() => detailView.classList.remove('translate-x-full'), 10);
            listContainer.innerHTML = '<div class="flex items-center justify-center py-20"><i class="fas fa-spinner fa-spin text-4xl text-emerald-500"></i></div>';

            // Clear old data to prevent flickering
            detailState.info = null;
            detailState.list = [];
            detailState.total = 0;
            const nameEl = document.getElementById('sl-detail-name');
            if (nameEl) nameEl.innerText = '正在加载...';
            const titleEl = document.getElementById('sl-detail-title');
            if (titleEl) titleEl.innerText = '加载中...';
            if (window.setImg) {
                window.setImg('sl-detail-cover', '/music/assets/logo.svg');
                window.setImg('sl-mini-cover', '/music/assets/logo.svg');
            } else {
                const cover = document.getElementById('sl-detail-cover');
                if (cover) cover.src = '/music/assets/logo.svg';
                const miniCover = document.getElementById('sl-mini-cover');
                if (miniCover) miniCover.src = '/music/assets/logo.svg';
            }
            const authorEl = document.getElementById('sl-detail-author');
            if (authorEl) authorEl.innerText = '';
            const subTitleEl = document.getElementById('sl-detail-subtitle');
            if (subTitleEl) subTitleEl.innerText = '正在加载歌单详情...';
            const descEl = document.getElementById('sl-detail-desc');
            if (descEl) descEl.innerText = '正在拉取详情，请稍后...';
            const statsEl = document.getElementById('sl-detail-stats');
            if (statsEl) statsEl.innerHTML = '';

            // Reset header collapse state & bind scroll listener
            expandSongListDetailHeader('instant');
            initSongListScrollListener();
            showDetailProgress('正在连接平台解析歌单...', null);
        }

        const fallbackFetchDetail = async () => {
            try {
                const url = `${API_BASE}/songList/detail?source=${source}&id=${encodeURIComponent(id)}&page=${page}`;
                const res = await fetch(url);
                const data = await res.json();

                detailState.info = data.info;
                const normalizedList = normalizeSongListItems(data.list);

                if (page === 1) {
                    detailState.list = normalizedList;
                } else {
                    detailState.list = [...detailState.list, ...normalizedList];
                }
                detailState.total = data.total;
                window.viewingPlaylist = detailState.list;

                if (page === 1) {
                    window.ListSearch.init('songlist', {
                        renderCallback: () => window.SongListManager.renderDetail(),
                        getList: () => detailState.list
                    });
                } else if (window.ListSearch && window.ListSearch.state.active && window.ListSearch.state.id === 'songlist') {
                    window.ListSearch.handleSearch();
                    hideDetailProgress();
                    return;
                }

                renderDetail();
                hideDetailProgress();
            } catch (e) {
                console.error('[SongList] Load detail failed:', e);
                hideDetailProgress();
                if (page === 1) {
                    renderDetailErrorState(listContainer, e.message);
                }
            }
        };

        if (page === 1 && typeof window.EventSource === 'function') {
            const streamUrl = `${API_BASE}/songList/detail/stream?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&page=${page}`;
            let receivedAnyEvent = false;
            let receivedChunks = false;
            let finished = false;
            const es = new EventSource(streamUrl);
            activeDetailEventSource = es;

            const isStale = () => activeDetailEventSource !== es || detailState.id !== id || detailState.source !== source;

            es.addEventListener('stage', (e) => {
                if (isStale()) return;
                receivedAnyEvent = true;
                try {
                    const payload = JSON.parse(e.data);
                    showDetailProgress(payload.message || '正在处理...', null);
                } catch {}
            });

            es.addEventListener('meta', (e) => {
                if (isStale()) return;
                receivedAnyEvent = true;
                try {
                    const payload = JSON.parse(e.data);
                    if (payload.info) {
                        detailState.info = payload.info;
                        detailState.total = payload.total || detailState.total;
                        renderDetailHeaderInfo(payload.info, payload.total);
                    }
                } catch {}
            });

            es.addEventListener('progress', (e) => {
                if (isStale()) return;
                receivedAnyEvent = true;
                try {
                    const payload = JSON.parse(e.data);
                    showDetailProgress(payload.message || '正在加载...', payload.percent);
                } catch {}
            });

            es.addEventListener('chunk', (e) => {
                if (isStale()) return;
                receivedAnyEvent = true;
                try {
                    const payload = JSON.parse(e.data);
                    const chunkItems = normalizeSongListItems(payload.list);
                    if (!chunkItems.length) return;
                    const startIndex = detailState.list.length;
                    detailState.list = detailState.list.concat(chunkItems);
                    window.viewingPlaylist = detailState.list;
                    if (!receivedChunks) {
                        receivedChunks = true;
                        listContainer.innerHTML = '';
                    }
                    appendDetailChunk(chunkItems, startIndex);
                } catch (err) {
                    console.warn('[SongList] Chunk parse error:', err);
                }
            });

            es.addEventListener('done', (e) => {
                if (isStale()) return;
                receivedAnyEvent = true;
                finished = true;
                cleanupDetailStream();
                try {
                    const data = JSON.parse(e.data);
                    detailState.info = data.info || detailState.info;
                    detailState.total = data.total ?? detailState.total ?? (data.list ? data.list.length : detailState.list.length);
                    if (!receivedChunks) {
                        detailState.list = normalizeSongListItems(data.list);
                        window.viewingPlaylist = detailState.list;
                        window.ListSearch.init('songlist', {
                            renderCallback: () => window.SongListManager.renderDetail(),
                            getList: () => detailState.list
                        });
                        renderDetail();
                    } else {
                        if (Array.isArray(data.list) && data.list.length > detailState.list.length) {
                            detailState.list = normalizeSongListItems(data.list);
                            window.viewingPlaylist = detailState.list;
                            renderDetail();
                        } else if (detailState.info) {
                            renderDetailHeaderInfo(detailState.info, detailState.total);
                        }
                        window.ListSearch.init('songlist', {
                            renderCallback: () => window.SongListManager.renderDetail(),
                            getList: () => detailState.list
                        });
                    }
                } catch (err) {
                    console.error('[SongList] Done parse error:', err);
                }
                hideDetailProgress();
            });

            es.addEventListener('error', (e) => {
                if (isStale() || finished) return;
                cleanupDetailStream();
                let errMsg = '';
                if (e && e.data) {
                    try { errMsg = JSON.parse(e.data).error || ''; } catch {}
                }
                if (!receivedAnyEvent && !errMsg) {
                    fallbackFetchDetail();
                    return;
                }
                hideDetailProgress();
                if (detailState.list.length > 0) {
                    if (window.showToast) window.showToast('warning', errMsg || '部分歌曲加载中断，已显示已获取的歌曲');
                } else {
                    renderDetailErrorState(listContainer, errMsg || '请检查网络连接或稍后重试');
                }
            });
            return;
        }

        await fallbackFetchDetail();
    }

    // --- Rendering ---
    function renderTags() {
        const container = document.getElementById('tag-container');
        if (!container) return;
        let html = '';
        // Default All Tag
        html += `<div class="mb-6">
            <h4 class="text-xs font-bold t-text-muted uppercase tracking-wider mb-3">默认</h4>
            <div class="flex flex-wrap gap-2">
                <button onclick="window.SongListManager.selectTag('', '全部分类')"
                    class="px-3 py-1.5 rounded-lg text-sm transition-all ${currentState.tagId === '' ? 'active-option' : 't-bg-main hover:t-bg-track'}">全部分类</button>
            </div>
        </div>`;

        // Hot Tags
        if (currentState.hotTags.length > 0) {
            html += `<div class="mb-6">
                <h4 class="text-xs font-bold t-text-muted uppercase tracking-wider mb-3">热门标签</h4>
                <div class="flex flex-wrap gap-2">
                    ${currentState.hotTags.map(tag => `
                        <button onclick="window.SongListManager.selectTag(${jsArg(tag.id)}, ${jsArg(tag.name)})"
                            class="px-3 py-1.5 rounded-lg text-sm transition-all ${currentState.tagId === tag.id ? 'active-option' : 't-bg-main hover:t-bg-track'}">${escapeHtml(tag.name)}</button>
                    `).join('')}
                </div>
            </div>`;
        }

        // All Categories
        currentState.tags.forEach(cat => {
            html += `<div class="mb-6">
                <h4 class="text-xs font-bold t-text-muted uppercase tracking-wider mb-3">${escapeHtml(cat.name)}</h4>
                <div class="flex flex-wrap gap-2">
                    ${cat.list.map(tag => `
                        <button onclick="window.SongListManager.selectTag(${jsArg(tag.id)}, ${jsArg(tag.name)})"
                            class="px-3 py-1.5 rounded-lg text-sm transition-all ${currentState.tagId === tag.id ? 'active-option' : 't-bg-main hover:t-bg-track'}">${escapeHtml(tag.name)}</button>
                    `).join('')}
                </div>
            </div>`;
        });

        container.innerHTML = html;

        // Render Quick Tag Rail below toolbar
        const quickRail = document.getElementById('songlist-quick-tags');
        if (quickRail) {
            const quickTags = currentState.hotTags.slice(0, 14);
            if (quickTags.length === 0) {
                quickRail.classList.add('hidden');
                quickRail.innerHTML = '';
            } else {
                quickRail.classList.remove('hidden');
                quickRail.innerHTML = [
                    `<button type="button" onclick="window.SongListManager.selectTag('', '全部分类')" class="flex-shrink-0 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors border ${currentState.tagId === '' ? 'bg-emerald-500 text-white border-emerald-500' : 't-bg-panel t-border-main t-text-muted hover:border-emerald-500'}">全部分类</button>`,
                    ...quickTags.map(tag => `<button type="button" onclick="window.SongListManager.selectTag(${jsArg(tag.id)}, ${jsArg(tag.name)})" class="flex-shrink-0 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors border ${currentState.tagId === tag.id ? 'bg-emerald-500 text-white border-emerald-500' : 't-bg-panel t-border-main t-text-muted hover:border-emerald-500'}">${escapeHtml(tag.name)}</button>`),
                    `<button type="button" onclick="toggleTagSelector()" class="flex-shrink-0 px-2.5 py-1 rounded-lg text-xs font-medium t-bg-panel border t-border-main t-text-muted hover:text-emerald-500 hover:border-emerald-500 transition-colors">更多 <i class="fas fa-chevron-down text-[9px] ml-0.5"></i></button>`
                ].join('');
            }
        }
    }

    function syncSourcePillsUI() {
        document.querySelectorAll('[data-sl-source]').forEach(btn => {
            const active = btn.dataset.slSource === currentState.source;
            btn.className = `px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${active ? 'bg-emerald-500 text-white shadow-sm' : 't-text-muted hover:t-text-main hover:t-bg-main'}`;
        });
    }

    const SOURCE_LABELS = {
        wy: '网易',
        tx: 'QQ',
        kg: '酷狗',
        kw: '酷我',
        mg: '咪咕'
    };

    function updateViewModeUI() {
        const icon = document.getElementById('songlist-view-mode-icon');
        const container = document.getElementById('songlist-container');
        const btn = document.getElementById('songlist-view-mode-btn');

        if (currentState.viewMode === 'row') {
            if (icon) {
                icon.className = 'fas fa-list text-emerald-500';
            }
            if (btn) btn.title = '当前：行列模式（点击切换为方块）';
            if (container) {
                container.className = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 md:gap-4';
            }
        } else {
            if (icon) {
                icon.className = 'fas fa-th-large';
            }
            if (btn) btn.title = '当前：方块模式（点击切换为行列）';
            if (container) {
                container.className = 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 md:gap-6';
            }
        }
    }

    function toggleViewMode() {
        currentState.viewMode = currentState.viewMode === 'grid' ? 'row' : 'grid';
        localStorage.setItem('songlist-view-mode', currentState.viewMode);
        updateViewModeUI();
        renderList();
    }

    let spotlightIdx = 0;

    function renderSpotlight() {
        const el = document.getElementById('songlist-spotlight');
        if (!el) return;
        const searchInput = document.getElementById('songlist-search-input');
        const hasSearch = Boolean(searchInput && searchInput.value.trim());
        const pool = currentState.list.slice(0, 3);
        if (hasSearch || currentState.page !== 1 || pool.length < 3) {
            el.classList.add('hidden');
            el.innerHTML = '';
            return;
        }
        const item = pool[spotlightIdx % pool.length];
        const itemSource = item.source || currentState.source;
        const sourceLabel = SOURCE_LABELS[itemSource] || itemSource;
        const playCountStr = item.play_count || (item.playCount ? formatPlayCount(item.playCount) : '');
        const coverSrc = escapeHtml(item.img || '/music/assets/logo.svg');
        el.classList.remove('hidden');
        el.innerHTML = `
        <div class="relative overflow-hidden rounded-2xl md:rounded-3xl border t-border-main shadow-md group cursor-pointer"
             onclick="window.SongListManager.openDetail(${jsArg(item.id)}, ${jsArg(itemSource)})">
            <img src="${coverSrc}" alt="" aria-hidden="true" class="absolute inset-0 w-full h-full object-cover blur-2xl scale-125 opacity-60 pointer-events-none" onerror="this.style.display='none'">
            <div class="discover-banner-scrim"></div>
            <div class="relative z-10 flex items-center justify-between gap-4 p-4 md:px-7 md:py-5">
                <div class="min-w-0 flex-1 text-white">
                    <div class="flex items-center gap-1.5 mb-1.5">
                        <span class="px-2 py-0.5 rounded-full bg-emerald-500 text-white text-[10px] font-bold tracking-wide">精选歌单</span>
                        ${sourceLabel ? `<span class="px-2 py-0.5 rounded-full bg-white/15 backdrop-blur-md text-white/90 text-[10px] font-medium">${escapeHtml(sourceLabel)}</span>` : ''}
                        <button type="button" onclick="event.stopPropagation(); window.SongListManager.cycleSpotlight()"
                                class="ml-auto sm:ml-1 px-2 py-0.5 rounded-full bg-black/30 hover:bg-black/50 text-white/80 text-[10px] backdrop-blur-md transition-colors flex items-center gap-1" title="切换推荐歌单">
                            <i class="fas fa-rotate text-[9px]"></i><span>换一张</span>
                        </button>
                    </div>
                    <h2 class="text-base md:text-xl font-bold leading-snug line-clamp-2 drop-shadow-sm">${escapeHtml(item.name)}</h2>
                    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-xs text-white/80">
                        ${item.author ? `<span class="truncate max-w-[160px]"><i class="far fa-user mr-1 opacity-75"></i>${escapeHtml(item.author)}</span>` : ''}
                        ${item.total ? `<span><i class="fas fa-music mr-1 opacity-75"></i>${escapeHtml(item.total)}首</span>` : ''}
                        ${playCountStr ? `<span><i class="fas fa-headphones mr-1 opacity-75"></i>${escapeHtml(playCountStr)}</span>` : ''}
                    </div>
                    <div class="flex items-center gap-2 mt-3">
                        <span class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-bold shadow-sm transition-colors">
                            <i class="fas fa-play text-[10px]"></i>查看并播放
                        </span>
                    </div>
                </div>
                <div class="relative w-24 h-24 sm:w-28 sm:h-28 md:w-36 md:h-36 rounded-2xl overflow-hidden shadow-2xl ring-1 ring-white/20 flex-shrink-0 bg-black/30">
                    ${window.CoverPlaceholder?.renderImg
                        ? window.CoverPlaceholder.renderImg({ src: item.img, title: item.name, subtitle: item.author || '', badge: '歌单', width: 240, height: 240, className: 'w-full h-full object-cover group-hover:scale-105 transition-transform duration-500' })
                        : `<img src="${coverSrc}" alt="${escapeHtml(item.name)}" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" onerror="this.src='/music/assets/logo.svg'">`}
                </div>
            </div>
        </div>`;
    }

    function renderList() {
        const container = document.getElementById('songlist-container');
        if (!container) return;
        updateViewModeUI();
        renderSpotlight();

        if (currentState.list.length === 0) {
            container.innerHTML = '<div class="col-span-full py-20 text-center t-text-muted">暂无数据</div>';
            return;
        }

        if (currentState.viewMode === 'row') {
            // 行列模式 (自适应多列/单列条形卡片)
            container.innerHTML = currentState.list.map(item => {
                const itemSource = item.source || currentState.source;
                const sourceLabel = SOURCE_LABELS[itemSource] || itemSource;
                return `
                <div class="group cursor-pointer flex items-center gap-3 p-2.5 sm:p-3 rounded-2xl t-bg-panel/75 hover:t-bg-panel border t-border-main hover:border-emerald-500/40 hover:shadow-md transition-all hover:-translate-y-0.5"
                     onclick="window.SongListManager.openDetail(${jsArg(item.id)}, ${jsArg(itemSource)})">
                    <div class="relative w-16 h-16 md:w-20 md:h-20 flex-shrink-0 overflow-hidden rounded-xl shadow-sm">
                        <img data-src="${escapeHtml(item.img || '/music/assets/logo.svg')}" src="${window.CoverPlaceholder?.buildSvg ? window.CoverPlaceholder.buildSvg({ title: item.name, width: 160, height: 160, compact: true }) : '/music/assets/logo.svg'}"
                             alt="${escapeHtml(item.name)}"
                             data-fallback-title="${escapeHtml(item.name)}" data-fallback-w="160" data-fallback-h="160" data-fallback-compact="1"
                             class="lazy-image w-full h-full object-cover"
                             onerror="window.CoverPlaceholder ? window.CoverPlaceholder.applyFallback(this) : (this.src='/music/assets/logo.svg')">
                        ${itemSource ? `<span class="absolute top-1 left-1 px-1.5 py-0.5 text-[9px] font-semibold bg-black/60 backdrop-blur-md text-white rounded shadow-sm z-10">${escapeHtml(sourceLabel)}</span>` : ''}
                        <div class="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                            <div class="w-8 h-8 bg-emerald-500 rounded-full flex items-center justify-center text-white shadow transform scale-50 group-hover:scale-100 transition-transform duration-300">
                                <i class="fas fa-play text-xs ml-0.5"></i>
                            </div>
                        </div>
                    </div>
                    <div class="flex-1 min-w-0 flex flex-col justify-center">
                        <h3 class="text-sm md:text-base font-bold t-text-main truncate group-hover:text-emerald-500 transition-colors" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</h3>
                        ${item.author ? `<p class="text-xs t-text-muted mt-0.5 truncate">${escapeHtml(item.author)}</p>` : ''}
                        <div class="flex items-center gap-3 mt-1 text-[11px] text-gray-400 font-medium">
                            ${item.total ? `<span><i class="fas fa-music text-[10px] mr-1"></i>${escapeHtml(item.total)}首</span>` : ''}
                            ${(item.play_count || item.playCount) ? `<span><i class="fas fa-headphones text-[10px] mr-1"></i>${escapeHtml(item.play_count || formatPlayCount(item.playCount))}</span>` : ''}
                            ${item.time ? `<span class="hidden sm:inline truncate"><i class="far fa-calendar-alt text-[10px] mr-1"></i>${escapeHtml(item.time)}</span>` : ''}
                        </div>
                    </div>
                    <div class="w-8 h-8 rounded-full flex items-center justify-center t-text-muted group-hover:bg-emerald-500 group-hover:text-white transition-all flex-shrink-0">
                        <i class="fas fa-chevron-right text-[10px] sm:hidden"></i>
                        <i class="fas fa-play text-[10px] ml-0.5 hidden sm:inline"></i>
                    </div>
                </div>`;
            }).join('');
        } else {
            // 方块 (Grid) 模式
            container.innerHTML = currentState.list.map(item => {
                const itemSource = item.source || currentState.source;
                const sourceLabel = SOURCE_LABELS[itemSource] || itemSource;
                const playCountStr = item.play_count || (item.playCount ? formatPlayCount(item.playCount) : '');
                const subMeta = [item.author, item.total ? `${item.total}首` : ''].filter(Boolean).join(' · ');
                return `
                <div class="group cursor-pointer" onclick="window.SongListManager.openDetail(${jsArg(item.id)}, ${jsArg(itemSource)})">
                    <div class="relative aspect-square overflow-hidden rounded-2xl shadow-sm transition-all group-hover:shadow-xl group-hover:-translate-y-1">
                        <img data-src="${escapeHtml(item.img || '/music/assets/logo.svg')}" src="${window.CoverPlaceholder?.buildSvg ? window.CoverPlaceholder.buildSvg({ title: item.name, subtitle: item.author || '', badge: '歌单', width: 300, height: 300 }) : '/music/assets/logo.svg'}"
                             alt="${escapeHtml(item.name)}"
                             data-fallback-title="${escapeHtml(item.name)}" data-fallback-subtitle="${escapeHtml(item.author || '')}" data-fallback-badge="歌单" data-fallback-w="300" data-fallback-h="300"
                             class="lazy-image w-full h-full object-cover"
                             onerror="window.CoverPlaceholder ? window.CoverPlaceholder.applyFallback(this) : (this.src='/music/assets/logo.svg')">
                        <div class="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/55 via-black/15 to-transparent pointer-events-none"></div>
                        ${itemSource ? `<span class="absolute top-2 right-2 px-1.5 py-0.5 text-[10px] font-medium bg-black/55 backdrop-blur-md text-white rounded-md shadow-sm z-10">${escapeHtml(sourceLabel)}</span>` : ''}
                        ${playCountStr ? `<span class="absolute bottom-2 left-2 px-2 py-0.5 text-[10px] font-medium bg-black/50 backdrop-blur-md text-white rounded-full shadow-sm z-10 flex items-center gap-1"><i class="fas fa-headphones text-[9px] opacity-85"></i>${escapeHtml(playCountStr)}</span>` : ''}
                        <div class="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                            <div class="w-11 h-11 bg-emerald-500 rounded-full flex items-center justify-center text-white shadow-lg transform scale-50 group-hover:scale-100 transition-transform duration-300">
                                <i class="fas fa-play ml-0.5"></i>
                            </div>
                        </div>
                    </div>
                    <div class="mt-2.5 px-0.5">
                        <h3 class="text-xs sm:text-sm font-bold t-text-main line-clamp-2 leading-snug group-hover:text-emerald-500 transition-colors" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</h3>
                        ${subMeta ? `<p class="text-[11px] t-text-muted mt-1 truncate">${escapeHtml(subMeta)}</p>` : ''}
                    </div>
                </div>`;
            }).join('');
        }

        // Trigger Lazy Load
        if (typeof window.lazyLoadImages === 'function') {
            window.lazyLoadImages();
        }
    }

    function renderSortTabs() {
        const container = document.getElementById('songlist-sort-container');
        if (!container) return;
        const options = currentState.sortList;

        if (options.length === 0) return;

        // If current sortId is not in options, reset to first option
        if (!options.some(opt => String(opt.id) === String(currentState.sortId))) {
            currentState.sortId = options[0].id;
        }

        container.innerHTML = options.map(opt => `
            <button onclick="window.SongListManager.changeSort('${opt.id}')"
                id="sort-${opt.id}"
                class="px-4 py-2 rounded-lg text-sm font-medium transition-all whitespace-nowrap flex-shrink-0 ${String(currentState.sortId) === String(opt.id) ? 'active-option' : 't-text-muted hover:t-bg-main'}">${opt.name}</button>
        `).join('');
    }

    function renderDetailHeaderInfo(info, totalOverride) {
        if (!info) return;
        const nameEl = document.getElementById('sl-detail-name');
        if (nameEl) {
            nameEl.innerHTML = window.createMarqueeHtml ? window.createMarqueeHtml(info.name) : info.name;
        }

        const titleEl = document.getElementById('sl-detail-title');
        if (titleEl) {
            titleEl.innerHTML = window.createMarqueeHtml ? window.createMarqueeHtml(info.name) : info.name;
        }

        const coverUrl = info.img || info.cover || '/music/assets/logo.svg';
        const coverFallback = { title: info.name || '歌单', subtitle: info.author || '', badge: '歌单', width: 300, height: 300 };
        if (window.setImg) {
            window.setImg('sl-detail-cover', coverUrl, coverFallback);
            window.setImg('sl-mini-cover', coverUrl, { ...coverFallback, compact: true, width: 120, height: 120 });
        } else {
            const cover = document.getElementById('sl-detail-cover');
            if (cover) cover.src = coverUrl;
            const miniCover = document.getElementById('sl-mini-cover');
            if (miniCover) miniCover.src = coverUrl;
        }

        const sourceNames = { kw: '酷我音乐', kg: '酷狗音乐', tx: 'QQ音乐', wy: '网易云音乐', mg: '咪咕音乐' };
        const sourceLabel = sourceNames[detailState.source] || (detailState.source ? detailState.source.toUpperCase() : '歌单推荐');
        const sourceTag = document.getElementById('sl-detail-source-tag');
        if (sourceTag) sourceTag.textContent = sourceLabel;
        const miniSourceBadge = document.getElementById('sl-mini-source-badge');
        if (miniSourceBadge) {
            miniSourceBadge.textContent = sourceLabel;
            miniSourceBadge.classList.remove('hidden');
        }

        const authorEl = document.getElementById('sl-detail-author');
        if (authorEl) {
            authorEl.innerHTML = window.createMarqueeHtml ? window.createMarqueeHtml(info.author || '', 'text-emerald-500 font-medium') : (info.author || '');
        }

        // Render stats (time, song count, play count)
        const statsHtml = [];
        const totalSongs = totalOverride || detailState.total || info.total || detailState.list.length;
        statsHtml.push(`<span class="px-2 py-0.5 rounded-md bg-gray-500/10 border t-border-main"><i class="fas fa-music text-[10px] mr-1 text-emerald-500"></i>${totalSongs} 首歌曲</span>`);

        if (info.play_count || info.playCount) {
            statsHtml.push(`<span class="px-2 py-0.5 rounded-md bg-gray-500/10 border t-border-main"><i class="fas fa-headphones text-[10px] mr-1 text-emerald-500"></i>${info.play_count || formatPlayCount(info.playCount)}</span>`);
        }
        if (info.time) {
            statsHtml.push(`<span class="px-2 py-0.5 rounded-md bg-gray-500/10 border t-border-main"><i class="far fa-calendar text-[10px] mr-1 text-emerald-500"></i>${info.time}</span>`);
        }

        const statsEl = document.getElementById('sl-detail-stats');
        if (statsEl) {
            statsEl.innerHTML = statsHtml.join('');
        }

        // Hide the original count element as we merged it into stats
        const countEl = document.getElementById('sl-detail-count');
        if (countEl) countEl.style.display = 'none';

        const subTitleEl = document.getElementById('sl-detail-subtitle');
        if (subTitleEl) {
            subTitleEl.innerText = `${info.author ? info.author + ' · ' : ''}${totalSongs} 首${(info.play_count || info.playCount) ? ' · ' + (info.play_count || formatPlayCount(info.playCount)) + '播放' : ''}`;
        }

        const descEl = document.getElementById('sl-detail-desc');
        const descBtn = document.getElementById('sl-detail-desc-btn');
        if (descEl) {
            descEl.innerText = info.desc || '暂无介绍';
            descEl.classList.add('line-clamp-2', 'md:line-clamp-3');
            descEl.dataset.expanded = 'false';
        }
        if (descBtn) {
            descBtn.innerHTML = '展开全部 <i class="fas fa-chevron-down text-[10px] ml-0.5"></i>';
            descBtn.classList.add('hidden');

            // Wait for next frame to check if text overflows
            requestAnimationFrame(() => {
                if (descEl && descEl.scrollHeight > descEl.clientHeight) {
                    descBtn.classList.remove('hidden');
                }
            });
        }

        // Update favorite buttons
        updateSongListFavButtons(isSongListFavorited(detailState.id, detailState.source));
    }

    function buildNormalSongRowHtml(song, index, { isSelected = false, isMatched = false, isCurrentMatch = false } = {}) {
        const isDisliked = Boolean(window.DislikeManager && window.DislikeManager.isDisliked(song));
        let rowClass = 'flex items-center gap-2 sm:grid sm:grid-cols-12 md:gap-4 px-2.5 sm:px-3 py-2 sm:py-2.5 rounded-xl hover:t-bg-panel group transition-colors cursor-pointer border border-transparent ';
        if (isDisliked) rowClass += 'opacity-40 grayscale hover:opacity-80 transition-opacity ';
        if (isCurrentMatch) rowClass += 'search-current ';
        else if (isMatched) rowClass += 'search-match ';
        if (isSelected) rowClass += 'row-selected ring-1 ring-emerald-500/30 ';

        return `
            <div id="sl-row-${index}" class="${rowClass}" data-song-id="${String(song.id)}"
                 onclick="window.SongListManager.handleRowClick(${index})">
                <div class="w-5 flex-shrink-0 sm:w-auto sm:col-span-1 text-center text-gray-400 font-mono text-[11px] sm:text-xs flex items-center justify-center">
                    ${window.batchMode ? `
                        <input type="checkbox"
                               class="batch-checkbox w-4 h-4 text-emerald-600 rounded"
                               data-song-id="${String(song.id)}"
                               ${isSelected ? 'checked' : ''}
                               onclick="event.stopPropagation(); handleBatchSelect('${String(song.id)}', this.checked);">
                    ` : index + 1}
                </div>
                <!-- Title & Info -->
                <div class="flex-1 min-w-0 sm:col-span-5 md:col-span-4 lg:col-span-4 flex items-center gap-2.5 sm:gap-3 pr-1 sm:pr-2">
                    <div class="w-11 h-11 sm:w-10 sm:h-10 md:w-12 md:h-12 flex-shrink-0 relative rounded-lg overflow-hidden shadow-sm border t-border-main group-hover:shadow-md transition-all group-hover:scale-105 duration-300">
                        <img data-src="${window.getImgUrl ? window.getImgUrl(song) : (song.img || song.albumImg || '/music/assets/logo.svg')}" src="${window.CoverPlaceholder?.buildSvg ? window.CoverPlaceholder.buildSvg({ title: song.name, width: 120, height: 120, compact: true }) : '/music/assets/logo.svg'}"
                             alt="${escapeHtml(song.name)}"
                             data-fallback-title="${escapeHtml(song.name)}" data-fallback-w="120" data-fallback-h="120" data-fallback-compact="1"
                             class="lazy-image w-full h-full object-cover"
                             onerror="window.CoverPlaceholder ? window.CoverPlaceholder.applyFallback(this) : (this.src='/music/assets/logo.svg')">
                        <div class="absolute inset-0 bg-black/20 hidden group-hover:flex items-center justify-center transition-all">
                            <i class="fas fa-play text-white text-xs"></i>
                        </div>
                    </div>
                    <div class="min-w-0 flex-1 flex flex-col justify-center overflow-hidden">
                        <div class="flex items-center gap-1.5 min-w-0 font-bold text-sm t-text-main group-hover:text-emerald-500 transition-colors leading-tight">
                            <div class="min-w-0 overflow-hidden">${window.createMarqueeHtml ? window.createMarqueeHtml(song.name) : `<span class="truncate">${song.name}</span>`}</div>
                            ${window.SongMvManager ? window.SongMvManager.renderBadge(song) : ''}
                        </div>
                        <div class="sm:hidden flex items-center gap-1.5 mt-0.5 min-w-0 leading-tight">
                            ${window.createMarqueeHtml ? window.createMarqueeHtml(song.singer, 'text-[11px] t-text-muted') : `<span class="text-[11px] t-text-muted truncate">${song.singer}</span>`}
                        </div>
                        <div data-rating-badges class="flex items-center gap-1 mt-0.5 overflow-hidden whitespace-nowrap">
                             ${window.getSourceTag ? window.getSourceTag(song.source || detailState.source) : ''}
                             ${window.getQualityTags ? window.getQualityTags(song) : ''}
                             <span class="flex-shrink-0 inline-flex items-center" data-server-badge="${window.ServerFileState ? window.ServerFileState.songKey(song) : ''}"></span>
                        </div>
                    </div>
                </div>
                <!-- Artist -->
                <div class="hidden sm:flex sm:col-span-3 md:col-span-3 lg:col-span-2 items-center text-xs md:text-sm t-text-muted overflow-hidden min-w-0">
                    ${window.createMarqueeHtml ? window.createMarqueeHtml(song.singer) : `<span class="truncate">${song.singer}</span>`}
                </div>
                <!-- Album -->
                <div class="hidden lg:flex lg:col-span-2 items-center text-xs md:text-sm t-text-muted overflow-hidden min-w-0" title="${window.getSongAlbumName ? window.getSongAlbumName(song) : (song.albumName || (typeof song.album === 'string' ? song.album : (song.album?.name || '')))}">
                    ${(() => {
                        const alb = (window.getSongAlbumName ? window.getSongAlbumName(song) : (song.albumName || (typeof song.album === 'string' ? song.album : (song.album?.name || '')))) || '-';
                        return window.createMarqueeHtml ? window.createMarqueeHtml(alb) : `<span class="truncate">${alb}</span>`;
                    })()}
                </div>
                <!-- Duration -->
                <div class="hidden md:flex md:col-span-2 lg:col-span-1 items-center justify-center text-xs md:text-sm font-mono t-text-muted min-w-0 text-center">
                    ${song.interval || '--:--'}
                </div>
                <!-- Actions -->
                <div class="song-row-actions flex-shrink-0 sm:col-span-3 md:col-span-2 lg:col-span-2 flex items-center justify-end gap-0 sm:gap-1 opacity-100 sm:opacity-0 group-hover:opacity-100 transition-opacity" data-songlist-actions="${index}">
                    <button class="hidden sm:inline-flex p-0.5 sm:p-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 rounded-lg text-emerald-600 dark:text-emerald-400 transition-colors items-center justify-center"
                            title="播放"
                            onclick="event.stopPropagation(); window.SongListManager.playSong(${index})">
                        <i class="fas fa-play w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                    </button>
                    <button class="p-0.5 sm:p-1.5 hover:bg-blue-50 dark:hover:bg-blue-500/15 rounded-lg text-blue-600 dark:text-blue-400 transition-colors inline-flex items-center justify-center"
                            title="下载"
                            onclick="event.stopPropagation(); downloadSong(${JSON.stringify(song).replace(/"/g, '&quot;')})">
                        <i class="fas fa-download w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                    </button>
                    <button class="p-0.5 sm:p-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 rounded-lg text-emerald-500 transition-colors inline-flex items-center justify-center"
                            title="添加到歌单"
                            onclick="event.stopPropagation(); window.SongListManager.addSongToPlaylist(${index})">
                        <i class="fas fa-plus w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                    </button>
                    <button class="p-0.5 sm:p-1.5 hover:bg-red-50 dark:hover:bg-red-500/15 rounded-lg ${(window.DislikeManager && window.DislikeManager.isDisliked(song)) ? 'text-red-500' : 'text-gray-400'} transition-colors inline-flex items-center justify-center"
                            title="${(window.DislikeManager && window.DislikeManager.isDisliked(song)) ? '取消不喜欢' : '不喜欢'}"
                            onclick="event.stopPropagation(); window.SongListManager.dislikeSong(${index})">
                        <i class="fas fa-thumbs-down w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                    </button>
                </div>
            </div>
        `;
    }

    function hydrateSongRows(listContainer, entries) {
        if (typeof window.lazyLoadImages === 'function') {
            window.lazyLoadImages();
        }
        if (typeof window.applyMarqueeChecks === 'function') {
            window.applyMarqueeChecks();
        }
        for (const entry of entries) {
            const host = listContainer.querySelector(`#sl-row-${entry.originalIndex} [data-rating-badges]`);
            window.RatingManager?.attachTag(host, entry.item);
            const actions = listContainer.querySelector(`[data-songlist-actions="${entry.originalIndex}"]`);
            if (actions && typeof window.createSongQueueActionsMenu === 'function') {
                actions.appendChild(window.createSongQueueActionsMenu(entry.item, { actionsContainer: actions, includeRating: true }));
            }
        }
        window.ServerFileState?.paintBadges(listContainer);
        window.SongMvManager?.hydrateContainer(listContainer);
    }

    function appendDetailChunk(chunkItems, startIndex) {
        const listContainer = document.getElementById('sl-detail-list');
        if (!listContainer || !Array.isArray(chunkItems) || !chunkItems.length) return;
        const html = chunkItems.map((song, offset) => buildNormalSongRowHtml(song, startIndex + offset)).join('');
        listContainer.insertAdjacentHTML('beforeend', html);
        const entries = chunkItems.map((item, offset) => ({ item, originalIndex: startIndex + offset }));
        hydrateSongRows(listContainer, entries);
    }

    function renderDetail() {
        const info = detailState.info;
        if (!info) return;

        const listContainer = document.getElementById('sl-detail-list');

        // Sync with global viewingPlaylist
        window.viewingPlaylist = detailState.list;
        renderDetailHeaderInfo(info);

        // --- Unified Search & Filtering Logic ---
        const displayList = window.ListSearch.getDisplayList(detailState.list);

        listContainer.innerHTML = displayList.map((obj, displayIdx) => {
            const song = obj.item;
            const index = obj.originalIndex;
            const isSelected = window.selectedItems.has(String(song.id));
            const isMatched = window.ListSearch.isMatched(index);
            const isCurrentMatch = window.ListSearch.isCurrentMatch(index);

            // --- Sort mode row ---
            if (sortMode) {
                return `
                <div class="sort-row grid grid-cols-12 gap-2 md:gap-4 px-3 py-2 rounded-xl hover:t-bg-panel group transition-colors items-center border border-transparent hover:border-violet-200 dark:hover:border-violet-800 bg-white/50 dark:bg-white/5 cursor-grab active:cursor-grabbing active:shadow-lg active:scale-[1.01] active:border-violet-400"
                     data-song-id="${String(song.id)}" data-sort-index="${index}">
                    <!-- Drag handle + position input -->
                    <div class="col-span-1 sm:col-span-1 text-center flex items-center justify-center gap-1">
                        <span class="sort-handle text-gray-300 hover:text-violet-400 transition-colors cursor-grab active:cursor-grabbing text-base px-0.5" title="拖动调整序号">
                            <i class="fas fa-grip-vertical"></i>
                        </span>
                        <input type="number" min="1" max="${sortWorkList.length}" value="${displayIdx + 1}"
                            class="sort-pos-input w-10 text-center text-xs font-mono border border-violet-200 dark:border-violet-700 rounded-lg py-0.5 focus:outline-none focus:ring-1 focus:ring-violet-400 t-bg-panel t-text-main"
                            title="输入目标序号"
                            data-song-id="${String(song.id)}"
                            onkeydown="if(event.key==='Enter'){window.SongListManager.moveSongToPosition(this, this.value);this.blur();}"
                            onblur="window.SongListManager.moveSongToPosition(this, this.value)"
                            onclick="event.stopPropagation()"
                            onfocus="this.select()">
                    </div>
                    <!-- Title & Info -->
                    <div class="col-span-7 sm:col-span-5 md:col-span-4 lg:col-span-5 flex items-center gap-3 min-w-0 pr-2">
                        <div class="w-8 h-8 flex-shrink-0 rounded-lg overflow-hidden shadow-sm border t-border-main">
                            ${window.CoverPlaceholder?.renderImg
                                ? window.CoverPlaceholder.renderImg({ src: window.getImgUrl ? window.getImgUrl(song) : (song.img || song.albumImg || ''), title: song.name, width: 100, height: 100, compact: true, className: 'w-full h-full object-cover' })
                                : `<img src="${window.getImgUrl ? window.getImgUrl(song) : (song.img || song.albumImg || '/music/assets/logo.svg')}" class="w-full h-full object-cover dynamic-logo" onerror="this.src='/music/assets/logo.svg'">`}
                        </div>
                        <div class="min-w-0 flex-1">
                            <div class="font-bold text-sm t-text-main truncate">${song.name}</div>
                            <div class="text-[10px] t-text-muted truncate">${song.singer || ''}</div>
                        </div>
                    </div>
                    <!-- Artist -->
                    <div class="hidden sm:flex sm:col-span-3 md:col-span-3 lg:col-span-2 items-center text-xs t-text-muted overflow-hidden min-w-0">
                        <span class="truncate">${song.singer || ''}</span>
                    </div>
                    <!-- Duration -->
                    <div class="hidden md:flex md:col-span-2 lg:col-span-1 items-center justify-center text-xs font-mono t-text-muted min-w-0 text-center">
                        ${song.interval || '--:--'}
                    </div>
                    <!-- Spacer -->
                    <div class="col-span-4 sm:col-span-1 md:col-span-2 lg:col-span-3"></div>
                </div>
                `;
            }

            return buildNormalSongRowHtml(song, index, { isSelected, isMatched, isCurrentMatch });
        }).join('');

        // After render: init Sortable.js if sort mode is on
        if (sortMode && typeof Sortable !== 'undefined') {
            _bindSortable(listContainer);
        }

        hydrateSongRows(listContainer, displayList);
    }

    // --- Sortable binding (private helper) ---
    function _bindSortable(container) {
        if (sortableInstance) { sortableInstance.destroy(); sortableInstance = null; }
        sortableInstance = Sortable.create(container, {
            animation: 180,
            handle: '.sort-handle',
            ghostClass: 'sort-ghost',
            dragClass: 'sort-drag',
            onEnd: function (evt) {
                const { oldIndex, newIndex } = evt;
                if (oldIndex === newIndex) return;
                // Reorder sortWorkList
                const [moved] = sortWorkList.splice(oldIndex, 1);
                sortWorkList.splice(newIndex, 0, moved);
                // Re-render to update position inputs
                const origList = detailState.list;
                detailState.list = sortWorkList;
                renderDetail();
                detailState.list = origList;
            }
        });
    }

    function isShowAllMode() {
        return typeof settings !== 'undefined' && settings && settings.itemsPerPage === 'all';
    }

    function getConfiguredItemsPerPage() {
        const raw = typeof settings !== 'undefined' && settings ? settings.itemsPerPage : null;
        if (raw === 'all') return 50;
        const parsed = parseInt(raw, 10);
        return Number.isFinite(parsed) && parsed > 0 ? Math.min(100, parsed) : 20;
    }

    function mergeUniqueSongLists(existingList, newItems, fallbackSource) {
        const seen = new Set(existingList.map(item => `${item.source || fallbackSource || ''}:${item.id}`));
        const merged = existingList.slice();
        for (const item of newItems) {
            const key = `${item.source || fallbackSource || ''}:${item.id}`;
            if (!seen.has(key)) {
                seen.add(key);
                merged.push(item);
            }
        }
        return merged;
    }

    function getTotalPages() {
        if (currentState.isSearch && currentState.source === 'all' && currentState.searchTotalPages > 0) {
            return currentState.searchTotalPages;
        }
        return Math.max(1, Math.ceil((currentState.total || currentState.list.length) / currentState.limit));
    }

    function updatePaginationUI(loadingMore = false) {
        const totalPages = getTotalPages();
        const totalCount = currentState.total || currentState.list.length;
        const showAll = isShowAllMode();
        const firstBtn = document.getElementById('btn-songlist-first');
        const prevBtn = document.getElementById('btn-songlist-prev');
        const jumpContainer = document.getElementById('songlist-page-jump-container');
        const nextBtn = document.getElementById('btn-songlist-next');
        const lastBtn = document.getElementById('btn-songlist-last');
        const pageInfoEl = document.getElementById('songlist-page-info');

        if (showAll) {
            if (firstBtn) firstBtn.classList?.add('hidden');
            if (prevBtn) prevBtn.classList?.add('hidden');
            if (jumpContainer) jumpContainer.classList?.add('hidden');
            if (lastBtn) lastBtn.classList?.add('hidden');
            if (pageInfoEl) {
                const loadedCount = currentState.list.length;
                pageInfoEl.innerText = totalCount > loadedCount
                    ? `已加载 ${loadedCount} / ${totalCount} 个（全部显示）`
                    : `已加载 ${loadedCount} 个（全部显示）`;
            }
            if (nextBtn) {
                const hasMore = currentState.page < totalPages;
                nextBtn.classList?.remove('hidden');
                nextBtn.disabled = loadingMore || !hasMore;
                nextBtn.innerHTML = loadingMore
                    ? '<i class="fas fa-spinner fa-spin text-[10px]"></i><span>正在加载…</span>'
                    : hasMore
                        ? '<span>加载更多</span><i class="fas fa-chevron-down text-[10px]"></i>'
                        : '<span>已加载全部可用结果</span>';
            }
            return;
        }

        if (firstBtn) {
            firstBtn.classList?.remove('hidden');
            firstBtn.disabled = currentState.page <= 1;
        }
        if (prevBtn) {
            prevBtn.classList?.remove('hidden');
            prevBtn.disabled = currentState.page <= 1;
        }
        if (jumpContainer) jumpContainer.classList?.remove('hidden');
        if (pageInfoEl) {
            pageInfoEl.innerText = totalCount > 0
                ? `第 ${currentState.page} / ${totalPages} 页 (${totalCount} 个)`
                : `第 ${currentState.page} / ${totalPages} 页`;
        }
        const jumpInput = document.getElementById('songlist-jump-page-input');
        if (jumpInput) {
            jumpInput.max = String(totalPages);
            jumpInput.value = String(currentState.page);
        }
        if (nextBtn) {
            nextBtn.classList?.remove('hidden');
            nextBtn.innerHTML = '<span class="hidden sm:inline">下一页</span><i class="fas fa-chevron-right text-[10px]"></i>';
            nextBtn.disabled = currentState.page >= totalPages;
        }
        if (lastBtn) {
            lastBtn.classList?.remove('hidden');
            lastBtn.disabled = currentState.page >= totalPages;
        }
    }

    // --- Public Methods ---

    return {
        init,
        selectTag: function (id, name) {
            currentState.tagId = id;
            currentState.tagName = name;
            document.getElementById('current-tag-name').innerText = name;
            toggleTagSelector(false);
            loadList(1);
        },
        changeSource: async function () {
            currentState.source = document.getElementById('songlist-source').value;
            syncSourcePillsUI();

            // 保存到缓存
            localStorage.setItem('songlist-source', currentState.source);

            const searchInput = document.getElementById('songlist-search-input');
            if (searchInput) searchInput.value = '';
            currentState.tagId = '';
            currentState.tagName = '全部分类';
            document.getElementById('current-tag-name').innerText = '全部分类';
            currentState.tags = [];
            currentState.sortList = [];
            currentState.sortId = '';
            renderSortTabs();
            await loadTags();
            loadList(1);
        },
        changeSort: function (sort) {
            currentState.sortId = sort;
            renderSortTabs();
            loadList(1);
        },
        changePage: function (delta) {
            return this.goToPage(currentState.page + delta);
        },
        goToPage: function (page) {
            const totalPages = getTotalPages();
            const target = page === 'last' ? totalPages : Math.min(totalPages, Math.max(1, Number(page) || 1));
            if (target === currentState.page) return;
            const showAll = isShowAllMode();
            if (!showAll) {
                document.getElementById('songlist-grid')?.scrollTo({ top: 0, behavior: 'smooth' });
            }
            if (currentState.isSearch && currentState.searchText) {
                return this.search(target, showAll && target > currentState.page);
            }
            return loadList(target);
        },
        jumpToPage: function () {
            const input = document.getElementById('songlist-jump-page-input');
            if (!input) return;
            const totalPages = getTotalPages();
            const raw = parseInt(input.value, 10);
            if (!Number.isFinite(raw) || raw < 1) {
                input.value = String(currentState.page);
                return;
            }
            const target = Math.min(totalPages, Math.max(1, raw));
            input.value = String(target);
            return this.goToPage(target);
        },
        openDetail: function (id, source) {
            if (window.ListSearch) window.ListSearch.resetState();
            loadDetail(id, source);
        },
        closeDetail: function () {
            cleanupDetailStream();
            hideDetailProgress();
            removeSongListScrollListener();
            const detailView = document.getElementById('songlist-detail-view');
            if (detailView) {
                detailView.classList.add('translate-x-full');
                setTimeout(() => {
                    detailView.classList.add('hidden');
                    expandSongListDetailHeader();
                }, 300);
            }
        },
        toggleTagSelector,
        playSong: function (index) {
            const song = detailState.list[index];
            if (typeof window.updatePlaylist === 'function') {
                const listWithSource = detailState.list.map(s => ({ ...s, source: detailState.source }));
                // 单曲点击：加入默认列表 (shouldAddToDefault = true)
                window.updatePlaylist(listWithSource, index, 'songlist', true);
            }
        },
        addSongToPlaylist: function (index) {
            const song = detailState.list[index];
            if (!song || typeof window.openPlaylistAddModalForSongObject !== 'function') return;
            window.openPlaylistAddModalForSongObject({
                ...song,
                source: song.source || detailState.source
            });
        },
        dislikeSong: async function (index) {
            const song = detailState.list[index];
            if (!song) return;
            const songObj = {
                ...song,
                source: song.source || detailState.source
            };
            if (typeof toggleDislikeSong === 'function') {
                await toggleDislikeSong(songObj);
                renderDetail();
            } else if (window.DislikeManager) {
                try {
                    const nowDisliked = await window.DislikeManager.toggleSong(songObj);
                    renderDetail();
                    if (typeof window.showToast === 'function') {
                        window.showToast('success', nowDisliked ? '已加入不喜欢' : '已移出不喜欢');
                    }
                } catch (e) {
                    console.error('[SongList] dislike failed:', e);
                    if (typeof window.showToast === 'function') {
                        window.showToast('error', e.message || '操作失败');
                    }
                }
            }
        },
        playAll: function () {
            if (detailState.list.length === 0) return;
            if (typeof window.updatePlaylist === 'function') {
                const listWithSource = detailState.list.map(s => ({ ...s, source: detailState.source }));
                // 播放全部：不加入默认列表 (shouldAddToDefault = false)
                window.updatePlaylist(listWithSource, 0, 'songlist', false);
                this.closeDetail();
            }
        },
        cancelSearch: cancelSearch,
        returnHome: returnHome,
        search: async function (page = 1, append = false) {
            const text = document.getElementById('songlist-search-input')?.value.trim() || '';
            if (!text) {
                // 搜索框为空时不进行任何操作，不回到主页
                return;
            }

            const targetPage = Math.max(1, parseInt(page, 10) || 1);
            const isSameSearch = currentState.isSearch && currentState.searchText === text;
            const shouldAppend = Boolean(append && isSameSearch && targetPage > 1);
            const previousList = shouldAppend ? currentState.list.slice() : [];
            const gridEl = document.getElementById('songlist-grid');
            const savedScrollTop = shouldAppend && gridEl ? gridEl.scrollTop : 0;

            currentState.isSearch = true;
            currentState.searchText = text;
            currentState.page = targetPage;
            if (!isSameSearch) {
                currentState.total = 0;
                currentState.searchTotalPages = 0;
                currentState.searchSourceTotals = {};
            }

            if (activeSearchAbortController) {
                activeSearchAbortController.abort();
            }
            const currentController = new AbortController();
            activeSearchAbortController = currentController;
            const isCurrent = () => activeSearchAbortController === currentController && !currentController.signal.aborted;

            const container = document.getElementById('songlist-container');
            const pagination = document.getElementById('songlist-pagination');
            if (!shouldAppend) {
                container.innerHTML = '<div class="col-span-full py-20 text-center t-text-muted"><i class="fas fa-spinner fa-spin text-4xl mb-4 text-emerald-500"></i><p>正在搜索歌单...</p></div>';
                if (pagination) pagination.classList.add('hidden');
            } else {
                updatePaginationUI(true);
            }

            const source = currentState.source;
            const sources = ['wy', 'tx', 'kg', 'kw', 'mg'];
            const sourceName = typeof getSourceName === 'function' ? getSourceName(source) : source;
            const perPage = getConfiguredItemsPerPage();

            if (source === 'all') {
                setSongListSearchStatus(`已完成 0/${sources.length} 个音源，找到 0 条结果`, true);
            } else {
                setSongListSearchStatus(`正在搜索 ${sourceName} 歌单...`, true);
            }

            const failures = [];
            try {
                if (source === 'all') {
                    let completed = 0;
                    const partial = [];
                    const promises = sources.map(async s => {
                        try {
                            const subController = new AbortController();
                            const abortSub = () => subController.abort();
                            currentController.signal.addEventListener('abort', abortSub, { once: true });
                            if (currentController.signal.aborted) abortSub();
                            const timeoutTimer = setTimeout(abortSub, 15000);

                            let data;
                            try {
                                const res = await fetch(`${API_BASE}/songList/search?source=${s}&text=${encodeURIComponent(text)}&page=${targetPage}&limit=${perPage}`, {
                                    signal: subController.signal
                                });
                                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                                data = await res.json();
                            } finally {
                                clearTimeout(timeoutTimer);
                                currentController.signal.removeEventListener('abort', abortSub);
                            }

                            const items = Array.isArray(data) ? data : (data && Array.isArray(data.list) ? data.list : null);
                            if (!items) throw new Error('音源返回数据异常');
                            const sourceLimit = Number(data && data.limit) || perPage;
                            const reportedSourceTotal = Number(data && data.total) || 0;
                            const prevSourceInfo = currentState.searchSourceTotals[s];
                            const sourceTotal = reportedSourceTotal > 0
                                ? reportedSourceTotal
                                : (isSameSearch && prevSourceInfo ? prevSourceInfo.total : items.length);
                            currentState.searchSourceTotals[s] = { total: sourceTotal, limit: sourceLimit };

                            const tagged = items.map(item => ({ ...item, source: s }));
                            if (!shouldAppend && isCurrent() && tagged.length > 0) {
                                partial.push(...tagged);
                                currentState.list = typeof window.sortSearchResults === 'function'
                                    ? window.sortSearchResults(partial, text, false)
                                    : [...partial];
                                currentState.total = currentState.list.length;
                                renderList();
                            }
                            return tagged;
                        } catch (e) {
                            failures.push(s);
                            return [];
                        } finally {
                            completed++;
                            if (isCurrent()) {
                                setSongListSearchStatus(`已完成 ${completed}/${sources.length} 个音源，找到 ${partial.length} 条结果`, true);
                            }
                        }
                    });

                    const results = await Promise.all(promises);
                    if (!isCurrent()) return;

                    if (failures.length === sources.length) {
                        throw new Error('所有音源请求失败或超时，请重试或切换音源');
                    }

                    const flatList = results.flat();
                    const sortedBatch = typeof window.sortSearchResults === 'function'
                        ? window.sortSearchResults(flatList, text, false)
                        : flatList;
                    currentState.list = shouldAppend
                        ? mergeUniqueSongLists(previousList, sortedBatch)
                        : sortedBatch;
                    const sourceEntries = Object.values(currentState.searchSourceTotals);
                    const sumTotal = sourceEntries.reduce((acc, entry) => acc + (entry.total || 0), 0);
                    const maxPages = sourceEntries.reduce((max, entry) => {
                        const pages = Math.max(1, Math.ceil((entry.total || 0) / (entry.limit || perPage)));
                        return Math.max(max, pages);
                    }, 1);
                    currentState.limit = perPage;
                    currentState.total = sumTotal || currentState.list.length;
                    currentState.searchTotalPages = maxPages;
                    renderList();
                    if (shouldAppend && gridEl) gridEl.scrollTop = savedScrollTop;

                    const totalCount = currentState.total;
                    const successCount = sources.length - failures.length;
                    let completionMsg = '';
                    if (failures.length === 0) {
                        completionMsg = `全部 ${sources.length}/${sources.length} 个音源成功，找到 ${totalCount} 条结果`;
                    } else {
                        const failedNames = failures.map(s => (typeof getSourceName === 'function' ? getSourceName(s) : s)).join('、');
                        completionMsg = `已完成 ${successCount}/${sources.length} 个音源，找到 ${totalCount} 条结果，${failedNames}源失败`;
                    }
                    setSongListSearchStatus(completionMsg, false);
                } else {
                    const subController = new AbortController();
                    const abortSub = () => subController.abort();
                    currentController.signal.addEventListener('abort', abortSub, { once: true });
                    if (currentController.signal.aborted) abortSub();
                    const timeoutTimer = setTimeout(abortSub, 15000);

                    let data;
                    try {
                        const url = `${API_BASE}/songList/search?source=${source}&text=${encodeURIComponent(text)}&page=${targetPage}&limit=${perPage}`;
                        const res = await fetch(url, { signal: subController.signal });
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        data = await res.json();
                    } finally {
                        clearTimeout(timeoutTimer);
                        currentController.signal.removeEventListener('abort', abortSub);
                    }

                    if (!isCurrent()) return;
                    const nextItems = (data.list || []).map(item => ({ ...item, source: item.source || source }));
                    currentState.list = shouldAppend
                        ? mergeUniqueSongLists(previousList, nextItems, source)
                        : nextItems;
                    currentState.limit = Number(data.limit) || perPage;
                    const reportedTotal = Number(data.total) || 0;
                    currentState.total = reportedTotal > 0
                        ? reportedTotal
                        : (isSameSearch && currentState.total > 0 ? currentState.total : currentState.list.length);
                    currentState.searchTotalPages = 0;
                    renderList();
                    if (shouldAppend && gridEl) gridEl.scrollTop = savedScrollTop;
                    setSongListSearchStatus(`找到 ${currentState.total} 条结果`, false);
                }
                updatePaginationUI();
                if (pagination) pagination.classList.toggle('hidden', currentState.list.length === 0);
            } catch (e) {
                if (!isCurrent()) return;
                console.error('[SongList] Search failed:', e);
                setSongListSearchStatus(e.message || '搜索失败，请重试或切换音源', false);
                const hasExistingCards = container.querySelector('.group, .cursor-pointer');
                if (!hasExistingCards) {
                    container.innerHTML = typeof window.renderErrorState === 'function'
                        ? window.renderErrorState({
                            title: '搜索歌单失败',
                            subtitle: '请检查网络连接或稍后重试',
                            retryOnClick: `window.SongListManager.search(${targetPage})`,
                            wrapperClass: 'col-span-full py-16'
                        })
                        : `<div class="col-span-full py-20 text-center text-red-500">搜索失败: ${escapeHtml(e.message)}</div>`;
                }
            }
        },
        handleRowClick: function (index) {
            if (window.batchMode) {
                const song = detailState.list[index];
                const id = String(song.id);
                const isChecked = !window.selectedItems.has(id);
                window.handleBatchSelect(id, isChecked);
            } else {
                this.playSong(index);
            }
        },
        renderDetail: renderDetail,
        openExternalListModal: function () {
            toggleExternalListModal(true);
        },
        closeExternalListModal: function () {
            toggleExternalListModal(false);
        },
        handleOpenExternalList: function () {
            const source = document.getElementById('external-list-source').value;
            const input = document.getElementById('external-list-input').value.trim();
            if (!input) {
                if (window.showToast) window.showToast('info', '请输入歌单链接或 ID');
                return;
            }
            this.openDetail(input, source);
            this.closeExternalListModal();
            // Clear input for next time
            document.getElementById('external-list-input').value = '';
        },
        getCurrentDetail: function () {
            return {
                id: detailState.id,
                source: detailState.source,
                info: detailState.info,
                list: detailState.list
            };
        },
        onExternalSourceChange: function () {
            const source = document.getElementById('external-list-source').value;
            const entry = document.getElementById('tx-user-playlist-entry');
            if (source === 'tx') {
                entry.classList.remove('hidden');
            } else {
                entry.classList.add('hidden');
            }
        },
        openQQInputModal: function () {
            toggleQQInputModal(true);
        },
        closeQQInputModal: function () {
            toggleQQInputModal(false);
            document.getElementById('qq-input-field').value = '';
        },
        handleQQSubmit: async function () {
            const uid = document.getElementById('qq-input-field').value.trim();
            if (!uid) {
                if (window.showToast) window.showToast('info', '请输入 QQ 号');
                return;
            }
            this.closeQQInputModal();
            this.closeExternalListModal();

            toggleUserPlaylistModal(true);
            const container = document.getElementById('user-playlist-container');
            const title = document.getElementById('user-playlist-title');
            const subtitle = document.getElementById('user-playlist-subtitle');
            const avatarImg = document.getElementById('user-playlist-avatar');

            title.innerText = '拉取 QQ 歌单';
            subtitle.innerText = `正在拉取用户 ${uid} 的歌单...`;
            avatarImg.classList.add('hidden');
            container.innerHTML = '<div class="flex items-center justify-center py-20"><i class="fas fa-spinner fa-spin text-4xl text-emerald-500"></i></div>';

            try {
                const res = await fetch(`${API_BASE}/songList/userPlaylist?source=tx&uid=${uid}`);
                const data = await res.json();

                if (data.error) throw new Error(data.error);

                title.innerText = `${data.nickname || uid} 的歌单`;
                subtitle.innerText = `共发现 ${data.list.length} 个歌单`;

                if (data.avatar) {
                    avatarImg.src = data.avatar;
                    avatarImg.classList.remove('hidden');
                }

                if (data.list.length === 0) {
                    container.innerHTML = '<div class="text-center py-10 t-text-muted">未找到公开歌单</div>';
                    return;
                }

                container.innerHTML = data.list.map(item => `
                    <div class="flex items-center gap-4 p-3 rounded-xl hover:t-bg-main transition-all cursor-pointer group"
                         onclick="window.SongListManager.selectUserPlaylist(${jsArg(item.id)})">
                        <div class="relative flex-shrink-0">
                            ${window.CoverPlaceholder?.renderImg
                                ? window.CoverPlaceholder.renderImg({ src: item.img, title: item.name, width: 120, height: 120, compact: true, className: 'w-12 h-12 rounded-lg object-cover shadow-sm group-hover:scale-105 transition-transform' })
                                : `<img src="${escapeHtml(item.img || '/music/assets/logo.svg')}" class="w-12 h-12 rounded-lg object-cover shadow-sm group-hover:scale-105 transition-transform">`}
                        </div>
                        <div class="flex-1 min-w-0">
                            <h4 class="text-sm font-bold t-text-main truncate">${escapeHtml(item.name)}</h4>
                            <p class="text-xs t-text-muted mt-1 uppercase tracking-tighter">
                                ${escapeHtml(item.total || 0)} 首 · ${escapeHtml(item.play_count || 0)} 次播放 · <span class="text-emerald-500/80">tid:${escapeHtml(item.id)}</span>
                            </p>
                        </div>
                        <i class="fas fa-chevron-right text-gray-300 text-xs transition-transform group-hover:translate-x-1"></i>
                    </div>
                `).join('');
            } catch (e) {
                console.error('[UserPlaylist] Load failed:', e);
                container.innerHTML = typeof window.renderErrorState === 'function'
                    ? window.renderErrorState({
                        title: '获取用户歌单失败',
                        subtitle: '请检查网络连接或稍后重试',
                        retryOnClick: 'window.SongListManager.handleQQSubmit()',
                        wrapperClass: 'py-12'
                    })
                    : `<div class="text-center py-10 text-red-500">加载失败: ${escapeHtml(e.message)}</div>`;
                subtitle.innerText = '加载失败';
            }
        },
        selectUserPlaylist: function (id) {
            this.openDetail(id, 'tx');
            this.closeUserPlaylistModal();
        },
        closeUserPlaylistModal: function () {
            toggleUserPlaylistModal(false);
        },

        // ---- Sort Mode ----
        toggleSortMode: function (force) {
            const enter = force !== undefined ? !!force : !sortMode;

            // Can only sort if viewing a local user list
            if (enter) {
                const listId = typeof getCurrentActiveListId === 'function' ? getCurrentActiveListId() : null;
                if (!listId) {
                    if (window.showToast) window.showToast('info', '请在我的收藏中打开一个歌单再使用排序功能');
                    return;
                }
                // Disable during batch mode
                if (window.batchMode) {
                    if (window.showToast) window.showToast('info', '请先退出批量模式');
                    return;
                }
            }

            sortMode = enter;
            // Init working copy from current displayed list
            if (enter) {
                sortWorkList = [...detailState.list];
            } else {
                // Destroy sortable
                if (sortableInstance) { sortableInstance.destroy(); sortableInstance = null; }
                sortWorkList = [];
            }

            // Toggle toolbar
            const toolbar = document.getElementById('sl-sort-toolbar');
            const hashBtn = document.getElementById('sl-sort-hash-btn');
            if (toolbar) toolbar.classList.toggle('hidden', !enter);
            if (hashBtn) {
                if (enter) {
                    hashBtn.classList.add('text-violet-500', 'font-bold');
                    hashBtn.classList.remove('text-gray-400');
                } else {
                    hashBtn.classList.remove('text-violet-500', 'font-bold');
                    hashBtn.classList.add('text-gray-400');
                }
            }

            // Hide other toolbars when entering sort mode
            if (enter) {
                const batchToolbar = document.getElementById('sl-batch-toolbar');
                if (batchToolbar) batchToolbar.classList.add('hidden');
                const searchBar = document.getElementById('sl-local-search-bar');
                if (searchBar) searchBar.classList.add('hidden');
            }

            // Re-render list in sort/normal mode
            // Temporarily swap detailState.list to sortWorkList for render
            const origList = detailState.list;
            if (enter) detailState.list = sortWorkList;
            renderDetail();
            if (enter) detailState.list = origList;
        },

        moveSongToPosition: function (inputEl, rawValue) {
            const targetPos = parseInt(rawValue, 10);
            if (isNaN(targetPos)) return;
            const songId = inputEl.dataset.songId;
            const clampedPos = Math.max(1, Math.min(sortWorkList.length, targetPos));

            const fromIdx = sortWorkList.findIndex(s => String(s.id) === songId);
            if (fromIdx === -1) return;

            const [removed] = sortWorkList.splice(fromIdx, 1);
            sortWorkList.splice(clampedPos - 1, 0, removed);

            // Re-render sort list
            const origList = detailState.list;
            detailState.list = sortWorkList;
            renderDetail();
            detailState.list = origList;

            // Scroll moved item into view
            requestAnimationFrame(() => {
                const listContainer = document.getElementById('sl-detail-list');
                const rows = listContainer ? listContainer.querySelectorAll('.sort-row') : [];
                const targetRow = rows[clampedPos - 1];
                if (targetRow) targetRow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            });
        },

        saveSortOrder: async function () {
            const listId = typeof getCurrentActiveListId === 'function' ? getCurrentActiveListId() : null;
            if (!listId || sortWorkList.length === 0) {
                if (window.showToast) window.showToast('info', '无法确定当前歌单');
                return;
            }

            const saveBtn = document.getElementById('sl-sort-save-btn');
            if (saveBtn) { saveBtn.disabled = true; saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i><span class="hidden sm:inline">保存中...</span>'; }

            try {
                const authHeaders = typeof getUserAuthHeaders === 'function' ? getUserAuthHeaders() : {};
                const orderedSongIds = sortWorkList.map(s => String(s.id));

                const send = () => fetch('/api/music/user/list/reorder', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...authHeaders },
                    body: JSON.stringify({ listId, orderedSongIds })
                });

                let res = await send();
                if (res.status === 401 && typeof ensureUserAuthToken === 'function') {
                    const refreshed = await ensureUserAuthToken({ force: true });
                    if (refreshed) res = await send();
                }

                if (!res.ok) {
                    const errText = await res.text();
                    throw new Error(errText || '保存失败');
                }

                // Apply new order to detailState.list
                detailState.list = [...sortWorkList];
                window.viewingPlaylist = detailState.list;

                if (window.showToast) window.showToast('success', '排序已保存');

                // Reload sidebar counts
                if (typeof renderMyLists === 'function' && typeof currentListData !== 'undefined' && currentListData) {
                    const data = await window.SyncManager.sync().catch(() => null);
                    if (data) {
                        currentListData = data;
                        renderMyLists(data);
                    }
                }

                // Exit sort mode
                this.toggleSortMode(false);

            } catch (e) {
                console.error('[SortOrder] Save failed:', e);
                if (window.showToast) window.showToast('error', '保存失败: ' + e.message);
            } finally {
                if (saveBtn) { saveBtn.disabled = false; saveBtn.innerHTML = '<i class="fas fa-save"></i><span class="hidden sm:inline">保存排序</span>'; }
            }
        },
        pickSource: function (src) {
            const sel = document.getElementById('songlist-source');
            if (sel) sel.value = src;
            this.changeSource();
        },
        cycleSpotlight: function () {
            spotlightIdx++;
            renderSpotlight();
        },
        toggleViewMode,
        retryList: function () {
            if (currentState.isSearch && currentState.searchText) {
                this.search(currentState.page);
            } else {
                loadList(currentState.page);
            }
        },
        retryDetail: function () {
            if (detailState.id) {
                loadDetail(detailState.id, detailState.source, 1);
            }
        },
        getViewMode: function () {
            return currentState.viewMode;
        }
    };
})();

// Global proxies for HTML onclick attributes
function toggleTagSelector() { window.SongListManager.toggleTagSelector(); }
function changeSongListSource() { window.SongListManager.changeSource(); }
function changeSongListSort(sort) { window.SongListManager.changeSort(sort); }
function changeSongListPage(delta) { window.SongListManager.changePage(delta); }
function toggleSongListViewMode() { window.SongListManager.toggleViewMode(); }

function closeSongListDetail() { window.SongListManager.closeDetail(); }
function playAllInSongList() { window.SongListManager.playAll(); }
function handleSongListSearchKeyPress(e) { if (e.key === 'Enter') window.SongListManager.search(); }
function openExternalListModal() { window.SongListManager.openExternalListModal(); }
function closeExternalListModal() { window.SongListManager.closeExternalListModal(); }
function handleOpenExternalList() { window.SongListManager.handleOpenExternalList(); }
function onExternalSourceChange() { window.SongListManager.onExternalSourceChange(); }
function openQQInputModal() { window.SongListManager.openQQInputModal(); }
function closeQQInputModal() { window.SongListManager.closeQQInputModal(); }
function handleQQSubmit() { window.SongListManager.handleQQSubmit(); }
function closeUserPlaylistModal() { window.SongListManager.closeUserPlaylistModal(); }

function toggleSongListDesc() {
    const descEl = document.getElementById('sl-detail-desc');
    const descBtn = document.getElementById('sl-detail-desc-btn');
    if (!descEl || !descBtn) return;

    const isExpanded = descEl.dataset.expanded === 'true';
    if (isExpanded) {
        descEl.classList.add('line-clamp-2', 'md:line-clamp-3');
        descEl.dataset.expanded = 'false';
        descBtn.innerHTML = '展开全部 <i class="fas fa-chevron-down text-[10px] ml-0.5"></i>';
    } else {
        descEl.classList.remove('line-clamp-2', 'md:line-clamp-3');
        descEl.dataset.expanded = 'true';
        descBtn.innerHTML = '收起 <i class="fas fa-chevron-up text-[10px] ml-0.5"></i>';
    }
}

// Helper for formatting large numbers
function formatPlayCount(count) {
    if (!count) return '0';
    if (count > 100000000) return (count / 100000000).toFixed(1) + '亿';
    if (count > 10000) return (count / 10000).toFixed(1) + '万';
    return count;
}

/**
 * Toggle the visibility of the song list detail header (cover, description, etc.)
 */
let slScrollRaf = null;
let slMiniBarHideTimeout = null;
let slMobileMinimizeTimeout = null;
const slActivePlaylistTouches = new Set();
const songListPageScroll = window.matchMedia('(max-width: 1024px)');
const mobilePlaylistCollapseThreshold = 35;
const mobilePlaylistTopInset = 8; // Keep in sync with the scroll-back space in app.css.

function getSongListDetailScroller() {
    return document.getElementById(songListPageScroll.matches ? 'sl-detail-scroll' : 'sl-detail-list');
}

function updateSlMiniExpandButton(st) {
    const btn = document.getElementById('sl-mini-expand-btn');
    if (!btn) return;
    const atTop = st <= 20;
    btn.title = atTop ? '展开歌单详情卡片' : '回到列表顶部';
    const iconEl = btn.querySelector('i');
    const textEl = btn.querySelector('span');
    if (iconEl) iconEl.className = atTop ? 'fas fa-chevron-down text-[10px]' : 'fas fa-arrow-up text-[10px]';
    if (textEl) textEl.textContent = atTop ? '展开' : '顶部';
}

function handleSongListMiniExpandClick() {
    const listContainer = getSongListDetailScroller();
    const st = listContainer ? listContainer.scrollTop : 0;
    if (st > 20) {
        listContainer.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
        expandSongListDetailHeader();
    }
}
window.handleSongListMiniExpandClick = handleSongListMiniExpandClick;

function handleSongListScrollEvent(event) {
    const scroller = event.currentTarget;
    if (slScrollRaf || scroller !== getSongListDetailScroller()) return;
    slScrollRaf = requestAnimationFrame(() => {
        slScrollRaf = null;
        if (scroller !== getSongListDetailScroller()) return;
        const scrollTop = scroller.scrollTop;
        if (songListPageScroll.matches) {
            const miniBar = document.getElementById('sl-mini-bar');
            const header = document.getElementById('sl-detail-header');
            const isCompact = miniBar?.classList.contains('sl-mini-scroll');
            if (isCompact || header?.classList.contains('sl-hero-collapsed')) {
                updateSlMiniExpandButton(scrollTop);
            }
            if (isCompact) {
                if (scrollTop <= 1) updateMobileSongListMiniBar();
            } else {
                scheduleMobilePlaylistMinimize(scroller);
            }
            return;
        }
        updateSlMiniExpandButton(scrollTop);
        if (scrollTop > 35) collapseSongListDetailHeader();
    });
}

function scheduleMobilePlaylistMinimize(scroller) {
    clearTimeout(slMobileMinimizeTimeout);
    const scrollTop = scroller.scrollTop;
    if (slActivePlaylistTouches.size || !songListPageScroll.matches ||
        scrollTop <= mobilePlaylistCollapseThreshold ||
        document.getElementById('sl-mini-bar')?.classList.contains('sl-mini-scroll')) return;

    slMobileMinimizeTimeout = setTimeout(() => {
        if (!slActivePlaylistTouches.size && scroller.scrollTop === scrollTop) {
            updateMobileSongListMiniBar(scrollTop);
        }
    }, 120);
}

function handleSongListTouchStart(event) {
    for (const touch of Array.from(event.changedTouches)) slActivePlaylistTouches.add(touch.identifier);
    clearTimeout(slMobileMinimizeTimeout);
}

function handleSongListTouchEnd(event) {
    for (const touch of Array.from(event.changedTouches)) slActivePlaylistTouches.delete(touch.identifier);
    scheduleMobilePlaylistMinimize(event.currentTarget);
}

function updateMobileSongListMiniBar(scrollTop = 0) {
    const miniBar = document.getElementById('sl-mini-bar');
    const header = document.getElementById('sl-detail-header');
    if (!miniBar || !header || header.classList.contains('sl-hero-collapsed')) return;
    const shown = miniBar.classList.contains('sl-mini-scroll');
    const show = scrollTop > mobilePlaylistCollapseThreshold;
    if (show === shown) return;
    if (slMiniBarHideTimeout) {
        clearTimeout(slMiniBarHideTimeout);
        slMiniBarHideTimeout = null;
    }
    miniBar.classList.toggle('sl-mini-scroll', show);
    miniBar.classList.toggle('hidden', !show);
    for (const token of ['opacity-0', '-translate-y-2', 'pointer-events-none']) {
        miniBar.classList.toggle(token, !show);
    }
    for (const token of ['opacity-100', 'translate-y-0', 'pointer-events-auto']) {
        miniBar.classList.toggle(token, show);
    }
    updateSlMiniExpandButton(0);
    if (show) {
        document.getElementById('sl-detail-scroll')?.scrollTo({ top: mobilePlaylistTopInset, behavior: 'instant' });
    }
}

function collapseSongListDetailHeader() {
    clearTimeout(slMobileMinimizeTimeout);
    if (slMiniBarHideTimeout) {
        clearTimeout(slMiniBarHideTimeout);
        slMiniBarHideTimeout = null;
    }
    const header = document.getElementById('sl-detail-header');
    const miniBar = document.getElementById('sl-mini-bar');
    if (header && !header.classList.contains('sl-hero-collapsed')) {
        if (songListPageScroll.matches) {
            // An expanded mobile header has no fixed height. Measure it for the collapse transition.
            header.style.maxHeight = `${header.getBoundingClientRect().height}px`;
            void header.offsetHeight;
        }
        header.classList.add('sl-hero-collapsed');
        header.style.maxHeight = '0px';
        header.style.opacity = '0';
        header.style.overflow = 'hidden';
        header.style.transform = 'translateY(-10px)';
        header.style.pointerEvents = 'none';
    }
    if (miniBar) {
        miniBar.classList.remove('sl-mini-scroll');
        miniBar.classList.remove('hidden');
        requestAnimationFrame(() => {
            miniBar.classList.remove('opacity-0', '-translate-y-2', 'pointer-events-none');
            miniBar.classList.add('opacity-100', 'translate-y-0', 'pointer-events-auto');
        });
    }
}
window.collapseSongListDetailHeader = collapseSongListDetailHeader;

function expandSongListDetailHeader(behavior = 'smooth') {
    clearTimeout(slMobileMinimizeTimeout);
    const header = document.getElementById('sl-detail-header');
    const miniBar = document.getElementById('sl-mini-bar');
    const listContainer = getSongListDetailScroller();

    if (slMiniBarHideTimeout) {
        clearTimeout(slMiniBarHideTimeout);
        slMiniBarHideTimeout = null;
    }

    if (header) {
        header.classList.remove('sl-hero-collapsed');
        header.style.maxHeight = '';
        header.style.opacity = '1';
        header.style.overflow = '';
        header.style.transform = 'translateY(0)';
        header.style.pointerEvents = 'auto';
    }

    if (miniBar?.classList.contains('sl-mini-scroll')) {
        updateMobileSongListMiniBar();
    } else if (miniBar && !miniBar.classList.contains('opacity-0')) {
        miniBar.classList.add('opacity-0', '-translate-y-2', 'pointer-events-none');
        miniBar.classList.remove('opacity-100', 'translate-y-0', 'pointer-events-auto');
        slMiniBarHideTimeout = setTimeout(() => {
            if (miniBar.classList.contains('opacity-0')) {
                miniBar.classList.add('hidden');
            }
        }, 300);
    }

    if (listContainer) {
        listContainer.scrollTo({ top: 0, behavior });
    }
}
window.expandSongListDetailHeader = expandSongListDetailHeader;

function initSongListScrollListener() {
    for (const id of ['sl-detail-scroll', 'sl-detail-list']) {
        document.getElementById(id)?.addEventListener('scroll', handleSongListScrollEvent, { passive: true });
    }
    const scroller = document.getElementById('sl-detail-scroll');
    scroller?.addEventListener('touchstart', handleSongListTouchStart, { passive: true });
    scroller?.addEventListener('touchend', handleSongListTouchEnd, { passive: true });
    scroller?.addEventListener('touchcancel', handleSongListTouchEnd, { passive: true });
    songListPageScroll?.addEventListener?.('change', resetMobileSongListMiniBar);
}

function resetMobileSongListMiniBar() {
    clearTimeout(slMobileMinimizeTimeout);
    if (!songListPageScroll.matches) updateMobileSongListMiniBar();
}

function removeSongListScrollListener() {
    clearTimeout(slMobileMinimizeTimeout);
    slActivePlaylistTouches.clear();
    if (slMiniBarHideTimeout) {
        clearTimeout(slMiniBarHideTimeout);
        slMiniBarHideTimeout = null;
    }
    if (slScrollRaf !== null) {
        cancelAnimationFrame(slScrollRaf);
        slScrollRaf = null;
    }
    for (const id of ['sl-detail-scroll', 'sl-detail-list']) {
        document.getElementById(id)?.removeEventListener('scroll', handleSongListScrollEvent);
    }
    const scroller = document.getElementById('sl-detail-scroll');
    scroller?.removeEventListener('touchstart', handleSongListTouchStart);
    scroller?.removeEventListener('touchend', handleSongListTouchEnd);
    scroller?.removeEventListener('touchcancel', handleSongListTouchEnd);
    songListPageScroll?.removeEventListener?.('change', resetMobileSongListMiniBar);
    const miniBar = document.getElementById('sl-mini-bar');
    if (miniBar) {
        miniBar.classList.remove('sl-mini-scroll');
        miniBar.classList.add('hidden', 'opacity-0', '-translate-y-2', 'pointer-events-none');
        miniBar.classList.remove('opacity-100', 'translate-y-0', 'pointer-events-auto');
    }
}

function toggleSlDetailHeader() {
    const header = document.getElementById('sl-detail-header');
    if (!header) return;
    if (header.classList.contains('sl-hero-collapsed')) {
        expandSongListDetailHeader();
    } else {
        collapseSongListDetailHeader();
    }
}
window.toggleSlDetailHeader = toggleSlDetailHeader;

function isSongListFavorited(id, source) {
    if (!id) return false;
    const activeListData = (typeof isUserLoggedIn === 'function' && isUserLoggedIn())
        ? (window.myPersonalListData || window.currentListData)
        : window.currentListData;
    if (!activeListData || !activeListData.userList) return false;
    return activeListData.userList.some(l =>
        (String(l.sourceListId) === String(id) || String(l.id) === String(id)) &&
        (!source || l.source === source)
    );
}
window.isSongListFavorited = isSongListFavorited;

function updateSongListFavButtons(favd) {
    // 1. Header absolute top-right heart button
    const headerFavBtn = document.getElementById('sl-header-fav-btn');
    if (headerFavBtn) {
        headerFavBtn.className = `absolute top-2 right-4 md:top-4 md:right-6 w-8 h-8 md:w-10 md:h-10 flex items-center justify-center rounded-full transition-all z-30 shadow-sm active:scale-90 ${favd ? 'bg-rose-500 text-white shadow-md shadow-rose-500/20' : 'bg-black/10 hover:bg-black/20 dark:bg-white/10 dark:hover:bg-white/20 t-text-main'}`;
        headerFavBtn.title = favd ? '取消收藏' : '收藏歌单';
        const icon = headerFavBtn.querySelector('i');
        if (icon) icon.className = 'fas fa-heart';
    }

    // 2. Toolbar collect button
    const collectBtn = document.getElementById('sl-detail-collect');
    const collectText = document.getElementById('sl-detail-collect-text');
    const collectIcon = collectBtn?.querySelector('i');
    if (collectBtn) {
        if (favd) {
            collectBtn.className = 'px-3.5 py-2 rounded-xl border border-rose-500 bg-rose-500 text-white font-medium text-xs md:text-sm flex items-center gap-2 transition-all shadow-md shadow-rose-500/20 active:scale-95';
            if (collectIcon) collectIcon.className = 'fas fa-heart text-white';
            if (collectText) collectText.textContent = '已收藏';
            collectBtn.title = '取消收藏';
        } else {
            collectBtn.className = 'px-3.5 py-2 rounded-xl border t-border-main t-bg-main hover:t-bg-track t-text-main font-medium text-xs md:text-sm flex items-center gap-2 transition-all shadow-sm active:scale-95';
            if (collectIcon) collectIcon.className = 'fas fa-heart text-rose-500';
            if (collectText) collectText.textContent = '收藏歌单';
            collectBtn.title = '收藏歌单';
        }
    }

    // 3. Mini bar favorite button
    const miniFavBtn = document.getElementById('sl-mini-fav-btn');
    const miniIcon = miniFavBtn?.querySelector('i');
    if (miniFavBtn) {
        if (favd) {
            miniFavBtn.className = 'w-7 h-7 md:w-8 md:h-8 rounded-lg border border-rose-500 bg-rose-500 text-white flex items-center justify-center transition-all shadow-sm active:scale-95 shadow-rose-500/20';
            if (miniIcon) miniIcon.className = 'fas fa-heart text-xs text-white';
            miniFavBtn.title = '取消收藏';
        } else {
            miniFavBtn.className = 'w-7 h-7 md:w-8 md:h-8 rounded-lg border t-border-main t-bg-main hover:t-bg-track text-rose-500 flex items-center justify-center transition-all shadow-sm active:scale-95';
            if (miniIcon) miniIcon.className = 'fas fa-heart text-xs text-rose-500';
            miniFavBtn.title = '收藏歌单';
        }
    }
}
window.updateSongListFavButtons = updateSongListFavButtons;
