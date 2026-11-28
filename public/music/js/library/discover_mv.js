// 发现页 MV 精选与播放器模块
window.DiscoverMvModule = (function () {
    function create(ctx) {
        const {
            state,
            exploreSeq,
            esc,
            authHeaders,
            getDiscoverConfig,
            renderLoadingSkeletons,
            renderCoverWithTextFallback,
            renderSourceTag,
            syncFilterPills,
        } = ctx;

        let mvPlayerInstance = null;
        let mvLoadSeq = 0;

        function renderMvs() {
            const el = document.getElementById('discover-mvs-rail');
            const moreWrap = document.getElementById('discover-mvs-more-wrap');
            const moreLabel = document.getElementById('discover-mvs-more-label');
            if (!el) return;
            const cfg = getDiscoverConfig();
            const isGrid = state.subTab === 'mvs';
            el.className = isGrid
                ? 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3'
                : 'discover-scroll-rail';
            const all = (state.overview?.mvs || []).filter(m => cfg.mvSources.includes(m.source || 'wy'));
            const list = state.mvFilter === 'all' ? all : all.filter(m => (m.source || 'wy') === state.mvFilter);
            if (!list.length) {
                if (moreWrap) moreWrap.classList.add('hidden');
                el.innerHTML = '<div class="col-span-full py-6 text-sm t-text-muted">暂无 MV 推荐</div>';
                return;
            }
            el.innerHTML = list.map(m => `
            <div onclick="window.DiscoverManager.openMv('${esc(m.id)}', '${esc(m.name)}', '${esc(m.artist || '')}', '${esc(m.source || 'wy')}')"
                 class="discover-playlist-card group ${isGrid ? 'w-full' : 'flex-shrink-0 w-52 sm:w-60'} rounded-2xl t-bg-panel border t-border-main p-2.5 hover:border-emerald-500/50 cursor-pointer">
                <div class="relative aspect-[16/9] rounded-xl overflow-hidden mb-2 bg-gray-200 dark:bg-gray-800">
                    ${renderCoverWithTextFallback(m.img, m.name, 'text-xs px-3')}
                    <span class="absolute top-1.5 left-1.5">${renderSourceTag(m.source || 'wy')}</span>
                    <div class="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <span class="w-9 h-9 rounded-full bg-emerald-500/90 text-white flex items-center justify-center shadow"><i class="fas fa-play text-xs ml-0.5"></i></span>
                    </div>
                </div>
                <div class="font-bold text-xs t-text-main truncate">${esc(m.name)}</div>
                <div class="text-[11px] t-text-muted truncate">${esc(m.artist || '')}</div>
            </div>`).join('');
            if (moreWrap) moreWrap.classList.remove('hidden');
            if (moreLabel) moreLabel.textContent = `加载更多 MV（已显示 ${list.length} 个）`;
        }

        async function loadMoreMvs() {
            if (state.mvsLoadingMore || !state.overview) return;
            state.mvsLoadingMore = true;
            const label = document.getElementById('discover-mvs-more-label');
            if (label) label.textContent = '加载中...';
            try {
                state.mvsPage += 1;
                const res = await fetch(`/api/music/discover/explore?kind=mvs&source=${encodeURIComponent(state.mvFilter || 'all')}&area=${encodeURIComponent(state.mvArea)}&type=${encodeURIComponent(state.mvChannel)}&page=${state.mvsPage}`, { headers: authHeaders() });
                const data = await res.json();
                const seen = new Set((state.overview.mvs || []).map(m => `${m.source || 'wy'}:${m.id}`));
                let count = 0;
                for (const m of data?.list || []) {
                    const k = `${m.source || 'wy'}:${m.id}`;
                    if (!seen.has(k)) {
                        seen.add(k);
                        state.overview.mvs.push(m);
                        count++;
                    }
                }
                renderMvs();
                if (count) window.showSuccess?.(`已加载 ${count} 个 MV`);
                else window.showInfo?.('暂无更多 MV');
            } catch (_) {
                window.showError?.('加载更多 MV 失败');
            } finally {
                state.mvsLoadingMore = false;
                if (label) label.textContent = `加载更多 MV（已显示 ${(state.overview?.mvs || []).length} 个）`;
            }
        }

        async function exploreMvs(area, source, channel) {
            if (area !== null && area !== undefined) state.mvArea = area;
            if (source !== null && source !== undefined) state.mvFilter = source;
            if (channel !== null && channel !== undefined) state.mvChannel = channel;
            state.mvsPage = 1;
            syncFilterPills();
            const seq = ++exploreSeq.mvs;
            renderLoadingSkeletons(['mvs']);
            try {
                const src = state.mvFilter || 'all';
                const res = await fetch(`/api/music/discover/explore?kind=mvs&source=${encodeURIComponent(src)}&area=${encodeURIComponent(state.mvArea)}&type=${encodeURIComponent(state.mvChannel)}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.mvs) return;
                if (Array.isArray(data?.list) && state.overview) {
                    if (src === 'all') {
                        state.overview.mvs = data.list;
                    } else {
                        const others = (state.overview.mvs || []).filter(m => (m.source || 'wy') !== src);
                        state.overview.mvs = [...data.list, ...others];
                    }
                    renderMvs();
                }
            } catch (_) {
                if (seq !== exploreSeq.mvs) return;
                window.showError?.('加载 MV 列表失败');
                renderMvs();
            }
        }

        function closeMvModal() {
            mvLoadSeq += 1;
            const modal = document.getElementById('discover-mv-modal');
            const container = document.getElementById('discover-mv-player');
            if (mvPlayerInstance) {
                try { mvPlayerInstance.destroy(false); } catch (_) { }
                mvPlayerInstance = null;
            }
            if (container) {
                const video = container.querySelector('video');
                if (video) {
                    video.pause();
                    video.removeAttribute('src');
                }
                container.innerHTML = '';
            }
            if (modal) modal.classList.add('hidden');
        }

        async function openMv(id, name, artist, source = 'wy') {
            const modal = document.getElementById('discover-mv-modal');
            const titleEl = document.getElementById('discover-mv-title');
            const subEl = document.getElementById('discover-mv-subtitle');
            const container = document.getElementById('discover-mv-player');
            const searchBtn = document.getElementById('discover-mv-search-btn');
            if (!modal || !container) return;
            if (titleEl) titleEl.textContent = name || 'MV 播放';
            if (subEl) subEl.textContent = artist || '';
            if (searchBtn) {
                searchBtn.onclick = () => {
                    closeMvModal();
                    window.switchTab?.('search');
                    window.performSearch?.(`${name} ${artist}`.trim(), source);
                };
            }
            const seq = ++mvLoadSeq;
            if (mvPlayerInstance) {
                try { mvPlayerInstance.destroy(false); } catch (_) { }
                mvPlayerInstance = null;
            }
            container.innerHTML = '<div class="w-full h-full flex items-center justify-center text-white/70 text-xs gap-2"><i class="fas fa-spinner fa-spin"></i><span>正在加载 MV...</span></div>';
            modal.classList.remove('hidden');
            try {
                const kind = source === 'kw' ? 'kw_mv_detail' : (source === 'tx' ? 'tx_mv_detail' : 'wy_mv_detail');
                const res = await fetch(`/api/music/discover/explore?kind=${kind}&id=${encodeURIComponent(id)}`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== mvLoadSeq || modal.classList.contains('hidden')) return;
                const detail = data?.detail;
                if (detail?.url) {
                    const brs = detail.brs && typeof detail.brs === 'object' ? detail.brs : {};
                    const normalizeMvUrl = (u) => {
                        const raw = String(u || '').trim();
                        if (!raw) return '';
                        if (/^http:\/\/[^/]*kwcdn\.kuwo\.cn\//i.test(raw)) return raw;
                        return raw.replace(/^http:/, 'https:');
                    };
                    const qualityList = Object.entries(brs)
                        .filter(([, u]) => typeof u === 'string' && u.trim())
                        .sort((a, b) => (Number(b[0]) || 0) - (Number(a[0]) || 0))
                        .map(([br, u]) => {
                            const normalizedUrl = normalizeMvUrl(u);
                            const numBr = Number(br) || 0;
                            return {
                                default: false,
                                html: numBr >= 2160 ? '4K' : `${br}P`,
                                url: normalizedUrl,
                            };
                        });
                    const bestUrl = qualityList[0]?.url || normalizeMvUrl(detail.url);
                    if (qualityList.length) {
                        const matched = qualityList.find(q => q.url === bestUrl);
                        if (matched) matched.default = true;
                        else qualityList[0].default = true;
                    }
                    container.innerHTML = '';
                    if (typeof window.Artplayer === 'function') {
                        mvPlayerInstance = new window.Artplayer({
                            container,
                            url: bestUrl,
                            poster: detail.cover || '',
                            title: name || detail.name || '',
                            theme: '#10b981',
                            lang: 'zh-cn',
                            autoplay: true,
                            playsInline: true,
                            pip: true,
                            setting: true,
                            playbackRate: true,
                            aspectRatio: true,
                            flip: true,
                            fullscreen: true,
                            fullscreenWeb: true,
                            miniProgressBar: true,
                            mutex: true,
                            backdrop: true,
                            autoOrientation: true,
                            ...(qualityList.length > 1 ? { quality: qualityList } : {}),
                        });
                    } else {
                        const video = document.createElement('video');
                        video.controls = true;
                        video.playsInline = true;
                        video.className = 'w-full h-full';
                        video.src = bestUrl;
                        container.appendChild(video);
                        void video.play().catch(() => {});
                    }
                } else {
                    container.innerHTML = '<div class="w-full h-full flex items-center justify-center text-white/60 text-xs">暂无可用 MV 播放源</div>';
                    window.showInfo?.('该 MV 暂无直链，可点击「搜原曲」收听音频');
                }
            } catch (_) {
                if (seq !== mvLoadSeq || modal.classList.contains('hidden')) return;
                container.innerHTML = '<div class="w-full h-full flex items-center justify-center text-white/60 text-xs">加载 MV 失败</div>';
                window.showError?.('加载 MV 失败');
            }
        }

        function setMvFilter(src) {
            state.mvFilter = src;
            renderMvs();
            syncFilterPills();
        }

        return {
            renderMvs,
            loadMoreMvs,
            exploreMvs,
            openMv,
            closeMvModal,
            setMvFilter,
        };
    }

    return { create };
})();
