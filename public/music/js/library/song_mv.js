// 全站歌曲列表 MV 标识与探测管理器
window.SongMvManager = (function () {
    const SUPPORTED_SOURCES = new Set(['wy', 'tx', 'kg', 'kw', 'mg']);
    const songRegistry = new Map();
    const probeCache = new Map(); // key -> { hasMv, mvId, mvList }
    let pendingProbeKeys = new Map(); // key -> { song, els: Set<HTMLElement> }
    let probeTimer = null;
    let currentPlayerSong = null;
    let playerProbeSeq = 0;

    function getAuthHeaders() {
        if (typeof window.getAuthHeaders === 'function') return window.getAuthHeaders();
        const token = localStorage.getItem('lx_auth_token') || '';
        return token ? { Authorization: `Bearer ${token}` } : {};
    }

    function normalizeSource(source) {
        return String(source || '').trim().toLowerCase();
    }

    function isSupportedSource(source) {
        return SUPPORTED_SOURCES.has(normalizeSource(source));
    }

    function getSongMid(song) {
        if (!song) return '';
        const meta = song.meta || {};
        return String(song.songmid || meta.songmid || meta.songId || song.songId || song.id || '')
            .replace(/^(wy|tx|kg|kw|mg)_/i, '')
            .trim();
    }

    function getSongKey(song) {
        const src = normalizeSource(song?.source);
        const mid = getSongMid(song);
        if (!src || !mid) return '';
        return `${src}:${mid}`;
    }

    function hasMv(song) {
        if (!song || !isSupportedSource(song.source)) return false;
        if (song.hasMv === true) return true;
        if (song.mvId) return true;
        if (Array.isArray(song.mvList) && song.mvList.length > 0) return true;
        const key = getSongKey(song);
        if (key && probeCache.has(key)) {
            return Boolean(probeCache.get(key)?.hasMv);
        }
        return false;
    }

    function escAttr(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function registerSong(song) {
        const key = getSongKey(song);
        if (!key) return '';
        songRegistry.set(key, song);
        if (probeCache.has(key)) {
            const cached = probeCache.get(key);
            if (cached?.hasMv) {
                song.hasMv = true;
                if (cached.mvId && !song.mvId) song.mvId = cached.mvId;
                if (cached.mvList && !song.mvList) song.mvList = cached.mvList;
            } else if (song.hasMv === undefined) {
                song.hasMv = false;
            }
        }
        return key;
    }

    function renderBadge(song, extraClass = '') {
        if (!song || !isSupportedSource(song.source)) return '';
        const key = registerSong(song);
        if (!key) return '';

        const knownTrue = hasMv(song);
        const knownFalse = song.hasMv === false && !knownTrue;
        if (knownFalse) return '';

        const displayCls = knownTrue ? 'inline-flex' : 'hidden';
        const displayStyle = knownTrue ? '' : ' style="display: none;"';
        const probeAttr = knownTrue ? '' : ` data-mv-probe-key="${escAttr(key)}"`;
        return `<button type="button" class="song-mv-badge ${displayCls} items-center gap-[3px] px-1.5 py-[2px] my-[1px] rounded-md border border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500 hover:text-white hover:border-emerald-500 text-[10px] font-semibold leading-none flex-shrink-0 transition-all cursor-pointer shadow-[0_1px_2px_rgba(16,185,129,0.08)] ${extraClass}"${displayStyle} data-mv-key="${escAttr(key)}"${probeAttr} title="观看 MV" onclick="event.stopPropagation(); window.SongMvManager?.openByKey('${escAttr(key)}')"><i class="fas fa-tv text-[9px]"></i><span>MV</span></button>`;
    }

    async function checkSongsBatch(items) {
        const songsPayload = items.map(({ key, song }) => ({
            key,
            source: normalizeSource(song.source),
            songmid: getSongMid(song),
            name: song.name || '',
            singer: song.singer || '',
            mvId: song.mvId || undefined,
            hasMv: song.hasMv,
        }));
        const res = await fetch('/api/music/mv/check', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...getAuthHeaders(),
            },
            body: JSON.stringify({ songs: songsPayload }),
        });
        const data = await res.json();
        return data?.result || {};
    }

    function showMvElement(el) {
        if (!el) return;
        el.classList.remove('hidden');
        el.classList.add('inline-flex');
        el.style.display = '';
        el.removeAttribute('data-mv-probe-key');
    }

    function hideMvElement(el) {
        if (!el) return;
        el.classList.remove('inline-flex');
        el.classList.add('hidden');
        el.style.display = 'none';
    }

    async function flushProbeBatch() {
        if (!pendingProbeKeys.size) return;
        const batchEntries = Array.from(pendingProbeKeys.entries());
        pendingProbeKeys = new Map();

        const chunkSize = 50;
        for (let i = 0; i < batchEntries.length; i += chunkSize) {
            const chunk = batchEntries.slice(i, i + chunkSize);
            try {
                const map = await checkSongsBatch(chunk.map(([key, item]) => ({ key, song: item.song })));
                for (const [key, item] of chunk) {
                    const info = map[key] || { hasMv: false };
                    probeCache.set(key, info);
                    item.song.hasMv = Boolean(info.hasMv);
                    if (info.mvId) item.song.mvId = info.mvId;
                    if (info.mvList) item.song.mvList = info.mvList;
                    if (info.hasMv) {
                        item.els.forEach(el => {
                            if (el && el.isConnected) showMvElement(el);
                        });
                    }
                }
            } catch (_) {
                // 探测失败时不缓存，下次渲染可重试
            }
        }
    }

    function hydrateContainer(container) {
        if (!container) return;
        const nodes = container.querySelectorAll('[data-mv-probe-key]');
        if (!nodes.length) return;
        let added = false;
        nodes.forEach(el => {
            const key = el.getAttribute('data-mv-probe-key');
            if (!key) return;
            const cached = probeCache.get(key);
            if (cached) {
                if (cached.hasMv) showMvElement(el);
                return;
            }
            const song = songRegistry.get(key);
            if (!song) return;
            if (!pendingProbeKeys.has(key)) {
                pendingProbeKeys.set(key, { song, els: new Set() });
            }
            pendingProbeKeys.get(key).els.add(el);
            added = true;
        });
        if (added) {
            if (probeTimer) clearTimeout(probeTimer);
            probeTimer = setTimeout(() => {
                probeTimer = null;
                void flushProbeBatch();
            }, 60);
        }
    }

    async function syncPlayerButton(song) {
        currentPlayerSong = song || null;
        const btn = document.getElementById('player-mv-btn');
        if (!btn) return;
        const seq = ++playerProbeSeq;
        if (!song || !isSupportedSource(song.source)) {
            hideMvElement(btn);
            return;
        }
        const key = registerSong(song);
        if (hasMv(song)) {
            showMvElement(btn);
            return;
        }
        if (song.hasMv === false || !key) {
            hideMvElement(btn);
            return;
        }
        hideMvElement(btn);
        try {
            const map = await checkSongsBatch([{ key, song }]);
            if (seq !== playerProbeSeq) return;
            const info = map[key] || { hasMv: false };
            probeCache.set(key, info);
            song.hasMv = Boolean(info.hasMv);
            if (info.mvId) song.mvId = info.mvId;
            if (info.mvList) song.mvList = info.mvList;
            if (info.hasMv) showMvElement(btn);
            else hideMvElement(btn);
        } catch (_) {
            if (seq === playerProbeSeq) hideMvElement(btn);
        }
    }

    function openCurrentPlayerMv() {
        const song = currentPlayerSong || window.currentPlayingSong;
        if (song) openForSong(song);
    }

    function openByKey(key) {
        const song = songRegistry.get(key);
        if (!song) return;
        openForSong(song);
    }

    function openForSong(song) {
        if (!song || !isSupportedSource(song.source)) return;
        const payload = {
            source: normalizeSource(song.source),
            songmid: getSongMid(song),
            name: song.name || 'MV 播放',
            singer: song.singer || '',
            mvId: song.mvId || '',
            mvList: Array.isArray(song.mvList) ? song.mvList : undefined,
        };
        if (window.DiscoverManager && typeof window.DiscoverManager.openSongMv === 'function') {
            window.DiscoverManager.openSongMv(payload);
        } else if (window._discoverMvInstance && typeof window._discoverMvInstance.openSongMv === 'function') {
            window._discoverMvInstance.openSongMv(payload);
        } else {
            window.showError?.('MV 播放器模块尚未就绪');
        }
    }

    return {
        isSupportedSource,
        hasMv,
        renderBadge,
        hydrateContainer,
        syncPlayerButton,
        openCurrentPlayerMv,
        openByKey,
        openForSong,
    };
})();
