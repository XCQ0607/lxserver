// 现代化多源「发现」页面管理器
window.DiscoverManager = (function () {
    const exploreSeq = { songs: 0, playlists: 0, albums: 0, mvs: 0, artists: 0, podcasts: 0 };
    const state = {
        loaded: false,
        loading: false,
        loadingSections: new Set(),
        overview: null,
        warnings: [],
        subTab: 'overview',
        bannerIndex: 0,
        bannerTimer: null,
        bannerPaused: false,
        songFilter: 'all',
        songMergeEnabled: (() => { try { return (localStorage.getItem('lx_discover_merge') ?? '1') !== '0'; } catch (_) { return true; } })(),
        _renderedArtists: [],
        _renderedAlbums: [],
        manualSongSource: new Map(),
        sceneFilter: 'all',
        playlistFilter: 'all',
        albumFilter: 'all',
        artistFilter: 'all',
        mvFilter: 'all',
        toplistFilter: 'all',
        toplistPreviewLoading: new Set(),
        toplistPreviewAttempted: new Set(),
        hqTag: '全部',
        txTagId: null,
        mgTagId: null,
        podcastCateId: null,
        albumArea: 'ALL',
        artistArea: 7,
        artistType: -1,
        artistInitial: -1,
        mvArea: '',
        mvSource: 'all',
        mvChannel: 'first',
        podcastType: 'hot',
        podcastsPage: 1,
        podcastsLoadingMore: false,
        qishuiPref: 'familiar',
        hideUnconverted: (() => { try { return (localStorage.getItem('lx_discover_hide_unconverted') ?? '1') !== '0'; } catch (_) { return true; } })(),
        qishuiProfile: { enabled: false, mode: 'anonymous', reportPreference: false },
        radarMode: 'auto',
        radarSongs: [],
        radarSeeds: [],
        radarExcludeIds: [],
        customPlaylistSeeds: [],
        customSongSeeds: [],
        seedPickerTab: 'playlist',
        seedPickerDraft: [],
        seedPickerSearchResults: [],
        seedPickerSearching: false,
        radarLoading: false,
        radarLoadingMore: false,
        activeScene: null,
        sceneSongs: [],
        scenePage: 1,
        sceneLoading: false,
        sceneLoadingMore: false,
        songsPage: 1,
        songsLoadingMore: false,
        playlistsPage: 1,
        playlistsLoadingMore: false,
        albumsPage: 1,
        albumsLoadingMore: false,
        artistsPage: 1,
        artistsLoadingMore: false,
        mvsPage: 1,
        mvsLoadingMore: false,
        toplistsLimit: 12,
        modalPlaylist: null,
        modalSongs: [],
        modalContext: null,
        activePlaybackRadio: null,
        qishuiHub: {
            tab: 'roam',
            songs: [],
            playlists: [],
            activePlaylist: null,
            cursor: '',
            searchCursor: 0,
            hasMore: false,
            loading: false,
            loadingMore: false,
            page: 1,
            pageSize: (() => { try { return localStorage.getItem('lx_qishui_page_size') || '50'; } catch (_) { return '50'; } })(),
            title: '汽水私人漫游',
            loadedKey: '',
            filterOpen: false,
            filters: {
                keyword: '',
                status: new Set(),
                source: new Set(),
                sortBy: 'default',
                sortOrder: 'asc',
            },
        },
    };

    const SOURCE_NAMES = {
        tx: 'QQ',
        wy: '网易云',
        kg: '酷狗',
        kw: '酷我',
        mg: '咪咕',
        apple: 'Apple',
        deezer: 'Deezer',
        qishui: '汽水',
        ytm: 'YT Music',
        listenbrainz: 'ListenBrainz',
        bili: 'B站',
    };

    const SOURCE_BADGES = {
        tx: 't-badge-green border-green-200 dark:border-emerald-500/30',
        wy: 't-badge-red border-red-200 dark:border-red-500/30',
        kg: 't-badge-blue border-blue-200 dark:border-blue-500/30',
        kw: 't-badge-yellow border-yellow-200 dark:border-yellow-500/30',
        mg: 't-badge-pink border-pink-200 dark:border-pink-500/30',
        apple: 't-badge-slate border-slate-300 dark:border-slate-500/30',
        deezer: 't-badge-purple border-purple-200 dark:border-purple-500/30',
        qishui: 't-badge-cyan border-cyan-200 dark:border-cyan-500/30',
        ytm: 't-badge-orange border-orange-200 dark:border-orange-500/30',
        listenbrainz: 't-badge-amber border-amber-200 dark:border-amber-500/30',
        bili: 't-badge-indigo border-indigo-200 dark:border-indigo-500/30',
    };

    function esc(str) {
        if (typeof window.escapeHtmlText === 'function') return window.escapeHtmlText(str);
        return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function renderSourceTag(source) {
        if (source === 'qishui' || source === 'apple' || source === 'deezer' || source === 'ytm' || source === 'listenbrainz' || source === 'bili') {
            return `<span class="song-tag ${SOURCE_BADGES[source]}">${esc(SOURCE_NAMES[source] || source)}</span>`;
        }
        if (typeof window.getSourceTag === 'function') {
            return window.getSourceTag(source);
        }
        return `<span class="song-tag t-bg-main t-text-muted t-border-main">${esc(SOURCE_NAMES[source] || source)}</span>`;
    }

    function renderDiscoverError(title, retryOnClick, wrapperClass = 'col-span-full py-12') {
        if (typeof window.renderErrorState === 'function') {
            return window.renderErrorState({
                title,
                subtitle: '请检查网络连接或稍后重试',
                retryOnClick,
                wrapperClass,
            });
        }
        return `<div class="${wrapperClass} text-center text-red-500 text-sm">${esc(title)}</div>`;
    }

    function songKey(s) {
        return String(s?.id || `${s?.name || ''}::${s?.singer || ''}`);
    }

    function dedupeAppend(target, incoming) {
        const seen = new Set(target.map(songKey));
        const added = [];
        for (const item of incoming || []) {
            if (!item?.name) continue;
            const k = songKey(item);
            if (seen.has(k)) continue;
            seen.add(k);
            target.push(item);
            added.push(item);
        }
        return added;
    }

    function getDiscoverConfig() {
        const s = (typeof settings !== 'undefined' && settings) || window.settings || {};
        return {
            songSources: Array.isArray(s.discoverSongSources) && s.discoverSongSources.length ? s.discoverSongSources : ['kg', 'tx', 'wy', 'qishui'],
            radarSources: Array.isArray(s.discoverRadarSources) && s.discoverRadarSources.length ? s.discoverRadarSources : ['tx', 'wy', 'kg'],
            playlistSources: Array.isArray(s.discoverPlaylistSources) && s.discoverPlaylistSources.length ? s.discoverPlaylistSources : ['tx', 'wy', 'kg', 'kw', 'qishui'],
            albumSources: Array.isArray(s.discoverAlbumSources) && s.discoverAlbumSources.length ? s.discoverAlbumSources : ['wy', 'tx'],
            sceneSources: Array.isArray(s.discoverSceneSources) && s.discoverSceneSources.length ? s.discoverSceneSources : ['qishui', 'tx'],
            artistSources: Array.isArray(s.discoverArtistSources) && s.discoverArtistSources.length ? s.discoverArtistSources : ['wy', 'kw'],
            mvSources: Array.isArray(s.discoverMvSources) && s.discoverMvSources.length ? s.discoverMvSources : ['wy', 'tx', 'kw'],
            toplistSources: Array.isArray(s.discoverToplistSources) && s.discoverToplistSources.length ? s.discoverToplistSources : ['wy', 'tx'],
            podcastSources: Array.isArray(s.discoverPodcastSources) && s.discoverPodcastSources.length ? s.discoverPodcastSources : ['wy', 'kg'],
            appleCountry: s.discoverAppleCountry || 'cn',
            extraModules: Array.isArray(s.discoverExtraModules) && s.discoverExtraModules.length ? s.discoverExtraModules : ['podcasts', 'private', 'artists', 'mvs', 'toplists'],
            convertOrder: Array.isArray(s.discoverConvertOrder) && s.discoverConvertOrder.length ? s.discoverConvertOrder : ['tx', 'wy', 'kw', 'kg', 'mg'],
            autoConvert: s.discoverAutoConvert !== false,
        };
    }

    function authHeaders(extra = {}) {
        const base = typeof window.getUserAuthHeaders === 'function' ? window.getUserAuthHeaders() : {};
        return { ...base, ...extra };
    }

    const PLAYABLE_SOURCES = new Set(['tx', 'wy', 'kg', 'kw', 'mg']);
    let _songUidSeq = 1;
    const _songUidMap = new WeakMap();
    function getSongUid(song) {
        if (!song || typeof song !== 'object') return '';
        let uid = _songUidMap.get(song);
        if (!uid) {
            uid = `ds_${_songUidSeq++}`;
            _songUidMap.set(song, uid);
        }
        return uid;
    }
    function songNeedsConvert(song) {
        if (!song || song._convertFailed || song._convertDone) return false;
        return Boolean(song.needsConvert) || !PLAYABLE_SOURCES.has(song.source);
    }
    function songFailedConvert(song) {
        return Boolean(song && !song._converting && song._convertFailed);
    }

    const PROGRESS_BAR_IDS = {
        qishuiHub: 'qishui-hub-convert-progress',
        scene: 'discover-scene-convert-progress',
        songs: 'discover-songs-convert-progress',
        modal: 'discover-modal-convert-progress',
    };
    const convertTokens = { qishuiHub: 0, scene: 0, songs: 0, modal: 0 };
    const convertHideTimers = {};
    const modalCache = new Map();

    function cancelProgressiveConversion(regionKey) {
        convertTokens[regionKey] = (convertTokens[regionKey] || 0) + 1;
        clearTimeout(convertHideTimers[regionKey]);
        if (regionKey === 'modal' && Array.isArray(state.modalSongs)) {
            for (const s of state.modalSongs) {
                if (s?._converting) delete s._converting;
            }
        }
        const barEl = document.getElementById(PROGRESS_BAR_IDS[regionKey]);
        if (barEl) {
            barEl.classList.add('hidden');
            barEl.innerHTML = '';
        }
        syncRetryFailedButton();
        syncModalActionButtons();
        if (regionKey === 'modal') syncModalActionButtons();
    }

    function updateConvertProgressBar(regionKey, { total, done, ok, fail, finished = false }) {
        const barEl = document.getElementById(PROGRESS_BAR_IDS[regionKey]);
        if (!barEl) return;
        clearTimeout(convertHideTimers[regionKey]);
        if (!total) {
            barEl.classList.add('hidden');
            barEl.innerHTML = '';
            return;
        }
        const pct = Math.min(100, Math.round((done / total) * 100));
        barEl.classList.remove('hidden');
        const statusIcon = finished
            ? '<i class="fas fa-check-circle text-emerald-500 text-xs"></i>'
            : '<i class="fas fa-circle-notch fa-spin text-cyan-500 text-xs"></i>';
        const statusText = finished
            ? `音源转换完成 · 成功 ${ok} 首${fail > 0 ? ` · 失败 ${fail} 首` : ''}`
            : `正在动态匹配可播音源 ${done} / ${total}`;
        const detailText = finished
            ? `${pct}%`
            : `成功 ${ok}${fail > 0 ? ` · 失败 ${fail}` : ''} · ${pct}%`;
        barEl.innerHTML = `
            <div class="discover-convert-progress-wrap">
                <div class="flex items-center justify-between gap-2 text-[11px] mb-1.5">
                    <span class="flex items-center gap-1.5 font-medium t-text-main">${statusIcon}<span>${statusText}</span></span>
                    <span class="font-mono text-[10px] t-text-muted">${detailText}</span>
                </div>
                <div class="discover-convert-progress-track">
                    <div class="discover-convert-progress-fill ${finished ? '' : 'is-active'}" style="width:${pct}%"></div>
                </div>
            </div>`;
        if (finished) {
            const token = convertTokens[regionKey];
            convertHideTimers[regionKey] = setTimeout(() => {
                if (convertTokens[regionKey] === token) {
                    barEl.classList.add('hidden');
                }
            }, 2200);
        }
    }

    function patchSongCardInDom(containerEl, song, listRefName) {
        if (!containerEl || !song) return false;
        const uid = getSongUid(song);
        const oldCard = containerEl.querySelector(`.discover-song-card[data-song-uid="${uid}"]`);
        if (!oldCard) return false;
        const list = getListByRef(listRefName);
        const idx = list.indexOf(song);
        if (idx < 0) return false;
        const tmp = document.createElement('div');
        tmp.innerHTML = renderSongCard(song, idx, listRefName);
        const newCard = tmp.firstElementChild;
        if (!newCard) return false;
        oldCard.replaceWith(newCard);
        window.applyMarqueeChecks?.(newCard);
        const badgeEl = newCard.querySelector('[data-rating-badges][data-card-ref]');
        if (badgeEl && window.RatingManager?.attachTag) {
            window.RatingManager.attachTag(badgeEl, song);
        }
        return true;
    }

    async function runProgressiveConversion(regionKey, songs, { listRefName, containerId, renderList, updateHeader, retryFailed = false } = {}) {
        const token = ++convertTokens[regionKey];
        clearTimeout(convertHideTimers[regionKey]);
        const cfg = getDiscoverConfig();
        if ((!retryFailed && !cfg.autoConvert) || !Array.isArray(songs) || !songs.length) {
            updateConvertProgressBar(regionKey, { total: 0, done: 0, ok: 0, fail: 0 });
            syncRetryFailedButton();
        syncModalActionButtons();
            return { total: 0, done: 0, ok: 0, fail: 0 };
        }
        const pending = retryFailed ? songs.filter(songFailedConvert) : songs.filter(songNeedsConvert);
        if (!pending.length) {
            updateConvertProgressBar(regionKey, { total: 0, done: 0, ok: 0, fail: 0 });
            syncRetryFailedButton();
        syncModalActionButtons();
            return { total: 0, done: 0, ok: 0, fail: 0 };
        }
        for (const s of pending) {
            delete s._convertFailed;
            delete s._convertDone;
            s._converting = true;
        }
        renderList?.();
        updateHeader?.();
        syncRetryFailedButton();
        syncModalActionButtons();

        let done = 0;
        let ok = 0;
        let fail = 0;
        const total = pending.length;
        updateConvertProgressBar(regionKey, { total, done, ok, fail, finished: false });

        let cursor = 0;
        const concurrency = Math.min(4, total);
        const worker = async () => {
            while (cursor < total) {
                if (convertTokens[regionKey] !== token) return;
                const song = pending[cursor++];
                if (!song) continue;
                let succeeded = false;
                try {
                    const res = await fetch('/api/music/discover/convert', {
                        method: 'POST',
                        headers: authHeaders({ 'Content-Type': 'application/json' }),
                        body: JSON.stringify({ song, convertOrder: cfg.convertOrder, skipCache: retryFailed }),
                    });
                    const data = await res.json();
                    if (convertTokens[regionKey] !== token) return;
                    if (res.ok && data?.song) {
                        Object.assign(song, data.song);
                        delete song.needsConvert;
                        delete song._convertFailed;
                        succeeded = true;
                    }
                } catch (_) {
                    if (convertTokens[regionKey] !== token) return;
                }
                delete song._converting;
                song._convertDone = true;
                if (succeeded) {
                    ok++;
                } else {
                    song._convertFailed = true;
                    song.needsConvert = true;
                    fail++;
                }
                done++;
                updateConvertProgressBar(regionKey, { total, done, ok, fail, finished: done >= total });
                const containerEl = containerId ? document.getElementById(containerId) : null;
                if (state.hideUnconverted && !succeeded) {
                    renderList?.();
                } else if (!patchSongCardInDom(containerEl, song, listRefName)) {
                    renderList?.();
                }
                updateHeader?.();
                syncRetryFailedButton();
        syncModalActionButtons();
            }
        };

        await Promise.all(Array.from({ length: concurrency }, worker));
        if (convertTokens[regionKey] !== token) return { total, done, ok, fail, cancelled: true };
        updateConvertProgressBar(regionKey, { total, done, ok, fail, finished: true });
        updateHeader?.();
        syncRetryFailedButton();
        syncModalActionButtons();
        return { total, done, ok, fail };
    }

    function getActiveConvertRegions() {
        const regions = [];
        if (state.subTab === 'qishui' && Array.isArray(state.qishuiHub?.songs)) {
            regions.push({
                regionKey: 'qishuiHub',
                songs: state.qishuiHub.songs,
                options: {
                    listRefName: 'qishuiHub',
                    containerId: 'qishui-hub-songs-grid',
                    renderList: renderQishuiHubSongs,
                    updateHeader: renderQishuiHubTitle,
                },
            });
        }
        if ((state.subTab === 'overview' || state.subTab === 'scenes') && state.activeScene && Array.isArray(state.sceneSongs)) {
            regions.push({
                regionKey: 'scene',
                songs: state.sceneSongs,
                options: {
                    listRefName: 'scene',
                    containerId: 'discover-scene-songs',
                    renderList: renderScenePanel,
                    updateHeader: renderSceneTitle,
                },
            });
        }
        if ((state.subTab === 'overview' || state.subTab === 'fresh') && state.songFilter !== 'bili' && Array.isArray(state.overview?.songs)) {
            regions.push({
                regionKey: 'songs',
                songs: state.overview.songs,
                options: {
                    listRefName: 'songs',
                    containerId: 'discover-songs-grid',
                    renderList: renderSongs,
                },
            });
        }
        return regions;
    }

    function syncRetryFailedButton() {
        const btn = document.getElementById('discover-retry-failed-btn');
        if (!btn) return;
        const regions = getActiveConvertRegions();
        let failedCount = 0;
        let convertingCount = 0;
        for (const r of regions) {
            for (const s of r.songs) {
                if (!s) continue;
                if (s._converting) convertingCount++;
                else if (s._convertFailed) failedCount++;
            }
        }
        const icon = btn.querySelector('i');
        if (icon) icon.classList.toggle('fa-spin', convertingCount > 0);
        const desktopLabel = document.getElementById('discover-retry-failed-label');
        const mobileLabel = document.getElementById('discover-retry-failed-mobile-label');
        if (failedCount > 0) {
            btn.disabled = false;
            btn.title = `重试当前板块 ${failedCount} 首转源失败的歌曲`;
            btn.className = 'px-2.5 md:px-3 py-1.5 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300 hover:bg-rose-500/20 text-xs font-medium transition-colors flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed';
            if (desktopLabel) desktopLabel.textContent = `重试转源失败 (${failedCount})`;
            if (mobileLabel) mobileLabel.textContent = `重试(${failedCount})`;
        } else if (convertingCount > 0) {
            btn.disabled = true;
            btn.title = `正在匹配可播音源（剩余 ${convertingCount} 首）...`;
            btn.className = 'px-2.5 md:px-3 py-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/10 text-cyan-600 dark:text-cyan-300 text-xs font-medium transition-colors flex items-center gap-1.5 cursor-wait';
            if (desktopLabel) desktopLabel.textContent = `正在转源 (${convertingCount})`;
            if (mobileLabel) mobileLabel.textContent = '转源中';
        } else {
            btn.disabled = true;
            btn.title = '当前板块暂无转源失败的歌曲';
            btn.className = 'px-2.5 md:px-3 py-1.5 rounded-xl border t-border-main t-bg-panel hover:border-cyan-500 text-xs font-medium t-text-muted transition-colors flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed';
            if (desktopLabel) desktopLabel.textContent = '重试转源失败';
            if (mobileLabel) mobileLabel.textContent = '重试';
        }
    }

    async function retryFailedConversions() {
        const regions = getActiveConvertRegions();
        const targets = regions.filter(r => r.songs.some(songFailedConvert) && !r.songs.some(s => s?._converting));
        if (!targets.length) {
            const isBusy = regions.some(r => r.songs.some(s => s?._converting));
            window.showInfo?.(isBusy ? '当前正在转源中，请稍候' : '当前板块暂无转源失败的歌曲');
            syncRetryFailedButton();
        syncModalActionButtons();
            return;
        }
        const totalFailed = targets.reduce((sum, r) => sum + r.songs.filter(songFailedConvert).length, 0);
        window.showInfo?.(`开始重试 ${totalFailed} 首转源失败的歌曲...`);
        const results = await Promise.all(targets.map(r => runProgressiveConversion(r.regionKey, r.songs, {
            ...r.options,
            retryFailed: true,
        })));
        const activeResults = results.filter(r => r && !r.cancelled);
        if (!activeResults.length) return;
        const totalOk = activeResults.reduce((sum, r) => sum + (r.ok || 0), 0);
        const totalFail = activeResults.reduce((sum, r) => sum + (r.fail || 0), 0);
        if (totalOk > 0) {
            window.showSuccess?.(`重试完成：成功 ${totalOk} 首${totalFail > 0 ? `，仍失败 ${totalFail} 首` : ''}`);
        } else if (totalFail > 0) {
            window.showInfo?.(`重试完成：共 ${totalFail} 首仍未匹配到可播音源`);
        }
    }

    async function ensurePlayableSong(song) {
        if (!song) return null;
        if (!song.needsConvert && ['tx', 'wy', 'kg', 'kw', 'mg'].includes(song.source)) return song;
        const cfg = getDiscoverConfig();
        const res = await fetch('/api/music/discover/convert', {
            method: 'POST',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ song, convertOrder: cfg.convertOrder }),
        });
        const data = await res.json();
        if (!res.ok || !data?.song) {
            throw new Error(`未在可用音源中找到「${song.name}」的可播版本`);
        }
        Object.assign(song, data.song);
        delete song.needsConvert;
        return song;
    }

    async function ensurePlayableList(list) {
        const out = [];
        for (const item of list) {
            if (!item.needsConvert && ['tx', 'wy', 'kg', 'kw', 'mg'].includes(item.source)) {
                out.push(item);
            } else {
                try {
                    const converted = await ensurePlayableSong(item);
                    if (converted) out.push(converted);
                } catch (_) { /* skip unconvertible */ }
            }
        }
        return out;
    }

    function activateRadioSession(type, tracks) {
        if (!['scene', 'songs', 'radar'].includes(type)) {
            state.activePlaybackRadio = null;
            return;
        }
        state.activePlaybackRadio = {
            type,
            sceneId: state.activeScene?.id,
            sceneName: state.activeScene?.name || (type === 'radar' ? '个性化雷达' : '新歌刷歌流'),
            preference: state.qishuiPref,
            page: type === 'scene' ? state.scenePage : (type === 'songs' ? state.songsPage : 1),
            loadingMore: false,
            anchorIds: new Set((tracks || []).map(songKey)),
        };
    }

    async function playTrackFromList(list, index, listRefName) {
        const song = list[index];
        if (!song) return;
        if ((song._discoverSource || song.source) === 'bili') {
            const targetUrl = song.url || (song.bvid ? `https://www.bilibili.com/video/${song.bvid}` : '');
            if (targetUrl) {
                window.open(targetUrl, '_blank', 'noopener,noreferrer');
                return;
            }
        }
        try {
            const prevKey = songKey(song);
            if (song.needsConvert || !['tx', 'wy', 'kg', 'kw', 'mg'].includes(song.source)) {
                window.showInfo?.(`正在为「${song.name}」匹配可播音源...`);
                await ensurePlayableSong(song);
                const nextKey = songKey(song);
                if (nextKey !== prevKey) {
                    document.getElementById('view-discover')
                        ?.querySelectorAll(`.discover-song-card[data-song-key="${CSS.escape(prevKey)}"]`)
                        .forEach(card => { card.dataset.songKey = nextKey; });
                }
            }
            const playableQueue = list.filter(s => !s.needsConvert && ['tx', 'wy', 'kg', 'kw', 'mg'].includes(s.source));
            const targetIdx = Math.max(0, playableQueue.indexOf(song));
            const finalQueue = playableQueue.length ? playableQueue : [song];
            activateRadioSession(listRefName, finalQueue);
            window.updatePlaylist?.(finalQueue, targetIdx, 'songlist', false);
        } catch (err) {
            window.showError?.(err.message || '无法匹配可播音源');
        }
    }

    async function playAllList(list, listRefName) {
        if (!list?.length) return;
        const hasUnconverted = list.some(s => s.needsConvert);
        if (hasUnconverted) window.showInfo?.('正在转换并准备播放列表...');
        const playable = await ensurePlayableList(list.slice(0, 20));
        if (!playable.length) {
            window.showError?.('没有找到可播放的曲目');
            return;
        }
        activateRadioSession(listRefName, playable);
        window.updatePlaylist?.(playable, 0, 'songlist', false);
    }

    async function addSongToPlaylist(song) {
        if (!song) return;
        try {
            const ready = await ensurePlayableSong(song);
            if (ready) window.openPlaylistAddModalForSongObject?.(ready);
        } catch (err) {
            window.showError?.(err.message || '无法转换该歌曲');
        }
    }

    async function saveListToPlaylist(list) {
        if (!list?.length) return;
        const playable = await ensurePlayableList(list.slice(0, 25));
        if (!playable.length) {
            window.showError?.('没有可收藏的已匹配曲目');
            return;
        }
        window.openPlaylistAddModal?.(playable);
    }

    async function pickAlternateSource(song) {
        if (!song?._alternates?.length) return;
        const modal = document.getElementById('merged-sources-modal');
        const titleEl = document.getElementById('merged-sources-modal-title');
        const subtitleEl = document.getElementById('merged-sources-modal-subtitle');
        const listEl = document.getElementById('merged-sources-modal-list');
        if (!modal || !listEl) return;

        const candidates = [song, ...song._alternates];
        if (titleEl) {
            titleEl.innerHTML = `<span class="inline-flex items-center gap-2 min-w-0"><span class="truncate">${esc(song.name || '多平台版本')}</span><span class="song-tag t-badge-green border-emerald-200 dark:border-emerald-500/30">歌曲</span></span>`;
        }
        if (subtitleEl) {
            subtitleEl.textContent = `${song.singer || '未知歌手'} · 共 ${candidates.length} 个平台 · 点击切换或播放`;
        }

        const mergeKey = `${normalizeMergeName(song.name)}::${normalizeMergeSinger(song.singer)}`;
        const switchToCandidate = (chosen) => {
            if (mergeKey) state.manualSongSource.set(mergeKey, chosen.source);
            const rest = candidates.filter(c => c !== chosen);
            Object.assign(song, chosen, { _alternates: rest, _discoverSource: song._discoverSource || chosen._discoverSource });
            window.closeMergedSourcesModal?.();
            renderSongs();
            renderRadarSongs();
            renderScenePanel();
            window.showSuccess?.(`已切换为 ${SOURCE_NAMES[chosen.source] || chosen.source} 音源`);
        };

        listEl.innerHTML = '';
        candidates.forEach((c, idx) => {
            const single = { ...c };
            delete single._alternates;
            delete single._mergedSources;
            const thumbUrl = esc(single.img || (window.getThumbnailUrl ? window.getThumbnailUrl(single) : '') || '/music/assets/logo.svg');
            const albumName = single.albumName || single.meta?.albumName || '-';
            const duration = single.interval || '--:--';
            const currentBadge = idx === 0
                ? '<span class="song-tag t-badge-green border-emerald-200 dark:border-emerald-500/30">当前</span>'
                : '';
            const qualityTags = window.getQualityTags ? window.getQualityTags(single) : '';
            const row = document.createElement('div');
            row.className = 'flex items-center gap-3 p-2.5 sm:p-3 rounded-xl border t-border-main t-bg-main/40 hover:t-bg-item-hover hover:border-emerald-500/40 transition-all cursor-pointer';
            row.innerHTML = `
                <div class="w-11 h-11 rounded-lg overflow-hidden flex-shrink-0 border t-border-main bg-gray-200 dark:bg-gray-800">
                    <img src="${thumbUrl}" onerror="this.src='/music/assets/logo.svg'" class="w-full h-full object-cover" alt="">
                </div>
                <div class="flex-1 min-w-0">
                    <div class="flex items-center gap-1 flex-wrap">
                        ${renderSourceTag(single.source)}
                        ${currentBadge}
                        ${qualityTags}
                    </div>
                    <div class="text-xs t-text-muted truncate mt-1">
                        <span>${esc(single.singer || song.singer || '未知歌手')}</span>
                        <span class="mx-1 opacity-50">·</span>
                        <span>${esc(albumName)}</span>
                        <span class="mx-1 opacity-50">·</span>
                        <span class="font-mono">${esc(duration)}</span>
                    </div>
                </div>
                <div class="flex items-center gap-1 flex-shrink-0">
                    <button type="button" data-action="play" title="播放此平台"
                        class="w-8 h-8 rounded-lg flex items-center justify-center text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/15 transition-colors">
                        <i class="fas fa-play text-xs"></i>
                    </button>
                    ${idx > 0 ? `<button type="button" data-action="switch" title="切换为此平台"
                        class="px-2 h-8 rounded-lg flex items-center justify-center gap-1 text-[11px] font-semibold text-cyan-600 dark:text-cyan-400 bg-cyan-500/10 hover:bg-cyan-500/20 transition-colors">
                        <i class="fas fa-arrow-right-arrow-left text-[10px]"></i><span>切换</span>
                    </button>` : ''}
                    <button type="button" data-action="add" title="添加到歌单"
                        class="w-8 h-8 rounded-lg flex items-center justify-center text-emerald-500 dark:text-emerald-400 hover:bg-emerald-500/15 transition-colors">
                        <i class="fas fa-plus text-xs"></i>
                    </button>
                </div>
            `;
            row.addEventListener('click', () => {
                if (idx > 0) switchToCandidate(c);
                else {
                    window.closeMergedSourcesModal?.();
                    void playSongItem(single);
                }
            });
            row.querySelector('[data-action="play"]')?.addEventListener('click', e => {
                e.stopPropagation();
                window.closeMergedSourcesModal?.();
                void playSongItem(single);
            });
            row.querySelector('[data-action="switch"]')?.addEventListener('click', e => {
                e.stopPropagation();
                switchToCandidate(c);
            });
            row.querySelector('[data-action="add"]')?.addEventListener('click', e => {
                e.stopPropagation();
                window.closeMergedSourcesModal?.();
                if (typeof window.openPlaylistAddModalForSongObject === 'function') {
                    window.openPlaylistAddModalForSongObject(single);
                } else {
                    window.openPlaylistAddModal?.(single);
                }
            });
            listEl.appendChild(row);
        });

        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    function getBanners() {
        const raw = state.overview?.banners || [];
        if (raw.length) return raw;
        return (state.overview?.albums || []).slice(0, 4).map(a => ({
            id: `alb_${a.id}`,
            title: a.name,
            subtitle: a.singer || '新碟推荐',
            tag: '新碟上架',
            img: a.img,
            source: a.source,
            targetType: 'album',
            targetId: a.id,
        }));
    }

    function getBannerActionMeta(b) {
        if (b.targetType === 'song' && b.song) {
            return { icon: 'fa-play', label: '立即播放' };
        }
        if (b.targetType === 'album' && b.targetId) {
            return { icon: 'fa-compact-disc', label: '查看专辑' };
        }
        if (b.targetType === 'playlist' && b.targetId) {
            return { icon: 'fa-list', label: '查看歌单' };
        }
        if (b.targetType === 'url' && /^https?:\/\//i.test(b.url || '')) {
            return { icon: 'fa-arrow-up-right-from-square', label: '打开活动页' };
        }
        return { icon: 'fa-magnifying-glass', label: '搜索探索' };
    }

    function renderBanner() {
        const banners = getBanners();
        const stage = document.getElementById('discover-banner-stage');
        const backdrop = document.getElementById('discover-banner-backdrop');
        const dots = document.getElementById('discover-banner-dots');
        if (!stage) return;
        if (isSectionLoading('banners')) {
            stage.innerHTML = '<div class="w-full flex items-center justify-center py-12 text-white/80 text-xs gap-2"><i class="fas fa-circle-notch fa-spin text-emerald-400"></i><span>正在加载官方封面海报...</span></div>';
            return;
        }
        if (!banners.length) {
            stage.innerHTML = '<div class="w-full text-center text-white/70 text-sm py-8">暂无官方封面海报</div>';
            return;
        }
        if (state.bannerIndex >= banners.length) state.bannerIndex = 0;
        const b = banners[state.bannerIndex];
        const actionMeta = getBannerActionMeta(b);
        const albumFavd = b.targetType === 'album' && b.targetId && typeof window.isAlbumFavorited === 'function'
            ? window.isAlbumFavorited(b.targetId, b.source)
            : false;
        if (backdrop && b.img) {
            backdrop.style.backgroundImage = `url("${b.img}")`;
        }
        stage.innerHTML = `
            <div class="flex-1 min-w-0 text-white space-y-3 text-center md:text-left">
                <div class="inline-flex items-center gap-2">
                    <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/90 text-white shadow-sm">${esc(b.tag || '精选推荐')}</span>
                    <span class="px-2 py-0.5 rounded-full text-[11px] bg-white/15 text-white/90 backdrop-blur-md">${esc(SOURCE_NAMES[b.source] || b.source)}</span>
                </div>
                <h3 class="text-xl md:text-3xl font-extrabold tracking-tight leading-tight line-clamp-2 drop-shadow">${esc(b.title)}</h3>
                <p class="text-xs md:text-sm text-white/80 line-clamp-1">${esc(b.subtitle || '')}</p>
                <div class="flex flex-wrap items-center justify-center md:justify-start gap-2.5 pt-1">
                    <button type="button" onclick="window.DiscoverManager.openBanner(${state.bannerIndex})"
                        class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-semibold shadow-lg transition-all flex items-center gap-1.5">
                        <i class="fas ${actionMeta.icon} text-[10px]"></i>
                        <span>${actionMeta.label}</span>
                    </button>
                    <button type="button" onclick="window.DiscoverManager.seedFromBanner(${state.bannerIndex})"
                        class="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-medium backdrop-blur-md border border-white/20 transition-all flex items-center gap-1.5">
                        <i class="fas fa-wand-magic-sparkles text-[10px]"></i>
                        <span>以此衍生推荐</span>
                    </button>
                    ${b.targetType === 'song' && b.song ? `
                    <button type="button" onclick="window.DiscoverManager.addBannerSong(${state.bannerIndex})"
                        class="px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-medium backdrop-blur-md border border-white/20 transition-all flex items-center gap-1.5"
                        title="收藏到歌单">
                        <i class="fas fa-plus text-[10px]"></i>
                        <span>收藏</span>
                    </button>` : ''}
                    ${b.targetType === 'album' && b.targetId ? `
                    <button type="button" onclick="window.DiscoverManager.toggleBannerAlbum(${state.bannerIndex})"
                        class="px-3 py-2 rounded-xl ${albumFavd ? 'bg-rose-500/80 hover:bg-rose-500 border-rose-400/50' : 'bg-white/15 hover:bg-white/25 border-white/20'} text-white text-xs font-medium backdrop-blur-md border transition-all flex items-center gap-1.5"
                        title="${albumFavd ? '取消收藏' : '收藏专辑'}">
                        <i class="fas ${albumFavd ? 'fa-heart' : 'fa-plus'} text-[10px]"></i>
                        <span>${albumFavd ? '已收藏' : '收藏'}</span>
                    </button>` : ''}
                </div>
            </div>
            <div class="flex-shrink-0 w-full md:w-[320px] lg:w-[360px] flex justify-center">
                <div onclick="window.DiscoverManager.openBanner(${state.bannerIndex})"
                     class="discover-banner-poster cursor-pointer rounded-2xl overflow-hidden shadow-2xl border border-white/20 bg-black/30 aspect-[16/9] md:aspect-[21/10] w-full max-w-[360px]">
                    <img src="${esc(b.img || '/music/assets/logo.svg')}" alt="${esc(b.title)}"
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover">
                </div>
            </div>
        `;
        if (dots) {
            dots.innerHTML = banners.map((_, i) => `
                <button type="button" onclick="window.DiscoverManager.goBanner(${i})" aria-label="第 ${i + 1} 张海报"
                    class="h-1.5 rounded-full transition-all ${i === state.bannerIndex ? 'w-6 bg-emerald-400' : 'w-1.5 bg-white/40 hover:bg-white/70'}"></button>
            `).join('');
        }
    }

    function startBannerAuto() {
        stopBannerAuto();
        state.bannerTimer = setInterval(() => {
            if (state.bannerPaused) return;
            const banners = getBanners();
            if (banners.length <= 1) return;
            state.bannerIndex = (state.bannerIndex + 1) % banners.length;
            renderBanner();
        }, 5000);
    }

    function stopBannerAuto() {
        if (state.bannerTimer) {
            clearInterval(state.bannerTimer);
            state.bannerTimer = null;
        }
    }

    function setRefreshButtonLoading(isLoading) {
        const btn = document.getElementById('discover-refresh-btn');
        if (btn) {
            btn.disabled = isLoading;
            const icon = btn.querySelector('i');
            if (icon) icon.classList.toggle('fa-spin', isLoading);
        }
        const bannerBtn = document.getElementById('discover-banner-refresh-btn');
        if (bannerBtn) {
            bannerBtn.disabled = isLoading;
            const icon = bannerBtn.querySelector('i');
            if (icon) icon.classList.toggle('fa-spin', isLoading);
        }
    }

    function updateRefreshButtonLabel() {
        const btn = document.getElementById('discover-refresh-btn');
        const label = document.getElementById('discover-refresh-label');
        const isOverview = state.subTab === 'overview';
        if (label) label.textContent = isOverview ? '全局刷新' : '刷新';
        if (btn) btn.title = isOverview ? '全局刷新全部板块' : '刷新当前板块';
    }

    function applyStreamSection(key, data) {
        if (!state.overview) state.overview = {};
        state.overview[key] = data;
        if (key === 'banners') {
            clearSectionsLoading(['banners']);
            renderBanner();
            startBannerAuto();
        } else if (key === 'songs' || key === 'biliSongs') {
            if (key === 'songs') clearSectionsLoading(['songs']);
            renderSongs();
            if (key === 'songs' && Array.isArray(state.overview?.songs)) {
                void runProgressiveConversion('songs', state.overview.songs, {
                    listRefName: 'songs',
                    containerId: 'discover-songs-grid',
                    renderList: renderSongs,
                });
            }
        } else if (key === 'playlists') {
            clearSectionsLoading(['playlists']);
            renderPlaylists();
        } else if (key === 'hqTags') {
            renderHqTags();
        } else if (key === 'txTags') {
            renderTxTags();
        } else if (key === 'mgTags') {
            renderMgTags();
        } else if (key === 'albums') {
            clearSectionsLoading(['albums']);
            renderAlbums();
        } else if (key === 'scenes') {
            clearSectionsLoading(['scenes']);
            renderScenes();
        } else if (key === 'podcasts') {
            clearSectionsLoading(['podcasts']);
            renderPodcasts();
        } else if (key === 'wyDjCatelist' || key === 'djCatelist') {
            renderPodcastCategories();
        } else if (key === 'privateContent') {
            clearSectionsLoading(['privateContent']);
            renderPrivateContent();
        } else if (key === 'artists') {
            clearSectionsLoading(['artists']);
            renderArtists();
        } else if (key === 'mvs') {
            clearSectionsLoading(['mvs']);
            renderMvs();
        } else if (key === 'toplists') {
            clearSectionsLoading(['toplists']);
            renderToplists();
        }
        syncFilterPills();
        bindHorizontalWheelRails();
    }

    function renderWarningsPill() {
        const pill = document.getElementById('discover-warnings-pill');
        const countEl = document.getElementById('discover-warnings-count');
        if (!pill) return;
        const warnings = Array.isArray(state.warnings) ? state.warnings : [];
        if (!warnings.length) {
            pill.classList.add('hidden');
            return;
        }
        pill.classList.remove('hidden');
        if (countEl) countEl.textContent = `${warnings.length} 项音源异常`;
        pill.title = warnings.map(w => `[${SOURCE_NAMES[w.source] || w.source}] ${w.message}`).join('\n');
    }

    async function loadOverview(force = false, sections = null) {
        if (state.loading) {
            if (force) window.showInfo?.('正在刷新中，请稍候...');
            return;
        }
        const isPartial = Array.isArray(sections) && sections.length > 0;
        const targetSections = isPartial ? sections : ALL_OVERVIEW_SECTIONS;
        state.loading = true;
        setRefreshButtonLoading(true);
        if (force) {
            window.showInfo?.(isPartial ? '正在刷新当前板块...' : '正在全局刷新发现页...');
        }
        markSectionsLoading(targetSections);
        try {
            const cfg = getDiscoverConfig();
            const params = new URLSearchParams({
                songSources: cfg.songSources.join(','),
                playlistSources: cfg.playlistSources.join(','),
                albumSources: cfg.albumSources.join(','),
                sceneSources: cfg.sceneSources.join(','),
                toplistSources: cfg.toplistSources.join(','),
                mvSources: cfg.mvSources.join(','),
                podcastSources: cfg.podcastSources.join(','),
                appleCountry: cfg.appleCountry || 'cn',
                convertOrder: cfg.convertOrder.join(','),
                autoConvert: '0',
                ...(force ? { refresh: '1' } : {}),
                ...(isPartial ? { sections: sections.join(',') } : {}),
            });
            const res = await fetch(`/api/music/discover/stream?${params}`, { headers: authHeaders() });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            if (!isPartial) {
                state.overview = {};
                state.warnings = [];
                renderWarningsPill();
                state.songsPage = 1;
                state.playlistsPage = 1;
                state.toplistsLimit = 12;
                state.toplistPreviewLoading.clear();
                state.toplistPreviewAttempted.clear();
                state.albumsPage = 1;
                state.artistsPage = 1;
                state.mvsPage = 1;
                state.podcastsPage = 1;
            }
            if (res.body && typeof res.body.getReader === 'function') {
                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buf = '';
                while (true) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buf += decoder.decode(value, { stream: true });
                    let nlIdx = buf.indexOf('\n');
                    while (nlIdx !== -1) {
                        const line = buf.slice(0, nlIdx).trim();
                        buf = buf.slice(nlIdx + 1);
                        if (line) {
                            try {
                                const msg = JSON.parse(line);
                                if (msg.key === '_error') throw new Error(msg.error || '加载失败');
                                if (msg.key === '_done') {
                                    state.warnings = Array.isArray(msg.data?.warnings) ? msg.data.warnings : [];
                                    renderWarningsPill();
                                } else if (msg.key) {
                                    applyStreamSection(msg.key, msg.data);
                                }
                            } catch (parseErr) {
                                if (parseErr instanceof SyntaxError) console.warn('[Discover] stream line parse error:', line);
                                else throw parseErr;
                            }
                        }
                        nlIdx = buf.indexOf('\n');
                    }
                }
                const tail = buf.trim();
                if (tail) {
                    try {
                        const msg = JSON.parse(tail);
                        if (msg.key === '_done') {
                            state.warnings = Array.isArray(msg.data?.warnings) ? msg.data.warnings : [];
                            renderWarningsPill();
                        } else if (msg.key && msg.key !== '_error') {
                            applyStreamSection(msg.key, msg.data);
                        }
                    } catch (_) { }
                }
            } else {
                const full = await res.json();
                state.overview = { ...(state.overview || {}), ...full };
                state.warnings = Array.isArray(full?.warnings) ? full.warnings : [];
                clearSectionsLoading(targetSections);
                renderWarningsPill();
                renderAll();
                startBannerAuto();
            }
            state.loaded = true;
            if (force) window.showSuccess?.(isPartial ? '当前板块已刷新' : '发现页已刷新');
        } catch (err) {
            console.error('[Discover] loadOverview failed:', err);
            clearSectionsLoading(targetSections);
            window.showError?.('加载发现页失败: ' + (err.message || '网络异常'));
            if (!state.overview || !Object.keys(state.overview).length) {
                const songsEl = document.getElementById('discover-songs-grid');
                if (songsEl) songsEl.innerHTML = renderDiscoverError('获取新歌推荐失败', 'window.DiscoverManager.refresh()');
                const plEl = document.getElementById('discover-playlists-grid');
                if (plEl) plEl.innerHTML = renderDiscoverError('获取推荐歌单失败', 'window.DiscoverManager.refresh()');
            }
        } finally {
            const remaining = targetSections.filter(s => isSectionLoading(s));
            clearSectionsLoading(targetSections);
            if (remaining.length) renderAll();
            state.loading = false;
            setRefreshButtonLoading(false);
        }
    }

    const ALL_OVERVIEW_SECTIONS = ['banners', 'scenes', 'songs', 'playlists', 'albums', 'podcasts', 'privateContent', 'artists', 'mvs', 'toplists'];

    function isSectionLoading(key) {
        return Boolean(state.loadingSections?.has(key));
    }

    function markSectionsLoading(sections = null) {
        const list = Array.isArray(sections) && sections.length ? sections : ALL_OVERVIEW_SECTIONS;
        for (const s of list) {
            if (s === 'biliSongs') state.loadingSections.add('songs');
            else state.loadingSections.add(s);
        }
        renderLoadingSkeletons(list);
    }

    function clearSectionsLoading(sections = null) {
        if (!sections) {
            state.loadingSections.clear();
            return;
        }
        for (const s of sections) state.loadingSections.delete(s);
    }

    function renderCenteredLoading(label = '正在加载...') {
        return `<div class="col-span-full w-full flex items-center justify-center py-8 text-xs t-text-muted gap-2"><i class="fas fa-circle-notch fa-spin text-emerald-500"></i><span>${esc(label)}</span></div>`;
    }

    function renderLoadingSkeletons(sections = null) {
        const want = Array.isArray(sections) && sections.length ? new Set(sections) : null;
        const shouldShow = (key) => !want || want.has(key);

        if (shouldShow('banners')) {
            const bannerStage = document.getElementById('discover-banner-stage');
            if (bannerStage) {
                bannerStage.innerHTML = '<div class="w-full flex items-center justify-center py-12 text-white/80 text-xs gap-2"><i class="fas fa-circle-notch fa-spin text-emerald-400"></i><span>正在加载官方封面海报...</span></div>';
            }
        }
        const targets = [
            ['scenes', 'discover-scenes-rail', '正在加载场景电台...', null],
            ['songs', 'discover-songs-grid', '正在加载新歌速递...', 'discover-songs-more-wrap'],
            ['playlists', 'discover-playlists-grid', '正在加载精选歌单...', 'discover-playlists-more-wrap'],
            ['albums', 'discover-albums-rail', '正在加载新碟上架...', 'discover-albums-more-wrap'],
            ['podcasts', 'discover-podcasts-rail', '正在加载精选播客...', null],
            ['privateContent', 'discover-private-rail', '正在加载独家放送...', null],
            ['artists', 'discover-artists-rail', '正在加载热门歌手...', 'discover-artists-more-wrap'],
            ['mvs', 'discover-mvs-rail', '正在加载精选 MV...', 'discover-mvs-more-wrap'],
            ['toplists', 'discover-toplists-grid', '正在加载榜单速览...', 'discover-toplists-more-wrap'],
        ];
        for (const [key, id, text, moreWrapId] of targets) {
            if (!shouldShow(key)) continue;
            const el = document.getElementById(id);
            if (el) el.innerHTML = renderCenteredLoading(text);
            if (moreWrapId) document.getElementById(moreWrapId)?.classList.add('hidden');
        }
    }

    function getCurrentPlayingKey() {
        if (state.currentPlayingKey) return state.currentPlayingKey;
        const cur = window.currentPlayingSong
            || (Array.isArray(window.currentPlaylist) && typeof window.currentIndex === 'number'
                ? window.currentPlaylist[window.currentIndex]
                : null);
        return cur ? songKey(cur) : null;
    }

    function isSongCurrentlyPlaying(song) {
        if (!song) return false;
        const currentKey = getCurrentPlayingKey();
        return Boolean(currentKey) && songKey(song) === currentKey;
    }

    function syncPlayingCards() {
        const view = document.getElementById('view-discover');
        if (!view) return;
        const currentKey = getCurrentPlayingKey();
        view.querySelectorAll('.discover-song-card[data-song-key]').forEach(card => {
            const active = Boolean(currentKey) && card.dataset.songKey === currentKey;
            card.classList.toggle('is-playing', active);
        });
    }

    function renderSongCard(song, idx, listRefName) {
        const mergedList = Array.isArray(song._mergedSources) && song._mergedSources.length > 1
            ? song._mergedSources
            : null;
        const srcBadge = SOURCE_BADGES[song.source] || 't-bg-main t-text-muted t-border-main';
        const srcName = SOURCE_NAMES[song.source] || song.source;
        const sourceBadgesHtml = mergedList
            ? `<button type="button" onclick="event.stopPropagation(); window.DiscoverManager.pickAlternate('${listRefName}', ${idx})"
                    title="已聚合 ${mergedList.length} 个平台：${esc(mergedList.map(m => SOURCE_NAMES[m.source] || m.source).join('、'))}，点击切换"
                    class="inline-flex items-center gap-1 flex-shrink-0 ml-auto hover:opacity-85 transition-opacity">
                    ${mergedList.slice(0, 2).map(m => renderSourceTag(m.source)).join('')}
                    ${mergedList.length > 2 ? `<span class="song-tag t-badge-purple border-purple-200 dark:border-purple-500/30">+${mergedList.length - 2}</span>` : ''}
               </button>`
            : `<span class="text-[10px] px-1.5 py-0.5 rounded border font-medium flex-shrink-0 whitespace-nowrap ml-auto ${srcBadge}">${esc(srcName)}</span>`;
        const recEngine = song._recommendEngine || '';
        const recEngineBadge = recEngine && recEngine !== song.source
            ? `<span class="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded border whitespace-nowrap flex-shrink-0 ${SOURCE_BADGES[recEngine] || 't-bg-main t-text-muted t-border-main'}" title="由 ${esc(SOURCE_NAMES[recEngine] || recEngine)} 推荐引擎推荐"><i class="fas fa-compass text-[9px] opacity-80"></i><span>${esc(SOURCE_NAMES[recEngine] || recEngine)}</span></span>`
            : '';
        const reasonBadge = song.reason
            ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 truncate min-w-0 flex-1" title="${esc(song.reason)}">${esc(song.reason)}</span>`
            : '';
        const originNote = song._discoverSource && song._discoverSource !== song.source
            ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-600 dark:text-cyan-300 whitespace-nowrap flex-shrink-0">自${SOURCE_NAMES[song._discoverSource] || song._discoverSource}匹配</span>`
            : (song._converting
                ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-600 dark:text-cyan-300 whitespace-nowrap flex-shrink-0"><i class="fas fa-circle-notch fa-spin mr-1 text-[9px]"></i>转源中</span>'
                : (song._convertFailed
                    ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-500 whitespace-nowrap flex-shrink-0">转源失败</span>'
                    : (song.needsConvert ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:text-amber-300 whitespace-nowrap flex-shrink-0">点击转源</span>' : '')));
        const altBtn = song._alternates?.length
            ? `<button type="button" onclick="event.stopPropagation(); window.DiscoverManager.pickAlternate('${listRefName}', ${idx})" class="text-[10px] px-1.5 py-0.5 rounded border t-border-main hover:border-emerald-500 t-text-muted hover:text-emerald-500 transition-colors whitespace-nowrap flex-shrink-0" title="切换备选平台音源">+${song._alternates.length}源</button>`
            : '';
        const dislikeBtn = listRefName === 'radar'
            ? `<button type="button" onclick="event.stopPropagation(); window.DiscoverManager.dislikeRadarSong(${idx})"
                        class="discover-secondary-action p-1.5 sm:p-2 rounded-lg t-text-muted hover:text-rose-500 hover:bg-rose-500/10 transition-colors" title="不喜欢 / 跳过">
                    <i class="fas fa-thumbs-down text-xs"></i>
                </button>`
            : '';
        const isQishuiOwnedView = listRefName === 'qishuiHub' && (
            state.qishuiHub.tab === 'liked'
            || Boolean(state.qishuiHub.activePlaylist?.isOwned)
            || Boolean(state.qishuiHub.activePlaylist?.isLiked)
        );
        const removeQishuiBtn = isQishuiOwnedView && (song?.meta?.qishuiTrackId || song?.source === 'qishui')
            ? `<button type="button" onclick="event.stopPropagation(); window.DiscoverManager.removeFromQishuiPlaylist(${idx})"
                        class="discover-secondary-action p-1.5 sm:p-2 rounded-lg t-text-muted hover:text-rose-500 hover:bg-rose-500/10 transition-colors" title="从该汽水歌单移除">
                    <i class="fas fa-trash-can text-xs"></i>
                </button>`
            : '';
        const isBili = (song._discoverSource || song.source) === 'bili';
        const mobileMenuItems = [
            listRefName === 'radar' ? `<button type="button" onclick="event.stopPropagation(); this.closest('details').open=false; window.DiscoverManager.dislikeRadarSong(${idx})">不喜欢 / 跳过</button>` : '',
            isQishuiOwnedView && (song?.meta?.qishuiTrackId || song?.source === 'qishui') ? `<button type="button" onclick="event.stopPropagation(); this.closest('details').open=false; window.DiscoverManager.removeFromQishuiPlaylist(${idx})">从该汽水歌单移除</button>` : '',
            `<button type="button" onclick="event.stopPropagation(); this.closest('details').open=false; window.DiscoverManager.playNextFrom('${listRefName}', ${idx})">下一首播放</button>`,
            `<button type="button" onclick="event.stopPropagation(); this.closest('details').open=false; window.DiscoverManager.seedFromRef('${listRefName}', ${idx})">找相似歌曲</button>`
        ].filter(Boolean).join('');

        const actionsHtml = isBili ? '' : `
            <div class="discover-song-actions flex items-center gap-0.5 flex-shrink-0 opacity-85 group-hover:opacity-100">
                ${dislikeBtn}
                ${removeQishuiBtn}
                <button type="button" onclick="event.stopPropagation(); window.DiscoverManager.playNextFrom('${listRefName}', ${idx})"
                        class="discover-secondary-action p-1.5 sm:p-2 rounded-lg t-text-muted hover:text-emerald-500 hover:bg-emerald-500/10 transition-colors" title="下一首播放">
                    <i class="fas fa-step-forward text-xs"></i>
                </button>
                <button type="button" onclick="event.stopPropagation(); window.DiscoverManager.seedFromRef('${listRefName}', ${idx})"
                        class="discover-secondary-action p-1.5 sm:p-2 rounded-lg t-text-muted hover:text-cyan-500 hover:bg-cyan-500/10 transition-colors" title="找相似歌曲">
                    <i class="fas fa-wand-magic-sparkles text-xs"></i>
                </button>
                <button type="button" onclick="event.stopPropagation(); window.DiscoverManager.addFrom('${listRefName}', ${idx})"
                        class="p-1.5 sm:p-2 rounded-lg text-emerald-500 hover:bg-emerald-500/10 transition-colors" title="添加到歌单">
                    <i class="fas fa-plus text-xs"></i>
                </button>
                <details class="queue-actions md:hidden" onclick="event.stopPropagation()">
                    <summary aria-label="更多操作" title="更多操作" class="t-text-muted hover:t-text-main"><i class="fas fa-ellipsis-v text-xs" aria-hidden="true"></i></summary>
                    <div class="queue-actions-menu t-bg-panel border t-border-main">${mobileMenuItems}</div>
                </details>
            </div>`;

        const serverBadgeKey = window.ServerFileState ? window.ServerFileState.songKey(song) : '';
        const serverBadgeSpan = serverBadgeKey ? `<span class="flex-shrink-0 inline-flex items-center" data-server-badge="${esc(serverBadgeKey)}"></span>` : '';
        const extraBadgesHtml = `<div class="discover-extra-badges flex items-center gap-1 mt-1 overflow-hidden whitespace-nowrap">${serverBadgeSpan}${recEngineBadge}${reasonBadge}${originNote}${altBtn}</div>`;

        const playingCls = isSongCurrentlyPlaying(song) ? ' is-playing' : '';
        return `
        <div class="discover-song-card group flex items-center gap-2.5 sm:gap-3 p-2.5 rounded-xl t-bg-panel border t-border-main hover:border-emerald-500/50 cursor-pointer${playingCls}"
             data-song-key="${esc(songKey(song))}"
             data-song-uid="${getSongUid(song)}"
             onclick="window.DiscoverManager.playFrom('${listRefName}', ${idx})">
            <div class="relative w-12 h-12 rounded-lg overflow-hidden flex-shrink-0 bg-gray-200 dark:bg-gray-800">
                ${renderCoverWithTextFallback(song.img, song.name, '', 160, 160)}
                <div class="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <i class="fas fa-play text-white text-xs"></i>
                </div>
            </div>
            <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 min-w-0">
                    <div class="font-semibold text-sm t-text-main truncate dynamic-marquee min-w-0" data-text="${esc(song.name)}" title="${esc(song.name)}">${esc(song.name)}</div>
                    ${window.SongMvManager ? window.SongMvManager.renderBadge(song) : ''}
                    ${sourceBadgesHtml}
                    <span data-rating-badges data-card-ref="${esc(listRefName)}" data-card-idx="${idx}" class="inline-flex items-center gap-1 flex-shrink-0"></span>
                </div>
                <div class="flex items-center gap-1.5 text-xs t-text-muted mt-0.5 min-w-0">
                    <div class="truncate dynamic-marquee min-w-0 flex-1" data-text="${esc(song.singer || '未知歌手')}" title="${esc(song.singer || '未知歌手')}">${esc(song.singer || '未知歌手')}</div>
                </div>
                ${extraBadgesHtml}
            </div>
            ${actionsHtml}
        </div>`;
    }

    function attachCardRatings(container) {
        if (!container) return;
        window.applyMarqueeChecks?.(container);
        window.ServerFileState?.paintBadges(container);
        if (!window.RatingManager?.attachTag) return;
        container.querySelectorAll('[data-rating-badges][data-card-ref]').forEach(badgeEl => {
            const list = getListByRef(badgeEl.dataset.cardRef);
            const song = list[Number(badgeEl.dataset.cardIdx)];
            if (song) window.RatingManager.attachTag(badgeEl, song);
        });
    }

    function filterPlayableConverted(list) {
        if (!Array.isArray(list)) return [];
        return state.hideUnconverted ? list.filter(s => s && (!s.needsConvert || s._converting)) : list;
    }

    function getDiscoverPreferredSources() {
        const userOrder = Array.isArray(window.settings?.mergeSourcePriority) && window.settings.mergeSourcePriority.length
            ? window.settings.mergeSourcePriority
            : null;
        if (userOrder) return [...userOrder, 'deezer', 'apple'];
        const cfg = getDiscoverConfig();
        return Array.isArray(cfg.convertOrder) && cfg.convertOrder.length
            ? [...cfg.convertOrder, 'deezer', 'apple']
            : ['tx', 'wy', 'kw', 'kg', 'mg', 'deezer', 'apple'];
    }

    function getFilteredSceneSongs() {
        const list = filterPlayableConverted(state.sceneSongs);
        return state.songMergeEnabled ? mergeDiscoverSongs(list) : list;
    }

    function getFilteredRadarSongs() {
        const list = filterPlayableConverted(state.radarSongs);
        return state.songMergeEnabled ? mergeDiscoverSongs(list) : list;
    }

    function getListByRef(ref) {
        if (ref === 'songs') return filterPlayableConverted(getFilteredSongs());
        if (ref === 'radar') return getFilteredRadarSongs();
        if (ref === 'scene') return getFilteredSceneSongs();
        if (ref === 'modal') return filterPlayableConverted(state.modalSongs);
        if (ref === 'qishuiHub') return getFilteredQishuiHubSongs();
        return [];
    }

    function normalizeMergeName(str) {
        return String(str || '')
            .normalize('NFKC')
            .toLowerCase()
            .replace(/[\s·・,，.。!！?？:：;；'"‘’“”《》<>【】[\]()（）\-_/\\]+/g, '')
            .trim();
    }

    function normalizeMergeSinger(str) {
        return String(str || '')
            .normalize('NFKC')
            .toLowerCase()
            .replace(/[（(\[【].*?[）)\]】]/g, '')
            .split(/[、,，/&／|;；]+|\s+(?:feat\.?|ft\.?|x)\s+/i)
            .map(s => s.replace(/[\s·・.。'"‘’“”\-_]+/g, '').trim())
            .filter(Boolean)
            .sort()
            .join(',');
    }

    function mergeDiscoverSongs(list) {
        if (!Array.isArray(list) || !list.length) return [];
        const cfg = getDiscoverConfig();
        const order = Array.isArray(cfg.convertOrder) && cfg.convertOrder.length
            ? cfg.convertOrder
            : ['tx', 'wy', 'kw', 'kg', 'mg'];
        const playableDirect = new Set(['tx', 'wy', 'kg', 'kw', 'mg']);
        const rankOf = (s) => {
            const directPenalty = (s.needsConvert || !playableDirect.has(s.source)) ? 100 : 0;
            const idx = order.indexOf(s.source);
            return directPenalty + (idx >= 0 ? idx : 50);
        };
        const groups = new Map();
        const orderedKeys = [];
        for (const song of list) {
            const nameKey = normalizeMergeName(song?.name);
            const singerKey = normalizeMergeSinger(song?.singer);
            const key = nameKey ? `${nameKey}::${singerKey}` : `raw:${songKey(song)}`;
            if (!groups.has(key)) {
                groups.set(key, []);
                orderedKeys.push(key);
            }
            groups.get(key).push(song);
        }
        return orderedKeys.map(k => {
            const preferredSrc = state.manualSongSource.get(k);
            const members = groups.get(k).slice().sort((a, b) => {
                if (preferredSrc) {
                    if (a.source === preferredSrc && b.source !== preferredSrc) return -1;
                    if (b.source === preferredSrc && a.source !== preferredSrc) return 1;
                }
                return rankOf(a) - rankOf(b);
            });
            const uniqueBySource = [];
            const seenSrc = new Set();
            for (const m of members) {
                const src = m.source || 'unknown';
                if (!seenSrc.has(src)) {
                    seenSrc.add(src);
                    uniqueBySource.push(m);
                }
            }
            if (uniqueBySource.length <= 1) return members[0];
            const primary = { ...uniqueBySource[0] };
            primary._mergedSources = uniqueBySource;
            const existingAlts = Array.isArray(primary._alternates) ? primary._alternates : [];
            const altMap = new Map();
            for (const alt of [...uniqueBySource.slice(1), ...existingAlts]) {
                if (alt && alt.source !== primary.source && !altMap.has(alt.source)) {
                    altMap.set(alt.source, alt);
                }
            }
            if (altMap.size) primary._alternates = Array.from(altMap.values());
            return primary;
        });
    }

    function getFilteredSongs() {
        if (state.songFilter === 'bili') return state.overview?.biliSongs || [];
        const list = state.overview?.songs || [];
        const filtered = state.songFilter === 'all'
            ? list
            : list.filter(s => (s._discoverSource || s.source) === state.songFilter);
        return state.songMergeEnabled ? mergeDiscoverSongs(filtered) : filtered;
    }

    function renderSongs() {
        const el = document.getElementById('discover-songs-grid');
        const moreWrap = document.getElementById('discover-songs-more-wrap');
        const moreLabel = document.getElementById('discover-songs-more-label');
        if (!el) return;
        if (isSectionLoading('songs')) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = renderCenteredLoading('正在加载新歌速递...');
            return;
        }
        const list = filterPlayableConverted(getFilteredSongs());
        if (!list.length) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-10 text-center t-text-muted text-sm">当前筛选下暂无推荐歌曲</div>';
            return;
        }
        const isOverview = state.subTab === 'overview';
        const previewLimit = 8;
        const visibleList = isOverview ? list.slice(0, previewLimit) : list;
        el.innerHTML = visibleList.map((song, i) => renderSongCard(song, i, 'songs')).join('');
        attachCardRatings(el);
        if (moreWrap) {
            const moreBtn = moreWrap.querySelector('button');
            if (isOverview) {
                moreWrap.classList.toggle('hidden', list.length <= previewLimit);
                if (moreLabel) moreLabel.textContent = `查看全部新歌（共 ${list.length} 首）›`;
                if (moreBtn) moreBtn.onclick = () => setSubTab('fresh');
            } else {
                moreWrap.classList.remove('hidden');
                if (moreLabel) moreLabel.textContent = `加载更多新歌（已显示 ${list.length} 首）`;
                if (moreBtn) moreBtn.onclick = () => loadMoreSongs();
            }
        }
    }

    const SCENE_ICON_RULES = [
        // 节日 / 宗教 / 文化（优先于通用流派匹配）
        [/Hanukkah|光明节/i, 'fa-menorah'],
        [/圣诞|Christmas|冬季|Winter|雪/i, 'fa-snowflake'],
        [/假日|节日|Holiday|新年|春节/i, 'fa-gifts'],
        [/骄傲月|Pride/i, 'fa-rainbow'],
        [/福音|灵修|Gospel|Christian|Devotional|圣歌/i, 'fa-church'],
        [/佛系|禅意|静心|冥想|Meditation/i, 'fa-spa'],

        // 地域与语种流派（必须在通用“流行”之前匹配）
        [/阿拉伯|Arabic|中东/i, 'fa-mosque'],
        [/宝莱坞|印度|Bollywood|Indian/i, 'fa-om'],
        [/非洲|African|Afro/i, 'fa-earth-africa'],
        [/拉丁|Latin/i, 'fa-pepper-hot'],
        [/雷鬼|Reggae|加勒比/i, 'fa-sun'],
        [/K-pop|kpop|韩语|韩流|韩国流行/i, 'fa-star'],
        [/日语|日系|J-pop|jpop|日本流行|动漫|Anime/i, 'fa-torii-gate'],
        [/粤语|港乐|港风|Cantopop/i, 'fa-record-vinyl'],
        [/国风|古风|中国风|戏腔|华语|Mandopop|C-Pop/i, 'fa-fan'],
        [/欧美|英文|英语|西方/i, 'fa-earth-americas'],
        [/欧洲|法语|德语|意语/i, 'fa-earth-europe'],
        [/亚洲|Asian/i, 'fa-earth-asia'],

        // 特定音乐流派
        [/独立|另类|Indie|Alternative/i, 'fa-sliders'],
        [/重金属|金属|Metal/i, 'fa-skull'],
        [/摇滚|Rock|朋克|Punk/i, 'fa-hand-back-fist'],
        [/说唱|Rap|嘻哈|Hip-Hop|HipHop/i, 'fa-microphone-lines'],
        [/影视|原声带|原声|Soundtrack|电影|剧集/i, 'fa-film'],
        [/民谣|Folk|吉他|文艺|Acoustic/i, 'fa-guitar'],
        [/古典|交响|钢琴|巴洛克|Classical/i, 'fa-landmark'],
        [/小酒馆|微醺|酒吧|清吧|爵士|Jazz/i, 'fa-martini-glass'],
        [/蓝调|布鲁斯|Blues/i, 'fa-record-vinyl'],
        [/电音|电子|EDM|低音|舞曲|Dance|Electronic/i, 'fa-bolt-lightning'],
        [/轻音乐|纯音乐|器乐|Instrumental/i, 'fa-feather'],
        [/戏剧|戏曲|舞台|音乐剧|Musical/i, 'fa-masks-theater'],
        [/乡村|田园|农场|Country/i, 'fa-hat-cowboy'],
        [/怀旧|老歌|复古|经典|年代|Decades|70s|80s|90s|00s/i, 'fa-clock-rotate-left'],
        [/儿歌|童谣|亲子|宝宝|儿童|Kids|Family/i, 'fa-child'],

        // 出行与场景
        [/驾车|开车|车载|自驾|Driving/i, 'fa-car'],
        [/通勤|地铁|公交|路上|Commute/i, 'fa-train'],
        [/旅行|出游|度假|飞行|Travel/i, 'fa-plane'],
        [/骑行|单车|Cycling/i, 'fa-bicycle'],

        // 作息与时段
        [/深夜|EMO|emo/i, 'fa-moon'],
        [/夜晚|晚安|夜色|Night/i, 'fa-cloud-moon'],
        [/助眠|睡眠|睡前|入眠|Sleep/i, 'fa-bed'],
        [/起床|清晨|早安|阳光|唤醒|Morning/i, 'fa-sun'],
        [/雨天|下雨|阴天|Rain/i, 'fa-cloud-rain'],
        [/海边|沙滩|海浪|夏日|Summer|Beach/i, 'fa-umbrella-beach'],

        // 运动与能量
        [/健身|锻炼|运动|跑步|燃脂|训练|Workout|Fitness/i, 'fa-dumbbell'],
        [/焕活|能量|活力|提神|Energize|Energy/i, 'fa-bolt'],

        // 学习、工作与生活
        [/专注|Focus|工作|办公|效率/i, 'fa-bullseye'],
        [/图书馆|自习|读书|学习|Study/i, 'fa-book-open'],
        [/摸鱼|划水|下班/i, 'fa-fish'],
        [/咖啡|下午茶|茶|Coffee/i, 'fa-mug-hot'],
        [/洗澡|沐浴|浴室|Shower/i, 'fa-shower'],
        [/打扫|家务|整理|清洁/i, 'fa-broom'],
        [/躺平|沙发|宅家|居家|Home/i, 'fa-couch'],
        [/打游戏|游戏|电竞|开黑|Gaming/i, 'fa-gamepad'],

        // 情绪与心情
        [/悲伤|伤感|难过|Sad/i, 'fa-face-sad-tear'],
        [/失恋|疗伤|心碎|Heartbreak/i, 'fa-heart-crack'],
        [/情歌|浪漫|恋爱|甜蜜|心动|Romance|Love/i, 'fa-heart'],
        [/快乐|开心|愉悦|元气|好心情|Feel good|Happy/i, 'fa-face-smile'],
        [/放松|Chill|休闲|惬意|发呆|Relax/i, 'fa-leaf'],
        [/治愈|温暖|温柔|Heal/i, 'fa-seedling'],
        [/甜美|女声|少女/i, 'fa-wand-magic-sparkles'],
        [/好运|幸运|锦鲤|许愿/i, 'fa-clover'],

        // 社交、派对与通用
        [/DJ|打碟|蹦迪/i, 'fa-compact-disc'],
        [/派对|Party|聚会|狂欢/i, 'fa-champagne-glasses'],
        [/KTV|翻唱|合唱|Karaoke/i, 'fa-microphone'],
        [/沉浸|0\.8x|0\.8|声波|环绕/i, 'fa-wave-square'],
        [/抖音|漫游|短视频|探索/i, 'fa-compass'],
        [/随心|R&B|耳机|私藏/i, 'fa-headphones'],
        [/热歌|热门|流行|爆款|燃|Pop|Trending/i, 'fa-fire'],
        [/榜单|新歌|精选|Top|New/i, 'fa-crown'],
        [/播客|电台|Podcast|Radio/i, 'fa-podcast'],
    ];

    function getSceneFallbackIcon(name) {
        const text = String(name || '');
        for (const [pattern, icon] of SCENE_ICON_RULES) {
            if (pattern.test(text)) return icon;
        }
        return 'fa-music';
    }

    function renderSceneCover(scene) {
        const name = String(scene?.name || '场景电台').trim();
        const imgUrl = scene?.img ? String(scene.img).trim() : '';
        let hash = 0;
        for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
        const [c1, c2] = COVER_PALETTES[Math.abs(hash) % COVER_PALETTES.length];
        const bgStyle = `background: linear-gradient(135deg, ${c1}, ${c2});`;
        const icon = getSceneFallbackIcon(name);
        if (imgUrl && scene?.source === 'qishui') {
            return `<div class="w-full h-full flex items-center justify-center select-none" style="${bgStyle}">
                <img src="${esc(imgUrl)}" alt="${esc(name)}" loading="lazy"
                     onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.classList.remove('hidden');"
                     class="w-10 h-10 sm:w-11 sm:h-11 object-contain drop-shadow-sm">
                <i class="hidden fas ${icon} text-2xl sm:text-3xl text-white drop-shadow-sm"></i>
            </div>`;
        }
        const fallbackDiv = `<div class="${imgUrl ? 'hidden ' : ''}w-full h-full flex items-center justify-center select-none" style="${bgStyle}"><i class="fas ${icon} text-2xl sm:text-3xl text-white drop-shadow-sm"></i></div>`;
        if (!imgUrl) return fallbackDiv;
        return `<img src="${esc(imgUrl)}" alt="${esc(name)}" loading="lazy"
                     onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.classList.remove('hidden');"
                     class="w-full h-full object-cover">${fallbackDiv}`;
    }

    function renderScenes() {
        const el = document.getElementById('discover-scenes-rail');
        if (!el) return;
        const isGrid = state.subTab === 'scenes';
        el.className = isGrid
            ? 'grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-3'
            : 'discover-scroll-rail';
        if (isSectionLoading('scenes')) {
            el.innerHTML = renderCenteredLoading('正在加载场景电台...');
            return;
        }
        const rawAll = state.overview?.scenes || [];
        const personalScene = state.qishuiProfile?.enabled
            ? [{ id: '__qishui_personal__', name: '汽水私人漫游', group: '支持熟悉/尝鲜', source: 'qishui', img: '' }]
            : [];
        const all = [...personalScene, ...rawAll];
        const list = state.sceneFilter === 'all' ? all : all.filter(s => s.source === state.sceneFilter);
        if (!list.length) {
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无场景电台</div>';
            return;
        }
        el.innerHTML = list.map(scene => {
            const active = state.activeScene?.id === scene.id && state.activeScene?.source === scene.source;
            return `
            <button type="button" onclick="window.DiscoverManager.openScene('${esc(scene.source)}', '${esc(scene.id)}', '${esc(scene.name)}')"
                    class="discover-scene-chip ${isGrid ? 'w-full' : 'flex-shrink-0 w-32 sm:w-36'} rounded-2xl p-2.5 text-left border transition-all ${active ? 'border-emerald-500 bg-emerald-500/10 shadow-md' : 't-bg-panel t-border-main hover:border-emerald-500/40'}">
                <div class="relative w-full aspect-[16/10] rounded-xl overflow-hidden mb-2 bg-slate-900/10 dark:bg-slate-900/40">
                    ${renderSceneCover(scene)}
                    <span class="absolute top-1.5 right-1.5 inline-flex rounded-md bg-white/85 dark:bg-slate-900/80 backdrop-blur-sm shadow-sm">${renderSourceTag(scene.source)}</span>
                </div>
                <div class="font-bold text-xs t-text-main truncate">${esc(scene.name)}</div>
                <div class="text-[10px] t-text-muted truncate">${esc(scene.group || '精选电台')}</div>
            </button>`;
        }).join('');
    }

    function renderSceneTitle() {
        const titleEl = document.getElementById('discover-scene-title');
        if (!titleEl || !state.activeScene) return;
        const all = state.sceneSongs || [];
        const convertingCount = all.filter(s => Boolean(s?._converting)).length;
        const failedCount = all.filter(s => !s?._converting && Boolean(s?._convertFailed || s?.needsConvert)).length;
        const convertedCount = all.length - convertingCount - failedCount;
        const isPersonalRoam = state.activeScene.source === 'qishui'
            && state.activeScene.id === '__qishui_personal__'
            && Boolean(state.qishuiProfile?.enabled);
        const prefTag = isPersonalRoam
            ? `<span class="px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border border-cyan-500/30 text-[11px] font-medium">${state.qishuiPref === 'fresh' ? '尝鲜' : '熟悉'}</span>`
            : '';
        const okTag = `<span class="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[11px] font-medium">成功 ${convertedCount} 首</span>`;
        const convTag = convertingCount > 0
            ? `<span class="px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 text-[11px] font-medium">转源中 ${convertingCount} 首</span>`
            : '';
        const failTag = failedCount > 0
            ? `<span class="px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-600 dark:text-rose-300 text-[11px] font-medium">失败 ${failedCount} 首</span>`
            : '';
        titleEl.className = 'flex flex-wrap items-center gap-1.5 font-bold text-sm t-text-main';
        titleEl.innerHTML = `<span>${esc(state.activeScene.name)}</span>${prefTag}${okTag}${convTag}${failTag}`;
    }

    function renderScenePanel() {
        const panel = document.getElementById('discover-scene-panel');
        const listEl = document.getElementById('discover-scene-songs');
        const moreWrap = document.getElementById('discover-scene-more-wrap');
        const moreLabel = document.getElementById('discover-scene-more-label');
        if (!panel || !listEl) return;
        if (!state.activeScene) {
            panel.classList.add('hidden');
            if (moreWrap) moreWrap.classList.add('hidden');
            return;
        }
        panel.classList.remove('hidden');
        const visibleSongs = getFilteredSceneSongs();
        renderSceneTitle();
        if (state.sceneLoading) {
            if (moreWrap) moreWrap.classList.add('hidden');
            listEl.innerHTML = '<div class="col-span-full py-8 text-center t-text-muted text-sm"><i class="fas fa-circle-notch fa-spin text-emerald-500 mr-2"></i>正在调频并匹配可播音源...</div>';
            return;
        }
        if (!visibleSongs.length) {
            if (moreWrap) moreWrap.classList.toggle('hidden', !state.sceneSongs.length);
            listEl.innerHTML = state.sceneSongs.length
                ? '<div class="col-span-full py-8 text-center t-text-muted text-sm">当前曲目均转源失败，可关闭右上角「去除转源失败」查看或点击刷新更多</div>'
                : '<div class="col-span-full py-8 text-center t-text-muted text-sm">暂未获取到该场景曲目</div>';
            if (moreLabel) moreLabel.textContent = `刷新更多曲目（已加载 ${state.sceneSongs.length} 首）`;
            return;
        }
        listEl.innerHTML = visibleSongs.map((s, i) => renderSongCard(s, i, 'scene')).join('');
        attachCardRatings(listEl);
        if (moreWrap) moreWrap.classList.remove('hidden');
        if (moreLabel) moreLabel.textContent = `刷新更多曲目（已显示 ${visibleSongs.length} 首）`;
    }

    function renderTxTags() {
        const el = document.getElementById('discover-tx-tags');
        if (!el) return;
        const tags = state.overview?.txTags || [];
        if (!tags.length) { el.innerHTML = ''; return; }
        el.innerHTML = `<span class="text-[11px] t-text-muted mr-1">QQ分类：</span>` + tags.map(t => {
            const active = Number(state.txTagId) === Number(t.id);
            return `<button type="button" onclick="window.DiscoverManager.exploreTxTag(${Number(t.id)}, '${esc(t.name)}')"
                class="px-2 py-0.5 rounded-md border text-[11px] transition-colors ${active ? 'bg-emerald-500 text-white border-emerald-500' : 't-bg-panel t-border-main t-text-muted hover:border-emerald-500'}">${esc(t.name)}</button>`;
        }).join('');
    }

    function renderMgTags() {
        const el = document.getElementById('discover-mg-tags');
        if (!el) return;
        const tags = state.overview?.mgTags || [];
        if (!tags.length) { el.innerHTML = ''; return; }
        el.innerHTML = `<span class="text-[11px] t-text-muted mr-1">咪咕标签：</span>` + tags.map(t => {
            const active = String(state.mgTagId || '') === String(t.id);
            return `<button type="button" onclick="window.DiscoverManager.exploreMgTag('${esc(t.id)}', '${esc(t.name)}')"
                class="px-2 py-0.5 rounded-md border text-[11px] transition-colors ${active ? 'bg-emerald-500 text-white border-emerald-500' : 't-bg-panel t-border-main t-text-muted hover:border-emerald-500'}">${esc(t.name)}</button>`;
        }).join('');
    }

    function renderArtistInitials() {
        const el = document.getElementById('discover-artist-initials');
        if (!el) return;
        const items = [{ label: '热门', code: -1 }];
        for (let c = 65; c <= 90; c++) {
            items.push({ label: String.fromCharCode(c), code: c });
        }
        items.push({ label: '#', code: 0 });
        el.innerHTML = `<span class="t-text-muted mr-1">首字母：</span>` + items.map(it => {
            const active = Number(state.artistInitial) === it.code;
            return `<button type="button" data-artist-initial="${it.code}" onclick="window.DiscoverManager?.exploreArtists(null, null, ${it.code})"
                class="px-2 py-0.5 rounded-md border transition-colors ${active ? 'bg-emerald-500 text-white border-emerald-500' : 't-bg-panel t-border-main t-text-muted hover:border-emerald-500'}">${it.label}</button>`;
        }).join('');
    }

    function openDiscoverEntityModal(kind, idx) {
        const isAlbum = kind === 'album';
        const entity = isAlbum ? state._renderedAlbums[idx] : state._renderedArtists[idx];
        if (!entity) return;
        const modal = document.getElementById('merged-sources-modal');
        const titleEl = document.getElementById('merged-sources-modal-title');
        const subtitleEl = document.getElementById('merged-sources-modal-subtitle');
        const listEl = document.getElementById('merged-sources-modal-list');
        if (!modal || !listEl) return;

        const members = window.EntityMerge ? window.EntityMerge.sources(entity) : [entity];
        const typeLabel = isAlbum ? '专辑' : '歌手';
        const badgeCls = isAlbum
            ? 't-badge-purple border-purple-200 dark:border-purple-500/30'
            : 't-badge-blue border-blue-200 dark:border-blue-500/30';

        if (titleEl) {
            titleEl.innerHTML = `<span class="inline-flex items-center gap-2 min-w-0"><span class="truncate">${esc(entity.name || `多平台${typeLabel}`)}</span><span class="song-tag ${badgeCls}">${typeLabel}</span></span>`;
        }
        if (subtitleEl) {
            subtitleEl.textContent = isAlbum
                ? `${entity.artistName || entity.singer || '未知歌手'} · 共 ${members.length} 个平台`
                : `共 ${members.length} 个平台 · 点击进入对应平台详情`;
        }

        listEl.innerHTML = '';
        members.forEach((m, memberIdx) => {
            const mSource = m.source || 'wy';
            const row = document.createElement('div');
            row.className = 'flex items-center gap-3 p-2.5 sm:p-3 rounded-xl border t-border-main t-bg-main/40 hover:t-bg-item-hover hover:border-emerald-500/40 transition-all cursor-pointer';
            const thumbUrl = esc(m.img || m.picUrl || entity.img || '/music/assets/logo.svg');
            const avatarCls = isAlbum ? 'rounded-lg' : 'rounded-full';
            const hostBadge = memberIdx === 0
                ? '<span class="song-tag t-badge-green border-emerald-200 dark:border-emerald-500/30">主显示</span>'
                : '';
            const countTags = isAlbum
                ? (m.size ? `<span class="song-tag t-badge-purple border-purple-200 dark:border-purple-500/30">${m.size} 首</span>` : '')
                : `${m.albumSize ? `<span class="song-tag t-badge-indigo border-indigo-200 dark:border-indigo-500/30">${m.albumSize} 专辑</span>` : ''}${m.musicSize ? `<span class="song-tag t-badge-cyan border-cyan-200 dark:border-cyan-500/30">${m.musicSize} 单曲</span>` : ''}`;
            const subText = isAlbum ? (m.singer || m.artistName || '未知歌手') : `${SOURCE_NAMES[mSource] || mSource} 歌手主页`;

            row.innerHTML = `
                <div class="w-11 h-11 ${avatarCls} overflow-hidden flex-shrink-0 border t-border-main bg-gray-200 dark:bg-gray-800">
                    <img src="${thumbUrl}" onerror="this.src='/music/assets/logo.svg'" class="w-full h-full object-cover" alt="">
                </div>
                <div class="flex-1 min-w-0">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="text-xs sm:text-sm font-bold t-text-main truncate max-w-[140px]">${esc(m.name || entity.name || '')}</span>
                        ${renderSourceTag(mSource)}
                        ${hostBadge}
                    </div>
                    <div class="flex items-center gap-1 flex-wrap mt-1">
                        ${countTags}
                        <span class="text-[11px] t-text-muted truncate">${esc(subText)}</span>
                    </div>
                </div>
                <button type="button" class="px-2.5 h-8 rounded-lg flex items-center justify-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20 transition-colors flex-shrink-0">
                    <span>进入</span><i class="fas fa-chevron-right text-[10px]"></i>
                </button>
            `;
            row.addEventListener('click', () => {
                window.closeMergedSourcesModal?.();
                if (isAlbum) {
                    window.DiscoverManager?.openAlbum(mSource, m.id, m.name || entity.name, m.singer || m.artistName || '', m.img || m.picUrl || '');
                } else {
                    window.DiscoverManager?.openArtist(m.id, m.name || entity.name, mSource);
                }
            });
            listEl.appendChild(row);
        });

        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    function renderArtists() {
        renderArtistInitials();
        const el = document.getElementById('discover-artists-rail');
        const moreWrap = document.getElementById('discover-artists-more-wrap');
        const moreLabel = document.getElementById('discover-artists-more-label');
        if (!el) return;
        const cfg = getDiscoverConfig();
        const isGrid = state.subTab === 'artists';
        el.className = isGrid
            ? 'grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-3'
            : 'discover-scroll-rail';
        if (isSectionLoading('artists')) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = renderCenteredLoading('正在加载热门歌手...');
            return;
        }
        const filtered = (state.overview?.artists || []).filter(a => {
            const src = a.source || 'wy';
            if (!cfg.artistSources.includes(src)) return false;
            return state.artistFilter === 'all' || src === state.artistFilter;
        });
        if (!filtered.length) {
            state._renderedArtists = [];
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无歌手推荐</div>';
            return;
        }
        const list = (state.songMergeEnabled && window.EntityMerge)
            ? window.EntityMerge.mergeInto([], filtered.map(a => ({ ...a, picUrl: a.img || a.picUrl || '' })), {
                type: 'singer',
                preferredSources: getDiscoverPreferredSources(),
            })
            : filtered;
        state._renderedArtists = list;

        el.innerHTML = list.map((a, idx) => {
            const members = window.EntityMerge ? window.EntityMerge.sources(a) : [a];
            const info = window.EntityMerge ? window.EntityMerge.summary(a, 'singer') : { picUrl: a.img, musicSize: a.musicSize || 0, platformCount: 1 };
            const primarySrc = a.source || 'wy';
            const coverImg = info.picUrl || a.img || '';
            const multiBadge = members.length > 1
                ? `<button type="button" onclick="event.stopPropagation(); window.DiscoverManager?.openDiscoverEntityModal('artist', ${idx})"
                        title="已聚合 ${members.length} 个平台，点击查看"
                        class="absolute top-2 left-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-bold t-badge-purple border border-purple-200 dark:border-purple-500/30 shadow-sm z-10 hover:scale-105 transition-transform">
                        <i class="fas fa-layer-group text-[8px]"></i><span>${members.length} 平台</span>
                   </button>`
                : '';
            const sourceTags = members.length > 1
                ? `<button type="button" onclick="event.stopPropagation(); window.DiscoverManager?.openDiscoverEntityModal('artist', ${idx})"
                        title="点击切换平台" class="inline-flex items-center gap-1 flex-wrap justify-center hover:opacity-85 transition-opacity">
                        ${members.slice(0, 2).map(m => renderSourceTag(m.source || 'wy')).join('')}
                        ${members.length > 2 ? `<span class="song-tag t-badge-purple border-purple-200 dark:border-purple-500/30">+${members.length - 2}</span>` : ''}
                   </button>`
                : renderSourceTag(primarySrc);
            const countTag = info.musicSize
                ? `<span class="song-tag t-badge-cyan border-cyan-200 dark:border-cyan-500/30">${info.musicSize}首</span>`
                : `<span class="song-tag t-badge-slate border-slate-300 dark:border-slate-500/30">热门歌手</span>`;

            return `
            <div onclick="window.DiscoverManager.openArtist('${esc(a.id)}', '${esc(a.name)}', '${esc(primarySrc)}')"
                 class="discover-playlist-card group ${isGrid ? 'w-full' : 'flex-shrink-0 w-28 sm:w-32'} rounded-2xl t-bg-panel border t-border-main p-2.5 text-center hover:border-emerald-500/50 cursor-pointer relative">
                ${multiBadge}
                <div class="relative w-16 h-16 sm:w-20 sm:h-20 mx-auto rounded-full overflow-hidden mb-2 mt-1 bg-gray-200 dark:bg-gray-800 border t-border-main">
                    ${renderCoverWithTextFallback(coverImg, a.name, '', 240, 240)}
                </div>
                <div class="font-bold text-xs t-text-main truncate">${esc(a.name)}</div>
                <div class="mt-1.5 flex items-center justify-center gap-1 flex-wrap min-w-0">
                    ${sourceTags}
                    ${countTag}
                </div>
            </div>`;
        }).join('');
        if (moreWrap) moreWrap.classList.remove('hidden');
        if (moreLabel) moreLabel.textContent = `加载更多歌手（已显示 ${list.length} 位）`;
    }

    const COVER_PALETTES = [
        ['#059669', '#0e7490', '#34d399'],
        ['#4f46e5', '#0284c7', '#818cf8'],
        ['#7c3aed', '#c026d3', '#c084fc'],
        ['#e11d48', '#d97706', '#fb7185'],
        ['#0d9488', '#2563eb', '#2dd4bf'],
        ['#9333ea', '#db2777', '#f472b6'],
        ['#2563eb', '#4338ca', '#60a5fa'],
        ['#d97706', '#dc2626', '#fbbf24'],
    ];

    function escapeXml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function wrapCoverTitleLines(text, maxLines = 3, maxUnitsPerLine = 11) {
        const clean = String(text || '精选').replace(/\s+/g, ' ').trim() || '精选';
        const unitOf = ch => (ch.charCodeAt(0) > 255 ? 2 : 1.05);
        const totalUnits = [...clean].reduce((sum, ch) => sum + unitOf(ch), 0);
        if (totalUnits <= maxUnitsPerLine) return [clean];

        const tokens = /\s/.test(clean) ? clean.split(' ') : [...clean];
        const joiner = /\s/.test(clean) ? ' ' : '';
        const lines = [];
        let cur = '';
        let curUnits = 0;

        for (const tok of tokens) {
            const tokUnits = [...tok].reduce((s, c) => s + unitOf(c), 0);
            const sepUnits = cur && joiner ? 1 : 0;
            if (cur && curUnits + sepUnits + tokUnits > maxUnitsPerLine) {
                lines.push(cur);
                if (lines.length >= maxLines) {
                    const last = lines[maxLines - 1];
                    lines[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : `${last}…`;
                    return lines;
                }
                cur = tok;
                curUnits = tokUnits;
            } else {
                cur = cur ? `${cur}${joiner}${tok}` : tok;
                curUnits += sepUnits + tokUnits;
            }
        }
        if (cur) lines.push(cur);
        return lines.slice(0, maxLines);
    }

    function buildCoverSvgDataUri(title, width = 300, height = 300) {
        const text = String(title || '精选').trim() || '精选';
        let hash = 0;
        for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
        const absHash = Math.abs(hash);
        const [c1, c2, c3] = COVER_PALETTES[absHash % COVER_PALETTES.length];
        const lines = wrapCoverTitleLines(text, height < width ? 2 : 3, height < width ? 14 : 11);
        const unitOf = ch => (ch.charCodeAt(0) > 255 ? 2 : 1.05);
        const maxLineUnits = Math.max(4, ...lines.map(l => [...l].reduce((s, c) => s + unitOf(c), 0)));
        const rawSize = Math.floor((width * 0.78) / (maxLineUnits * 0.56));
        const maxFont = lines.length === 1 ? Math.round(height * 0.16) : Math.round(height * 0.13);
        const fontSize = Math.max(18, Math.min(maxFont, rawSize));
        const lineHeight = Math.round(fontSize * 1.28);
        const startY = Math.round((height / 2) - ((lines.length - 1) * lineHeight) / 2 + fontSize * 0.34);

        const cx1 = 22 + (absHash % 35);
        const cy1 = 20 + ((absHash >> 3) % 30);
        const cx2 = 75 + ((absHash >> 5) % 20);
        const cy2 = 72 + ((absHash >> 7) % 22);

        const tspans = lines.map((line, i) =>
            `<tspan x="${width / 2}" y="${startY + i * lineHeight}">${escapeXml(line)}</tspan>`
        ).join('');

        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
            `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs>` +
            `<rect width="${width}" height="${height}" fill="url(#g)"/>` +
            `<circle cx="${cx1}%" cy="${cy1}%" r="${Math.round(width * 0.36)}" fill="${c3}" fill-opacity="0.18"/>` +
            `<circle cx="${cx2}%" cy="${cy2}%" r="${Math.round(width * 0.28)}" fill="#ffffff" fill-opacity="0.10"/>` +
            `<text text-anchor="middle" fill="#ffffff" fill-opacity="0.96" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif" font-weight="700" font-size="${fontSize}">${tspans}</text>` +
            `</svg>`;
        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg).replace(/[()']/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;
    }

    function applyCoverFallback(imgEl, width = 300, height = 300) {
        if (!imgEl) return;
        imgEl.onerror = null;
        const title = imgEl.dataset.fallbackTitle || imgEl.alt || '精选';
        imgEl.src = buildCoverSvgDataUri(title, width, height);
    }

    function renderCoverWithTextFallback(imgUrl, title, _textClass = '', width = 300, height = 300) {
        const text = String(title || '精选').trim() || '精选';
        const src = imgUrl ? String(imgUrl).trim() : '';
        const svgUri = buildCoverSvgDataUri(text, width, height);
        if (!src) {
            return `<img src="${svgUri}" alt="${esc(text)}" loading="lazy"
                         class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105">`;
        }
        return `<img src="${esc(src)}" alt="${esc(text)}" loading="lazy"
                     data-fallback-title="${esc(text)}"
                     style="background-image:url('${svgUri}');background-size:cover;background-position:center;"
                     onload="this.style.backgroundImage='none'"
                     onerror="window.DiscoverManager?.applyCoverFallback(this, ${width}, ${height})"
                     class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105">`;
    }

    async function fetchMissingToplistPreviews(items) {
        const pending = [];
        for (const t of items || []) {
            if (!t || !t.source || !t.id) continue;
            const key = `${t.source}:${t.id}`;
            if ((t.tracks || []).length || state.toplistPreviewAttempted.has(key) || state.toplistPreviewLoading.has(key)) continue;
            state.toplistPreviewLoading.add(key);
            state.toplistPreviewAttempted.add(key);
            pending.push({ source: t.source, id: t.id, key });
        }
        if (!pending.length) return;
        try {
            const res = await fetch('/api/music/discover/toplist-previews', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders() },
                body: JSON.stringify({ items: pending.map(({ source, id }) => ({ source, id })) }),
            });
            const data = await res.json();
            const previews = data?.previews || {};
            const allToplists = state.overview?.toplists || [];
            for (const item of pending) {
                const tracks = previews[item.key];
                if (Array.isArray(tracks) && tracks.length) {
                    const target = allToplists.find(t => t.source === item.source && String(t.id) === String(item.id));
                    if (target) target.tracks = tracks;
                }
            }
        } catch (_) {
            // 预览加载失败时静默回退到“点击查看完整榜单”
        } finally {
            for (const item of pending) state.toplistPreviewLoading.delete(item.key);
            renderToplists();
        }
    }

    function renderToplists() {
        const el = document.getElementById('discover-toplists-grid');
        const moreWrap = document.getElementById('discover-toplists-more-wrap');
        const moreLabel = document.getElementById('discover-toplists-more-label');
        if (!el) return;
        if (isSectionLoading('toplists')) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = renderCenteredLoading('正在加载榜单速览...');
            return;
        }
        const cfg = getDiscoverConfig();
        const all = (state.overview?.toplists || []).filter(t => cfg.toplistSources.includes(t.source || 'wy'));
        const filtered = state.toplistFilter === 'all' ? all : all.filter(t => t.source === state.toplistFilter);
        if (!filtered.length) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无榜单推荐</div>';
            return;
        }
        const isOverview = state.subTab === 'overview';
        const isMobileOverview = isOverview && window.innerWidth < 640;
        const limit = isOverview ? (isMobileOverview ? 8 : 6) : Math.max(Number(state.toplistsLimit) || 12, 12);
        const list = filtered.slice(0, limit);
        el.className = isMobileOverview
            ? 'discover-scroll-rail'
            : 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3';
        const missingPreviewItems = list.filter(t => !(t.tracks || []).length && !state.toplistPreviewAttempted.has(`${t.source}:${t.id}`));
        el.innerHTML = list.map(t => {
            const key = `${t.source}:${t.id}`;
            const hasTracks = (t.tracks || []).length > 0;
            const isLoadingPreview = !hasTracks && (state.toplistPreviewLoading.has(key) || !state.toplistPreviewAttempted.has(key));
            return `
            <div onclick="window.DiscoverManager.openToplist('${esc(t.source)}', '${esc(t.id)}', '${esc(t.name)}')"
                 class="discover-playlist-card group ${isMobileOverview ? 'flex-shrink-0 w-72' : ''} flex items-center gap-3 p-3 rounded-2xl t-bg-panel border t-border-main hover:border-emerald-500/50 cursor-pointer">
                <div class="relative w-20 h-20 rounded-xl overflow-hidden flex-shrink-0 bg-gray-200 dark:bg-gray-800">
                    ${renderCoverWithTextFallback(t.img, t.name, 'text-[11px] px-1.5')}
                    <span class="absolute top-1 left-1">${renderSourceTag(t.source)}</span>
                </div>
                <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex items-center justify-between gap-2">
                        <span class="font-bold text-sm t-text-main truncate">${esc(t.name)}</span>
                        ${t.updateFrequency ? `<span class="text-[10px] t-text-muted flex-shrink-0">${esc(t.updateFrequency)}</span>` : ''}
                    </div>
                    <div class="space-y-0.5">
                        ${hasTracks ? (t.tracks || []).map((tr, i) => `
                            <div class="text-[11px] t-text-muted truncate">
                                <span class="font-mono text-emerald-500 mr-1">${i + 1}.</span>${esc(tr.name)}${tr.singer ? ` - ${esc(tr.singer)}` : ''}
                            </div>
                        `).join('') : (isLoadingPreview
                    ? '<div class="text-[11px] t-text-muted opacity-75 flex items-center gap-1.5"><i class="fas fa-circle-notch fa-spin text-emerald-500"></i><span>正在加载曲目...</span></div>'
                    : '<div class="text-[11px] t-text-muted opacity-70">点击查看完整榜单</div>')}
                    </div>
                </div>
            </div>`;
        }).join('');
        if (moreWrap) {
            const moreBtn = moreWrap.querySelector('button');
            const hasMore = list.length < filtered.length;
            moreWrap.classList.toggle('hidden', !hasMore);
            if (hasMore) {
                if (isOverview) {
                    if (moreLabel) moreLabel.textContent = `查看全部榜单（共 ${filtered.length} 个）›`;
                    if (moreBtn) moreBtn.onclick = () => setSubTab('toplists');
                } else {
                    if (moreLabel) moreLabel.textContent = `加载更多榜单（已显示 ${list.length} / ${filtered.length} 个）`;
                    if (moreBtn) moreBtn.onclick = () => loadMoreToplists();
                }
            }
        }
        if (missingPreviewItems.length) {
            void fetchMissingToplistPreviews(missingPreviewItems);
        }
    }

    function renderHqTags() {
        const el = document.getElementById('discover-hq-tags');
        if (!el) return;
        const tags = [{ name: '全部' }, ...(state.overview?.hqTags || [])];
        el.innerHTML = `<span class="text-[11px] t-text-muted mr-1">网易精品标签：</span>` + tags.map(t => {
            const active = state.hqTag === t.name;
            return `<button type="button" onclick="window.DiscoverManager.exploreWyTag('${esc(t.name)}')"
                class="px-2 py-0.5 rounded-md border text-[11px] transition-colors ${active ? 'bg-emerald-500 text-white border-emerald-500' : 't-bg-panel t-border-main t-text-muted hover:border-emerald-500'}">${esc(t.name)}</button>`;
        }).join('');
    }

    function renderPlaylists() {
        const el = document.getElementById('discover-playlists-grid');
        const moreWrap = document.getElementById('discover-playlists-more-wrap');
        const moreLabel = document.getElementById('discover-playlists-more-label');
        if (!el) return;
        if (isSectionLoading('playlists')) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = renderCenteredLoading('正在加载精选歌单...');
            return;
        }
        const all = state.overview?.playlists || [];
        const list = state.playlistFilter === 'all' ? all : all.filter(p => p.source === state.playlistFilter);
        if (!list.length) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-10 text-center t-text-muted text-sm">暂无推荐歌单</div>';
            return;
        }
        const isOverview = state.subTab === 'overview';
        const isMobileOverview = isOverview && window.innerWidth < 640;
        const previewLimit = isMobileOverview ? 10 : 12;
        const visibleList = isOverview ? list.slice(0, previewLimit) : list;
        el.className = isMobileOverview
            ? 'discover-scroll-rail'
            : 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3';
        el.innerHTML = visibleList.map(pl => `
            <div onclick="window.DiscoverManager.openPlaylist('${esc(pl.source)}', '${esc(pl.id)}', '${esc(pl.name)}')"
                 class="discover-playlist-card group ${isMobileOverview ? 'flex-shrink-0 w-36' : ''} rounded-2xl t-bg-panel border t-border-main p-2.5 hover:border-emerald-500/50 cursor-pointer">
                <div class="relative aspect-square rounded-xl overflow-hidden mb-2.5 bg-gray-200 dark:bg-gray-800">
                    ${renderCoverWithTextFallback(pl.img, pl.name, '', 300, 300)}
                    <span class="absolute top-2 left-2">${renderSourceTag(pl.source)}</span>
                    <div class="absolute bottom-2 right-2 w-9 h-9 rounded-full bg-emerald-500 text-white shadow-lg flex items-center justify-center opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-all">
                        <i class="fas fa-play text-xs ml-0.5"></i>
                    </div>
                </div>
                <div class="font-bold text-xs sm:text-sm t-text-main line-clamp-2 leading-snug">${esc(pl.name)}</div>
                <div class="text-[11px] t-text-muted truncate mt-1">${esc(pl.author || '')}</div>
            </div>`).join('');
        if (moreWrap) {
            const moreBtn = moreWrap.querySelector('button');
            if (isOverview) {
                moreWrap.classList.toggle('hidden', list.length <= previewLimit);
                if (moreLabel) moreLabel.textContent = `查看全部歌单（共 ${list.length} 个）›`;
                if (moreBtn) moreBtn.onclick = () => setSubTab('tags');
            } else {
                moreWrap.classList.remove('hidden');
                if (moreLabel) moreLabel.textContent = `加载更多歌单（已显示 ${list.length} 个）`;
                if (moreBtn) moreBtn.onclick = () => loadMorePlaylists();
            }
        }
    }

    function renderAlbums() {
        const areaBar = document.getElementById('discover-album-area-bar');
        if (areaBar) areaBar.classList.toggle('hidden', !['all', 'wy', 'tx'].includes(state.albumFilter));
        const el = document.getElementById('discover-albums-rail');
        const moreWrap = document.getElementById('discover-albums-more-wrap');
        const moreLabel = document.getElementById('discover-albums-more-label');
        if (!el) return;
        const isGrid = state.subTab === 'albums';
        el.className = isGrid
            ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 gap-3'
            : 'discover-scroll-rail';
        if (isSectionLoading('albums')) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = renderCenteredLoading('正在加载新碟上架...');
            return;
        }
        const all = state.overview?.albums || [];
        const filtered = state.albumFilter === 'all' ? all : all.filter(a => a.source === state.albumFilter);
        if (!filtered.length) {
            state._renderedAlbums = [];
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无新碟推荐</div>';
            return;
        }
        const list = (state.songMergeEnabled && window.EntityMerge)
            ? window.EntityMerge.mergeInto([], filtered.map(a => ({ ...a, artistName: a.singer || a.artistName || '', picUrl: a.img || a.picUrl || '' })), {
                type: 'album',
                preferredSources: getDiscoverPreferredSources(),
            })
            : filtered;
        state._renderedAlbums = list;

        el.innerHTML = list.map((alb, idx) => {
            const members = window.EntityMerge ? window.EntityMerge.sources(alb) : [alb];
            const info = window.EntityMerge ? window.EntityMerge.summary(alb, 'album') : { picUrl: alb.img, artistName: alb.singer || '' };
            const coverImg = info.picUrl || alb.img || '';
            const singerText = info.artistName || alb.singer || '';
            const topBadge = members.length > 1
                ? `<button type="button" onclick="event.stopPropagation(); window.DiscoverManager?.openDiscoverEntityModal('album', ${idx})"
                        title="已聚合 ${members.length} 个平台，点击查看"
                        class="absolute top-1.5 left-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 text-[9px] font-bold bg-black/65 backdrop-blur-md text-purple-200 border border-purple-400/40 rounded-md shadow-sm z-10 hover:bg-black/80 transition-colors">
                        <i class="fas fa-layer-group text-[8px]"></i><span>${members.length} 平台</span>
                   </button>`
                : `<span class="absolute top-1.5 left-1.5">${renderSourceTag(alb.source)}</span>`;
            const sourceTags = members.length > 1
                ? `<button type="button" onclick="event.stopPropagation(); window.DiscoverManager?.openDiscoverEntityModal('album', ${idx})"
                        class="flex items-center gap-1 mt-1 flex-wrap hover:opacity-85 transition-opacity">
                        ${members.slice(0, 3).map(m => renderSourceTag(m.source)).join('')}
                        ${members.length > 3 ? `<span class="song-tag t-badge-purple border-purple-200 dark:border-purple-500/30">+${members.length - 3}</span>` : ''}
                   </button>`
                : '';

            return `
            <div onclick="window.DiscoverManager.openAlbum('${esc(alb.source)}', '${esc(alb.id)}', '${esc(alb.name)}', '${esc(singerText)}', '${esc(coverImg)}')"
                 class="discover-playlist-card group ${isGrid ? 'w-full' : 'flex-shrink-0 w-36 sm:w-44'} rounded-2xl t-bg-panel border t-border-main p-2.5 hover:border-emerald-500/50 cursor-pointer">
                <div class="relative aspect-square rounded-xl overflow-hidden mb-2 bg-gray-200 dark:bg-gray-800">
                    ${renderCoverWithTextFallback(coverImg, alb.name, '', 300, 300)}
                    ${topBadge}
                </div>
                <div class="font-bold text-xs t-text-main truncate">${esc(alb.name)}</div>
                ${sourceTags}
                ${singerText ? `<div class="mt-1"><span class="song-tag t-badge-cyan border-cyan-200 dark:border-cyan-500/30 max-w-full truncate">${esc(singerText)}</span></div>` : ''}
            </div>`;
        }).join('');
        if (moreWrap) moreWrap.classList.remove('hidden');
        if (moreLabel) moreLabel.textContent = `加载更多新碟（已显示 ${list.length} 张）`;
    }

    function renderPodcastCategories() {
        const el = document.getElementById('discover-podcast-categories');
        if (!el) return;
        const cats = state.overview?.wyDjCatelist || state.overview?.djCatelist || [];
        if (!cats.length) { el.innerHTML = ''; return; }
        const allActive = !state.podcastCateId;
        const allBtn = `<button type="button" onclick="window.DiscoverManager?.explorePodcasts(null, null)"
            class="px-2 py-0.5 rounded-md border text-[11px] transition-colors ${allActive ? 'bg-emerald-500 text-white border-emerald-500' : 't-bg-panel t-border-main t-text-muted hover:border-emerald-500'}">全部</button>`;
        el.innerHTML = `<span class="text-[11px] t-text-muted mr-1">分类：</span>` + allBtn + cats.map(c => {
            const active = String(state.podcastCateId || '') === String(c.id);
            return `<button type="button" onclick="window.DiscoverManager?.explorePodcasts(null, '${esc(c.id)}')"
                class="px-2 py-0.5 rounded-md border text-[11px] transition-colors ${active ? 'bg-emerald-500 text-white border-emerald-500' : 't-bg-panel t-border-main t-text-muted hover:border-emerald-500'}">${esc(c.name)}</button>`;
        }).join('');
    }

    function renderPodcasts() {
        renderPodcastCategories();
        const el = document.getElementById('discover-podcasts-rail');
        const moreWrap = document.getElementById('discover-podcasts-more-wrap');
        const moreLabel = document.getElementById('discover-podcasts-more-label');
        if (!el) return;
        const isGrid = state.subTab === 'albums';
        el.className = isGrid
            ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3'
            : 'discover-scroll-rail';
        if (isSectionLoading('podcasts')) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = renderCenteredLoading('正在加载精选播客...');
            return;
        }
        const list = state.overview?.podcasts || [];
        if (!list.length) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无播客推荐</div>';
            return;
        }
        el.innerHTML = list.map(p => `
            <div onclick="window.DiscoverManager.openPodcast('${esc(p.name)}', '${esc(p.author || '')}', '${esc(p.source || 'wy')}')"
                 class="discover-playlist-card group ${isGrid ? 'w-full' : 'flex-shrink-0 w-44 sm:w-52'} rounded-2xl t-bg-panel border t-border-main p-2.5 hover:border-emerald-500/50 cursor-pointer">
                <div class="relative aspect-[16/10] rounded-xl overflow-hidden mb-2 bg-gray-200 dark:bg-gray-800">
                    ${renderCoverWithTextFallback(p.img, p.name, '', 320, 200)}
                    <span class="absolute top-1.5 left-1.5">${renderSourceTag(p.source || 'wy')}</span>
                </div>
                <div class="font-bold text-xs t-text-main line-clamp-2 leading-snug">${esc(p.name)}</div>
                <div class="text-[10px] t-text-muted truncate mt-1">${esc(p.desc || p.author || '')}</div>
            </div>`).join('');
        if (moreWrap) moreWrap.classList.remove('hidden');
        if (moreLabel) moreLabel.textContent = `加载更多播客（已显示 ${list.length} 个）`;
    }

    function renderPrivateContent() {
        const el = document.getElementById('discover-private-rail');
        if (!el) return;
        const isGrid = state.subTab === 'albums';
        el.className = isGrid
            ? 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3'
            : 'discover-scroll-rail md:!grid md:grid-cols-3 md:gap-3 md:overflow-visible';
        if (isSectionLoading('privateContent')) {
            el.innerHTML = renderCenteredLoading('正在加载独家放送...');
            return;
        }
        const list = state.overview?.privateContent || [];
        if (!list.length) {
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无独家放送内容</div>';
            return;
        }
        el.innerHTML = list.map((item, idx) => `
            <div onclick="window.DiscoverManager.openPrivateContent(${idx})"
                 class="discover-playlist-card group ${isGrid ? 'w-full' : 'flex-shrink-0 w-52 sm:w-60 md:w-full'} rounded-2xl t-bg-panel border t-border-main p-2.5 hover:border-emerald-500/50 cursor-pointer">
                <div class="relative aspect-[16/9] rounded-xl overflow-hidden mb-2 bg-gray-200 dark:bg-gray-800">
                    ${renderCoverWithTextFallback(item.img, item.name, '', 360, 202)}
                    <span class="absolute top-1.5 left-1.5 song-tag t-badge-red border-red-200 dark:border-red-500/30">独家放送</span>
                </div>
                <div class="font-bold text-xs t-text-main line-clamp-2 leading-snug">${esc(item.name)}</div>
                ${item.copywriter ? `<div class="text-[10px] t-text-muted truncate mt-1">${esc(item.copywriter)}</div>` : ''}
            </div>`).join('');
    }

    async function fetchSceneBatch(sceneId, preference, page, playedIds) {
        const cfg = getDiscoverConfig();
        const params = new URLSearchParams({
            sceneId: String(sceneId),
            count: '20',
            page: String(page || 1),
            convertOrder: cfg.convertOrder.join(','),
            autoConvert: '0',
        });
        if (String(sceneId) === '__qishui_personal__') {
            params.set('preference', preference || state.qishuiPref);
        }
        if (playedIds?.length) {
            params.set('playedIds', playedIds.slice(-50).join(','));
        }
        const res = await fetch(`/api/music/discover/scene?${params}`, { headers: authHeaders() });
        const data = await res.json();
        return Array.isArray(data?.list) ? data.list : [];
    }

    async function openScene(source, id, name) {
        if (source === 'tx') {
            window.showInfo?.(`QQ 电台「${name}」正在为你生成同类热歌...`);
            state.customSongSeeds = [];
            radarMod.setRadarSongInputMode?.('text');
            const input = document.getElementById('discover-radar-song-input');
            if (input) input.value = name || '';
            radarMod.setRadarMode?.('song');
            return generateRadar();
        }
        state.activeScene = { source, id, name };
        state.scenePage = 1;
        state.sceneLoading = true;
        cancelProgressiveConversion('scene');
        renderScenes();
        syncFilterPills();
        renderScenePanel();
        try {
            state.sceneSongs = await fetchSceneBatch(id, state.qishuiPref, 1, []);
        } catch (err) {
            state.sceneSongs = [];
            window.showError?.('加载场景电台失败: ' + (err.message || ''));
        } finally {
            state.sceneLoading = false;
            renderScenePanel();
            if (state.sceneSongs.length) {
                void runProgressiveConversion('scene', state.sceneSongs, {
                    listRefName: 'scene',
                    containerId: 'discover-scene-songs',
                    renderList: renderScenePanel,
                    updateHeader: renderSceneTitle,
                });
            }
        }
    }

    async function loadMoreScene() {
        if (!state.activeScene || state.sceneLoadingMore) return;
        state.sceneLoadingMore = true;
        const label = document.getElementById('discover-scene-more-label');
        if (label) label.textContent = '刷新中...';
        try {
            state.scenePage += 1;
            const playedIds = state.sceneSongs
                .map(s => String(s?.meta?.qishuiTrackId || s?.songId || s?.id || '').replace(/^qishui_/, '').trim())
                .filter(id => /^\d+$/.test(id));
            const list = await fetchSceneBatch(state.activeScene.id, state.qishuiPref, state.scenePage, playedIds);
            const added = dedupeAppend(state.sceneSongs, list);
            renderScenePanel();
            if (added.length) {
                void runProgressiveConversion('scene', state.sceneSongs, {
                    listRefName: 'scene',
                    containerId: 'discover-scene-songs',
                    renderList: renderScenePanel,
                    updateHeader: renderSceneTitle,
                });
                window.showSuccess?.(`已刷新 ${added.length} 首新曲目`);
            } else {
                window.showInfo?.('暂无更多不重复的新曲目');
            }
            return added;
        } catch (err) {
            window.showError?.('刷新更多失败: ' + (err.message || ''));
            return [];
        } finally {
            state.sceneLoadingMore = false;
            if (label) label.textContent = '刷新更多';
        }
    }

    async function loadMoreSongs() {
        if (state.songsLoadingMore || !state.overview) return;
        state.songsLoadingMore = true;
        const label = document.getElementById('discover-songs-more-label');
        if (label) label.textContent = '加载中...';
        try {
            state.songsPage += 1;
            const cfg = getDiscoverConfig();
            const res = await fetch(`/api/music/discover/explore?kind=more_songs&source=${encodeURIComponent(state.songFilter)}&page=${state.songsPage}&appleCountry=${encodeURIComponent(cfg.appleCountry || 'cn')}&autoConvert=0`, { headers: authHeaders() });
            const data = await res.json();
            const targetArr = state.songFilter === 'bili'
                ? (state.overview.biliSongs = state.overview.biliSongs || [])
                : (state.overview.songs = state.overview.songs || []);
            const added = dedupeAppend(targetArr, data?.list || []);
            renderSongs();
            if (added.length) {
                if (state.songFilter !== 'bili') {
                    void runProgressiveConversion('songs', targetArr, {
                        listRefName: 'songs',
                        containerId: 'discover-songs-grid',
                        renderList: renderSongs,
                    });
                }
                window.showSuccess?.(`已加载 ${added.length} 首新歌`);
            } else window.showInfo?.('暂无更多新歌');
            return added;
        } catch (err) {
            window.showError?.('加载更多歌曲失败');
            return [];
        } finally {
            state.songsLoadingMore = false;
            if (label) label.textContent = '加载更多歌曲';
        }
    }

    async function loadMorePlaylists() {
        if (state.playlistsLoadingMore || !state.overview) return;
        state.playlistsLoadingMore = true;
        const label = document.getElementById('discover-playlists-more-label');
        if (label) label.textContent = '加载中...';
        try {
            state.playlistsPage += 1;
            let url;
            if (state.playlistFilter === 'tx' && state.txTagId) {
                url = `/api/music/discover/explore?kind=tx_cat_playlists&cat=${encodeURIComponent(state.txTagId)}&page=${state.playlistsPage}`;
            } else if (state.playlistFilter === 'mg' && state.mgTagId) {
                url = `/api/music/discover/explore?kind=mg_tag_playlists&cat=${encodeURIComponent(state.mgTagId)}&page=${state.playlistsPage}`;
            } else {
                url = `/api/music/discover/explore?kind=more_playlists&source=${encodeURIComponent(state.playlistFilter)}&cat=${encodeURIComponent(state.hqTag)}&page=${state.playlistsPage}`;
            }
            const res = await fetch(url, { headers: authHeaders() });
            const data = await res.json();
            const seen = new Set(state.overview.playlists.map(p => `${p.source}:${p.id}`));
            let count = 0;
            for (const p of data?.list || []) {
                const k = `${p.source}:${p.id}`;
                if (!seen.has(k)) {
                    seen.add(k);
                    state.overview.playlists.push(p);
                    count++;
                }
            }
            renderPlaylists();
            if (count) window.showSuccess?.(`已加载 ${count} 个新歌单`);
            else window.showInfo?.('暂无更多歌单');
        } catch (err) {
            window.showError?.('加载更多歌单失败');
        } finally {
            state.playlistsLoadingMore = false;
            if (label) label.textContent = '加载更多歌单';
        }
    }

    async function loadMoreAlbums() {
        if (state.albumsLoadingMore || !state.overview) return;
        state.albumsLoadingMore = true;
        const label = document.getElementById('discover-albums-more-label');
        if (label) label.textContent = '加载中...';
        try {
            state.albumsPage += 1;
            const res = await fetch(`/api/music/discover/explore?kind=albums&source=${encodeURIComponent(state.albumFilter || 'all')}&area=${encodeURIComponent(state.albumArea)}&page=${state.albumsPage}`, { headers: authHeaders() });
            const data = await res.json();
            const seen = new Set((state.overview.albums || []).map(a => `${a.source}:${a.id}`));
            let count = 0;
            for (const a of data?.list || []) {
                const k = `${a.source}:${a.id}`;
                if (!seen.has(k)) {
                    seen.add(k);
                    state.overview.albums.push(a);
                    count++;
                }
            }
            renderAlbums();
            if (count) window.showSuccess?.(`已加载 ${count} 张新碟`);
            else window.showInfo?.('暂无更多新碟');
        } catch (_) {
            window.showError?.('加载更多新碟失败');
        } finally {
            state.albumsLoadingMore = false;
            renderAlbums();
        }
    }

    async function loadMoreArtists() {
        if (state.artistsLoadingMore || !state.overview) return;
        state.artistsLoadingMore = true;
        const label = document.getElementById('discover-artists-more-label');
        if (label) label.textContent = '加载中...';
        try {
            state.artistsPage += 1;
            const src = state.artistFilter === 'all' ? 'wy' : (state.artistFilter || 'wy');
            const res = await fetch(`/api/music/discover/explore?kind=artists&source=${encodeURIComponent(src)}&area=${state.artistArea}&type=${state.artistType}&initial=${state.artistInitial}&page=${state.artistsPage}`, { headers: authHeaders() });
            const data = await res.json();
            const seen = new Set((state.overview.artists || []).map(a => `${a.source || 'wy'}:${a.id}`));
            let count = 0;
            for (const a of data?.list || []) {
                const k = `${a.source || 'wy'}:${a.id}`;
                if (!seen.has(k)) {
                    seen.add(k);
                    state.overview.artists.push(a);
                    count++;
                }
            }
            renderArtists();
            if (count) window.showSuccess?.(`已加载 ${count} 位歌手`);
            else window.showInfo?.('暂无更多歌手');
        } catch (_) {
            window.showError?.('加载更多歌手失败');
        } finally {
            state.artistsLoadingMore = false;
            renderArtists();
        }
    }

    async function loadMoreRadar() {
        return radarMod.loadMoreRadar ? radarMod.loadMoreRadar() : [];
    }

    async function onQueueTrackPlay(song, index, playlist) {
        state.currentPlayingKey = song ? songKey(song) : null;
        syncPlayingCards();
        const radio = state.activePlaybackRadio;
        if (!radio || radio.loadingMore || !Array.isArray(playlist) || !song) return;
        if (!radio.anchorIds.has(songKey(song))) {
            state.activePlaybackRadio = null;
            return;
        }
        const remaining = playlist.length - 1 - index;
        if (remaining > 2) return;

        radio.loadingMore = true;
        try {
            let fresh = [];
            if (radio.type === 'scene' && radio.sceneId) {
                radio.page += 1;
                const playedIds = playlist.map(s => String(s?.id || '').replace(/^qishui_/, '')).filter(Boolean);
                const raw = await fetchSceneBatch(radio.sceneId, radio.preference, radio.page, playedIds);
                fresh = await ensurePlayableList(raw);
                if (state.activeScene?.id === radio.sceneId) {
                    dedupeAppend(state.sceneSongs, fresh);
                    renderScenePanel();
                }
            } else if (radio.type === 'songs') {
                fresh = await loadMoreSongs() || [];
            } else if (radio.type === 'radar') {
                fresh = await loadMoreRadar() || [];
            }
            const addedCount = window.appendToCurrentPlaylist?.(fresh) || 0;
            if (addedCount > 0) {
                for (const s of fresh) radio.anchorIds.add(songKey(s));
                window.showInfo?.(`已自动为「${radio.sceneName}」续播 ${addedCount} 首新歌`);
            }
        } catch (_) {
            /* ignore background prefetch failure */
        } finally {
            radio.loadingMore = false;
        }
    }

    function renderModalSongs() {
        const listEl = document.getElementById('discover-modal-songs');
        if (!listEl) return;
        const visible = filterPlayableConverted(state.modalSongs);
        listEl.innerHTML = visible.length
            ? visible.map((s, i) => renderSongCard(s, i, 'modal')).join('')
            : '<div class="py-12 text-center t-text-muted text-sm">暂无可显示曲目</div>';
        attachCardRatings(listEl);
        syncModalActionButtons();
    }

    function syncModalActionButtons() {
        const hideBtn = document.getElementById('discover-modal-hide-unconverted-btn');
        if (hideBtn) {
            hideBtn.className = state.hideUnconverted
                ? 'flex-shrink-0 whitespace-nowrap px-2.5 py-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-xs font-medium transition-colors flex items-center gap-1'
                : 'flex-shrink-0 whitespace-nowrap px-2.5 py-1 rounded-lg border t-border-main t-bg-panel hover:border-emerald-500 text-xs font-medium t-text-muted hover:t-text-main transition-colors flex items-center gap-1';
        }
        const retryBtn = document.getElementById('discover-modal-retry-failed-btn');
        if (!retryBtn) return;
        const songs = Array.isArray(state.modalSongs) ? state.modalSongs : [];
        let failedCount = 0;
        let convertingCount = 0;
        for (const s of songs) {
            if (!s) continue;
            if (s._converting) convertingCount++;
            else if (s._convertFailed) failedCount++;
        }
        const icon = retryBtn.querySelector('i');
        if (icon) icon.classList.toggle('fa-spin', convertingCount > 0);
        const desktopLabel = document.getElementById('discover-modal-retry-failed-label');
        const mobileLabel = document.getElementById('discover-modal-retry-failed-mobile-label');
        if (failedCount > 0) {
            retryBtn.disabled = false;
            retryBtn.title = `重试当前列表 ${failedCount} 首转源失败的歌曲`;
            retryBtn.className = 'flex-shrink-0 whitespace-nowrap px-2.5 py-1 rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300 hover:bg-rose-500/20 text-xs font-medium transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed';
            if (desktopLabel) desktopLabel.textContent = `重试转源失败 (${failedCount})`;
            if (mobileLabel) mobileLabel.textContent = `重试(${failedCount})`;
        } else if (convertingCount > 0) {
            retryBtn.disabled = true;
            retryBtn.title = `正在匹配可播音源（剩余 ${convertingCount} 首）...`;
            retryBtn.className = 'flex-shrink-0 whitespace-nowrap px-2.5 py-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-cyan-600 dark:text-cyan-300 text-xs font-medium transition-colors flex items-center gap-1 cursor-wait';
            if (desktopLabel) desktopLabel.textContent = `正在转源 (${convertingCount})`;
            if (mobileLabel) mobileLabel.textContent = '转源中';
        } else {
            retryBtn.disabled = true;
            retryBtn.title = '当前列表暂无转源失败的歌曲';
            retryBtn.className = 'flex-shrink-0 whitespace-nowrap px-2.5 py-1 rounded-lg border t-border-main t-bg-panel hover:border-cyan-500 text-xs font-medium t-text-muted transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed';
            if (desktopLabel) desktopLabel.textContent = '重试转源失败';
            if (mobileLabel) mobileLabel.textContent = '重试';
        }
    }

    function setModalRefreshLoading(isLoading) {
        const btn = document.getElementById('discover-modal-refresh-btn');
        if (!btn) return;
        btn.disabled = isLoading;
        const icon = btn.querySelector('i');
        if (icon) icon.classList.toggle('fa-spin', isLoading);
    }

    async function retryModalFailedConversions() {
        const songs = Array.isArray(state.modalSongs) ? state.modalSongs : [];
        if (songs.some(s => s?._converting)) {
            window.showInfo?.('当前正在转源中，请稍候');
            syncModalActionButtons();
            return;
        }
        const failed = songs.filter(songFailedConvert);
        if (!failed.length) {
            window.showInfo?.('当前列表暂无转源失败的歌曲');
            syncModalActionButtons();
            return;
        }
        window.showInfo?.(`开始重试 ${failed.length} 首转源失败的歌曲...`);
        const res = await runProgressiveConversion('modal', songs, {
            listRefName: 'modal',
            containerId: 'discover-modal-songs',
            renderList: renderModalSongs,
            updateHeader: syncModalActionButtons,
            retryFailed: true,
        });
        if (!res || res.cancelled) return;
        if (res.ok > 0) {
            window.showSuccess?.(`重试完成：成功 ${res.ok} 首${res.fail > 0 ? `，仍失败 ${res.fail} 首` : ''}`);
        } else if (res.fail > 0) {
            window.showInfo?.(`重试完成：共 ${res.fail} 首仍未匹配到可播音源`);
        }
    }

    async function openModalWithCache(ctx, fetchFn, { loadingText = '正在加载...', errorTitle = '加载失败', retryExpr = '', autoConvert = true, forceRefresh = false } = {}) {
        const modal = document.getElementById('discover-playlist-modal');
        const titleEl = document.getElementById('discover-modal-title');
        const listEl = document.getElementById('discover-modal-songs');
        if (!modal || !listEl) return;
        cancelProgressiveConversion('modal');
        state.modalContext = ctx;
        state.modalPlaylist = { source: ctx.source, id: ctx.id, name: ctx.name };
        if (titleEl) titleEl.textContent = ctx.titleText || ctx.name || '列表详情';
        modal.classList.remove('hidden');

        if (!forceRefresh && modalCache.has(ctx.cacheKey)) {
            const cached = modalCache.get(ctx.cacheKey);
            state.modalSongs = Array.isArray(cached?.songs) ? cached.songs : [];
            for (const s of state.modalSongs) {
                if (s?._converting) delete s._converting;
            }
            renderModalSongs();
            if (autoConvert && state.modalSongs.some(songNeedsConvert)) {
                void runProgressiveConversion('modal', state.modalSongs, {
                    listRefName: 'modal',
                    containerId: 'discover-modal-songs',
                    renderList: renderModalSongs,
                    updateHeader: syncModalActionButtons,
                });
            }
            return;
        }

        state.modalSongs = [];
        syncModalActionButtons();
        setModalRefreshLoading(true);
        listEl.innerHTML = `<div class="py-12 text-center t-text-muted text-sm"><i class="fas fa-circle-notch fa-spin text-emerald-500 mr-2"></i>${esc(loadingText)}</div>`;
        try {
            const list = await fetchFn();
            if (state.modalContext?.cacheKey !== ctx.cacheKey) return;
            state.modalSongs = Array.isArray(list) ? list : [];
            modalCache.set(ctx.cacheKey, { songs: state.modalSongs, cachedAt: Date.now() });
            renderModalSongs();
            if (forceRefresh) window.showSuccess?.('已刷新列表');
            if (autoConvert && state.modalSongs.length) {
                void runProgressiveConversion('modal', state.modalSongs, {
                    listRefName: 'modal',
                    containerId: 'discover-modal-songs',
                    renderList: renderModalSongs,
                    updateHeader: syncModalActionButtons,
                });
            }
        } catch (err) {
            if (state.modalContext?.cacheKey !== ctx.cacheKey) return;
            listEl.innerHTML = renderDiscoverError(errorTitle, retryExpr, 'py-12');
        } finally {
            setModalRefreshLoading(false);
        }
    }

    async function openPlaylist(source, id, name, { forceRefresh = false } = {}) {
        if (source !== 'qishui' && source !== 'ytm' && window.SongListManager?.openDetail) {
            window.switchTab?.('songlist');
            window.SongListManager.openDetail(id, source);
            return;
        }
        const ctx = {
            type: 'playlist',
            source,
            id,
            name: name || '歌单详情',
            titleText: name || '歌单详情',
            cacheKey: `playlist:${source}:${id}`,
        };
        await openModalWithCache(ctx, async () => {
            const cfg = getDiscoverConfig();
            const params = new URLSearchParams({
                source,
                id,
                convertOrder: cfg.convertOrder.join(','),
                autoConvert: '0',
            });
            const res = await fetch(`/api/music/discover/playlist?${params}`, { headers: authHeaders() });
            const data = await res.json();
            return Array.isArray(data?.list) ? data.list : [];
        }, {
            loadingText: '正在加载歌单...',
            errorTitle: '获取歌单详情失败',
            retryExpr: `window.DiscoverManager.openPlaylist('${esc(source)}', '${esc(id)}', '${esc(name)}', { forceRefresh: true })`,
            forceRefresh,
        });
    }

    async function openAlbum(source, id, name, singer, img = '', { forceRefresh = false } = {}) {
        if (id && ['wy', 'tx', 'kg', 'kw', 'mg'].includes(source) && typeof window.enterAlbum === 'function') {
            window.switchTab?.('search');
            window.searchDetailOrigin = { scope: 'discover', fromDiscover: true, fromTab: 'discover' };
            void window.enterAlbum(id, source, { name: name || '', singer: singer || '', img: img || '', fromDiscover: true });
            return;
        }
        if (source !== 'apple' && typeof window.viewAlbumDetail === 'function') {
            window.viewAlbumDetail(id, source, name, singer);
            return;
        }
        const modal = document.getElementById('discover-playlist-modal');
        const listEl = document.getElementById('discover-modal-songs');
        if (!id || !modal || !listEl || !['wy', 'tx', 'apple', 'deezer', 'ytm'].includes(source)) {
            window.switchTab?.('search');
            window.performSearch?.(`${name} ${singer}`.trim(), source);
            return;
        }
        const ctx = {
            type: 'album',
            source,
            id,
            name: name || '专辑详情',
            singer: singer || '',
            img: img || '',
            titleText: name ? `专辑 · ${name}` : '专辑详情',
            cacheKey: `album:${source}:${id}`,
        };
        await openModalWithCache(ctx, async () => {
            const cfg = getDiscoverConfig();
            const params = new URLSearchParams({ kind: 'album_detail', source, id, appleCountry: cfg.appleCountry || 'cn', autoConvert: '0' });
            const res = await fetch(`/api/music/discover/explore?${params}`, { headers: authHeaders() });
            const data = await res.json();
            return Array.isArray(data?.list) ? data.list : [];
        }, {
            loadingText: '正在加载专辑曲目...',
            errorTitle: '获取专辑详情失败',
            retryExpr: `window.DiscoverManager.openAlbum('${esc(source)}', '${esc(id)}', '${esc(name)}', '${esc(singer || '')}', '${esc(img || '')}', { forceRefresh: true })`,
            forceRefresh,
        });
    }

    function openPodcast(name, _author = '', source = 'wy') {
        window.switchTab?.('search');
        window.performSearch?.(`${name}`.trim(), source || 'wy');
    }

    function syncFilterPills() {
        const toggleBtn = (btn, active) => {
            btn.classList.toggle('bg-emerald-500', active);
            btn.classList.toggle('text-white', active);
            btn.classList.toggle('border-emerald-500', active);
            btn.classList.toggle('t-bg-panel', !active);
            btn.classList.toggle('t-border-main', !active);
            btn.classList.toggle('t-text-muted', !active);
            btn.classList.toggle('t-text-main', false);
        };
        const cfg = getDiscoverConfig();
        document.querySelectorAll('[data-song-filter]').forEach(b => {
            const src = b.dataset.songFilter;
            b.classList.toggle('hidden', src !== 'all' && !cfg.songSources.includes(src));
            toggleBtn(b, src === state.songFilter);
        });
        const mergeBtn = document.getElementById('discover-global-merge-btn');
        if (mergeBtn) {
            mergeBtn.className = state.songMergeEnabled
                ? 'px-2.5 md:px-3 py-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-xs font-medium transition-colors flex items-center gap-1.5'
                : 'px-2.5 md:px-3 py-1.5 rounded-xl border t-border-main t-bg-panel hover:border-emerald-500 text-xs font-medium t-text-muted transition-colors flex items-center gap-1.5';
        }
        document.querySelectorAll('[data-tx-region]').forEach(b => toggleBtn(b, Number(b.dataset.txRegion) === Number(state.txNewSongType || 5)));
        document.querySelectorAll('[data-playlist-filter]').forEach(b => {
            const src = b.dataset.playlistFilter;
            b.classList.toggle('hidden', src !== 'all' && !cfg.playlistSources.includes(src));
            toggleBtn(b, src === state.playlistFilter);
        });
        document.querySelectorAll('[data-scene-filter]').forEach(b => {
            const src = b.dataset.sceneFilter;
            b.classList.toggle('hidden', src !== 'all' && !cfg.sceneSources.includes(src));
            toggleBtn(b, src === state.sceneFilter);
        });
        document.querySelectorAll('[data-album-filter]').forEach(b => {
            const src = b.dataset.albumFilter;
            b.classList.toggle('hidden', src !== 'all' && !cfg.albumSources.includes(src));
            toggleBtn(b, src === state.albumFilter);
        });
        document.querySelectorAll('[data-mv-filter]').forEach(b => {
            const src = b.dataset.mvFilter;
            b.classList.toggle('hidden', src !== 'all' && !cfg.mvSources.includes(src));
            toggleBtn(b, src === state.mvFilter);
        });
        document.querySelectorAll('[data-toplist-filter]').forEach(b => {
            const src = b.dataset.toplistFilter;
            b.classList.toggle('hidden', src !== 'all' && !cfg.toplistSources.includes(src));
            toggleBtn(b, src === state.toplistFilter);
        });
        document.querySelectorAll('[data-discover-tab="artists"]').forEach(b => b.classList.toggle('hidden', !cfg.extraModules.includes('artists')));
        document.querySelectorAll('[data-discover-tab="mvs"]').forEach(b => b.classList.toggle('hidden', !cfg.extraModules.includes('mvs')));
        document.querySelectorAll('[data-discover-tab="toplists"]').forEach(b => b.classList.toggle('hidden', !cfg.extraModules.includes('toplists')));
        document.querySelectorAll('[data-discover-section="artists"]').forEach(s => {
            if (!cfg.extraModules.includes('artists')) s.classList.add('hidden');
        });
        document.querySelectorAll('[data-discover-section="mvs"]').forEach(s => {
            if (!cfg.extraModules.includes('mvs')) s.classList.add('hidden');
        });
        document.querySelectorAll('[data-discover-section="toplists"]').forEach(s => {
            if (!cfg.extraModules.includes('toplists')) s.classList.add('hidden');
        });
        const podRailWrap = document.getElementById('discover-podcasts-rail')?.parentElement;
        if (podRailWrap) podRailWrap.classList.toggle('hidden', !cfg.extraModules.includes('podcasts'));
        const privRailWrap = document.getElementById('discover-private-rail')?.parentElement;
        if (privRailWrap) privRailWrap.classList.toggle('hidden', !cfg.extraModules.includes('private'));
        document.querySelectorAll('[data-album-area]').forEach(b => toggleBtn(b, b.dataset.albumArea === state.albumArea));
        document.querySelectorAll('[data-artist-filter]').forEach(b => {
            const src = b.dataset.artistFilter;
            b.classList.toggle('hidden', src !== 'all' && !cfg.artistSources.includes(src));
            toggleBtn(b, src === (state.artistFilter || 'all'));
        });
        document.querySelectorAll('[data-artist-area]').forEach(b => toggleBtn(b, Number(b.dataset.artistArea) === Number(state.artistArea)));
        document.querySelectorAll('[data-artist-type]').forEach(b => toggleBtn(b, Number(b.dataset.artistType) === Number(state.artistType)));
        document.querySelectorAll('[data-artist-initial]').forEach(b => toggleBtn(b, Number(b.dataset.artistInitial) === Number(state.artistInitial)));
        document.querySelectorAll('[data-mv-area]').forEach(b => toggleBtn(b, (b.dataset.mvArea || '') === (state.mvArea || '')));
        document.querySelectorAll('[data-mv-filter]').forEach(b => toggleBtn(b, (b.dataset.mvFilter || 'all') === (state.mvFilter || 'all')));
        document.querySelectorAll('[data-mv-channel]').forEach(b => toggleBtn(b, (b.dataset.mvChannel || 'first') === (state.mvChannel || 'first')));
        const mvChannels = document.getElementById('discover-mv-channels');
        if (mvChannels) mvChannels.classList.toggle('hidden', state.mvFilter !== 'all' && state.mvFilter !== 'wy');

        const txRegions = document.getElementById('discover-tx-regions');
        if (txRegions) txRegions.classList.toggle('hidden', state.songFilter !== 'all' && state.songFilter !== 'tx');
        const appleBar = document.getElementById('discover-apple-country-bar');
        if (appleBar) {
            const showApple = cfg.songSources.includes('apple') && (state.songFilter === 'all' || state.songFilter === 'apple');
            appleBar.classList.toggle('hidden', !showApple);
            const sel = document.getElementById('discover-apple-country-select');
            if (sel && sel.value !== (cfg.appleCountry || 'cn')) sel.value = cfg.appleCountry || 'cn';
        }
        const hqTags = document.getElementById('discover-hq-tags');
        if (hqTags) hqTags.classList.toggle('hidden', state.playlistFilter !== 'all' && state.playlistFilter !== 'wy');
        const txTags = document.getElementById('discover-tx-tags');
        if (txTags) txTags.classList.toggle('hidden', state.playlistFilter !== 'all' && state.playlistFilter !== 'tx');
        const mgTags = document.getElementById('discover-mg-tags');
        if (mgTags) mgTags.classList.toggle('hidden', state.playlistFilter !== 'all' && state.playlistFilter !== 'mg');
        document.querySelectorAll('[data-podcast-type]').forEach(b => toggleBtn(b, b.dataset.podcastType === (state.podcastType || 'hot')));
        const hideUnconvBtn = document.getElementById('discover-hide-unconverted-btn');
        if (hideUnconvBtn) {
            hideUnconvBtn.className = state.hideUnconverted
                ? 'px-2.5 md:px-3 py-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-xs font-medium transition-colors flex items-center gap-1.5'
                : 'px-2.5 md:px-3 py-1.5 rounded-xl border t-border-main t-bg-panel hover:border-emerald-500 text-xs font-medium t-text-muted hover:t-text-main transition-colors flex items-center gap-1.5';
        }
        syncRetryFailedButton();
        syncModalActionButtons();
        const qishuiPref = document.getElementById('discover-qishui-pref-btn');
        if (qishuiPref) {
            const isPersonalRoam = state.activeScene?.source === 'qishui' && state.activeScene?.id === '__qishui_personal__';
            const showPref = Boolean(state.qishuiProfile?.enabled) && isPersonalRoam;
            qishuiPref.classList.toggle('hidden', !showPref);
            if (showPref) {
                const prefText = state.qishuiPref === 'fresh' ? '尝鲜' : '熟悉';
                qishuiPref.textContent = `漫游偏好：${prefText}`;
            }
        }
        const statusChip = document.getElementById('discover-qishui-status-chip');
        if (statusChip) {
            const prof = state.qishuiProfile;
            const showStatusChip = Boolean(prof?.enabled) && (state.sceneFilter === 'all' || state.sceneFilter === 'qishui');
            statusChip.classList.toggle('hidden', !showStatusChip);
            statusChip.classList.toggle('inline-flex', showStatusChip);
            if (showStatusChip) {
                if (prof.mode === 'account' && prof.account?.id) {
                    const avatarHtml = prof.account.avatar && /^https?:\/\//i.test(prof.account.avatar)
                        ? `<img src="${esc(prof.account.avatar)}" alt="" referrerpolicy="no-referrer" class="w-4 h-4 rounded-full object-cover shrink-0">`
                        : `<span class="w-4 h-4 rounded-full bg-cyan-500/20 text-cyan-600 dark:text-cyan-300 inline-flex items-center justify-center text-[9px] shrink-0"><i class="fas fa-user"></i></span>`;
                    const vipTag = prof.account.isVip
                        ? `<span class="px-1 py-0.2 rounded bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[9px] font-bold">VIP</span>`
                        : `<span class="px-1 py-0.2 rounded bg-gray-500/15 t-text-muted text-[9px]">普通</span>`;
                    const shortId = String(prof.account.id).slice(-6);
                    const stateTag = prof.credentialExpired
                        ? `<span class="text-red-500 font-medium">· 凭证失效</span>`
                        : (prof.reportPreference ? `<span class="text-cyan-600 dark:text-cyan-400">· 上报喜好</span>` : '');
                    statusChip.innerHTML = `${avatarHtml}<span class="font-semibold t-text-main max-w-[90px] truncate">${esc(prof.account.nickname || '汽水用户')}</span>${vipTag}<span class="font-mono text-[10px] t-text-muted">#${esc(shortId)}</span>${stateTag}`;
                } else {
                    const shortDev = prof.deviceId ? `...${String(prof.deviceId).slice(-6)}` : '';
                    statusChip.innerHTML = `<i class="fas fa-user-secret text-cyan-500 text-[10px]"></i><span class="font-medium t-text-main">汽水匿名</span><span class="font-mono text-[10px] t-text-muted">${esc(shortDev)}</span>`;
                }
            }
        }
    }

    function bindHorizontalWheelRails() {
        document.querySelectorAll('.discover-scroll-rail').forEach(rail => {
            if (rail.dataset.wheelBound === '1') return;
            rail.dataset.wheelBound = '1';
            rail.addEventListener('wheel', (e) => {
                if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
                const maxScroll = rail.scrollWidth - rail.clientWidth;
                if (maxScroll <= 0) return;
                const deltaY = e.deltaMode === 1
                    ? e.deltaY * 32
                    : (e.deltaMode === 2 ? e.deltaY * rail.clientWidth : e.deltaY);
                if (!deltaY) return;
                const atStart = rail.scrollLeft <= 0 && deltaY < 0;
                const atEnd = rail.scrollLeft >= maxScroll - 1 && deltaY > 0;
                if (!atStart && !atEnd) {
                    e.preventDefault();
                    rail.style.scrollSnapType = 'none';
                    rail.scrollLeft = Math.max(0, Math.min(maxScroll, rail.scrollLeft + deltaY));
                }
            }, { passive: false });
        });
    }

    function getFilteredQishuiHubSongs() {
        const f = state.qishuiHub.filters;
        const kw = (f.keyword || '').trim().toLowerCase();
        const hasStatus = f.status && f.status.size > 0;
        const hasSource = f.source && f.source.size > 0;

        let list = (state.qishuiHub.songs || []).filter(s => {
            if (!s) return false;
            const isConverting = Boolean(s._converting);
            const isFailed = !isConverting && Boolean(s._convertFailed || s.needsConvert);
            if (state.hideUnconverted && isFailed && !(hasStatus && f.status.has('failed'))) return false;
            if (hasStatus) {
                const matchConverted = f.status.has('converted') && !isFailed && !isConverting;
                const matchFailed = f.status.has('failed') && isFailed;
                if (!matchConverted && !matchFailed) return false;
            }
            if (hasSource && !f.source.has(s.source)) return false;
            if (kw) {
                const hay = `${s.name || ''} ${s.singer || ''} ${s.albumName || ''}`.toLowerCase();
                if (!hay.includes(kw)) return false;
            }
            return true;
        });

        if (f.sortBy && f.sortBy !== 'default') {
            const dir = f.sortOrder === 'desc' ? -1 : 1;
            const field = f.sortBy === 'album' ? 'albumName' : f.sortBy;
            list = [...list].sort((a, b) => String(a?.[field] || '').localeCompare(String(b?.[field] || ''), 'zh-CN') * dir);
        }
        return list;
    }

    function syncQishuiHubFilterUI() {
        const f = state.qishuiHub.filters;
        const panel = document.getElementById('qishui-hub-filter-panel');
        const toggleBtn = document.getElementById('qishui-hub-filter-toggle-btn');
        const badge = document.getElementById('qishui-hub-filter-badge');
        if (panel) panel.classList.toggle('hidden', !state.qishuiHub.filterOpen);

        let activeCount = 0;
        if ((f.keyword || '').trim()) activeCount++;
        activeCount += (f.status?.size || 0) + (f.source?.size || 0);
        if (f.sortBy && f.sortBy !== 'default') activeCount++;

        if (badge) {
            badge.textContent = String(activeCount);
            badge.classList.toggle('hidden', activeCount === 0);
        }
        if (toggleBtn) {
            const highlighted = state.qishuiHub.filterOpen || activeCount > 0;
            toggleBtn.className = highlighted
                ? 'px-2.5 py-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 text-xs font-medium transition-colors flex items-center gap-1.5'
                : 'px-2.5 py-1 rounded-lg border t-border-main t-bg-panel hover:border-cyan-500 text-xs font-medium t-text-main transition-colors flex items-center gap-1.5';
        }
        document.querySelectorAll('#qishui-hub-filter-status-tags .lm-filter-tag').forEach(btn => {
            btn.classList.toggle('active', f.status.has(btn.dataset.filterValue));
        });
        document.querySelectorAll('#qishui-hub-filter-source-tags .lm-filter-tag').forEach(btn => {
            btn.classList.toggle('active', f.source.has(btn.dataset.filterValue));
        });
        const kwEl = document.getElementById('qishui-hub-filter-keyword');
        if (kwEl && kwEl.value !== f.keyword) kwEl.value = f.keyword;
        const sbEl = document.getElementById('qishui-hub-filter-sortby');
        if (sbEl && sbEl.value !== f.sortBy) sbEl.value = f.sortBy;
        const soEl = document.getElementById('qishui-hub-filter-sortorder');
        if (soEl && soEl.value !== f.sortOrder) soEl.value = f.sortOrder;
    }

    function syncQishuiHubTabButtons() {
        const prof = state.qishuiProfile;
        const hasAccount = Boolean(prof?.enabled && prof?.mode === 'account' && prof?.account?.id);
        const curTab = state.qishuiHub.tab || 'roam';
        document.querySelectorAll('[data-qishui-hub-tab]').forEach(btn => {
            const tabName = btn.dataset.qishuiHubTab;
            const needAccount = ['liked', 'recent', 'playlists'].includes(tabName);
            const disabled = needAccount && !hasAccount;
            btn.disabled = disabled;
            btn.title = disabled ? '请先扫码登录汽水账号' : '';
            if (disabled) {
                btn.className = 'px-3 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800/60 border t-border-main t-text-muted opacity-45 cursor-not-allowed font-semibold transition-colors';
            } else if (tabName === curTab) {
                btn.className = 'px-3 py-1.5 rounded-xl bg-cyan-500 text-white border border-cyan-500 font-semibold transition-colors';
            } else {
                btn.className = 'px-3 py-1.5 rounded-xl t-bg-panel border t-border-main t-text-muted hover:border-cyan-500 font-semibold transition-colors';
            }
        });
    }

    function renderQishuiHubAccountBar() {
        const bar = document.getElementById('qishui-hub-account-bar');
        const qrBtn = document.getElementById('qishui-hub-qr-btn');
        const prefWrap = document.getElementById('qishui-hub-roam-pref-wrap');
        const prefBtn = document.getElementById('qishui-hub-pref-btn');
        const prof = state.qishuiProfile;
        const hasAccount = Boolean(prof?.enabled && prof?.mode === 'account' && prof?.account?.id);
        if (!hasAccount && ['liked', 'recent', 'playlists'].includes(state.qishuiHub.tab)) {
            state.qishuiHub.tab = 'roam';
        }
        syncQishuiHubTabButtons();
        syncQishuiHubFilterUI();
        if (prefWrap) prefWrap.classList.toggle('hidden', state.qishuiHub.tab !== 'roam');
        const pagesizeWrap = document.getElementById('qishui-hub-pagesize-wrap');
        if (pagesizeWrap) pagesizeWrap.classList.toggle('hidden', ['search', 'sync'].includes(state.qishuiHub.tab));
        const sizeSel = document.getElementById('qishui-hub-page-size');
        if (sizeSel && sizeSel.value !== state.qishuiHub.pageSize) sizeSel.value = state.qishuiHub.pageSize;
        if (prefBtn) {
            prefBtn.textContent = `偏好：${state.qishuiPref === 'fresh' ? '尝鲜 (fresh)' : '熟悉 (familiar)'}`;
        }
        if (!bar) return;
        if (!prof?.enabled) {
            bar.innerHTML = `<span class="w-8 h-8 rounded-full bg-gray-500/10 t-text-muted flex items-center justify-center"><i class="fas fa-wave-square"></i></span>
                <div class="min-w-0">
                    <div class="text-xs font-bold t-text-main">汽水用户画像未开启</div>
                    <div class="text-[11px] t-text-muted">当前使用无持久化临时匿名流；开启画像或扫码登录后可查看「我喜欢 / 最近播放 / 我的歌单」</div>
                </div>`;
            if (qrBtn) qrBtn.textContent = '扫码登录';
            return;
        }
        if (prof.mode === 'account' && prof.account?.id) {
            const avatarHtml = prof.account.avatar && /^https?:\/\//i.test(prof.account.avatar)
                ? `<img src="${esc(prof.account.avatar)}" alt="" referrerpolicy="no-referrer" class="w-9 h-9 rounded-full object-cover shrink-0 bg-cyan-500/15">`
                : `<div class="w-9 h-9 rounded-full bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 flex items-center justify-center shrink-0"><i class="fas fa-user"></i></div>`;
            const vipTag = prof.account.isVip
                ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-300">VIP</span>`
                : `<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-500/15 t-text-muted">普通</span>`;
            const statusTag = prof.credentialExpired
                ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-red-500/15 text-red-500">凭证失效</span>`
                : `<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">已登录</span>`;
            const reportTag = prof.reportPreference
                ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-cyan-500/15 text-cyan-600 dark:text-cyan-300">上报喜好已开</span>`
                : '';
            bar.innerHTML = `${avatarHtml}
                <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="text-xs font-bold t-text-main truncate">${esc(prof.account.nickname || '汽水用户')}</span>
                        ${vipTag}${statusTag}${reportTag}
                    </div>
                    <div class="text-[10px] font-mono t-text-muted truncate mt-0.5">UID: ${esc(prof.account.id)} · 设备: ${esc(prof.deviceId || '-')}</div>
                </div>`;
            if (qrBtn) qrBtn.innerHTML = '<i class="fas fa-qrcode mr-1"></i>换绑账号';
        } else {
            bar.innerHTML = `<div class="w-9 h-9 rounded-full bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 flex items-center justify-center shrink-0"><i class="fas fa-user-secret"></i></div>
                <div class="min-w-0">
                    <div class="flex items-center gap-1.5">
                        <span class="text-xs font-bold t-text-main">汽水匿名设备模式</span>
                        <span class="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">已持久化</span>
                    </div>
                    <div class="text-[10px] font-mono t-text-muted truncate mt-0.5">设备 ID: ${esc(prof.deviceId || '-')}（扫码登录可解锁「我喜欢 / 最近播放 / 我的歌单」）</div>
                </div>`;
            if (qrBtn) qrBtn.innerHTML = '<i class="fas fa-qrcode mr-1"></i>扫码登录';
        }
    }

    function renderQishuiHubTitle() {
        const titleEl = document.getElementById('qishui-hub-songs-title');
        if (!titleEl) return;
        const allSongs = state.qishuiHub.songs || [];
        const visible = getFilteredQishuiHubSongs();
        const convertingCount = allSongs.filter(s => Boolean(s?._converting)).length;
        const failedCount = allSongs.filter(s => !s?._converting && Boolean(s?._convertFailed || s?.needsConvert)).length;
        const convertedCount = allSongs.length - convertingCount - failedCount;
        const prefTag = state.qishuiHub.tab === 'roam'
            ? `<span class="px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border border-cyan-500/30 text-[11px] font-medium">${state.qishuiPref === 'fresh' ? '尝鲜' : '熟悉'}</span>`
            : '';
        const okTag = `<span class="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[11px] font-medium">成功 ${convertedCount} 首</span>`;
        const convTag = convertingCount > 0
            ? `<span class="px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 text-[11px] font-medium">转源中 ${convertingCount} 首</span>`
            : '';
        const failTag = failedCount > 0
            ? `<span class="px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-600 dark:text-rose-300 text-[11px] font-medium">失败 ${failedCount} 首</span>`
            : '';
        const filterTag = visible.length !== allSongs.length
            ? `<span class="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[11px] font-medium">筛选后 ${visible.length} 首</span>`
            : '';
        titleEl.innerHTML = `<span>${esc(state.qishuiHub.title || '汽水专栏')}</span>${prefTag}${okTag}${convTag}${failTag}${filterTag}`;
    }

    function renderQishuiHubSongs() {
        const gridEl = document.getElementById('qishui-hub-songs-grid');
        const moreWrap = document.getElementById('qishui-hub-more-wrap');
        const moreLabel = document.getElementById('qishui-hub-more-label');
        const panel = document.getElementById('qishui-hub-songs-panel');
        if (!gridEl || !panel) return;

        const hideSongsPanel = (state.qishuiHub.tab === 'playlists' && !state.qishuiHub.activePlaylist)
            || state.qishuiHub.tab === 'sync'
            || (state.qishuiHub.tab === 'search' && !state.qishuiHub.loading && !state.qishuiHub.songs.length && !state.qishuiHub.searchHasResult);
        panel.classList.toggle('hidden', hideSongsPanel);
        if (hideSongsPanel) return;

        const allSongs = state.qishuiHub.songs || [];
        const visible = getFilteredQishuiHubSongs();
        renderQishuiHubTitle();

        if (state.qishuiHub.loading) {
            if (moreWrap) moreWrap.classList.add('hidden');
            gridEl.innerHTML = '<div class="col-span-full py-10 text-center t-text-muted text-sm"><i class="fas fa-circle-notch fa-spin text-cyan-500 mr-2"></i>正在拉取汽水曲目列表...</div>';
            return;
        }

        if (!visible.length) {
            if (moreWrap) moreWrap.classList.toggle('hidden', !state.qishuiHub.hasMore);
            gridEl.innerHTML = allSongs.length
                ? '<div class="col-span-full py-10 text-center t-text-muted text-sm">当前曲目均未匹配到可播音源，可关闭右上角「去除转源失败」查看全部</div>'
                : '<div class="col-span-full py-10 text-center t-text-muted text-sm">暂无曲目</div>';
            return;
        }

        gridEl.innerHTML = visible.map((s, i) => renderSongCard(s, i, 'qishuiHub')).join('');
        attachCardRatings(gridEl);
        if (moreWrap) moreWrap.classList.toggle('hidden', !state.qishuiHub.hasMore && state.qishuiHub.tab !== 'roam');
        if (moreLabel) moreLabel.textContent = state.qishuiHub.loadingMore ? '加载中...' : '加载更多曲目';
    }

    function renderQishuiHubPlaylists() {
        const wrap = document.getElementById('qishui-hub-playlists-wrap');
        const grid = document.getElementById('qishui-hub-playlists-grid');
        if (!wrap || !grid) return;
        const showPlaylists = state.qishuiHub.tab === 'playlists' || (state.qishuiHub.tab === 'search' && state.qishuiHub.playlists.length > 0);
        wrap.classList.toggle('hidden', !showPlaylists);
        if (!showPlaylists) return;

        if (state.qishuiHub.loading && !state.qishuiHub.playlists.length) {
            grid.innerHTML = '<div class="col-span-full py-8 text-center t-text-muted text-xs"><i class="fas fa-circle-notch fa-spin text-cyan-500 mr-2"></i>正在加载汽水歌单...</div>';
            return;
        }
        if (!state.qishuiHub.playlists.length) {
            grid.innerHTML = '<div class="col-span-full py-8 text-center t-text-muted text-xs">暂无汽水歌单</div>';
            return;
        }
        grid.innerHTML = state.qishuiHub.playlists.map(pl => {
            const active = state.qishuiHub.activePlaylist?.id === pl.id;
            const badge = pl.isLiked ? '我喜欢' : (pl.isOwned ? '自建' : '收藏');
            return `
            <button type="button" onclick="window.DiscoverManager.openQishuiHubPlaylist('${esc(pl.id)}', '${esc(pl.ownerId || '')}', '${esc(pl.name)}')"
                class="text-left rounded-2xl p-2.5 border transition-all ${active ? 'border-cyan-500 bg-cyan-500/10 shadow-md' : 't-bg-panel t-border-main hover:border-cyan-500/40'}">
                <div class="relative w-full aspect-square rounded-xl overflow-hidden mb-2 bg-gray-200 dark:bg-gray-800">
                    <img src="${esc(pl.img || '/music/assets/logo.svg')}" alt="${esc(pl.name)}" loading="lazy" referrerpolicy="no-referrer"
                         onerror="this.src='/music/assets/logo.svg'" class="w-full h-full object-cover">
                    <span class="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/60 text-white text-[10px]">${badge}</span>
                </div>
                <div class="font-bold text-xs t-text-main truncate">${esc(pl.name)}</div>
                <div class="text-[10px] t-text-muted truncate">${pl.total ? `${pl.total} 首 · ` : ''}${esc(pl.author || '汽水')}</div>
            </button>`;
        }).join('');
    }

    async function loadQishuiHubTab(tab, force = false) {
        const nextTab = tab || 'roam';
        const needAccount = ['liked', 'recent', 'playlists'].includes(nextTab);
        const hasAccount = Boolean(state.qishuiProfile?.enabled && state.qishuiProfile?.mode === 'account' && state.qishuiProfile?.account?.id);
        if (needAccount && !hasAccount) {
            window.showInfo?.('请先扫码登录汽水账号');
            return;
        }
        state.qishuiHub.tab = nextTab;
        document.getElementById('qishui-hub-search-bar')?.classList.toggle('hidden', nextTab !== 'search');
        document.getElementById('qishui-hub-sync-panel')?.classList.toggle('hidden', nextTab !== 'sync');
        renderQishuiHubAccountBar();

        if (nextTab === 'sync') {
            state.qishuiHub.loading = false;
            renderQishuiHubPlaylists();
            renderQishuiHubSongs();
            void initQishuiSyncPanel();
            return;
        }
        if (nextTab === 'search') {
            state.qishuiHub.loading = false;
            if (!state.qishuiHub.searchHasResult) {
                state.qishuiHub.songs = [];
                state.qishuiHub.playlists = [];
                state.qishuiHub.title = '汽水搜索与分享解析';
            }
            renderQishuiHubPlaylists();
            renderQishuiHubSongs();
            return;
        }

        const key = `${nextTab}:${state.qishuiPref}:${state.qishuiProfile?.account?.id || 'anon'}`;
        if (!force && state.qishuiHub.loadedKey === key) {
            renderQishuiHubPlaylists();
            renderQishuiHubSongs();
            return;
        }

        state.qishuiHub.loading = true;
        state.qishuiHub.page = 1;
        state.qishuiHub.cursor = '';
        state.qishuiHub.activePlaylist = null;
        state.qishuiHub.songs = [];
        if (nextTab === 'playlists') state.qishuiHub.playlists = [];
        cancelProgressiveConversion('qishuiHub');
        renderQishuiHubPlaylists();
        renderQishuiHubSongs();

        const cfg = getDiscoverConfig();
        const convParams = `convertOrder=${encodeURIComponent(cfg.convertOrder.join(','))}&autoConvert=0`;
        const ps = state.qishuiHub.pageSize || '50';
        const roamCount = ps === 'all' ? 30 : Math.min(Number(ps) || 20, 30);
        const listCountParam = ps === 'all' ? 'count=all' : `count=${encodeURIComponent(ps)}`;
        try {
            if (nextTab === 'roam') {
                state.qishuiHub.title = '汽水私人漫游';
                const res = await fetch(`/api/music/discover/scene?sceneId=__qishui_personal__&preference=${encodeURIComponent(state.qishuiPref)}&count=${roamCount}&page=1&${convParams}`, { headers: authHeaders() });
                const data = await res.json();
                if (state.qishuiHub.tab !== nextTab) return;
                state.qishuiHub.songs = Array.isArray(data?.list) ? data.list : [];
                state.qishuiHub.hasMore = true;
            } else if (nextTab === 'liked') {
                state.qishuiHub.title = '汽水 · 我喜欢的音乐';
                const res = await fetch(`/api/music/qishui/liked?${listCountParam}&cursor=0&${convParams}`, { headers: authHeaders() });
                const data = await res.json();
                if (state.qishuiHub.tab !== nextTab) return;
                if (!res.ok || !data?.success) throw new Error(data?.message || '获取失败');
                state.qishuiHub.songs = Array.isArray(data.list) ? data.list : [];
                state.qishuiHub.cursor = data.nextCursor || '';
                state.qishuiHub.hasMore = Boolean(data.hasMore);
            } else if (nextTab === 'recent') {
                state.qishuiHub.title = '汽水 · 最近播放';
                const res = await fetch(`/api/music/qishui/recent?${listCountParam}&${convParams}`, { headers: authHeaders() });
                const data = await res.json();
                if (state.qishuiHub.tab !== nextTab) return;
                if (!res.ok || !data?.success) throw new Error(data?.message || '获取失败');
                state.qishuiHub.songs = Array.isArray(data.list) ? data.list : [];
                state.qishuiHub.cursor = data.nextCursor || '';
                state.qishuiHub.hasMore = Boolean(data.hasMore);
            } else if (nextTab === 'playlists') {
                state.qishuiHub.title = '汽水 · 我的歌单';
                const res = await fetch('/api/music/qishui/playlists', { headers: authHeaders() });
                const data = await res.json();
                if (state.qishuiHub.tab !== nextTab) return;
                if (!res.ok || !data?.success) throw new Error(data?.message || '获取失败');
                state.qishuiHub.playlists = Array.isArray(data.list) ? data.list : [];
                state.qishuiHub.hasMore = false;
            }
            state.qishuiHub.loadedKey = key;
        } catch (err) {
            if (state.qishuiHub.tab === nextTab) window.showError?.(err.message || '加载汽水专栏失败');
        } finally {
            if (state.qishuiHub.tab === nextTab) {
                state.qishuiHub.loading = false;
                renderQishuiHubPlaylists();
                renderQishuiHubSongs();
                if (state.qishuiHub.songs.length) {
                    void runProgressiveConversion('qishuiHub', state.qishuiHub.songs, {
                        listRefName: 'qishuiHub',
                        containerId: 'qishui-hub-songs-grid',
                        renderList: renderQishuiHubSongs,
                        updateHeader: renderQishuiHubTitle,
                    });
                }
            }
        }
    }

    async function openQishuiHubPlaylistImpl(id, ownerId, name) {
        const matchedPl = (state.qishuiHub.playlists || []).find(p => p.id === id);
        state.qishuiHub.activePlaylist = matchedPl ? { ...matchedPl } : { id, ownerId, name };
        cancelProgressiveConversion('qishuiHub');
        state.qishuiHub.loading = true;
        state.qishuiHub.hasMore = false;
        state.qishuiHub.cursor = '';
        state.qishuiHub.title = `歌单：${name}`;
        state.qishuiHub.songs = [];
        renderQishuiHubPlaylists();
        renderQishuiHubSongs();
        const cfg = getDiscoverConfig();
        const convParams = `convertOrder=${encodeURIComponent(cfg.convertOrder.join(','))}&autoConvert=0`;
        const ps = state.qishuiHub.pageSize || '50';
        const listCountParam = ps === 'all' ? 'count=all' : `count=${encodeURIComponent(ps)}`;
        try {
            const res = await fetch(`/api/music/qishui/playlist/detail?id=${encodeURIComponent(id)}&ownerId=${encodeURIComponent(ownerId || '')}&cursor=0&${listCountParam}&${convParams}`, { headers: authHeaders() });
            const data = await res.json();
            if (!res.ok || !data?.success) throw new Error(data?.message || '加载歌单失败');
            state.qishuiHub.songs = Array.isArray(data.list) ? data.list : [];
            state.qishuiHub.cursor = data.nextCursor || '';
            state.qishuiHub.hasMore = Boolean(data.hasMore);
            // Backfill playlist cover from first loaded song if missing
            if (matchedPl && !matchedPl.img) {
                const firstImg = state.qishuiHub.songs.find(s => s?.img)?.img;
                if (firstImg) {
                    matchedPl.img = firstImg;
                    renderQishuiHubPlaylists();
                }
            }
        } catch (err) {
            window.showError?.(err.message || '加载歌单详情失败');
        } finally {
            state.qishuiHub.loading = false;
            renderQishuiHubSongs();
            if (state.qishuiHub.songs.length) {
                void runProgressiveConversion('qishuiHub', state.qishuiHub.songs, {
                    listRefName: 'qishuiHub',
                    containerId: 'qishui-hub-songs-grid',
                    renderList: renderQishuiHubSongs,
                    updateHeader: renderQishuiHubTitle,
                });
            }
        }
    }

    let _qishuiSyncMatched = [];
    let _qishuiSyncUnmatched = [];
    let _qishuiSyncFilter = 'all';
    let _qishuiSyncChecked = new Set();
    let _qishuiSyncSourceChecked = new Set();
    let _qishuiSyncSourceKeyword = '';
    let _qishuiSyncSourceFilter = 'all';
    let _qishuiSyncSourceCollapsed = false;
    let _qishuiSyncResultKeyword = '';
    let _qishuiSyncImportedMap = new Map();
    let _qishuiSyncSourceMetaMap = new Map();
    let _qishuiSyncStep = 1;

    function getSelectedLxSyncSongs() {
        const lxSel = document.getElementById('qishui-sync-lx-select');
        const listId = lxSel?.value;
        const data = window.myPersonalListData || window.currentListData;
        if (listId === '__love__') return data?.loveList || [];
        if (listId === '__default__') return data?.defaultList || [];
        return (data?.userList || []).find(l => l.id === listId)?.list || [];
    }

    function syncQishuiStepsUI(step = _qishuiSyncStep) {
        _qishuiSyncStep = step;
        document.querySelectorAll('#qishui-sync-steps [data-sync-step]').forEach(el => {
            const s = Number(el.dataset.syncStep);
            const active = s === step;
            const done = s < step;
            el.className = active
                ? 'px-2.5 py-1 rounded-full font-semibold bg-cyan-500 text-white shadow-sm'
                : (done
                    ? 'px-2.5 py-1 rounded-full font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30'
                    : 'px-2.5 py-1 rounded-full font-medium t-bg-main t-text-muted border t-border-main');
        });
    }

    function normalizeQishuiCompareText(str) {
        return String(str || '').toLowerCase().replace(/[（(\[【].*?[）)\]】]/g, '').replace(/[\s\-_·.,，!！?？'"]/g, '').trim();
    }

    function isExactQishuiMatch(m) {
        if (!m?.sourceSong || !m?.qishuiSong) return false;
        return normalizeQishuiCompareText(m.sourceSong.name) === normalizeQishuiCompareText(m.qishuiSong.name);
    }

    function getQishuiSyncFilteredSourceItems(songs) {
        const kw = _qishuiSyncSourceKeyword.trim().toLowerCase();
        return songs
            .map((song, idx) => ({ song, idx }))
            .filter(({ song }) => {
                if (_qishuiSyncSourceFilter !== 'all' && (song.source || 'other') !== _qishuiSyncSourceFilter) return false;
                if (!kw) return true;
                const text = `${song.name || ''} ${song.singer || ''} ${song.albumName || ''}`.toLowerCase();
                return text.includes(kw);
            });
    }

    function renderQishuiSyncSourceBox() {
        const box = document.getElementById('qishui-sync-source-box');
        const metaEl = document.getElementById('qishui-sync-lx-meta');
        if (!box) return;
        const songs = getSelectedLxSyncSongs();
        if (metaEl) {
            metaEl.textContent = songs.length ? `共 ${songs.length} 首曲目` : '空歌单';
        }
        if (!songs.length) {
            box.innerHTML = '<div class="py-6 text-center text-xs t-text-muted">所选本地歌单暂无歌曲，请先收藏或添加曲目</div>';
            return;
        }

        const sourceCounts = new Map();
        for (const s of songs) {
            const src = s?.source || 'other';
            sourceCounts.set(src, (sourceCounts.get(src) || 0) + 1);
        }
        const filtered = getQishuiSyncFilteredSourceItems(songs);
        const batchCount = Math.ceil(songs.length / 100);
        const selectedCount = _qishuiSyncSourceChecked.size;

        const srcChipCls = (src) => _qishuiSyncSourceFilter === src
            ? 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500 text-white'
            : 'px-2 py-0.5 rounded-full text-[11px] t-bg-panel border t-border-main t-text-muted hover:border-emerald-500';

        box.innerHTML = `
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span class="font-bold t-text-main flex items-center gap-1.5">
                        <i class="fas fa-list-check text-emerald-500"></i>
                        歌单曲目预览
                    </span>
                    <span class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-semibold">共 ${songs.length} 首</span>
                    <span class="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 font-semibold">已选 ${selectedCount} 首${selectedCount > 100 ? '（本次将匹配前 100 首）' : ''}</span>
                    ${[...sourceCounts.entries()].map(([src, cnt]) => `
                        <button type="button" onclick="window.DiscoverManager?.setQishuiSyncSourceFilter('${esc(src)}')" class="${srcChipCls(src)}">
                            ${esc(SOURCE_NAMES[src] || src)} ${cnt}
                        </button>`).join('')}
                    ${_qishuiSyncSourceFilter !== 'all' ? `<button type="button" onclick="window.DiscoverManager?.setQishuiSyncSourceFilter('all')" class="text-[11px] text-cyan-500 hover:underline ml-0.5">重置来源</button>` : ''}
                </div>
                <button type="button" onclick="window.DiscoverManager?.toggleQishuiSyncSourceCollapsed()"
                    class="px-2.5 py-1 rounded-lg border t-border-main t-bg-panel text-[11px] t-text-muted hover:text-cyan-500 hover:border-cyan-500 transition-colors">
                    <i class="fas fa-chevron-${_qishuiSyncSourceCollapsed ? 'down' : 'up'} mr-1"></i>${_qishuiSyncSourceCollapsed ? '展开曲目列表' : '收起列表'}
                </button>
            </div>
            ${_qishuiSyncSourceCollapsed ? '' : `
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="relative flex-1 min-w-[180px] max-w-xs">
                    <i class="fas fa-search absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] t-text-muted"></i>
                    <input type="text" id="qishui-sync-source-search" value="${esc(_qishuiSyncSourceKeyword)}"
                        oninput="window.DiscoverManager?.onQishuiSyncSourceSearch(this.value)"
                        placeholder="搜索歌单内歌名 / 歌手..."
                        class="w-full pl-7 pr-2.5 py-1.5 rounded-lg border t-border-main t-bg-panel text-xs t-text-main focus:outline-none focus:border-cyan-500">
                </div>
                <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                    ${batchCount > 1 ? Array.from({ length: batchCount }, (_, bi) => {
            const start = bi * 100 + 1;
            const end = Math.min((bi + 1) * 100, songs.length);
            return `<button type="button" onclick="window.DiscoverManager?.selectQishuiSyncSourceBatch(${bi})"
                            class="px-2 py-1 rounded-lg border t-border-main t-bg-panel t-text-main hover:border-cyan-500 hover:text-cyan-500">第 ${start}~${end} 首</button>`;
        }).join('') : `<button type="button" onclick="window.DiscoverManager?.batchQishuiSyncSourceSelect('all')" class="px-2 py-1 rounded-lg border t-border-main t-bg-panel t-text-main hover:border-cyan-500">全选当前</button>`}
                    <button type="button" onclick="window.DiscoverManager?.batchQishuiSyncSourceSelect('invert')" class="px-2 py-1 rounded-lg border t-border-main t-bg-panel t-text-main hover:border-cyan-500">反选</button>
                    <button type="button" onclick="window.DiscoverManager?.batchQishuiSyncSourceSelect('none')" class="px-2 py-1 rounded-lg border t-border-main t-bg-panel t-text-muted hover:border-rose-500">清空</button>
                </div>
            </div>
            <div class="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                ${filtered.length ? filtered.map(({ song, idx }) => {
            const checked = _qishuiSyncSourceChecked.has(idx);
            const img = (typeof window.getImgUrl === 'function' ? window.getImgUrl(song) : '') || song.img || song.meta?.picUrl || '';
            return `
                    <label class="flex items-center gap-2.5 p-2 rounded-xl border transition-colors cursor-pointer ${checked ? 't-bg-panel border-cyan-500/40' : 't-bg-panel/60 t-border-main opacity-75 hover:opacity-100'}">
                        <input type="checkbox" class="accent-cyan-500 shrink-0" ${checked ? 'checked' : ''}
                            onchange="window.DiscoverManager?.toggleQishuiSyncSourceItem(${idx}, this.checked)">
                        <span class="w-6 text-center font-mono text-[10px] t-text-muted shrink-0">${idx + 1}</span>
                        ${img
                    ? `<img src="${esc(img)}" alt="" onerror="this.style.display='none'" class="w-8 h-8 rounded-lg object-cover shrink-0 bg-gray-200 dark:bg-gray-800">`
                    : `<span class="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-500 flex items-center justify-center shrink-0 text-xs"><i class="fas fa-music"></i></span>`}
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-1.5 min-w-0">
                                <span class="font-medium text-xs t-text-main truncate">${esc(song.name || '未知歌曲')}</span>
                                ${song.source ? renderSourceTag(song.source) : ''}
                            </div>
                            <div class="text-[11px] t-text-muted truncate">${esc(song.singer || '未知歌手')}${song.albumName ? ` · ${esc(song.albumName)}` : ''}</div>
                        </div>
                        ${song.interval ? `<span class="px-1.5 py-0.5 rounded bg-slate-500/10 text-[10px] font-mono t-text-muted shrink-0">${esc(song.interval)}</span>` : ''}
                    </label>`;
        }).join('') : '<div class="py-6 text-center text-xs t-text-muted">当前筛选下没有匹配的曲目</div>'}
            </div>`}
        `;
    }

    function updateQishuiSyncSourcePreview() {
        const previewEl = document.getElementById('qishui-sync-source-preview');
        const matchBtn = document.getElementById('qishui-sync-match-btn');
        const songs = getSelectedLxSyncSongs();
        const selectedCount = _qishuiSyncSourceChecked.size;
        const willMatch = Math.min(selectedCount, 100);
        if (previewEl) {
            if (!songs.length) {
                previewEl.textContent = '所选本地歌单暂无歌曲';
            } else if (!selectedCount) {
                previewEl.innerHTML = `当前歌单共 <b>${songs.length}</b> 首，请至少勾选 1 首歌曲进行匹配`;
            } else {
                previewEl.innerHTML = `当前歌单共 <b>${songs.length}</b> 首，已勾选 <b>${selectedCount}</b> 首${selectedCount > 100 ? '（受单次接口限制，本次将匹配勾选的前 <b>100</b> 首）' : ''}`;
            }
        }
        if (matchBtn) {
            matchBtn.disabled = willMatch === 0;
            matchBtn.innerHTML = willMatch > 0
                ? `<i class="fas fa-wand-magic-sparkles mr-1"></i>开始匹配汽水曲库（${willMatch} 首）`
                : '<i class="fas fa-wand-magic-sparkles mr-1"></i>开始匹配汽水曲库';
        }
        renderQishuiSyncSourceBox();
    }

    function resetQishuiSyncSourceSelection() {
        const songs = getSelectedLxSyncSongs();
        _qishuiSyncSourceChecked = new Set();
        const limit = Math.min(songs.length, 100);
        for (let i = 0; i < limit; i++) _qishuiSyncSourceChecked.add(i);
        _qishuiSyncSourceKeyword = '';
        _qishuiSyncSourceFilter = 'all';
        _qishuiSyncSourceCollapsed = false;
        updateQishuiSyncSourcePreview();
    }

    function updateQishuiSyncConfirmLabel() {
        const confirmBtn = document.getElementById('qishui-sync-confirm-btn');
        const countBadge = document.getElementById('qishui-sync-checked-count');
        const targetBadge = document.getElementById('qishui-sync-target-badge');
        const targetSel = document.getElementById('qishui-sync-target-select');
        const targetName = targetSel?.selectedOptions?.[0]?.textContent?.trim() || '汽水歌单';
        const cnt = _qishuiSyncChecked.size;
        if (countBadge) countBadge.textContent = `已勾选待写入 ${cnt} 首`;
        if (targetBadge) targetBadge.textContent = targetName;
        const confirmBtns = [confirmBtn, document.getElementById('qishui-sync-footer-confirm-btn')].filter(Boolean);
        for (const btn of confirmBtns) {
            btn.classList.toggle('hidden', !_qishuiSyncMatched.length);
            btn.disabled = cnt === 0;
            btn.innerHTML = `<i class="fas fa-check mr-1"></i>确认将 ${cnt} 首加入「${esc(targetName)}」`;
        }
    }

    function renderQishuiSyncResult() {
        const resBox = document.getElementById('qishui-sync-result');
        if (!resBox) return;
        resBox.classList.remove('hidden');
        syncQishuiStepsUI(3);
        const filterBtnCls = (f) => _qishuiSyncFilter === f
            ? 'px-2.5 py-1 rounded-lg bg-cyan-500 text-white text-[11px] font-semibold shadow-sm'
            : 'px-2.5 py-1 rounded-lg t-bg-main border t-border-main t-text-muted hover:border-cyan-500 text-[11px]';

        const totalAttempted = _qishuiSyncMatched.length + _qishuiSyncUnmatched.length;
        const matchRate = totalAttempted ? Math.round((_qishuiSyncMatched.length / totalAttempted) * 100) : 0;
        const exactCount = _qishuiSyncMatched.filter(isExactQishuiMatch).length;
        const importedCount = _qishuiSyncMatched.filter(m => (_qishuiSyncImportedMap.get(m.qishuiSong?.songId)?.size || 0) > 0).length;
        const kw = _qishuiSyncResultKeyword.trim().toLowerCase();

        const matchedRows = _qishuiSyncMatched
            .map((m, idx) => ({ m, idx, exact: isExactQishuiMatch(m), importedTo: _qishuiSyncImportedMap.get(m.qishuiSong?.songId) }))
            .filter(({ m, exact, importedTo }) => {
                if (_qishuiSyncFilter === 'unmatched') return false;
                if (_qishuiSyncFilter === 'exact' && !exact) return false;
                if (_qishuiSyncFilter === 'pending' && importedTo && importedTo.size > 0) return false;
                if (!kw) return true;
                const text = `${m.sourceSong?.name || ''} ${m.sourceSong?.singer || ''} ${m.qishuiSong?.name || ''} ${m.qishuiSong?.singer || ''}`.toLowerCase();
                return text.includes(kw);
            });

        const unmatchedRows = (_qishuiSyncFilter === 'all' || _qishuiSyncFilter === 'unmatched')
            ? _qishuiSyncUnmatched.filter(u => {
                if (!kw) return true;
                return `${u.name || ''} ${u.singer || ''}`.toLowerCase().includes(kw);
            })
            : [];

        const targetSel = document.getElementById('qishui-sync-target-select');
        const targetOptionsHtml = targetSel ? targetSel.innerHTML : '';
        const targetValue = targetSel?.value || '';

        resBox.innerHTML = `
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                    <span class="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/25">匹配成功 ${_qishuiSyncMatched.length} 首</span>
                    <span class="px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-500 border border-rose-500/25">未匹配 ${_qishuiSyncUnmatched.length} 首</span>
                    <span class="px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border border-indigo-500/25">匹配率 ${matchRate}%</span>
                    <span id="qishui-sync-checked-count" class="px-2.5 py-0.5 rounded-full bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border border-cyan-500/25">已勾选待写入 ${_qishuiSyncChecked.size} 首</span>
                    ${importedCount ? `<span class="px-2.5 py-0.5 rounded-full bg-emerald-500 text-white">已写入 ${importedCount} 首</span>` : ''}
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                    <button type="button" onclick="window.DiscoverManager?.setQishuiSyncFilter('all')" class="${filterBtnCls('all')}">全部 (${totalAttempted})</button>
                    <button type="button" onclick="window.DiscoverManager?.setQishuiSyncFilter('matched')" class="${filterBtnCls('matched')}">仅成功 (${_qishuiSyncMatched.length})</button>
                    <button type="button" onclick="window.DiscoverManager?.setQishuiSyncFilter('exact')" class="${filterBtnCls('exact')}">精准匹配 (${exactCount})</button>
                    <button type="button" onclick="window.DiscoverManager?.setQishuiSyncFilter('pending')" class="${filterBtnCls('pending')}">未写入</button>
                    <button type="button" onclick="window.DiscoverManager?.setQishuiSyncFilter('unmatched')" class="${filterBtnCls('unmatched')}">未匹配 (${_qishuiSyncUnmatched.length})</button>
                </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="relative flex-1 min-w-[180px] max-w-xs">
                    <i class="fas fa-search absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] t-text-muted"></i>
                    <input type="text" id="qishui-sync-result-search" value="${esc(_qishuiSyncResultKeyword)}"
                        oninput="window.DiscoverManager?.onQishuiSyncResultSearch(this.value)"
                        placeholder="在转换结果中搜索歌名 / 歌手..."
                        class="w-full pl-7 pr-2.5 py-1.5 rounded-lg border t-border-main t-bg-main text-xs t-text-main focus:outline-none focus:border-cyan-500">
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                    <button type="button" onclick="window.DiscoverManager?.batchQishuiSyncSelect('all')" class="px-2.5 py-1 rounded-lg border t-border-main t-bg-main text-[11px] t-text-main hover:border-cyan-500">全选成功</button>
                    <button type="button" onclick="window.DiscoverManager?.batchQishuiSyncSelect('exact')" class="px-2.5 py-1 rounded-lg border t-border-main t-bg-main text-[11px] text-emerald-600 dark:text-emerald-300 hover:border-emerald-500">仅选精准</button>
                    <button type="button" onclick="window.DiscoverManager?.batchQishuiSyncSelect('pending')" class="px-2.5 py-1 rounded-lg border t-border-main t-bg-main text-[11px] t-text-main hover:border-cyan-500">仅选未写入</button>
                    <button type="button" onclick="window.DiscoverManager?.batchQishuiSyncSelect('invert')" class="px-2.5 py-1 rounded-lg border t-border-main t-bg-main text-[11px] t-text-main hover:border-cyan-500">反选</button>
                    <button type="button" onclick="window.DiscoverManager?.batchQishuiSyncSelect('none')" class="px-2.5 py-1 rounded-lg border t-border-main t-bg-main text-[11px] t-text-muted hover:border-rose-500">清空</button>
                </div>
            </div>

            <div class="max-h-96 overflow-y-auto space-y-1.5 text-xs pr-1">
                ${matchedRows.map(({ m, idx, exact, importedTo }) => {
            const meta = _qishuiSyncSourceMetaMap.get(String(m.sourceSong?.id || `${m.sourceSong?.name}::${m.sourceSong?.singer}`)) || {};
            const srcBadge = meta.source ? renderSourceTag(meta.source) : '';
            const importedTags = importedTo && importedTo.size
                ? [...importedTo].map(pl => `<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold">已加入「${esc(pl)}」</span>`).join('')
                : '';
            const checked = _qishuiSyncChecked.has(idx);
            return `
                    <label class="flex items-center gap-2.5 p-2.5 rounded-xl border transition-colors cursor-pointer ${checked ? 't-bg-main border-cyan-500/50 shadow-sm' : 't-bg-main/60 t-border-main hover:border-cyan-500/30'}">
                        <input type="checkbox" class="qishui-sync-chk accent-cyan-500 shrink-0" data-idx="${idx}" ${checked ? 'checked' : ''}
                            onchange="window.DiscoverManager?.toggleQishuiSyncItem(${idx}, this.checked)">
                        <div class="min-w-0 flex-1 grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-2 items-center">
                            <div class="min-w-0 space-y-0.5">
                                <div class="flex items-center gap-1.5 min-w-0">
                                    ${srcBadge}
                                    <span class="truncate font-semibold t-text-main" title="${esc(m.sourceSong.name)}">${esc(m.sourceSong.name)}</span>
                                    ${meta.interval ? `<span class="px-1.5 py-0.5 rounded bg-slate-500/10 text-[10px] font-mono t-text-muted shrink-0">${esc(meta.interval)}</span>` : ''}
                                </div>
                                <div class="text-[11px] t-text-muted truncate">${esc(m.sourceSong.singer || '未知歌手')}${meta.albumName ? ` · ${esc(meta.albumName)}` : ''}</div>
                            </div>
                            <div class="flex items-center gap-1.5 justify-start md:justify-center">
                                <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold ${exact ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-600 dark:text-amber-300'}">
                                    ${exact ? '精准匹配' : '相似匹配'}
                                </span>
                                <i class="fas fa-arrow-right text-[10px] text-cyan-500 shrink-0"></i>
                            </div>
                            <div class="flex items-center gap-2 min-w-0">
                                <img src="${esc(m.qishuiSong.img || '/music/assets/logo.svg')}" alt="" referrerpolicy="no-referrer"
                                    onerror="this.src='/music/assets/logo.svg'" class="w-9 h-9 rounded-lg object-cover shrink-0 bg-gray-200 dark:bg-gray-800">
                                <div class="min-w-0 flex-1 space-y-0.5">
                                    <div class="flex items-center gap-1.5 min-w-0">
                                        <span class="song-tag t-badge-cyan border-cyan-200 dark:border-cyan-500/30 shrink-0">汽水</span>
                                        <span class="font-semibold text-cyan-600 dark:text-cyan-300 truncate">${esc(m.qishuiSong.name)}</span>
                                        ${m.qishuiSong.interval ? `<span class="px-1.5 py-0.5 rounded bg-cyan-500/10 text-[10px] font-mono text-cyan-600 dark:text-cyan-300 shrink-0">${esc(m.qishuiSong.interval)}</span>` : ''}
                                    </div>
                                    <div class="flex flex-wrap items-center gap-1.5 text-[11px] t-text-muted">
                                        <span class="truncate">${esc(m.qishuiSong.singer || '未知歌手')}${m.qishuiSong.albumName ? ` · ${esc(m.qishuiSong.albumName)}` : ''}</span>
                                        ${importedTags}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </label>`;
        }).join('')}
                ${unmatchedRows.map(u => {
            const meta = _qishuiSyncSourceMetaMap.get(String(u.id || `${u.name}::${u.singer}`)) || {};
            const q = `${u.name || ''} ${u.singer || ''}`.trim();
            return `
                    <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-rose-500/5 border border-rose-500/20">
                        <div class="flex items-center gap-2 min-w-0 flex-1">
                            <span class="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-500 text-[10px] font-semibold shrink-0">未匹配</span>
                            ${meta.source ? renderSourceTag(meta.source) : ''}
                            <span class="truncate text-rose-600 dark:text-rose-300 font-medium">${esc(u.name)}</span>
                            <span class="truncate text-[11px] t-text-muted">- ${esc(u.singer || '未知')}</span>
                        </div>
                        <button type="button" onclick="window.DiscoverManager?.searchQishuiSyncUnmatched('${esc(q)}')"
                            class="px-2.5 py-1 rounded-lg border border-rose-500/30 text-[11px] text-rose-500 hover:bg-rose-500/10 shrink-0">
                            <i class="fas fa-magnifying-glass mr-1"></i>去汽水搜原曲
                        </button>
                    </div>`;
        }).join('')}
                ${!matchedRows.length && !unmatchedRows.length ? '<div class="py-8 text-center t-text-muted text-xs">当前筛选条件下暂无结果</div>' : ''}
            </div>

            ${_qishuiSyncMatched.length ? `
            <div class="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-emerald-500/5 border border-emerald-500/25">
                <div class="flex flex-wrap items-center gap-2 text-xs">
                    <span class="font-semibold t-text-main">目标汽水歌单：</span>
                    <select onchange="window.DiscoverManager?.syncQishuiTargetFromFooter(this.value)" class="lm-select text-xs py-1">
                        ${targetOptionsHtml}
                    </select>
                    <span class="text-[11px] t-text-muted">可分批勾选不同歌曲写入不同歌单</span>
                </div>
                <button type="button" id="qishui-sync-footer-confirm-btn"
                    onclick="window.DiscoverManager?.confirmQishuiSyncAdd()"
                    class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed">
                    <i class="fas fa-check mr-1"></i>确认加入目标汽水歌单
                </button>
            </div>` : ''}
        `;
        const footerSel = resBox.querySelector('select[onchange*="syncQishuiTargetFromFooter"]');
        if (footerSel && targetValue) footerSel.value = targetValue;
        updateQishuiSyncConfirmLabel();
    }

    async function loadQishuiSyncTargetPlaylists(preserveValue = '') {
        const targetSel = document.getElementById('qishui-sync-target-select');
        if (!targetSel) return;
        if (!state.qishuiProfile?.enabled || state.qishuiProfile?.mode !== 'account') {
            targetSel.innerHTML = '<option value="">请先扫码登录汽水账号</option>';
            return;
        }
        try {
            const res = await fetch('/api/music/qishui/playlists', { headers: authHeaders() });
            const data = await res.json();
            if (res.ok && data?.success) state.qishuiHub.playlists = data.list || [];
        } catch (_) { }
        const editable = (state.qishuiHub.playlists || []).filter(p => p.isOwned || p.isLiked);
        targetSel.innerHTML = editable.length
            ? editable.map(p => `<option value="${esc(p.id)}" data-liked="${p.isLiked ? '1' : '0'}">${esc(p.name)}${p.isLiked ? ' (我喜欢)' : ' (自建)'}${p.total ? ` · ${p.total}首` : ''}</option>`).join('')
            : '<option value="">暂无可写入的自建汽水歌单</option>';
        if (preserveValue && editable.some(p => String(p.id) === String(preserveValue))) {
            targetSel.value = preserveValue;
        }
        updateQishuiSyncConfirmLabel();
    }

    async function initQishuiSyncPanel() {
        const lxSel = document.getElementById('qishui-sync-lx-select');
        const targetSel = document.getElementById('qishui-sync-target-select');
        const resBox = document.getElementById('qishui-sync-result');
        const confirmBtn = document.getElementById('qishui-sync-confirm-btn');
        if (resBox) resBox.classList.add('hidden');
        if (confirmBtn) confirmBtn.classList.add('hidden');
        _qishuiSyncMatched = [];
        _qishuiSyncUnmatched = [];
        _qishuiSyncChecked = new Set();
        _qishuiSyncImportedMap = new Map();
        _qishuiSyncResultKeyword = '';
        syncQishuiStepsUI(1);

        if (lxSel) {
            const data = window.myPersonalListData || window.currentListData;
            const lists = [];
            if (data?.loveList?.length) lists.push({ id: '__love__', name: `我的喜爱 (${data.loveList.length} 首)`, songs: data.loveList });
            if (data?.defaultList?.length) lists.push({ id: '__default__', name: `试听列表 (${data.defaultList.length} 首)`, songs: data.defaultList });
            for (const ul of data?.userList || []) {
                lists.push({ id: ul.id, name: `${ul.name} (${(ul.list || []).length} 首)`, songs: ul.list || [] });
            }
            lxSel.innerHTML = lists.length
                ? lists.map(l => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')
                : '<option value="">暂无本地歌单</option>';
        }
        resetQishuiSyncSourceSelection();

        if (targetSel) {
            if (!state.qishuiProfile?.enabled || state.qishuiProfile?.mode !== 'account') {
                targetSel.innerHTML = '<option value="">请先扫码登录汽水账号</option>';
                return;
            }
            if (!state.qishuiHub.playlists?.length) {
                await loadQishuiSyncTargetPlaylists();
            } else {
                const editable = (state.qishuiHub.playlists || []).filter(p => p.isOwned || p.isLiked);
                targetSel.innerHTML = editable.length
                    ? editable.map(p => `<option value="${esc(p.id)}" data-liked="${p.isLiked ? '1' : '0'}">${esc(p.name)}${p.isLiked ? ' (我喜欢)' : ' (自建)'}${p.total ? ` · ${p.total}首` : ''}</option>`).join('')
                    : '<option value="">暂无可写入的自建汽水歌单</option>';
                updateQishuiSyncConfirmLabel();
            }
        }
    }

    async function runQishuiSyncMatchImpl() {
        const matchBtn = document.getElementById('qishui-sync-match-btn');
        const resBox = document.getElementById('qishui-sync-result');
        if (!state.qishuiProfile?.enabled || state.qishuiProfile?.mode !== 'account') {
            window.showError?.('请先扫码登录汽水账号');
            return;
        }
        const allSongs = getSelectedLxSyncSongs();
        if (!allSongs.length) {
            window.showInfo?.('所选 lx 歌单为空');
            return;
        }
        const selectedSongs = [..._qishuiSyncSourceChecked]
            .sort((a, b) => a - b)
            .map(idx => allSongs[idx])
            .filter(Boolean);
        if (!selectedSongs.length) {
            window.showInfo?.('请先在上方列表中勾选至少一首歌曲');
            return;
        }
        const batchSongs = selectedSongs.slice(0, 100);
        _qishuiSyncSourceMetaMap = new Map();
        for (const s of batchSongs) {
            const key = String(s.id || `${s.name}::${s.singer}`);
            _qishuiSyncSourceMetaMap.set(key, {
                source: s.source || '',
                albumName: s.albumName || '',
                interval: s.interval || '',
            });
        }
        syncQishuiStepsUI(2);
        if (matchBtn) { matchBtn.disabled = true; matchBtn.innerHTML = '<i class="fas fa-circle-notch fa-spin mr-1"></i>正在匹配汽水曲库...'; }
        if (resBox) {
            resBox.classList.remove('hidden');
            resBox.innerHTML = renderCenteredLoading(`正在并发匹配 ${batchSongs.length} 首歌曲到汽水曲库，请稍候...`);
        }
        try {
            const payloadSongs = batchSongs.map(s => ({ id: s.id, name: s.name, singer: s.singer, interval: s.interval }));
            const res = await fetch('/api/music/qishui/match', {
                method: 'POST',
                headers: authHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({ songs: payloadSongs }),
            });
            const json = await res.json();
            if (!res.ok || !json?.success) throw new Error(json?.message || '匹配失败');
            _qishuiSyncMatched = json.matched || [];
            _qishuiSyncUnmatched = json.unmatched || [];
            _qishuiSyncFilter = 'all';
            _qishuiSyncResultKeyword = '';
            _qishuiSyncChecked = new Set(_qishuiSyncMatched.map((_, i) => i));
            _qishuiSyncSourceCollapsed = true;
            renderQishuiSyncSourceBox();
            renderQishuiSyncResult();
        } catch (err) {
            syncQishuiStepsUI(1);
            if (resBox) resBox.innerHTML = renderDiscoverError(err.message || '匹配汽水曲库失败', 'window.DiscoverManager?.runQishuiSyncMatch()', 'py-8');
            window.showError?.(err.message || '匹配汽水曲库失败');
        } finally {
            if (matchBtn) {
                matchBtn.disabled = false;
                updateQishuiSyncSourcePreview();
            }
        }
    }

    async function confirmQishuiSyncAddImpl() {
        const targetSel = document.getElementById('qishui-sync-target-select');
        const confirmBtn = document.getElementById('qishui-sync-confirm-btn');
        const footerBtn = document.getElementById('qishui-sync-footer-confirm-btn');
        const playlistId = targetSel?.value;
        const targetName = targetSel?.selectedOptions?.[0]?.textContent?.replace(/\s*\((我喜欢|自建)\).*$/, '').trim() || '汽水歌单';
        const isLiked = targetSel?.selectedOptions?.[0]?.dataset?.liked === '1';
        if (!playlistId) {
            window.showError?.('请选择目标汽水歌单');
            return;
        }
        const selectedEntries = [..._qishuiSyncChecked]
            .map(idx => ({ idx, songId: _qishuiSyncMatched[idx]?.qishuiSong?.songId }))
            .filter(item => Boolean(item.songId));
        const selectedIds = selectedEntries.map(item => item.songId);
        if (!selectedIds.length) {
            window.showInfo?.('请至少勾选一首歌曲');
            return;
        }
        for (const btn of [confirmBtn, footerBtn]) {
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-circle-notch fa-spin mr-1"></i>正在写入汽水歌单...';
            }
        }
        try {
            for (let i = 0; i < selectedIds.length; i += 50) {
                const chunk = selectedIds.slice(i, i + 50);
                const res = await fetch('/api/music/qishui/playlist/edit', {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ playlistId, trackIds: chunk, operation: 'add', isLiked }),
                });
                const json = await res.json();
                if (!res.ok || !json?.success) throw new Error(json?.message || '写入失败');
            }
            for (const { idx, songId } of selectedEntries) {
                if (!_qishuiSyncImportedMap.has(songId)) _qishuiSyncImportedMap.set(songId, new Set());
                _qishuiSyncImportedMap.get(songId).add(targetName);
                _qishuiSyncChecked.delete(idx);
            }
            window.showSuccess?.(`已成功将 ${selectedIds.length} 首歌曲加入「${targetName}」`);
            state.qishuiHub.loadedKey = '';
            renderQishuiSyncResult();
        } catch (err) {
            window.showError?.(err.message || '加入汽水歌单失败');
        } finally {
            updateQishuiSyncConfirmLabel();
        }
    }

    async function removeFromQishuiPlaylistImpl(idx) {
        const visible = filterPlayableConverted(state.qishuiHub.songs);
        const song = visible[idx];
        if (!song) return;
        const trackId = song?.meta?.qishuiTrackId || (song?.source === 'qishui' ? String(song.songId || song.id || '').replace(/^qishui_/, '') : '');
        if (!trackId) return;
        const isLiked = state.qishuiHub.tab === 'liked' || Boolean(state.qishuiHub.activePlaylist?.isLiked);
        const playlistId = state.qishuiHub.activePlaylist?.id || '';
        try {
            const res = await fetch('/api/music/qishui/playlist/edit', {
                method: 'POST',
                headers: authHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({ playlistId, trackIds: [trackId], operation: 'remove', isLiked }),
            });
            const json = await res.json();
            if (!res.ok || !json?.success) throw new Error(json?.message || '移除失败');
            state.qishuiHub.songs = state.qishuiHub.songs.filter(s => s !== song);
            renderQishuiHubSongs();
            window.showSuccess?.(`已从汽水${isLiked ? '我喜欢' : '歌单'}移除「${song.name}」`);
        } catch (err) {
            window.showError?.(err.message || '从汽水歌单移除失败');
        }
    }

    async function runQishuiHubSearchImpl(append = false) {
        const input = document.getElementById('qishui-hub-search-input');
        const typeEl = document.getElementById('qishui-hub-search-type');
        const q = (input?.value || '').trim();
        if (!q) {
            window.showInfo?.('请输入搜索关键词或粘贴汽水分享链接');
            return;
        }
        const cfg = getDiscoverConfig();
        const convParams = `convertOrder=${encodeURIComponent(cfg.convertOrder.join(','))}&autoConvert=0`;

        // Detect share link or numeric ID
        if (/https?:\/\//i.test(q) || /^\d{10,30}$/.test(q)) {
            cancelProgressiveConversion('qishuiHub');
            state.qishuiHub.searchHasResult = true;
            state.qishuiHub.loading = true;
            state.qishuiHub.playlists = [];
            state.qishuiHub.activePlaylist = null;
            state.qishuiHub.title = '汽水分享链接解析';
            renderQishuiHubPlaylists();
            renderQishuiHubSongs();
            try {
                const res = await fetch('/api/music/qishui/share/resolve', {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ input: q, convertOrder: cfg.convertOrder, autoConvert: false }),
                });
                const data = await res.json();
                if (!res.ok || !data?.success) throw new Error(data?.message || '解析失败');
                if (data.type === 'track' && data.track) {
                    state.qishuiHub.title = `解析单曲：${data.track.name}`;
                    state.qishuiHub.songs = [data.track];
                    state.qishuiHub.hasMore = false;
                } else if (data.type === 'playlist' && data.playlist) {
                    state.qishuiHub.title = `解析歌单：${data.playlist.info?.name || data.id}`;
                    state.qishuiHub.songs = Array.isArray(data.playlist.list) ? data.playlist.list : [];
                    state.qishuiHub.hasMore = false;
                }
            } catch (err) {
                window.showError?.(err.message || '解析汽水链接失败');
            } finally {
                state.qishuiHub.loading = false;
                renderQishuiHubSongs();
                if (state.qishuiHub.songs.length) {
                    void runProgressiveConversion('qishuiHub', state.qishuiHub.songs, {
                        listRefName: 'qishuiHub',
                        containerId: 'qishui-hub-songs-grid',
                        renderList: renderQishuiHubSongs,
                        updateHeader: renderQishuiHubTitle,
                    });
                }
            }
            return;
        }

        const type = typeEl?.value === 'playlist' ? 'playlist' : 'track';
        state.qishuiHub.searchHasResult = true;
        if (!append) {
            cancelProgressiveConversion('qishuiHub');
            state.qishuiHub.loading = true;
            state.qishuiHub.searchCursor = 0;
            state.qishuiHub.songs = [];
            state.qishuiHub.playlists = [];
            state.qishuiHub.activePlaylist = null;
            state.qishuiHub.title = `汽水搜索：${q}`;
        } else {
            state.qishuiHub.loadingMore = true;
        }
        renderQishuiHubPlaylists();
        renderQishuiHubSongs();

        try {
            const res = await fetch(`/api/music/qishui/search?q=${encodeURIComponent(q)}&type=${type}&cursor=${state.qishuiHub.searchCursor}&${convParams}`, { headers: authHeaders() });
            const data = await res.json();
            if (!res.ok || !data?.success) throw new Error(data?.message || '搜索失败');
            if (type === 'playlist') {
                const incoming = Array.isArray(data.playlists) ? data.playlists : [];
                state.qishuiHub.playlists = append ? [...state.qishuiHub.playlists, ...incoming] : incoming;
            } else {
                const incoming = Array.isArray(data.tracks) ? data.tracks : [];
                if (append) dedupeAppend(state.qishuiHub.songs, incoming);
                else state.qishuiHub.songs = incoming;
            }
            state.qishuiHub.searchCursor = Number(data.nextCursor || 0);
            state.qishuiHub.hasMore = Boolean(data.hasMore);
        } catch (err) {
            window.showError?.(err.message || '汽水搜索失败');
        } finally {
            state.qishuiHub.loading = false;
            state.qishuiHub.loadingMore = false;
            renderQishuiHubPlaylists();
            renderQishuiHubSongs();
            if (type === 'track' && state.qishuiHub.songs.length) {
                void runProgressiveConversion('qishuiHub', state.qishuiHub.songs, {
                    listRefName: 'qishuiHub',
                    containerId: 'qishui-hub-songs-grid',
                    renderList: renderQishuiHubSongs,
                    updateHeader: renderQishuiHubTitle,
                });
            }
        }
    }

    async function loadMoreQishuiHubImpl() {
        if (state.qishuiHub.loadingMore) return;
        if (state.qishuiHub.tab === 'search') {
            await runQishuiHubSearchImpl(true);
            return;
        }
        state.qishuiHub.loadingMore = true;
        renderQishuiHubSongs();
        const cfg = getDiscoverConfig();
        const convParams = `convertOrder=${encodeURIComponent(cfg.convertOrder.join(','))}&autoConvert=0`;
        const ps = state.qishuiHub.pageSize || '50';
        const roamCount = ps === 'all' ? 30 : Math.min(Number(ps) || 20, 30);
        const listCount = ps === 'all' ? 100 : (Number(ps) || 50);
        try {
            if (state.qishuiHub.tab === 'roam') {
                state.qishuiHub.page += 1;
                const res = await fetch(`/api/music/discover/scene?sceneId=__qishui_personal__&preference=${encodeURIComponent(state.qishuiPref)}&count=${roamCount}&page=${state.qishuiHub.page}&${convParams}`, { headers: authHeaders() });
                const data = await res.json();
                const added = dedupeAppend(state.qishuiHub.songs, Array.isArray(data?.list) ? data.list : []);
                if (added.length) window.showSuccess?.(`已加载 ${added.length} 首新曲目`);
                else window.showInfo?.('暂无更多新曲目');
            } else if (state.qishuiHub.activePlaylist) {
                const pl = state.qishuiHub.activePlaylist;
                const res = await fetch(`/api/music/qishui/playlist/detail?id=${encodeURIComponent(pl.id)}&ownerId=${encodeURIComponent(pl.ownerId || '')}&cursor=${encodeURIComponent(state.qishuiHub.cursor)}&count=${listCount}&${convParams}`, { headers: authHeaders() });
                const data = await res.json();
                dedupeAppend(state.qishuiHub.songs, Array.isArray(data?.list) ? data.list : []);
                state.qishuiHub.cursor = data?.nextCursor || '';
                state.qishuiHub.hasMore = Boolean(data?.hasMore);
            } else if (state.qishuiHub.tab === 'liked') {
                const res = await fetch(`/api/music/qishui/liked?count=${listCount}&cursor=${encodeURIComponent(state.qishuiHub.cursor)}&${convParams}`, { headers: authHeaders() });
                const data = await res.json();
                dedupeAppend(state.qishuiHub.songs, Array.isArray(data?.list) ? data.list : []);
                state.qishuiHub.cursor = data?.nextCursor || '';
                state.qishuiHub.hasMore = Boolean(data?.hasMore);
            } else if (state.qishuiHub.tab === 'recent') {
                const res = await fetch(`/api/music/qishui/recent?count=${listCount}&cursor=${encodeURIComponent(state.qishuiHub.cursor)}&${convParams}`, { headers: authHeaders() });
                const data = await res.json();
                dedupeAppend(state.qishuiHub.songs, Array.isArray(data?.list) ? data.list : []);
                state.qishuiHub.cursor = data?.nextCursor || '';
                state.qishuiHub.hasMore = Boolean(data?.hasMore);
            }
        } catch (err) {
            window.showError?.(err.message || '加载更多失败');
        } finally {
            state.qishuiHub.loadingMore = false;
            renderQishuiHubSongs();
            if (state.qishuiHub.songs.length) {
                void runProgressiveConversion('qishuiHub', state.qishuiHub.songs, {
                    listRefName: 'qishuiHub',
                    containerId: 'qishui-hub-songs-grid',
                    renderList: renderQishuiHubSongs,
                    updateHeader: renderQishuiHubTitle,
                });
            }
        }
    }

    function renderAll() {
        syncUserPlaylistSelect();
        renderBanner();
        renderSongs();
        renderScenes();
        renderScenePanel();
        renderHqTags();
        renderTxTags();
        renderMgTags();
        renderPlaylists();
        renderAlbums();
        renderPodcasts();
        renderPrivateContent();
        renderArtists();
        renderMvs();
        renderToplists();
        renderRadarSongs();
        syncFilterPills();
        bindHorizontalWheelRails();
    }

    function bindDiscoverUxListeners() {
        const banner = document.getElementById('discover-banner-carousel');
        if (banner && banner.dataset.swipeBound !== '1') {
            banner.dataset.swipeBound = '1';
            let startX = 0;
            banner.addEventListener('touchstart', (e) => {
                startX = e.touches?.[0]?.clientX || 0;
            }, { passive: true });
            banner.addEventListener('touchend', (e) => {
                const endX = e.changedTouches?.[0]?.clientX || 0;
                const dx = endX - startX;
                if (Math.abs(dx) > 40) {
                    if (dx > 0) window.DiscoverManager?.prevBanner();
                    else window.DiscoverManager?.nextBanner();
                }
            }, { passive: true });
        }
    }

    function setSubTab(tab) {
        state.subTab = tab || 'overview';
        try { sessionStorage.setItem('lx_discover_subtab', state.subTab); } catch (_) { }
        document.querySelectorAll('[data-discover-tab]').forEach(btn => {
            btn.classList.toggle('is-active', btn.dataset.discoverTab === state.subTab);
        });
        const bannerEl = document.getElementById('discover-banner-carousel');
        if (bannerEl) bannerEl.classList.toggle('hidden', state.subTab !== 'overview');
        document.querySelectorAll('[data-discover-section]').forEach(sec => {
            const isQishuiHub = sec.dataset.discoverSection === 'qishui';
            const show = isQishuiHub
                ? state.subTab === 'qishui'
                : (state.subTab === 'overview' || sec.dataset.discoverSection === state.subTab);
            sec.classList.toggle('hidden', !show);
        });
        updateRefreshButtonLabel();
        syncRetryFailedButton();
        syncModalActionButtons();
        if (state.subTab === 'qishui') {
            renderQishuiHubAccountBar();
            if (!state.qishuiHub.loadedKey) {
                void loadQishuiHubTab(state.qishuiHub.tab, false);
            }
        }
        renderRadarSongs();
        renderSongs();
        renderPlaylists();
        renderScenes();
        renderAlbums();
        renderPodcasts();
        renderPrivateContent();
        renderArtists();
        renderMvs();
        renderToplists();
    }

    const radarMod = window.DiscoverRadarModule ? window.DiscoverRadarModule.create({
        state,
        esc,
        authHeaders,
        getDiscoverConfig,
        renderSongCard,
        getFilteredRadarSongs,
        attachCardRatings,
        renderSourceTag,
        dedupeAppend,
        SOURCE_NAMES,
        setSubTab,
    }) : {};

    const mvMod = window.DiscoverMvModule ? window.DiscoverMvModule.create({
        state,
        exploreSeq,
        esc,
        authHeaders,
        getDiscoverConfig,
        renderLoadingSkeletons,
        renderCenteredLoading,
        isSectionLoading,
        markSectionsLoading,
        clearSectionsLoading,
        renderCoverWithTextFallback,
        renderSourceTag,
        syncFilterPills,
    }) : {};

    function renderRadarSongs() { return radarMod.renderRadarSongs?.(); }
    function syncUserPlaylistSelect() { return radarMod.syncUserPlaylistSelect?.(); }
    function generateRadar() { return radarMod.generateRadar?.(); }
    function renderMvs() { return mvMod.renderMvs?.(); }

    return {
        ...radarMod,
        ...mvMod,
        init() {
            syncUserPlaylistSelect();
            bindDiscoverUxListeners();
            syncFilterPills();
            void this.refreshQishuiProfile();
            try {
                const savedTab = sessionStorage.getItem('lx_discover_subtab');
                if (savedTab && savedTab !== 'overview') {
                    this.setSubTab(savedTab);
                }
            } catch (_) { }
            if (!state.loaded) {
                void loadOverview(false).then(() => {
                    if (!state.radarSongs.length) void generateRadar();
                });
            }
        },
        scrollToTop() {
            document.getElementById('discover-scroll-container')?.scrollTo({ top: 0, behavior: 'smooth' });
        },
        refresh() {
            const tab = state.subTab || 'overview';
            if (tab === 'overview') {
                modalCache.clear();
                void loadOverview(true);
                return;
            }
            if (tab === 'radar') {
                void generateRadar();
                return;
            }
            const sectionMap = {
                fresh: ['songs', 'biliSongs'],
                tags: ['playlists', 'hqTags', 'txTags', 'mgTags'],
                scenes: ['scenes'],
                albums: ['albums', 'podcasts', 'privateContent'],
                artists: ['artists'],
                mvs: ['mvs'],
                toplists: ['toplists'],
            };
            const sections = sectionMap[tab];
            if (sections) {
                if (tab === 'fresh') state.songsPage = 1;
                if (tab === 'tags') state.playlistsPage = 1;
                if (tab === 'albums') state.albumsPage = 1;
                if (tab === 'artists') state.artistsPage = 1;
                if (tab === 'mvs') state.mvsPage = 1;
                if (tab === 'toplists') state.toplistsLimit = 12;
                void loadOverview(true, sections);
            } else {
                void loadOverview(true);
            }
        },
        setSubTab,
        prevBanner() {
            const banners = getBanners();
            if (!banners.length) return;
            state.bannerIndex = (state.bannerIndex - 1 + banners.length) % banners.length;
            renderBanner();
        },
        refreshBanners() {
            state.bannerIndex = 0;
            void loadOverview(true, ['banners']);
        },
        nextBanner() {
            const banners = getBanners();
            if (!banners.length) return;
            state.bannerIndex = (state.bannerIndex + 1) % banners.length;
            renderBanner();
        },
        goBanner(idx) {
            state.bannerIndex = idx;
            renderBanner();
        },
        pauseBannerAuto() { state.bannerPaused = true; },
        resumeBannerAuto() { state.bannerPaused = false; },
        openBanner(idx) {
            const b = getBanners()[idx];
            if (!b) return;
            if (b.targetType === 'song' && b.song) {
                void playTrackFromList([b.song], 0, 'banner');
            } else if (b.targetType === 'album' && b.targetId) {
                openAlbum(b.source, b.targetId, b.title, b.subtitle || '', b.img || '');
            } else if (b.targetType === 'playlist' && b.targetId) {
                openPlaylist(b.source, b.targetId, b.title);
            } else if (b.targetType === 'url' && /^https?:\/\//i.test(b.url || '')) {
                window.open(b.url, '_blank', 'noopener,noreferrer');
            } else {
                window.switchTab?.('search');
                window.performSearch?.(b.title, b.source);
            }
        },
        seedFromBanner(idx) {
            const b = getBanners()[idx];
            if (!b) return;
            if (b.song) {
                this.openDiscoverWithSeed(b.song);
            } else {
                this.openDiscoverWithSeed({ name: b.title, singer: b.subtitle || '' });
            }
        },
        addBannerSong(idx) {
            const b = getBanners()[idx];
            if (b?.song) void addSongToPlaylist(b.song);
        },
        async toggleBannerAlbum(idx) {
            const b = getBanners()[idx];
            if (!b || b.targetType !== 'album' || !b.targetId) return;
            if (typeof window.toggleAlbumFavorite !== 'function') {
                window.showError?.('当前环境暂不支持收藏专辑');
                return;
            }
            await window.toggleAlbumFavorite(
                b.targetId,
                b.source,
                b.title || '未知专辑',
                b.img || '',
                b.subtitle || ''
            );
            renderBanner();
        },
        async swipeKugou() {
            window.showInfo?.('正在从酷狗刷歌流获取最新推荐...');
            try {
                const res = await fetch('/api/music/discover/explore?kind=kg_home_rec', { headers: authHeaders() });
                const data = await res.json();
                if (Array.isArray(data?.list) && data.list.length && state.overview) {
                    const others = (state.overview.songs || []).filter(s => s.source !== 'kg');
                    state.overview.songs = [...data.list, ...others];
                    state.songFilter = 'kg';
                    renderSongs();
                    window.showSuccess?.(`已刷新 ${data.list.length} 首酷狗刷歌推荐`);
                } else {
                    await loadMoreSongs();
                }
            } catch (err) {
                window.showError?.('酷狗刷歌失败: ' + (err.message || ''));
            }
        },
        async exploreTxNewSong(type) {
            state.txNewSongType = Number(type) || 5;
            state.songFilter = 'tx';
            syncFilterPills();
            const seq = ++exploreSeq.songs;
            markSectionsLoading(['songs']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=tx_newsong&type=${type}`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.songs) return;
                if (Array.isArray(data?.list)) {
                    if (!state.overview) state.overview = {};
                    const others = (state.overview.songs || []).filter(s => s.source !== 'tx');
                    state.overview.songs = [...data.list, ...others];
                }
            } catch (err) {
                if (seq !== exploreSeq.songs) return;
                window.showError?.('切换 QQ 新歌分区失败');
            } finally {
                if (seq === exploreSeq.songs) {
                    clearSectionsLoading(['songs']);
                    renderSongs();
                    syncFilterPills();
                }
            }
        },
        async exploreWyTag(cat) {
            state.hqTag = cat;
            state.playlistFilter = 'wy';
            state.playlistsPage = 1;
            renderHqTags();
            syncFilterPills();
            const seq = ++exploreSeq.playlists;
            markSectionsLoading(['playlists']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=wy_hq_playlists&cat=${encodeURIComponent(cat)}`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.playlists) return;
                if (Array.isArray(data?.list)) {
                    if (!state.overview) state.overview = {};
                    const others = (state.overview.playlists || []).filter(p => p.source !== 'wy');
                    state.overview.playlists = [...data.list, ...others];
                }
            } catch (err) {
                if (seq !== exploreSeq.playlists) return;
                window.showError?.('加载网易精品标签失败');
            } finally {
                if (seq === exploreSeq.playlists) {
                    clearSectionsLoading(['playlists']);
                    renderPlaylists();
                    syncFilterPills();
                }
            }
        },
        async exploreAlbums(area) {
            state.albumArea = area;
            state.albumsPage = 1;
            syncFilterPills();
            const seq = ++exploreSeq.albums;
            markSectionsLoading(['albums']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=albums&area=${encodeURIComponent(area)}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.albums) return;
                if (Array.isArray(data?.list)) {
                    if (!state.overview) state.overview = {};
                    state.overview.albums = data.list;
                }
            } catch (err) {
                if (seq !== exploreSeq.albums) return;
                window.showError?.('切换新碟地区失败');
            } finally {
                if (seq === exploreSeq.albums) {
                    clearSectionsLoading(['albums']);
                    renderAlbums();
                }
            }
        },
        setAlbumFilter(src) {
            state.albumFilter = src;
            syncFilterPills();
            renderAlbums();
        },
        syncQishuiProfileState(profile) {
            state.qishuiProfile = profile || { enabled: false, mode: 'anonymous', reportPreference: false };
            syncFilterPills();
            renderScenes();
            renderQishuiHubAccountBar();
        },
        async refreshQishuiProfile() {
            try {
                const headers = authHeaders();
                if (!Object.keys(headers).length) {
                    this.syncQishuiProfileState({ enabled: false, mode: 'anonymous', reportPreference: false });
                    return;
                }
                const res = await fetch('/api/music/qishui/profile', { headers });
                if (!res.ok) return;
                const data = await res.json();
                if (data?.profile) this.syncQishuiProfileState(data.profile);
            } catch (_) { }
        },
        toggleQishuiPreference() {
            if (!state.qishuiProfile?.enabled) return;
            state.qishuiPref = state.qishuiPref === 'familiar' ? 'fresh' : 'familiar';
            syncFilterPills();
            if (state.activeScene?.source === 'qishui') {
                if (state.activeScene.id === '__qishui_personal__') {
                    void openScene('qishui', '__qishui_personal__', '汽水私人漫游');
                } else {
                    void openScene('qishui', '__qishui_personal__', '汽水私人漫游');
                }
            }
        },
        setSongFilter(src) { state.songFilter = src; renderSongs(); syncFilterPills(); },
        toggleSongMerge() {
            state.songMergeEnabled = !state.songMergeEnabled;
            try { localStorage.setItem('lx_discover_merge', state.songMergeEnabled ? '1' : '0'); } catch (_) { }
            renderSongs();
            renderArtists();
            renderAlbums();
            renderRadarSongs();
            renderScenePanel();
            syncFilterPills();
        },
        openDiscoverEntityModal,
        setSceneFilter(src) { state.sceneFilter = src; renderScenes(); syncFilterPills(); },
        setPlaylistFilter(src) { state.playlistFilter = src; renderPlaylists(); syncFilterPills(); },
        playRadarAll() { void playAllList(state.radarSongs, 'radar'); },
        saveRadarAll() { void saveListToPlaylist(state.radarSongs); },
        openScene,
        prevScene() {
            const all = state.overview?.scenes || [];
            const list = state.sceneFilter === 'all' ? all : all.filter(s => s.source === state.sceneFilter);
            if (!list.length) return;
            const curIdx = state.activeScene ? list.findIndex(s => s.id === state.activeScene.id && s.source === state.activeScene.source) : -1;
            const prevIdx = curIdx <= 0 ? list.length - 1 : curIdx - 1;
            const target = list[prevIdx];
            if (target) void openScene(target.source, target.id, target.name);
        },
        nextScene() {
            const all = state.overview?.scenes || [];
            const list = state.sceneFilter === 'all' ? all : all.filter(s => s.source === state.sceneFilter);
            if (!list.length) return;
            const curIdx = state.activeScene ? list.findIndex(s => s.id === state.activeScene.id && s.source === state.activeScene.source) : -1;
            const nextIdx = curIdx < 0 || curIdx >= list.length - 1 ? 0 : curIdx + 1;
            const target = list[nextIdx];
            if (target) void openScene(target.source, target.id, target.name);
        },
        loadMoreScene,
        closeScene() { cancelProgressiveConversion('scene'); state.activeScene = null; renderScenes(); syncFilterPills(); renderScenePanel(); },
        playSceneAll() { void playAllList(getFilteredSceneSongs(), 'scene'); },
        saveSceneAll() { void saveListToPlaylist(getFilteredSceneSongs()); },
        toggleHideUnconverted() {
            state.hideUnconverted = !state.hideUnconverted;
            try { localStorage.setItem('lx_discover_hide_unconverted', state.hideUnconverted ? '1' : '0'); } catch (_) { }
            syncFilterPills();
            renderScenePanel();
            renderSongs();
            renderQishuiHubSongs();
            renderModalSongs();
        },
        retryFailedConversions,
        retryModalFailedConversions,
        refreshModal() {
            const ctx = state.modalContext;
            if (!ctx) return;
            if (ctx.type === 'playlist') return void openPlaylist(ctx.source, ctx.id, ctx.name, { forceRefresh: true });
            if (ctx.type === 'album') return void openAlbum(ctx.source, ctx.id, ctx.name, ctx.singer, ctx.img, { forceRefresh: true });
            if (ctx.type === 'artist') return void this.openArtist(ctx.id, ctx.name, ctx.source, { forceRefresh: true });
            if (ctx.type === 'toplist') return void this.openToplist(ctx.source, ctx.id, ctx.name, { forceRefresh: true });
        },
        loadMoreSongs,
        playSongsAll() { void playAllList(getFilteredSongs(), 'songs'); },
        loadMorePlaylists,
        loadMoreAlbums,
        loadMoreArtists,
        openPlaylist,
        closePlaylistModal() { cancelProgressiveConversion('modal'); document.getElementById('discover-playlist-modal')?.classList.add('hidden'); },
        playModalAll() { void playAllList(state.modalSongs, 'modal'); },
        saveModalAll() { void saveListToPlaylist(state.modalSongs); },
        setQishuiHubTab(tab) { void loadQishuiHubTab(tab, true); },
        setQishuiHubPageSize(val) {
            state.qishuiHub.pageSize = String(val || '50');
            try { localStorage.setItem('lx_qishui_page_size', state.qishuiHub.pageSize); } catch (_) { }
            if (state.qishuiHub.activePlaylist) {
                const pl = state.qishuiHub.activePlaylist;
                void openQishuiHubPlaylistImpl(pl.id, pl.ownerId, pl.name);
            } else if (['roam', 'liked', 'recent'].includes(state.qishuiHub.tab)) {
                void loadQishuiHubTab(state.qishuiHub.tab, true);
            }
        },
        toggleQishuiHubPref() {
            state.qishuiPref = state.qishuiPref === 'familiar' ? 'fresh' : 'familiar';
            renderQishuiHubAccountBar();
            if (state.qishuiHub.tab === 'roam') {
                void loadQishuiHubTab('roam', true);
            }
        },
        runQishuiHubSearch() { void runQishuiHubSearchImpl(false); },
        onQishuiSyncSourceChange() { resetQishuiSyncSourceSelection(); },
        onQishuiSyncTargetChange() { updateQishuiSyncConfirmLabel(); },
        syncQishuiTargetFromFooter(val) {
            const targetSel = document.getElementById('qishui-sync-target-select');
            if (targetSel) targetSel.value = val;
            updateQishuiSyncConfirmLabel();
        },
        async refreshQishuiSyncTargets() {
            const cur = document.getElementById('qishui-sync-target-select')?.value || '';
            await loadQishuiSyncTargetPlaylists(cur);
            window.showSuccess?.('已刷新汽水目标歌单');
        },
        setQishuiSyncSourceFilter(src) {
            _qishuiSyncSourceFilter = src || 'all';
            renderQishuiSyncSourceBox();
        },
        onQishuiSyncSourceSearch(val) {
            const pos = document.getElementById('qishui-sync-source-search')?.selectionStart ?? (val || '').length;
            _qishuiSyncSourceKeyword = val || '';
            renderQishuiSyncSourceBox();
            const inp = document.getElementById('qishui-sync-source-search');
            if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (_) { } }
        },
        toggleQishuiSyncSourceCollapsed() {
            _qishuiSyncSourceCollapsed = !_qishuiSyncSourceCollapsed;
            renderQishuiSyncSourceBox();
        },
        toggleQishuiSyncSourceItem(idx, checked) {
            if (checked) _qishuiSyncSourceChecked.add(idx);
            else _qishuiSyncSourceChecked.delete(idx);
            updateQishuiSyncSourcePreview();
        },
        selectQishuiSyncSourceBatch(batchIdx) {
            const songs = getSelectedLxSyncSongs();
            const start = batchIdx * 100;
            const end = Math.min(start + 100, songs.length);
            _qishuiSyncSourceChecked = new Set();
            for (let i = start; i < end; i++) _qishuiSyncSourceChecked.add(i);
            updateQishuiSyncSourcePreview();
        },
        batchQishuiSyncSourceSelect(mode) {
            const songs = getSelectedLxSyncSongs();
            const visible = getQishuiSyncFilteredSourceItems(songs);
            if (mode === 'all') {
                for (const { idx } of visible) _qishuiSyncSourceChecked.add(idx);
            } else if (mode === 'none') {
                for (const { idx } of visible) _qishuiSyncSourceChecked.delete(idx);
            } else if (mode === 'invert') {
                for (const { idx } of visible) {
                    if (_qishuiSyncSourceChecked.has(idx)) _qishuiSyncSourceChecked.delete(idx);
                    else _qishuiSyncSourceChecked.add(idx);
                }
            }
            updateQishuiSyncSourcePreview();
        },
        setQishuiSyncFilter(f) { _qishuiSyncFilter = f || 'all'; renderQishuiSyncResult(); },
        onQishuiSyncResultSearch(val) {
            const pos = document.getElementById('qishui-sync-result-search')?.selectionStart ?? (val || '').length;
            _qishuiSyncResultKeyword = val || '';
            renderQishuiSyncResult();
            const inp = document.getElementById('qishui-sync-result-search');
            if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (_) { } }
        },
        searchQishuiSyncUnmatched(keyword) {
            const inp = document.getElementById('qishui-hub-search-input');
            if (inp) inp.value = keyword || '';
            void loadQishuiHubTab('search', true).then(() => {
                if (keyword) void runQishuiHubSearchImpl(false);
            });
        },
        toggleQishuiSyncItem(idx, checked) {
            if (checked) _qishuiSyncChecked.add(idx);
            else _qishuiSyncChecked.delete(idx);
            updateQishuiSyncConfirmLabel();
        },
        batchQishuiSyncSelect(mode) {
            if (mode === 'all') _qishuiSyncChecked = new Set(_qishuiSyncMatched.map((_, i) => i));
            else if (mode === 'exact') _qishuiSyncChecked = new Set(_qishuiSyncMatched.map((m, i) => isExactQishuiMatch(m) ? i : -1).filter(i => i >= 0));
            else if (mode === 'pending') _qishuiSyncChecked = new Set(_qishuiSyncMatched.map((m, i) => (_qishuiSyncImportedMap.get(m.qishuiSong?.songId)?.size || 0) === 0 ? i : -1).filter(i => i >= 0));
            else if (mode === 'none') _qishuiSyncChecked.clear();
            else if (mode === 'invert') {
                const next = new Set();
                _qishuiSyncMatched.forEach((_, i) => { if (!_qishuiSyncChecked.has(i)) next.add(i); });
                _qishuiSyncChecked = next;
            }
            renderQishuiSyncResult();
        },
        runQishuiSyncMatch() { void runQishuiSyncMatchImpl(); },
        confirmQishuiSyncAdd() { void confirmQishuiSyncAddImpl(); },
        removeFromQishuiPlaylist(idx) { void removeFromQishuiPlaylistImpl(idx); },
        openQishuiHubPlaylist(id, ownerId, name) { void openQishuiHubPlaylistImpl(id, ownerId, name); },
        loadMoreQishuiHub() { void loadMoreQishuiHubImpl(); },
        refreshQishuiHub() { void loadQishuiHubTab(state.qishuiHub.tab, true); },
        playQishuiHubAll() { void playAllList(getFilteredQishuiHubSongs(), 'qishuiHub'); },
        saveQishuiHubAll() { void saveListToPlaylist(getFilteredQishuiHubSongs()); },
        useQishuiHubAsRadarSeeds() {
            const list = getFilteredQishuiHubSongs();
            if (!list.length) {
                window.showInfo?.('当前没有可作为种子的歌曲');
                return;
            }
            this.openSeedPicker('current', {
                songs: list,
                label: state.qishuiHub.title || '汽水专栏列表',
            });
        },
        toggleQishuiHubFilterPanel() {
            state.qishuiHub.filterOpen = !state.qishuiHub.filterOpen;
            syncQishuiHubFilterUI();
        },
        toggleQishuiHubFilterTag(group, value) {
            const set = state.qishuiHub.filters?.[group];
            if (!set) return;
            if (set.has(value)) set.delete(value);
            else set.add(value);
            syncQishuiHubFilterUI();
            renderQishuiHubSongs();
        },
        onQishuiHubFilterChange() {
            const kwEl = document.getElementById('qishui-hub-filter-keyword');
            const sbEl = document.getElementById('qishui-hub-filter-sortby');
            const soEl = document.getElementById('qishui-hub-filter-sortorder');
            if (kwEl) state.qishuiHub.filters.keyword = kwEl.value || '';
            if (sbEl) state.qishuiHub.filters.sortBy = sbEl.value || 'default';
            if (soEl) state.qishuiHub.filters.sortOrder = soEl.value || 'asc';
            syncQishuiHubFilterUI();
            renderQishuiHubSongs();
        },
        resetQishuiHubFilters() {
            state.qishuiHub.filters = {
                keyword: '',
                status: new Set(),
                source: new Set(),
                sortBy: 'default',
                sortOrder: 'asc',
            };
            syncQishuiHubFilterUI();
            renderQishuiHubSongs();
        },
        openAlbum,
        openPodcast,
        async setArtistFilter(src) {
            state.artistFilter = src || 'all';
            state.artistsPage = 1;
            syncFilterPills();
            if (state.artistFilter === 'all') {
                renderArtists();
                return;
            }
            const hasSource = (state.overview?.artists || []).some(a => (a.source || 'wy') === state.artistFilter);
            if (hasSource) {
                renderArtists();
                return;
            }
            const seq = ++exploreSeq.artists;
            markSectionsLoading(['artists']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=artists&source=${encodeURIComponent(state.artistFilter)}&area=${state.artistArea}&type=${state.artistType}&initial=${state.artistInitial}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.artists) return;
                if (Array.isArray(data?.list)) {
                    if (!state.overview) state.overview = {};
                    const others = (state.overview.artists || []).filter(a => (a.source || 'wy') !== state.artistFilter);
                    state.overview.artists = [...data.list, ...others];
                }
            } catch (_) {
                if (seq !== exploreSeq.artists) return;
                window.showError?.('加载歌手列表失败');
            } finally {
                if (seq === exploreSeq.artists) {
                    clearSectionsLoading(['artists']);
                    renderArtists();
                }
            }
        },
        async exploreArtists(area, type, initial) {
            if (area !== null && area !== undefined) state.artistArea = Number(area);
            if (type !== null && type !== undefined) state.artistType = Number(type);
            if (initial !== null && initial !== undefined) state.artistInitial = Number(initial);
            state.artistsPage = 1;
            syncFilterPills();
            const src = state.artistFilter === 'all' ? 'wy' : (state.artistFilter || 'wy');
            const seq = ++exploreSeq.artists;
            markSectionsLoading(['artists']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=artists&source=${encodeURIComponent(src)}&area=${state.artistArea}&type=${state.artistType}&initial=${state.artistInitial}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.artists) return;
                if (Array.isArray(data?.list)) {
                    if (!state.overview) state.overview = {};
                    const others = (state.overview.artists || []).filter(a => (a.source || 'wy') !== src);
                    state.overview.artists = [...data.list, ...others];
                }
            } catch (_) {
                if (seq !== exploreSeq.artists) return;
                window.showError?.('筛选歌手失败');
            } finally {
                if (seq === exploreSeq.artists) {
                    clearSectionsLoading(['artists']);
                    renderArtists();
                }
            }
        },
        async openArtist(id, name, source = 'wy', { forceRefresh = false } = {}) {
            if (!id) return;
            const ctx = {
                type: 'artist',
                source,
                id,
                name: name || '歌手热门曲目',
                titleText: name ? `歌手 · ${name}` : '歌手热门曲目',
                cacheKey: `artist:${source}:${id}`,
            };
            await openModalWithCache(ctx, async () => {
                const params = new URLSearchParams({ kind: 'artist_songs', source, id });
                const res = await fetch(`/api/music/discover/explore?${params}`, { headers: authHeaders() });
                const data = await res.json();
                return Array.isArray(data?.list) ? data.list : [];
            }, {
                loadingText: '正在加载歌手热门歌曲...',
                errorTitle: '获取歌手歌曲失败',
                retryExpr: `window.DiscoverManager.openArtist('${esc(id)}', '${esc(name)}', '${esc(source)}', { forceRefresh: true })`,
                autoConvert: false,
                forceRefresh,
            });
        },
        async explorePodcasts(type = null, cateId = undefined) {
            if (type !== null && type !== undefined) state.podcastType = type === 'new' ? 'new' : 'hot';
            if (cateId !== undefined) state.podcastCateId = cateId || null;
            state.podcastsPage = 1;
            renderPodcastCategories();
            syncFilterPills();
            const seq = ++exploreSeq.podcasts;
            markSectionsLoading(['podcasts']);
            try {
                const cateQuery = state.podcastCateId ? `&cateId=${encodeURIComponent(state.podcastCateId)}` : '';
                const res = await fetch(`/api/music/discover/explore?kind=wy_dj&type=${encodeURIComponent(state.podcastType)}&page=1&limit=12${cateQuery}`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.podcasts) return;
                if (Array.isArray(data?.list)) {
                    if (!state.overview) state.overview = {};
                    state.overview.podcasts = data.list;
                }
            } catch (_) {
                if (seq !== exploreSeq.podcasts) return;
                window.showError?.('切换播客榜单失败');
            } finally {
                if (seq === exploreSeq.podcasts) {
                    clearSectionsLoading(['podcasts']);
                    renderPodcasts();
                }
            }
        },
        async loadMorePodcasts() {
            if (state.podcastsLoadingMore || !state.overview) return;
            state.podcastsLoadingMore = true;
            const label = document.getElementById('discover-podcasts-more-label');
            if (label) label.textContent = '加载中...';
            try {
                state.podcastsPage += 1;
                const cateQuery = state.podcastCateId ? `&cateId=${encodeURIComponent(state.podcastCateId)}` : '';
                const res = await fetch(`/api/music/discover/explore?kind=wy_dj&type=${encodeURIComponent(state.podcastType || 'hot')}&page=${state.podcastsPage}&limit=12${cateQuery}`, { headers: authHeaders() });
                const data = await res.json();
                const seen = new Set((state.overview.podcasts || []).map(p => String(p.id || p.name)));
                let count = 0;
                for (const p of data?.list || []) {
                    const k = String(p.id || p.name);
                    if (!seen.has(k)) {
                        seen.add(k);
                        state.overview.podcasts.push(p);
                        count++;
                    }
                }
                renderPodcasts();
                if (count) window.showSuccess?.(`已加载 ${count} 个播客`);
                else window.showInfo?.('暂无更多播客');
            } catch (_) {
                window.showError?.('加载更多播客失败');
            } finally {
                state.podcastsLoadingMore = false;
                if (label) label.textContent = `加载更多播客（已显示 ${(state.overview?.podcasts || []).length} 个）`;
            }
        },
        async exploreMgTag(tagId) {
            state.mgTagId = tagId;
            state.playlistFilter = 'mg';
            state.playlistsPage = 1;
            renderMgTags();
            syncFilterPills();
            const seq = ++exploreSeq.playlists;
            markSectionsLoading(['playlists']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=mg_tag_playlists&cat=${encodeURIComponent(tagId)}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.playlists) return;
                if (Array.isArray(data?.list)) {
                    if (!state.overview) state.overview = {};
                    const others = (state.overview.playlists || []).filter(p => p.source !== 'mg');
                    state.overview.playlists = [...data.list, ...others];
                }
            } catch (_) {
                if (seq !== exploreSeq.playlists) return;
                window.showError?.('加载咪咕分类歌单失败');
            } finally {
                if (seq === exploreSeq.playlists) {
                    clearSectionsLoading(['playlists']);
                    renderPlaylists();
                    syncFilterPills();
                }
            }
        },
        openPrivateContent(idx) {
            const item = (state.overview?.privateContent || [])[idx];
            if (!item) return;
            if (/^https?:\/\//i.test(item.url || '')) {
                window.open(item.url, '_blank', 'noopener,noreferrer');
                return;
            }
            if (item.id && (Number(item.type) === 5 || !item.type)) {
                void this.openMv(item.id, item.name, '网易云独家');
                return;
            }
            openPodcast(item.name, '网易云独家');
        },
        playFrom(ref, idx) { void playTrackFromList(getListByRef(ref), idx, ref); },
        async playNextFrom(ref, idx) {
            const song = getListByRef(ref)[idx];
            if (!song) return;
            try {
                if (song.needsConvert || !['tx', 'wy', 'kg', 'kw', 'mg'].includes(song.source)) {
                    window.showInfo?.(`正在为「${song.name}」匹配可播音源...`);
                    await ensurePlayableSong(song);
                }
                if (typeof window.enqueueSong === 'function') {
                    window.enqueueSong(song, true);
                } else {
                    void playTrackFromList([song], 0, ref);
                }
            } catch (err) {
                window.showError?.(err.message || '无法匹配可播音源');
            }
        },
        addFrom(ref, idx) { void addSongToPlaylist(getListByRef(ref)[idx]); },
        pickAlternate(ref, idx) { void pickAlternateSource(getListByRef(ref)[idx]); },
        seedFromRef(ref, idx) {
            const song = getListByRef(ref)[idx];
            if (song) this.openDiscoverWithSeed(song);
        },
        onQueueTrackPlay,
        async exploreTxTag(catId) {
            state.txTagId = Number(catId);
            state.playlistFilter = 'tx';
            state.playlistsPage = 1;
            renderTxTags();
            syncFilterPills();
            const seq = ++exploreSeq.playlists;
            markSectionsLoading(['playlists']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=tx_cat_playlists&cat=${encodeURIComponent(catId)}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.playlists) return;
                if (Array.isArray(data?.list)) {
                    if (!state.overview) state.overview = {};
                    const others = (state.overview.playlists || []).filter(p => p.source !== 'tx');
                    state.overview.playlists = [...data.list, ...others];
                }
            } catch (_) {
                if (seq !== exploreSeq.playlists) return;
                window.showError?.('加载 QQ 分类歌单失败');
            } finally {
                if (seq === exploreSeq.playlists) {
                    clearSectionsLoading(['playlists']);
                    renderPlaylists();
                    syncFilterPills();
                }
            }
        },
        setToplistFilter(src) { state.toplistFilter = src; state.toplistsLimit = 12; renderToplists(); syncFilterPills(); },
        loadMoreToplists() { state.toplistsLimit = (Number(state.toplistsLimit) || 12) + 18; renderToplists(); },
        async openToplist(source, id, name, { forceRefresh = false } = {}) {
            if (source === 'apple' || source === 'deezer' || source === 'ytm') {
                const defaultName = source === 'deezer' ? 'Deezer 榜单' : (source === 'ytm' ? 'YT Music 榜单' : 'Apple Music 榜单');
                const ctx = {
                    type: 'toplist',
                    source,
                    id,
                    name: name || defaultName,
                    titleText: name || defaultName,
                    cacheKey: `toplist:${source}:${id}`,
                };
                await openModalWithCache(ctx, async () => {
                    const cfg = getDiscoverConfig();
                    let res;
                    if (source === 'ytm') {
                        const params = new URLSearchParams({ source: 'ytm', id, autoConvert: '0' });
                        res = await fetch(`/api/music/discover/playlist?${params}`, { headers: authHeaders() });
                    } else {
                        const kind = source === 'deezer' ? 'deezer_toplist_songs' : 'apple_toplist_songs';
                        const params = new URLSearchParams({ kind, id, appleCountry: cfg.appleCountry || 'cn', autoConvert: '0' });
                        res = await fetch(`/api/music/discover/explore?${params}`, { headers: authHeaders() });
                    }
                    const data = await res.json();
                    return Array.isArray(data?.list) ? data.list : [];
                }, {
                    loadingText: '正在加载榜单...',
                    errorTitle: '获取榜单详情失败',
                    retryExpr: `window.DiscoverManager.openToplist('${esc(source)}', '${esc(id)}', '${esc(name)}', { forceRefresh: true })`,
                    forceRefresh,
                });
                return;
            }
            window.switchTab?.('leaderboard');
            if (window.LeaderboardManager?.openBoard) {
                window.LeaderboardManager.openBoard(source, id, name);
            } else if (window.LeaderboardManager?.selectBoard) {
                window.LeaderboardManager.selectBoard(id, name || source);
            }
        },
        openSettings() {
            const modal = document.getElementById('discover-quick-settings-modal');
            if (!modal) return this.jumpToFullSettings();
            const toggle = document.getElementById('discover-quick-auto-convert');
            const s = (typeof settings !== 'undefined' && settings) || window.settings || {};
            if (toggle) toggle.checked = s.discoverAutoConvert !== false;
            const countrySel = document.getElementById('discover-quick-apple-country');
            if (countrySel) countrySel.value = s.discoverAppleCountry || 'cn';
            if (typeof window.renderFixedDiscoverSourceBadge === 'function') {
                window.renderFixedDiscoverSourceBadge('discover-quick-private-sources', ['wy'], '固定单源');
            }
            if (typeof window.renderDiscoverSourcePills === 'function') {
                window.renderDiscoverSourcePills('discoverRadarSources', 'discover-quick-radar-sources', ['tx', 'wy', 'kg', 'kw', 'qishui', 'ytm', 'deezer']);
                window.renderDiscoverSourcePills('discoverSongSources', 'discover-quick-song-sources', ['kg', 'tx', 'wy', 'kw', 'mg', 'qishui', 'apple', 'deezer', 'ytm', 'bili']);
                window.renderDiscoverSourcePills('discoverPlaylistSources', 'discover-quick-playlist-sources', ['tx', 'wy', 'kg', 'kw', 'mg', 'qishui', 'ytm']);
                window.renderDiscoverSourcePills('discoverSceneSources', 'discover-quick-scene-sources', ['qishui', 'tx', 'kg', 'ytm', 'listenbrainz']);
                window.renderDiscoverSourcePills('discoverAlbumSources', 'discover-quick-album-sources', ['wy', 'tx', 'kg', 'apple', 'deezer', 'ytm', 'listenbrainz']);
                window.renderDiscoverSourcePills('discoverPodcastSources', 'discover-quick-podcast-sources', ['wy', 'kg']);
                window.renderDiscoverSourcePills('discoverArtistSources', 'discover-quick-artist-sources', ['wy', 'tx', 'kg', 'kw', 'deezer']);
                window.renderDiscoverSourcePills('discoverMvSources', 'discover-quick-mv-sources', ['wy', 'tx', 'kw', 'ytm']);
                window.renderDiscoverSourcePills('discoverToplistSources', 'discover-quick-toplist-sources', ['wy', 'tx', 'kg', 'kw', 'mg', 'apple', 'deezer', 'ytm']);
                window.renderDiscoverSourcePills('discoverExtraModules', 'discover-quick-extra-modules', ['podcasts', 'private', 'artists', 'mvs', 'toplists']);
            }
            modal.classList.remove('hidden');
        },
        setQuickAppleCountry(country) {
            window.updateSetting?.('discoverAppleCountry', country || 'cn');
        },
        setAppleCountry(country) {
            window.updateSetting?.('discoverAppleCountry', country || 'cn');
            const quickSel = document.getElementById('discover-quick-apple-country');
            if (quickSel) quickSel.value = country || 'cn';
            void loadOverview(true, ['songs', 'albums', 'toplists']);
        },
        showWarningsDetail() {
            const warnings = Array.isArray(state.warnings) ? state.warnings : [];
            if (!warnings.length) return;
            const summary = warnings.map(w => `${SOURCE_NAMES[w.source] || w.source}: ${w.message}`).join('；');
            window.showInfo?.(`部分音源加载异常：${summary}`);
        },
        closeQuickSettings() {
            document.getElementById('discover-quick-settings-modal')?.classList.add('hidden');
        },
        toggleQuickAutoConvert(checked) {
            window.updateSetting?.('discoverAutoConvert', checked);
        },
        applyQuickSettings() {
            this.closeQuickSettings();
            state.overview = null;
            state.loaded = false;
            syncFilterPills();
            void loadOverview(true);
        },
        applyCoverFallback(imgEl, width = 300, height = 300) {
            applyCoverFallback(imgEl, width, height);
        },
        jumpToFullSettings() {
            this.closeQuickSettings();
            this._jumpToSettingsSection('logic', 'discover-settings-section', ['ring-2', 'ring-emerald-500', 'shadow-lg', 'shadow-emerald-500/20']);
        },
        jumpToQishuiSettings() {
            this._jumpToSettingsSection('system', 'qishui-profile-section', ['ring-2', 'ring-cyan-500', 'rounded-xl', 'shadow-lg', 'shadow-cyan-500/20']);
        },
        _jumpToSettingsSection(tabName, sectionId, highlightClasses) {
            window.switchTab?.('settings');
            if (typeof window.switchSettingsTab === 'function') {
                window.switchSettingsTab(tabName);
            } else {
                document.getElementById(`settings-tab-${tabName}`)?.click();
            }
            setTimeout(() => {
                const sec = document.getElementById(sectionId);
                if (!sec) return;
                sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
                sec.classList.add(...highlightClasses);
                setTimeout(() => {
                    sec.classList.remove(...highlightClasses);
                }, 2600);
            }, 220);
        },
    };
})();
