// 现代化多源「发现」页面管理器
window.DiscoverManager = (function () {
    const exploreSeq = { songs: 0, playlists: 0, albums: 0, mvs: 0, artists: 0, podcasts: 0 };
    const state = {
        loaded: false,
        loading: false,
        overview: null,
        warnings: [],
        subTab: 'overview',
        bannerIndex: 0,
        bannerTimer: null,
        bannerPaused: false,
        songFilter: 'all',
        songMergeEnabled: false,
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
        bili: 't-badge-indigo border-indigo-200 dark:border-indigo-500/30',
    };

    function esc(str) {
        if (typeof window.escapeHtmlText === 'function') return window.escapeHtmlText(str);
        return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function renderSourceTag(source) {
        if (source === 'qishui' || source === 'apple' || source === 'deezer' || source === 'ytm' || source === 'bili') {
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
        const candidates = [song, ...song._alternates];
        const options = candidates.map((c, idx) => ({
            label: `${SOURCE_NAMES[c.source] || c.source} · ${c.name} - ${c.singer}${idx === 0 ? ' (当前)' : ''}`,
            value: idx,
        }));
        if (typeof window.showOptions === 'function') {
            const picked = await window.showOptions('选择播放音源', `为「${song.name}」切换平台版本：`, options.map(o => o.label));
            if (!picked) return;
            const idx = options.findIndex(o => o.label === picked);
            if (idx > 0) {
                const chosen = candidates[idx];
                const rest = candidates.filter((_, i) => i !== idx);
                Object.assign(song, chosen, { _alternates: rest, _discoverSource: song._discoverSource || chosen._discoverSource });
                renderSongs();
                renderRadarSongs();
                renderScenePanel();
                window.showSuccess?.(`已切换为 ${SOURCE_NAMES[chosen.source] || chosen.source} 音源`);
            }
        }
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
        if (!banners.length) {
            stage.innerHTML = '<div class="w-full text-center text-white/70 text-sm py-8">暂无官方封面海报</div>';
            return;
        }
        if (state.bannerIndex >= banners.length) state.bannerIndex = 0;
        const b = banners[state.bannerIndex];
        const actionMeta = getBannerActionMeta(b);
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
            renderBanner();
            startBannerAuto();
        } else if (key === 'songs' || key === 'biliSongs') {
            renderSongs();
        } else if (key === 'playlists') {
            renderPlaylists();
        } else if (key === 'hqTags') {
            renderHqTags();
        } else if (key === 'txTags') {
            renderTxTags();
        } else if (key === 'mgTags') {
            renderMgTags();
        } else if (key === 'albums') {
            renderAlbums();
        } else if (key === 'scenes') {
            renderScenes();
        } else if (key === 'podcasts') {
            renderPodcasts();
        } else if (key === 'wyDjCatelist' || key === 'djCatelist') {
            renderPodcastCategories();
        } else if (key === 'privateContent') {
            renderPrivateContent();
        } else if (key === 'artists') {
            renderArtists();
        } else if (key === 'mvs') {
            renderMvs();
        } else if (key === 'toplists') {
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
        state.loading = true;
        setRefreshButtonLoading(true);
        if (force) {
            window.showInfo?.(isPartial ? '正在刷新当前板块...' : '正在全局刷新发现页...');
        }
        renderLoadingSkeletons(sections);
        try {
            const cfg = getDiscoverConfig();
            const params = new URLSearchParams({
                songSources: cfg.songSources.join(','),
                playlistSources: cfg.playlistSources.join(','),
                albumSources: cfg.albumSources.join(','),
                sceneSources: cfg.sceneSources.join(','),
                toplistSources: cfg.toplistSources.join(','),
                mvSources: cfg.mvSources.join(','),
                appleCountry: cfg.appleCountry || 'cn',
                convertOrder: cfg.convertOrder.join(','),
                autoConvert: cfg.autoConvert ? '1' : '0',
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
                renderWarningsPill();
                renderAll();
                startBannerAuto();
            }
            state.loaded = true;
            if (force) window.showSuccess?.(isPartial ? '当前板块已刷新' : '发现页已刷新');
        } catch (err) {
            console.error('[Discover] loadOverview failed:', err);
            window.showError?.('加载发现页失败: ' + (err.message || '网络异常'));
            if (!state.overview || !Object.keys(state.overview).length) {
                const songsEl = document.getElementById('discover-songs-grid');
                if (songsEl) songsEl.innerHTML = renderDiscoverError('获取新歌推荐失败', 'window.DiscoverManager.refresh()');
                const plEl = document.getElementById('discover-playlists-grid');
                if (plEl) plEl.innerHTML = renderDiscoverError('获取推荐歌单失败', 'window.DiscoverManager.refresh()');
            }
        } finally {
            state.loading = false;
            setRefreshButtonLoading(false);
        }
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
        const srcBadge = mergedList
            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30'
            : (SOURCE_BADGES[song.source] || 't-bg-main t-text-muted t-border-main');
        const srcName = mergedList
            ? mergedList.map(m => SOURCE_NAMES[m.source] || m.source).join(' + ')
            : (SOURCE_NAMES[song.source] || song.source);
        const reasonBadge = song.reason
            ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 truncate max-w-[110px] whitespace-nowrap flex-shrink-0" title="${esc(song.reason)}">${esc(song.reason)}</span>`
            : '';
        const originNote = song._discoverSource && song._discoverSource !== song.source
            ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-600 dark:text-cyan-300 whitespace-nowrap flex-shrink-0">自${SOURCE_NAMES[song._discoverSource] || song._discoverSource}匹配</span>`
            : (song._convertFailed
                ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-500 whitespace-nowrap flex-shrink-0">转源失败</span>'
                : (song.needsConvert ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:text-amber-300 whitespace-nowrap flex-shrink-0">点击转源</span>' : ''));
        const altBtn = song._alternates?.length
            ? `<button type="button" onclick="event.stopPropagation(); window.DiscoverManager.pickAlternate('${listRefName}', ${idx})" class="text-[10px] px-1.5 py-0.5 rounded border t-border-main hover:border-emerald-500 t-text-muted hover:text-emerald-500 transition-colors whitespace-nowrap flex-shrink-0" title="切换备选平台音源">+${song._alternates.length}源</button>`
            : '';
        const dislikeBtn = listRefName === 'radar'
            ? `<button type="button" onclick="event.stopPropagation(); window.DiscoverManager.dislikeRadarSong(${idx})"
                        class="p-2 rounded-lg t-text-muted hover:text-rose-500 hover:bg-rose-500/10 transition-colors" title="不喜欢 / 跳过">
                    <i class="fas fa-thumbs-down text-xs"></i>
                </button>`
            : '';
        const isBili = (song._discoverSource || song.source) === 'bili';
        const actionsHtml = isBili ? '' : `
            <div class="flex items-center gap-0.5 flex-shrink-0 opacity-80 group-hover:opacity-100">
                ${dislikeBtn}
                <button type="button" onclick="event.stopPropagation(); window.DiscoverManager.playNextFrom('${listRefName}', ${idx})"
                        class="p-2 rounded-lg t-text-muted hover:text-emerald-500 hover:bg-emerald-500/10 transition-colors" title="下一首播放">
                    <i class="fas fa-step-forward text-xs"></i>
                </button>
                <button type="button" onclick="event.stopPropagation(); window.DiscoverManager.seedFromRef('${listRefName}', ${idx})"
                        class="p-2 rounded-lg t-text-muted hover:text-cyan-500 hover:bg-cyan-500/10 transition-colors" title="找相似歌曲">
                    <i class="fas fa-wand-magic-sparkles text-xs"></i>
                </button>
                <button type="button" onclick="event.stopPropagation(); window.DiscoverManager.addFrom('${listRefName}', ${idx})"
                        class="p-2 rounded-lg text-emerald-500 hover:bg-emerald-500/10 transition-colors" title="添加到歌单">
                    <i class="fas fa-plus text-xs"></i>
                </button>
            </div>`;

        const playingCls = isSongCurrentlyPlaying(song) ? ' is-playing' : '';
        return `
        <div class="discover-song-card group flex items-center gap-3 p-2.5 rounded-xl t-bg-panel border t-border-main hover:border-emerald-500/50 cursor-pointer${playingCls}"
             data-song-key="${esc(songKey(song))}"
             onclick="window.DiscoverManager.playFrom('${listRefName}', ${idx})">
            <div class="relative w-12 h-12 rounded-lg overflow-hidden flex-shrink-0 bg-gray-200 dark:bg-gray-800">
                <img src="${esc(song.img || '/music/assets/logo.svg')}" alt="${esc(song.name)}" loading="lazy"
                     onerror="this.src='/music/assets/logo.svg'"
                     class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-110">
                <div class="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <i class="fas fa-play text-white text-xs"></i>
                </div>
            </div>
            <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 min-w-0">
                    <div class="font-semibold text-sm t-text-main truncate dynamic-marquee min-w-0 flex-1" data-text="${esc(song.name)}" title="${esc(song.name)}">${esc(song.name)}</div>
                    <span class="text-[10px] px-1.5 py-0.5 rounded border font-medium flex-shrink-0 whitespace-nowrap ${srcBadge}">${esc(srcName)}</span>
                    <span data-rating-badges data-card-ref="${esc(listRefName)}" data-card-idx="${idx}" class="inline-flex items-center gap-1 flex-shrink-0"></span>
                </div>
                <div class="flex items-center gap-1.5 text-xs t-text-muted mt-0.5 min-w-0">
                    <div class="truncate dynamic-marquee min-w-0 flex-1" data-text="${esc(song.singer || '未知歌手')}" title="${esc(song.singer || '未知歌手')}">${esc(song.singer || '未知歌手')}</div>
                    ${reasonBadge}
                    ${originNote}
                    ${altBtn}
                </div>
            </div>
            ${actionsHtml}
        </div>`;
    }

    function attachCardRatings(container) {
        if (!container) return;
        window.applyMarqueeChecks?.(container);
        if (!window.RatingManager?.attachTag) return;
        container.querySelectorAll('[data-rating-badges][data-card-ref]').forEach(badgeEl => {
            const list = getListByRef(badgeEl.dataset.cardRef);
            const song = list[Number(badgeEl.dataset.cardIdx)];
            if (song) window.RatingManager.attachTag(badgeEl, song);
        });
    }

    function filterPlayableConverted(list) {
        if (!Array.isArray(list)) return [];
        return state.hideUnconverted ? list.filter(s => !s?.needsConvert) : list;
    }

    function getFilteredSceneSongs() {
        return filterPlayableConverted(state.sceneSongs);
    }

    function getListByRef(ref) {
        if (ref === 'songs') return filterPlayableConverted(getFilteredSongs());
        if (ref === 'radar') return filterPlayableConverted(state.radarSongs);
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
            const members = groups.get(k).slice().sort((a, b) => rankOf(a) - rankOf(b));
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
        const list = filterPlayableConverted(getFilteredSongs());
        if (!list.length) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-10 text-center t-text-muted text-sm">当前筛选下暂无推荐歌曲</div>';
            return;
        }
        el.innerHTML = list.map((song, i) => renderSongCard(song, i, 'songs')).join('');
        attachCardRatings(el);
        if (moreWrap) moreWrap.classList.remove('hidden');
        if (moreLabel) moreLabel.textContent = `加载更多新歌（已显示 ${list.length} 首）`;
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
        const grad = FALLBACK_GRADIENTS[Math.abs(hash) % FALLBACK_GRADIENTS.length];
        const icon = getSceneFallbackIcon(name);
        if (imgUrl && scene?.source === 'qishui') {
            return `<div class="w-full h-full bg-gradient-to-br ${grad} flex items-center justify-center select-none">
                <img src="${esc(imgUrl)}" alt="${esc(name)}" loading="lazy"
                     onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.classList.remove('hidden');"
                     class="w-10 h-10 sm:w-11 sm:h-11 object-contain drop-shadow-sm">
                <i class="hidden fas ${icon} text-2xl sm:text-3xl text-white drop-shadow-sm"></i>
            </div>`;
        }
        const fallbackDiv = `<div class="${imgUrl ? 'hidden ' : ''}w-full h-full bg-gradient-to-br ${grad} flex items-center justify-center select-none"><i class="fas ${icon} text-2xl sm:text-3xl text-white drop-shadow-sm"></i></div>`;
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

    function renderScenePanel() {
        const panel = document.getElementById('discover-scene-panel');
        const titleEl = document.getElementById('discover-scene-title');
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
        const hiddenCount = Math.max(0, state.sceneSongs.length - visibleSongs.length);
        if (titleEl) {
            const isPersonalRoam = state.activeScene.source === 'qishui'
                && state.activeScene.id === '__qishui_personal__'
                && Boolean(state.qishuiProfile?.enabled);
            const prefTag = isPersonalRoam
                ? `<span class="px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border border-cyan-500/30 text-[11px] font-medium">${state.qishuiPref === 'fresh' ? '尝鲜' : '熟悉'}</span>`
                : '';
            const okTag = `<span class="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[11px] font-medium">成功 ${visibleSongs.length} 首</span>`;
            const failTag = hiddenCount > 0
                ? `<span class="px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-600 dark:text-rose-300 text-[11px] font-medium">失败 ${hiddenCount} 首</span>`
                : '';
            titleEl.className = 'flex flex-wrap items-center gap-1.5 font-bold text-sm t-text-main';
            titleEl.innerHTML = `<span>${esc(state.activeScene.name)}</span>${prefTag}${okTag}${failTag}`;
        }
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
        const list = (state.overview?.artists || []).filter(a => {
            const src = a.source || 'wy';
            if (!cfg.artistSources.includes(src)) return false;
            return state.artistFilter === 'all' || src === state.artistFilter;
        });
        if (!list.length) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无歌手推荐</div>';
            return;
        }
        el.innerHTML = list.map(a => `
            <div onclick="window.DiscoverManager.openArtist('${esc(a.id)}', '${esc(a.name)}', '${esc(a.source || 'wy')}')"
                 class="discover-playlist-card group ${isGrid ? 'w-full' : 'flex-shrink-0 w-28 sm:w-32'} rounded-2xl t-bg-panel border t-border-main p-2.5 text-center hover:border-emerald-500/50 cursor-pointer relative">
                <span class="absolute top-2 right-2">${renderSourceTag(a.source || 'wy')}</span>
                <div class="relative w-20 h-20 mx-auto rounded-full overflow-hidden mb-2 bg-gray-200 dark:bg-gray-800 border t-border-main">
                    <img src="${esc(a.img || '/music/assets/logo.svg')}" alt="${esc(a.name)}" loading="lazy"
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105">
                </div>
                <div class="font-bold text-xs t-text-main truncate">${esc(a.name)}</div>
                <div class="text-[10px] t-text-muted truncate">${a.musicSize ? `${a.musicSize}首` : '热门歌手'}</div>
            </div>`).join('');
        if (moreWrap) moreWrap.classList.remove('hidden');
        if (moreLabel) moreLabel.textContent = `加载更多歌手（已显示 ${list.length} 位）`;
    }

    const FALLBACK_GRADIENTS = [
        'from-emerald-600 via-teal-600 to-cyan-700',
        'from-indigo-600 via-blue-600 to-sky-700',
        'from-violet-600 via-purple-600 to-fuchsia-700',
        'from-rose-600 via-pink-600 to-amber-600',
        'from-slate-700 via-zinc-700 to-neutral-800',
    ];

    function renderCoverWithTextFallback(imgUrl, title, textClass = 'text-xs px-2') {
        const text = String(title || '精选').trim();
        let hash = 0;
        for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
        const grad = FALLBACK_GRADIENTS[Math.abs(hash) % FALLBACK_GRADIENTS.length];
        const fallbackDiv = `<div class="${imgUrl ? 'hidden ' : ''}w-full h-full bg-gradient-to-br ${grad} flex items-center justify-center text-center text-white font-bold leading-snug select-none ${textClass}"><span class="line-clamp-2 drop-shadow-sm">${esc(text)}</span></div>`;
        if (!imgUrl) return fallbackDiv;
        return `<img src="${esc(imgUrl)}" alt="${esc(text)}" loading="lazy"
                     onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.classList.remove('hidden');"
                     class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105">${fallbackDiv}`;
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
        const cfg = getDiscoverConfig();
        const all = (state.overview?.toplists || []).filter(t => cfg.toplistSources.includes(t.source || 'wy'));
        const filtered = state.toplistFilter === 'all' ? all : all.filter(t => t.source === state.toplistFilter);
        if (!filtered.length) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无榜单推荐</div>';
            return;
        }
        const limit = Math.max(Number(state.toplistsLimit) || 12, 12);
        const list = filtered.slice(0, limit);
        const missingPreviewItems = list.filter(t => !(t.tracks || []).length && !state.toplistPreviewAttempted.has(`${t.source}:${t.id}`));
        el.innerHTML = list.map(t => {
            const key = `${t.source}:${t.id}`;
            const hasTracks = (t.tracks || []).length > 0;
            const isLoadingPreview = !hasTracks && (state.toplistPreviewLoading.has(key) || !state.toplistPreviewAttempted.has(key));
            return `
            <div onclick="window.DiscoverManager.openToplist('${esc(t.source)}', '${esc(t.id)}', '${esc(t.name)}')"
                 class="discover-playlist-card group flex items-center gap-3 p-3 rounded-2xl t-bg-panel border t-border-main hover:border-emerald-500/50 cursor-pointer">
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
            const hasMore = list.length < filtered.length;
            moreWrap.classList.toggle('hidden', !hasMore);
            if (moreLabel && hasMore) {
                moreLabel.textContent = `加载更多榜单（已显示 ${list.length} / ${filtered.length} 个）`;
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
        const all = state.overview?.playlists || [];
        const list = state.playlistFilter === 'all' ? all : all.filter(p => p.source === state.playlistFilter);
        if (!list.length) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-10 text-center t-text-muted text-sm">暂无推荐歌单</div>';
            return;
        }
        el.innerHTML = list.map(pl => `
            <div onclick="window.DiscoverManager.openPlaylist('${esc(pl.source)}', '${esc(pl.id)}', '${esc(pl.name)}')"
                 class="discover-playlist-card group rounded-2xl t-bg-panel border t-border-main p-2.5 hover:border-emerald-500/50 cursor-pointer">
                <div class="relative aspect-square rounded-xl overflow-hidden mb-2.5 bg-gray-200 dark:bg-gray-800">
                    <img src="${esc(pl.img || '/music/assets/logo.svg')}" alt="${esc(pl.name)}" loading="lazy"
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105">
                    <span class="absolute top-2 left-2">${renderSourceTag(pl.source)}</span>
                    <div class="absolute bottom-2 right-2 w-9 h-9 rounded-full bg-emerald-500 text-white shadow-lg flex items-center justify-center opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-all">
                        <i class="fas fa-play text-xs ml-0.5"></i>
                    </div>
                </div>
                <div class="font-bold text-xs sm:text-sm t-text-main line-clamp-2 leading-snug">${esc(pl.name)}</div>
                <div class="text-[11px] t-text-muted truncate mt-1">${esc(pl.author || '')}</div>
            </div>`).join('');
        if (moreWrap) moreWrap.classList.remove('hidden');
        if (moreLabel) moreLabel.textContent = `加载更多歌单（已显示 ${list.length} 个）`;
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
        const all = state.overview?.albums || [];
        const list = state.albumFilter === 'all' ? all : all.filter(a => a.source === state.albumFilter);
        if (!list.length) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无新碟推荐</div>';
            return;
        }
        el.innerHTML = list.map(alb => `
            <div onclick="window.DiscoverManager.openAlbum('${esc(alb.source)}', '${esc(alb.id)}', '${esc(alb.name)}', '${esc(alb.singer || '')}', '${esc(alb.img || '')}')"
                 class="discover-playlist-card group ${isGrid ? 'w-full' : 'flex-shrink-0 w-36 sm:w-44'} rounded-2xl t-bg-panel border t-border-main p-2.5 hover:border-emerald-500/50 cursor-pointer">
                <div class="relative aspect-square rounded-xl overflow-hidden mb-2 bg-gray-200 dark:bg-gray-800">
                    <img src="${esc(alb.img || '/music/assets/logo.svg')}" alt="${esc(alb.name)}" loading="lazy"
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105">
                    <span class="absolute top-1.5 left-1.5">${renderSourceTag(alb.source)}</span>
                </div>
                <div class="font-bold text-xs t-text-main truncate">${esc(alb.name)}</div>
                <div class="text-[11px] t-text-muted truncate">${esc(alb.singer || '')}</div>
            </div>`).join('');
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
        const list = state.overview?.podcasts || [];
        if (!list.length) {
            if (moreWrap) moreWrap.classList.add('hidden');
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无播客推荐</div>';
            return;
        }
        el.innerHTML = list.map(p => `
            <div onclick="window.DiscoverManager.openPodcast('${esc(p.name)}', '${esc(p.author || '')}')"
                 class="discover-playlist-card group ${isGrid ? 'w-full' : 'flex-shrink-0 w-44 sm:w-52'} rounded-2xl t-bg-panel border t-border-main p-2.5 hover:border-emerald-500/50 cursor-pointer">
                <div class="relative aspect-[16/10] rounded-xl overflow-hidden mb-2 bg-gray-200 dark:bg-gray-800">
                    <img src="${esc(p.img || '/music/assets/logo.svg')}" alt="${esc(p.name)}" loading="lazy"
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105">
                    <span class="absolute top-1.5 left-1.5">${renderSourceTag('wy')}</span>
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
            : 'discover-scroll-rail';
        const list = state.overview?.privateContent || [];
        if (!list.length) {
            el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无独家放送内容</div>';
            return;
        }
        el.innerHTML = list.map((item, idx) => `
            <div onclick="window.DiscoverManager.openPrivateContent(${idx})"
                 class="discover-playlist-card group ${isGrid ? 'w-full' : 'flex-shrink-0 w-52 sm:w-60'} rounded-2xl t-bg-panel border t-border-main p-2.5 hover:border-emerald-500/50 cursor-pointer">
                <div class="relative aspect-[16/9] rounded-xl overflow-hidden mb-2 bg-gray-200 dark:bg-gray-800">
                    <img src="${esc(item.img || '/music/assets/logo.svg')}" alt="${esc(item.name)}" loading="lazy"
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105">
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
            autoConvert: cfg.autoConvert ? '1' : '0',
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
            state.radarMode = 'song';
            const input = document.getElementById('discover-radar-song-input');
            if (input) input.value = name;
            return generateRadar();
        }
        state.activeScene = { source, id, name };
        state.scenePage = 1;
        state.sceneLoading = true;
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
            const res = await fetch(`/api/music/discover/explore?kind=more_songs&source=${encodeURIComponent(state.songFilter)}&page=${state.songsPage}&appleCountry=${encodeURIComponent(cfg.appleCountry || 'cn')}`, { headers: authHeaders() });
            const data = await res.json();
            const targetArr = state.songFilter === 'bili'
                ? (state.overview.biliSongs = state.overview.biliSongs || [])
                : (state.overview.songs = state.overview.songs || []);
            const added = dedupeAppend(targetArr, data?.list || []);
            renderSongs();
            if (added.length) window.showSuccess?.(`已加载 ${added.length} 首新歌`);
            else window.showInfo?.('暂无更多新歌');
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

    async function openPlaylist(source, id, name) {
        if (source !== 'qishui' && source !== 'ytm' && window.SongListManager?.openDetail) {
            window.switchTab?.('songlist');
            window.SongListManager.openDetail(id, source);
            return;
        }
        const modal = document.getElementById('discover-playlist-modal');
        const titleEl = document.getElementById('discover-modal-title');
        const listEl = document.getElementById('discover-modal-songs');
        if (!modal || !listEl) return;
        state.modalPlaylist = { source, id, name };
        state.modalSongs = [];
        if (titleEl) titleEl.textContent = name || '歌单详情';
        listEl.innerHTML = '<div class="py-12 text-center t-text-muted text-sm"><i class="fas fa-circle-notch fa-spin text-emerald-500 mr-2"></i>正在加载歌单并转换可播音源...</div>';
        modal.classList.remove('hidden');
        try {
            const cfg = getDiscoverConfig();
            const params = new URLSearchParams({
                source,
                id,
                convertOrder: cfg.convertOrder.join(','),
                autoConvert: cfg.autoConvert ? '1' : '0',
            });
            const res = await fetch(`/api/music/discover/playlist?${params}`, { headers: authHeaders() });
            const data = await res.json();
            state.modalSongs = Array.isArray(data?.list) ? data.list : [];
            listEl.innerHTML = state.modalSongs.length
                ? state.modalSongs.map((s, i) => renderSongCard(s, i, 'modal')).join('')
                : '<div class="py-12 text-center t-text-muted text-sm">歌单暂无可显示曲目</div>';
            attachCardRatings(listEl);
        } catch (err) {
            listEl.innerHTML = renderDiscoverError(
                '获取歌单详情失败',
                `window.DiscoverManager.openPlaylist('${esc(source)}', '${esc(id)}', '${esc(name)}')`,
                'py-12'
            );
        }
    }

    async function openAlbum(source, id, name, singer, img = '') {
        if (id && ['wy', 'tx', 'kg', 'kw', 'mg'].includes(source) && typeof window.enterAlbum === 'function') {
            window.searchDetailOrigin = { scope: 'discover', fromDiscover: true };
            window.switchTab?.('search');
            void window.enterAlbum(id, source, { name: name || '', singer: singer || '', img: img || '', fromDiscover: true });
            return;
        }
        if (source !== 'apple' && typeof window.viewAlbumDetail === 'function') {
            window.viewAlbumDetail(id, source, name, singer);
            return;
        }
        const modal = document.getElementById('discover-playlist-modal');
        const titleEl = document.getElementById('discover-modal-title');
        const listEl = document.getElementById('discover-modal-songs');
        if (!id || !modal || !listEl || !['wy', 'tx', 'apple', 'deezer', 'ytm'].includes(source)) {
            window.switchTab?.('search');
            window.performSearch?.(`${name} ${singer}`.trim(), source);
            return;
        }
        state.modalPlaylist = { source, id, name: name || '专辑详情' };
        state.modalSongs = [];
        if (titleEl) titleEl.textContent = name ? `专辑 · ${name}` : '专辑详情';
        listEl.innerHTML = '<div class="py-12 text-center t-text-muted text-sm"><i class="fas fa-circle-notch fa-spin text-emerald-500 mr-2"></i>正在加载专辑曲目...</div>';
        modal.classList.remove('hidden');
        try {
            const cfg = getDiscoverConfig();
            const params = new URLSearchParams({ kind: 'album_detail', source, id, appleCountry: cfg.appleCountry || 'cn' });
            const res = await fetch(`/api/music/discover/explore?${params}`, { headers: authHeaders() });
            const data = await res.json();
            state.modalSongs = Array.isArray(data?.list) ? data.list : [];
            listEl.innerHTML = state.modalSongs.length
                ? state.modalSongs.map((s, i) => renderSongCard(s, i, 'modal')).join('')
                : '<div class="py-12 text-center t-text-muted text-sm">专辑暂无可显示曲目</div>';
            attachCardRatings(listEl);
        } catch (err) {
            listEl.innerHTML = renderDiscoverError(
                '获取专辑详情失败',
                `window.DiscoverManager.openAlbum('${esc(source)}', '${esc(id)}', '${esc(name)}', '${esc(singer || '')}')`,
                'py-12'
            );
        }
    }

    function openPodcast(name) {
        window.switchTab?.('search');
        window.performSearch?.(`${name}`.trim(), 'wy');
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
        const mergeBtn = document.getElementById('discover-song-merge-btn');
        if (mergeBtn) toggleBtn(mergeBtn, !!state.songMergeEnabled);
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
            if (!prof?.enabled) {
                statusChip.classList.add('hidden');
            } else {
                statusChip.classList.remove('hidden');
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
            const isFailed = Boolean(s._convertFailed || s.needsConvert);
            if (state.hideUnconverted && isFailed && !(hasStatus && f.status.has('failed'))) return false;
            if (hasStatus) {
                const matchConverted = f.status.has('converted') && !isFailed;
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

    function renderQishuiHubSongs() {
        const titleEl = document.getElementById('qishui-hub-songs-title');
        const gridEl = document.getElementById('qishui-hub-songs-grid');
        const moreWrap = document.getElementById('qishui-hub-more-wrap');
        const moreLabel = document.getElementById('qishui-hub-more-label');
        const panel = document.getElementById('qishui-hub-songs-panel');
        if (!gridEl || !panel) return;

        const hideSongsPanel = state.qishuiHub.tab === 'playlists' && !state.qishuiHub.activePlaylist;
        panel.classList.toggle('hidden', hideSongsPanel);
        if (hideSongsPanel) return;

        const allSongs = state.qishuiHub.songs || [];
        const visible = getFilteredQishuiHubSongs();
        const failedCount = allSongs.filter(s => Boolean(s?._convertFailed || s?.needsConvert)).length;
        const convertedCount = allSongs.length - failedCount;

        if (titleEl) {
            const prefTag = state.qishuiHub.tab === 'roam'
                ? `<span class="px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border border-cyan-500/30 text-[11px] font-medium">${state.qishuiPref === 'fresh' ? '尝鲜' : '熟悉'}</span>`
                : '';
            const okTag = `<span class="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[11px] font-medium">成功 ${convertedCount} 首</span>`;
            const failTag = failedCount > 0
                ? `<span class="px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-600 dark:text-rose-300 text-[11px] font-medium">失败 ${failedCount} 首</span>`
                : '';
            const filterTag = visible.length !== allSongs.length
                ? `<span class="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[11px] font-medium">筛选后 ${visible.length} 首</span>`
                : '';
            titleEl.innerHTML = `<span>${esc(state.qishuiHub.title || '汽水专栏')}</span>${prefTag}${okTag}${failTag}${filterTag}`;
        }

        if (state.qishuiHub.loading) {
            if (moreWrap) moreWrap.classList.add('hidden');
            gridEl.innerHTML = '<div class="col-span-full py-10 text-center t-text-muted text-sm"><i class="fas fa-circle-notch fa-spin text-cyan-500 mr-2"></i>正在拉取汽水数据并匹配可播音源...</div>';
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
        renderQishuiHubAccountBar();

        if (nextTab === 'search') {
            renderQishuiHubPlaylists();
            renderQishuiHubSongs();
            return;
        }
        const needAccount = ['liked', 'recent', 'playlists'].includes(nextTab);
        if (needAccount && (!state.qishuiProfile?.enabled || state.qishuiProfile?.mode !== 'account')) {
            state.qishuiHub.songs = [];
            state.qishuiHub.playlists = [];
            state.qishuiHub.activePlaylist = null;
            state.qishuiHub.hasMore = false;
            state.qishuiHub.title = nextTab === 'liked' ? '我喜欢（需扫码登录汽水账号）' : (nextTab === 'recent' ? '最近播放（需扫码登录汽水账号）' : '我的歌单（需扫码登录汽水账号）');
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
        renderQishuiHubPlaylists();
        renderQishuiHubSongs();

        const cfg = getDiscoverConfig();
        const convParams = `convertOrder=${encodeURIComponent(cfg.convertOrder.join(','))}&autoConvert=${cfg.autoConvert ? '1' : '0'}`;
        const ps = state.qishuiHub.pageSize || '50';
        const roamCount = ps === 'all' ? 30 : Math.min(Number(ps) || 20, 30);
        const listCountParam = ps === 'all' ? 'count=all' : `count=${encodeURIComponent(ps)}`;
        try {
            if (nextTab === 'roam') {
                state.qishuiHub.title = '汽水私人漫游';
                const res = await fetch(`/api/music/discover/scene?sceneId=__qishui_personal__&preference=${encodeURIComponent(state.qishuiPref)}&count=${roamCount}&page=1&${convParams}`, { headers: authHeaders() });
                const data = await res.json();
                state.qishuiHub.songs = Array.isArray(data?.list) ? data.list : [];
                state.qishuiHub.hasMore = true;
            } else if (nextTab === 'liked') {
                state.qishuiHub.title = '汽水 · 我喜欢的音乐';
                const res = await fetch(`/api/music/qishui/liked?${listCountParam}&cursor=0&${convParams}`, { headers: authHeaders() });
                const data = await res.json();
                if (!res.ok || !data?.success) throw new Error(data?.message || '获取失败');
                state.qishuiHub.songs = Array.isArray(data.list) ? data.list : [];
                state.qishuiHub.cursor = data.nextCursor || '';
                state.qishuiHub.hasMore = Boolean(data.hasMore);
            } else if (nextTab === 'recent') {
                state.qishuiHub.title = '汽水 · 最近播放';
                const res = await fetch(`/api/music/qishui/recent?${listCountParam}&${convParams}`, { headers: authHeaders() });
                const data = await res.json();
                if (!res.ok || !data?.success) throw new Error(data?.message || '获取失败');
                state.qishuiHub.songs = Array.isArray(data.list) ? data.list : [];
                state.qishuiHub.cursor = data.nextCursor || '';
                state.qishuiHub.hasMore = Boolean(data.hasMore);
            } else if (nextTab === 'playlists') {
                state.qishuiHub.title = '汽水 · 我的歌单';
                const res = await fetch('/api/music/qishui/playlists', { headers: authHeaders() });
                const data = await res.json();
                if (!res.ok || !data?.success) throw new Error(data?.message || '获取失败');
                state.qishuiHub.playlists = Array.isArray(data.list) ? data.list : [];
                state.qishuiHub.hasMore = false;
            }
            state.qishuiHub.loadedKey = key;
        } catch (err) {
            window.showError?.(err.message || '加载汽水专栏失败');
        } finally {
            state.qishuiHub.loading = false;
            renderQishuiHubPlaylists();
            renderQishuiHubSongs();
        }
    }

    async function openQishuiHubPlaylistImpl(id, ownerId, name) {
        state.qishuiHub.activePlaylist = { id, ownerId, name };
        state.qishuiHub.loading = true;
        state.qishuiHub.title = `歌单：${name}`;
        state.qishuiHub.songs = [];
        renderQishuiHubPlaylists();
        renderQishuiHubSongs();
        const cfg = getDiscoverConfig();
        const convParams = `convertOrder=${encodeURIComponent(cfg.convertOrder.join(','))}&autoConvert=${cfg.autoConvert ? '1' : '0'}`;
        const ps = state.qishuiHub.pageSize || '50';
        const listCountParam = ps === 'all' ? 'count=all' : `count=${encodeURIComponent(ps)}`;
        try {
            const res = await fetch(`/api/music/qishui/playlist/detail?id=${encodeURIComponent(id)}&ownerId=${encodeURIComponent(ownerId || '')}&cursor=0&${listCountParam}&${convParams}`, { headers: authHeaders() });
            const data = await res.json();
            if (!res.ok || !data?.success) throw new Error(data?.message || '加载歌单失败');
            state.qishuiHub.songs = Array.isArray(data.list) ? data.list : [];
            state.qishuiHub.cursor = data.nextCursor || '';
            state.qishuiHub.hasMore = Boolean(data.hasMore);
        } catch (err) {
            window.showError?.(err.message || '加载歌单详情失败');
        } finally {
            state.qishuiHub.loading = false;
            renderQishuiHubSongs();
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
        const convParams = `convertOrder=${encodeURIComponent(cfg.convertOrder.join(','))}&autoConvert=${cfg.autoConvert ? '1' : '0'}`;

        // Detect share link or numeric ID
        if (/https?:\/\//i.test(q) || /^\d{10,30}$/.test(q)) {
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
                    body: JSON.stringify({ input: q, convertOrder: cfg.convertOrder, autoConvert: cfg.autoConvert }),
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
            }
            return;
        }

        const type = typeEl?.value === 'playlist' ? 'playlist' : 'track';
        if (!append) {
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
        const convParams = `convertOrder=${encodeURIComponent(cfg.convertOrder.join(','))}&autoConvert=${cfg.autoConvert ? '1' : '0'}`;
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
        const scroller = document.getElementById('discover-scroll-container');
        const topBtn = document.getElementById('discover-scroll-top-btn');
        if (scroller && topBtn && scroller.dataset.topBound !== '1') {
            scroller.dataset.topBound = '1';
            scroller.addEventListener('scroll', () => {
                topBtn.classList.toggle('hidden', scroller.scrollTop < 320);
            }, { passive: true });
        }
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
        if (state.subTab === 'qishui') {
            renderQishuiHubAccountBar();
            if (!state.qishuiHub.loadedKey) {
                void loadQishuiHubTab(state.qishuiHub.tab, false);
            }
        }
        renderScenes();
        renderAlbums();
        renderPodcasts();
        renderPrivateContent();
        renderArtists();
        renderMvs();
    }

    const radarMod = window.DiscoverRadarModule ? window.DiscoverRadarModule.create({
        state,
        esc,
        authHeaders,
        getDiscoverConfig,
        renderSongCard,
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
            renderLoadingSkeletons(['songs']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=tx_newsong&type=${type}`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.songs) return;
                if (Array.isArray(data?.list) && state.overview) {
                    const others = (state.overview.songs || []).filter(s => s.source !== 'tx');
                    state.overview.songs = [...data.list, ...others];
                    renderSongs();
                    syncFilterPills();
                }
            } catch (err) {
                if (seq !== exploreSeq.songs) return;
                window.showError?.('切换 QQ 新歌分区失败');
                renderSongs();
            }
        },
        async exploreWyTag(cat) {
            state.hqTag = cat;
            state.playlistFilter = 'wy';
            state.playlistsPage = 1;
            renderHqTags();
            syncFilterPills();
            const seq = ++exploreSeq.playlists;
            renderLoadingSkeletons(['playlists']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=wy_hq_playlists&cat=${encodeURIComponent(cat)}`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.playlists) return;
                if (Array.isArray(data?.list) && state.overview) {
                    const others = (state.overview.playlists || []).filter(p => p.source !== 'wy');
                    state.overview.playlists = [...data.list, ...others];
                    renderPlaylists();
                    syncFilterPills();
                }
            } catch (err) {
                if (seq !== exploreSeq.playlists) return;
                window.showError?.('加载网易精品标签失败');
                renderPlaylists();
            }
        },
        async exploreAlbums(area) {
            state.albumArea = area;
            state.albumsPage = 1;
            syncFilterPills();
            const seq = ++exploreSeq.albums;
            renderLoadingSkeletons(['albums']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=albums&area=${encodeURIComponent(area)}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.albums) return;
                if (Array.isArray(data?.list) && state.overview) {
                    state.overview.albums = data.list;
                    renderAlbums();
                }
            } catch (err) {
                if (seq !== exploreSeq.albums) return;
                window.showError?.('切换新碟地区失败');
                renderAlbums();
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
            renderSongs();
            syncFilterPills();
        },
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
        closeScene() { state.activeScene = null; renderScenes(); syncFilterPills(); renderScenePanel(); },
        playSceneAll() { void playAllList(getFilteredSceneSongs(), 'scene'); },
        saveSceneAll() { void saveListToPlaylist(getFilteredSceneSongs()); },
        toggleHideUnconverted() {
            state.hideUnconverted = !state.hideUnconverted;
            try { localStorage.setItem('lx_discover_hide_unconverted', state.hideUnconverted ? '1' : '0'); } catch (_) { }
            syncFilterPills();
            renderScenePanel();
            renderSongs();
            renderQishuiHubSongs();
        },
        loadMoreSongs,
        playSongsAll() { void playAllList(getFilteredSongs(), 'songs'); },
        loadMorePlaylists,
        loadMoreAlbums,
        loadMoreArtists,
        openPlaylist,
        closePlaylistModal() { document.getElementById('discover-playlist-modal')?.classList.add('hidden'); },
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
            const seeds = list.slice(0, 5).map(s => ({ name: s.name, singer: s.singer, source: s.source, songId: s.songId, id: s.id }));
            state.radarMode = 'song';
            state.customSongSeeds = seeds;
            this.setSubTab('radar');
            void generateRadar();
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
            renderLoadingSkeletons(['artists']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=artists&source=${encodeURIComponent(state.artistFilter)}&area=${state.artistArea}&type=${state.artistType}&initial=${state.artistInitial}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.artists) return;
                if (Array.isArray(data?.list) && state.overview) {
                    const others = (state.overview.artists || []).filter(a => (a.source || 'wy') !== state.artistFilter);
                    state.overview.artists = [...data.list, ...others];
                    renderArtists();
                }
            } catch (_) {
                if (seq !== exploreSeq.artists) return;
                window.showError?.('加载歌手列表失败');
                renderArtists();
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
            renderLoadingSkeletons(['artists']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=artists&source=${encodeURIComponent(src)}&area=${state.artistArea}&type=${state.artistType}&initial=${state.artistInitial}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.artists) return;
                if (Array.isArray(data?.list) && state.overview) {
                    const others = (state.overview.artists || []).filter(a => (a.source || 'wy') !== src);
                    state.overview.artists = [...data.list, ...others];
                    renderArtists();
                }
            } catch (_) {
                if (seq !== exploreSeq.artists) return;
                window.showError?.('筛选歌手失败');
                renderArtists();
            }
        },
        async openArtist(id, name, source = 'wy') {
            const modal = document.getElementById('discover-playlist-modal');
            const titleEl = document.getElementById('discover-modal-title');
            const listEl = document.getElementById('discover-modal-songs');
            if (!id || !modal || !listEl) return;
            state.modalPlaylist = { source, id, name: name || '歌手热门曲目' };
            state.modalSongs = [];
            if (titleEl) titleEl.textContent = name ? `歌手 · ${name}` : '歌手热门曲目';
            listEl.innerHTML = '<div class="py-12 text-center t-text-muted text-sm"><i class="fas fa-circle-notch fa-spin text-emerald-500 mr-2"></i>正在加载歌手热门歌曲...</div>';
            modal.classList.remove('hidden');
            try {
                const params = new URLSearchParams({ kind: 'artist_songs', source, id });
                const res = await fetch(`/api/music/discover/explore?${params}`, { headers: authHeaders() });
                const data = await res.json();
                state.modalSongs = Array.isArray(data?.list) ? data.list : [];
                listEl.innerHTML = state.modalSongs.length
                    ? state.modalSongs.map((s, i) => renderSongCard(s, i, 'modal')).join('')
                    : '<div class="py-12 text-center t-text-muted text-sm">该歌手暂无可显示曲目</div>';
                attachCardRatings(listEl);
            } catch (_) {
                listEl.innerHTML = renderDiscoverError(
                    '获取歌手歌曲失败',
                    `window.DiscoverManager.openArtist('${esc(id)}', '${esc(name)}', '${esc(source)}')`,
                    'py-12'
                );
            }
        },
        async explorePodcasts(type = null, cateId = undefined) {
            if (type !== null && type !== undefined) state.podcastType = type === 'new' ? 'new' : 'hot';
            if (cateId !== undefined) state.podcastCateId = cateId || null;
            state.podcastsPage = 1;
            renderPodcastCategories();
            syncFilterPills();
            const seq = ++exploreSeq.podcasts;
            renderLoadingSkeletons(['podcasts']);
            try {
                const cateQuery = state.podcastCateId ? `&cateId=${encodeURIComponent(state.podcastCateId)}` : '';
                const res = await fetch(`/api/music/discover/explore?kind=wy_dj&type=${encodeURIComponent(state.podcastType)}&page=1&limit=12${cateQuery}`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.podcasts) return;
                if (Array.isArray(data?.list) && state.overview) {
                    state.overview.podcasts = data.list;
                    renderPodcasts();
                }
            } catch (_) {
                if (seq !== exploreSeq.podcasts) return;
                window.showError?.('切换播客榜单失败');
                renderPodcasts();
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
            renderLoadingSkeletons(['playlists']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=mg_tag_playlists&cat=${encodeURIComponent(tagId)}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.playlists) return;
                if (Array.isArray(data?.list) && state.overview) {
                    const others = (state.overview.playlists || []).filter(p => p.source !== 'mg');
                    state.overview.playlists = [...data.list, ...others];
                    renderPlaylists();
                    syncFilterPills();
                }
            } catch (_) {
                if (seq !== exploreSeq.playlists) return;
                window.showError?.('加载咪咕分类歌单失败');
                renderPlaylists();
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
            renderLoadingSkeletons(['playlists']);
            try {
                const res = await fetch(`/api/music/discover/explore?kind=tx_cat_playlists&cat=${encodeURIComponent(catId)}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.playlists) return;
                if (Array.isArray(data?.list) && state.overview) {
                    const others = (state.overview.playlists || []).filter(p => p.source !== 'tx');
                    state.overview.playlists = [...data.list, ...others];
                    renderPlaylists();
                    syncFilterPills();
                }
            } catch (_) {
                if (seq !== exploreSeq.playlists) return;
                window.showError?.('加载 QQ 分类歌单失败');
                renderPlaylists();
            }
        },
        setToplistFilter(src) { state.toplistFilter = src; state.toplistsLimit = 12; renderToplists(); syncFilterPills(); },
        loadMoreToplists() { state.toplistsLimit = (Number(state.toplistsLimit) || 12) + 18; renderToplists(); },
        async openToplist(source, id, name) {
            if (source === 'apple' || source === 'deezer') {
                const modal = document.getElementById('discover-playlist-modal');
                const titleEl = document.getElementById('discover-modal-title');
                const listEl = document.getElementById('discover-modal-songs');
                if (!modal || !listEl) return;
                const defaultName = source === 'deezer' ? 'Deezer 榜单' : 'Apple Music 榜单';
                state.modalPlaylist = { source, id, name: name || defaultName };
                state.modalSongs = [];
                if (titleEl) titleEl.textContent = name || defaultName;
                listEl.innerHTML = '<div class="py-12 text-center t-text-muted text-sm"><i class="fas fa-circle-notch fa-spin text-emerald-500 mr-2"></i>正在加载榜单并匹配可播音源...</div>';
                modal.classList.remove('hidden');
                try {
                    const cfg = getDiscoverConfig();
                    const kind = source === 'deezer' ? 'deezer_toplist_songs' : 'apple_toplist_songs';
                    const params = new URLSearchParams({ kind, id, appleCountry: cfg.appleCountry || 'cn' });
                    const res = await fetch(`/api/music/discover/explore?${params}`, { headers: authHeaders() });
                    const data = await res.json();
                    state.modalSongs = Array.isArray(data?.list) ? data.list : [];
                    listEl.innerHTML = state.modalSongs.length
                        ? state.modalSongs.map((s, i) => renderSongCard(s, i, 'modal')).join('')
                        : '<div class="py-12 text-center t-text-muted text-sm">榜单暂无可显示曲目</div>';
                    attachCardRatings(listEl);
                } catch (_) {
                    listEl.innerHTML = renderDiscoverError(
                        '获取榜单详情失败',
                        `window.DiscoverManager.openToplist('${esc(source)}', '${esc(id)}', '${esc(name)}')`,
                        'py-12'
                    );
                }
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
                window.renderFixedDiscoverSourceBadge('discover-quick-podcast-sources', ['wy'], '固定单源');
                window.renderFixedDiscoverSourceBadge('discover-quick-private-sources', ['wy'], '固定单源');
            }
            if (typeof window.renderDiscoverSourcePills === 'function') {
                window.renderDiscoverSourcePills('discoverRadarSources', 'discover-quick-radar-sources', ['tx', 'wy', 'kg', 'kw', 'qishui', 'ytm']);
                window.renderDiscoverSourcePills('discoverSongSources', 'discover-quick-song-sources', ['kg', 'tx', 'wy', 'kw', 'mg', 'qishui', 'apple', 'deezer', 'ytm', 'bili']);
                window.renderDiscoverSourcePills('discoverPlaylistSources', 'discover-quick-playlist-sources', ['tx', 'wy', 'kg', 'kw', 'mg', 'qishui', 'ytm']);
                window.renderDiscoverSourcePills('discoverSceneSources', 'discover-quick-scene-sources', ['qishui', 'tx', 'ytm']);
                window.renderDiscoverSourcePills('discoverAlbumSources', 'discover-quick-album-sources', ['wy', 'tx', 'apple', 'deezer', 'ytm']);
                window.renderDiscoverSourcePills('discoverArtistSources', 'discover-quick-artist-sources', ['wy', 'tx', 'kg', 'kw', 'deezer']);
                window.renderDiscoverSourcePills('discoverMvSources', 'discover-quick-mv-sources', ['wy', 'tx', 'kw']);
                window.renderDiscoverSourcePills('discoverToplistSources', 'discover-quick-toplist-sources', ['wy', 'tx', 'kg', 'kw', 'mg', 'apple', 'deezer']);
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
        jumpToFullSettings() {
            this.closeQuickSettings();
            window.switchTab?.('settings');
            if (typeof window.switchSettingsTab === 'function') {
                window.switchSettingsTab('logic');
            } else {
                document.getElementById('settings-tab-logic')?.click();
            }
            setTimeout(() => {
                const sec = document.getElementById('discover-settings-section');
                if (!sec) return;
                sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
                sec.classList.add('ring-2', 'ring-emerald-500', 'shadow-lg', 'shadow-emerald-500/20');
                setTimeout(() => {
                    sec.classList.remove('ring-2', 'ring-emerald-500', 'shadow-lg', 'shadow-emerald-500/20');
                }, 2600);
            }, 220);
        },
    };
})();
