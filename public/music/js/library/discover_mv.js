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
            renderCenteredLoading,
            isSectionLoading,
            markSectionsLoading,
            clearSectionsLoading,
            renderCoverWithTextFallback,
            renderSourceTag,
            syncFilterPills,
        } = ctx;

        let mvPlayerInstance = null;
        let mvHlsInstance = null;
        let mvLoadSeq = 0;
        let escListenerBound = false;

        function destroyPlayer() {
            if (mvHlsInstance) {
                try { mvHlsInstance.destroy(); } catch (_) { }
                mvHlsInstance = null;
            }
            if (mvPlayerInstance) {
                try { mvPlayerInstance.destroy(); } catch (_) { }
                mvPlayerInstance = null;
            }
        }

        function bindEscClose() {
            if (escListenerBound) return;
            escListenerBound = true;
            document.addEventListener('keydown', (e) => {
                if (e.key !== 'Escape') return;
                const modal = document.getElementById('discover-mv-modal');
                if (modal && !modal.classList.contains('hidden')) {
                    closeMvModal();
                }
            });
        }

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
            if (isSectionLoading?.('mvs')) {
                if (moreWrap) moreWrap.classList.add('hidden');
                el.innerHTML = renderCenteredLoading
                    ? renderCenteredLoading('正在加载精选 MV...')
                    : '<div class="col-span-full w-full flex items-center justify-center py-8 text-xs t-text-muted gap-2"><i class="fas fa-circle-notch fa-spin text-emerald-500"></i><span>正在加载精选 MV...</span></div>';
                return;
            }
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
                    ${renderCoverWithTextFallback(m.img, m.name, 'text-xs px-3', 320, 180, { subtitle: m.artist || '', badge: 'MV' })}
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
            if (markSectionsLoading) markSectionsLoading(['mvs']);
            else renderLoadingSkeletons(['mvs']);
            try {
                const src = state.mvFilter || 'all';
                const res = await fetch(`/api/music/discover/explore?kind=mvs&source=${encodeURIComponent(src)}&area=${encodeURIComponent(state.mvArea)}&type=${encodeURIComponent(state.mvChannel)}&page=1`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== exploreSeq.mvs) return;
                if (Array.isArray(data?.list)) {
                    if (!state.overview) state.overview = {};
                    if (src === 'all') {
                        state.overview.mvs = data.list;
                    } else {
                        const others = (state.overview.mvs || []).filter(m => (m.source || 'wy') !== src);
                        state.overview.mvs = [...data.list, ...others];
                    }
                }
            } catch (_) {
                if (seq !== exploreSeq.mvs) return;
                window.showError?.('加载 MV 列表失败');
            } finally {
                if (seq === exploreSeq.mvs) {
                    clearSectionsLoading?.(['mvs']);
                    renderMvs();
                }
            }
        }

        function resetMvHeaderControls() {
            const dlBtn = document.getElementById('discover-mv-download-btn');
            if (dlBtn) {
                dlBtn.onclick = null;
                dlBtn.classList.remove('inline-flex');
                dlBtn.classList.add('hidden');
                dlBtn.style.display = 'none';
            }
            const qualityPill = document.getElementById('discover-mv-quality-pill');
            if (qualityPill) {
                qualityPill.textContent = '';
                qualityPill.classList.add('hidden');
                qualityPill.style.display = 'none';
            }
        }

        function closeMvModal() {
            mvLoadSeq += 1;
            const modal = document.getElementById('discover-mv-modal');
            const container = document.getElementById('discover-mv-player');
            const variantsEl = document.getElementById('discover-mv-variants');
            destroyPlayer();
            resetMvHeaderControls();
            if (container) {
                const video = container.querySelector('video');
                if (video) {
                    video.pause();
                    video.removeAttribute('src');
                }
                container.innerHTML = '';
            }
            if (variantsEl) {
                variantsEl.innerHTML = '';
                variantsEl.classList.add('hidden');
            }
            if (modal) modal.classList.add('hidden');
        }

        function pauseBackgroundMusicIfPlaying() {
            const audio = document.getElementById('audio-player');
            if (!audio) return;
            try {
                if (!audio.paused) {
                    if (typeof window.togglePlay === 'function') {
                        void window.togglePlay();
                    }
                    audio.pause();
                } else if (audio.readyState > 0 && audio.networkState === 2) {
                    // 正在缓冲即将自动播放时也确保暂停
                    audio.pause();
                }
                if (typeof window.updatePlayButton === 'function') {
                    window.updatePlayButton(false);
                }
            } catch (_) {
                try { audio.pause(); } catch (_) { }
            }
        }

        function normalizeMvUrl(u, isHlsHint = false) {
            const raw = String(u || '').trim();
            if (!raw) return '';
            if (isHlsHint || raw.includes('.m3u8')) {
                return `/api/music/mv/proxy?url=${encodeURIComponent(raw)}`;
            }
            if (/^http:\/\/[^/]*kwcdn\.kuwo\.cn\//i.test(raw)) return raw;
            if (/^http:\/\/fsmvpc(\.tx)?\.kugou\.com\//i.test(raw)) return raw;
            return raw.replace(/^http:/, 'https:');
        }

        function mountPlyrPlayer(container, detail, titleText) {
            const brs = detail.brs && typeof detail.brs === 'object' ? detail.brs : {};
            const isHlsDetail = detail.streamType === 'hls';
            const qualityList = Object.entries(brs)
                .filter(([, u]) => typeof u === 'string' && u.trim())
                .map(([br, u]) => ({
                    size: Number(br) || 720,
                    label: (Number(br) || 0) >= 2160 ? '4K' : `${br}P`,
                    rawUrl: String(u).trim(),
                    url: normalizeMvUrl(u, isHlsDetail),
                }))
                .sort((a, b) => b.size - a.size);

            const bestItem = qualityList[0] || {
                size: 720,
                label: '高清',
                rawUrl: String(detail.url || '').trim(),
                url: normalizeMvUrl(detail.url, isHlsDetail),
            };
            if (!qualityList.length && bestItem.url) {
                qualityList.push(bestItem);
            }

            const updateQualityPill = (sizeVal) => {
                const qualityPill = document.getElementById('discover-mv-quality-pill');
                if (!qualityPill) return;
                const matched = qualityList.find(q => q.size === Number(sizeVal)) || bestItem;
                if (matched?.label) {
                    qualityPill.textContent = matched.label;
                    qualityPill.classList.remove('hidden');
                    qualityPill.style.display = 'inline-block';
                } else {
                    qualityPill.classList.add('hidden');
                    qualityPill.style.display = 'none';
                }
            };
            updateQualityPill(bestItem.size);

            const updateDownloadButton = (sizeVal) => {
                const dlBtn = document.getElementById('discover-mv-download-btn');
                if (!dlBtn) return;
                const matched = qualityList.find(q => q.size === Number(sizeVal)) || bestItem;
                const targetUrl = matched?.url || '';
                const rawCopyUrl = matched?.rawUrl || targetUrl;
                const isHlsStream = targetUrl.includes('.m3u8') || isHlsDetail;
                if (!targetUrl) {
                    dlBtn.onclick = null;
                    dlBtn.classList.remove('inline-flex');
                    dlBtn.classList.add('hidden');
                    dlBtn.style.display = 'none';
                    return;
                }
                dlBtn.classList.remove('hidden');
                dlBtn.classList.add('inline-flex');
                dlBtn.style.display = '';
                if (!isHlsStream) {
                    dlBtn.title = '下载当前 MV';
                    dlBtn.innerHTML = '<i class="fas fa-download text-[11px]"></i><span class="hidden sm:inline">下载 MV</span>';
                    dlBtn.onclick = () => {
                        const a = document.createElement('a');
                        a.href = targetUrl;
                        a.target = '_blank';
                        a.rel = 'noopener noreferrer';
                        a.download = `${(titleText || detail.name || 'mv').replace(/[\\/:*?"<>|]/g, '_')}.mp4`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                    };
                } else {
                    dlBtn.title = '复制 HLS (.m3u8) 链接';
                    dlBtn.innerHTML = '<i class="fas fa-copy text-[11px]"></i><span class="hidden sm:inline">复制链接</span>';
                    dlBtn.onclick = async () => {
                        try {
                            if (navigator.clipboard?.writeText) {
                                await navigator.clipboard.writeText(rawCopyUrl);
                            } else {
                                const ta = document.createElement('textarea');
                                ta.value = rawCopyUrl;
                                ta.style.position = 'fixed';
                                ta.style.opacity = '0';
                                document.body.appendChild(ta);
                                ta.select();
                                document.execCommand('copy');
                                ta.remove();
                            }
                            window.showSuccess?.('已复制 MV 播放链接 (.m3u8)');
                        } catch (_) {
                            window.showError?.('复制失败，请手动重试');
                        }
                    };
                }
            };
            updateDownloadButton(bestItem.size);

            destroyPlayer();
            container.innerHTML = '';

            const video = document.createElement('video');
            video.playsInline = true;
            video.controls = true;
            video.autoplay = true;
            video.addEventListener('play', () => pauseBackgroundMusicIfPlaying());
            if (detail.cover) video.poster = detail.cover;
            video.className = 'w-full h-full';

            const isHls = bestItem.url.includes('.m3u8') || isHlsDetail;
            if (!isHls) {
                for (const q of qualityList) {
                    const srcEl = document.createElement('source');
                    srcEl.src = q.url;
                    srcEl.type = 'video/mp4';
                    srcEl.setAttribute('size', String(q.size));
                    video.appendChild(srcEl);
                }
            }
            container.appendChild(video);

            const loadHlsUrl = (hlsUrl, seekTime = 0, shouldPlay = true) => {
                if (typeof window.Hls === 'function' && window.Hls.isSupported()) {
                    if (mvHlsInstance) {
                        try { mvHlsInstance.destroy(); } catch (_) { }
                        mvHlsInstance = null;
                    }
                    const hls = new window.Hls();
                    mvHlsInstance = hls;
                    hls.loadSource(hlsUrl);
                    hls.attachMedia(video);
                    hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
                        if (seekTime > 0) {
                            try { video.currentTime = seekTime; } catch (_) { }
                        }
                        if (shouldPlay) void video.play().catch(() => {});
                    });
                } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
                    video.src = hlsUrl;
                    if (seekTime > 0) video.currentTime = seekTime;
                    if (shouldPlay) void video.play().catch(() => {});
                }
            };

            if (isHls) {
                loadHlsUrl(bestItem.url, 0, true);
            }

            if (typeof window.Plyr === 'function') {
                const qualitySizes = qualityList.map(q => q.size);
                mvPlayerInstance = new window.Plyr(video, {
                    autoplay: true,
                    controls: [
                        'play-large',
                        'play',
                        'progress',
                        'current-time',
                        'duration',
                        'mute',
                        'volume',
                        'settings',
                        'pip',
                        'airplay',
                        'fullscreen',
                    ],
                    settings: ['quality', 'speed'],
                    quality: {
                        default: bestItem.size,
                        options: qualitySizes,
                        forced: true,
                        onChange: (newSize) => {
                            updateQualityPill(newSize);
                            updateDownloadButton(newSize);
                            if (isHls) {
                                const target = qualityList.find(q => q.size === Number(newSize));
                                if (target?.url) {
                                    const curT = video.currentTime || 0;
                                    const wasPlaying = !video.paused;
                                    loadHlsUrl(target.url, curT, wasPlaying);
                                }
                            }
                        },
                    },
                    speed: { selected: 1, options: [0.5, 0.75, 1, 1.25, 1.5, 2] },
                    i18n: {
                        restart: '重播',
                        play: '播放',
                        pause: '暂停',
                        seek: '跳转',
                        played: '已播放',
                        buffered: '已缓冲',
                        currentTime: '当前时间',
                        duration: '总时长',
                        volume: '音量',
                        mute: '静音',
                        unmute: '取消静音',
                        enableCaptions: '开启字幕',
                        disableCaptions: '关闭字幕',
                        enterFullscreen: '全屏',
                        exitFullscreen: '退出全屏',
                        settings: '设置',
                        pip: '画中画',
                        speed: '倍速',
                        normal: '正常',
                        quality: '清晰度',
                        loop: '循环',
                    },
                    tooltips: { controls: true, seek: true },
                    keyboard: { focused: true, global: true },
                });
                mvPlayerInstance.on('play', () => {
                    pauseBackgroundMusicIfPlaying();
                });
                mvPlayerInstance.on('qualitychange', (event) => {
                    if (event?.detail?.quality) {
                        updateQualityPill(event.detail.quality);
                        updateDownloadButton(event.detail.quality);
                    }
                });
                const plyrContainer = mvPlayerInstance?.elements?.container;
                if (plyrContainer) {
                    plyrContainer.setAttribute('tabindex', '-1');
                    plyrContainer.focus({ preventScroll: true });
                }
            } else {
                void video.play().catch(() => {});
            }
        }

        async function loadAndPlayMvById(id, source, titleText, seq) {
            const container = document.getElementById('discover-mv-player');
            if (!container) return;
            destroyPlayer();
            container.innerHTML = '<div class="w-full h-full flex items-center justify-center text-white/70 text-xs gap-2"><i class="fas fa-spinner fa-spin"></i><span>正在加载最高画质 MV...</span></div>';
            try {
                const res = await fetch(`/api/music/mv/url?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`, { headers: authHeaders() });
                const data = await res.json();
                const modal = document.getElementById('discover-mv-modal');
                if (seq !== mvLoadSeq || !modal || modal.classList.contains('hidden')) return;
                const detail = data?.detail;
                if (detail?.url) {
                    mountPlyrPlayer(container, detail, titleText);
                } else {
                    container.innerHTML = '<div class="w-full h-full flex items-center justify-center text-white/60 text-xs">暂无可用 MV 播放源</div>';
                    window.showInfo?.('该 MV 暂无直链，可点击「搜原曲」收听音频');
                }
            } catch (err) {
                const modal = document.getElementById('discover-mv-modal');
                if (seq !== mvLoadSeq || !modal || modal.classList.contains('hidden')) return;
                const reason = typeof window.formatErrorReason === 'function'
                    ? window.formatErrorReason(err, '请检查网络连接或稍后重试')
                    : '请检查网络连接或稍后重试';
                if (typeof window.renderErrorState === 'function') {
                    container.innerHTML = window.renderErrorState({
                        title: '加载 MV 失败',
                        subtitle: reason,
                        retryAttr: 'data-mv-retry="1"',
                        wrapperClass: 'w-full h-full py-6 px-4 text-white/80'
                    });
                    const retryBtn = container.querySelector('[data-mv-retry]');
                    if (retryBtn) {
                        retryBtn.onclick = () => {
                            const nextSeq = ++mvLoadSeq;
                            void loadAndPlayMvById(id, source, titleText, nextSeq);
                        };
                    }
                } else {
                    container.innerHTML = '<div class="w-full h-full flex items-center justify-center text-white/60 text-xs">加载 MV 失败</div>';
                }
                window.showError?.('加载 MV 失败');
            }
        }

        function renderMvVariants(variants, activeIdx, onSelect) {
            const variantsEl = document.getElementById('discover-mv-variants');
            if (!variantsEl) return;
            if (!Array.isArray(variants) || variants.length <= 1) {
                variantsEl.innerHTML = '';
                variantsEl.classList.add('hidden');
                return;
            }
            variantsEl.classList.remove('hidden');
            variantsEl.innerHTML = `<span class="text-[11px] text-zinc-400 flex-shrink-0 mr-1">相关版本 (${variants.length}):</span>` +
                variants.map((v, i) => {
                    const isActive = i === activeIdx;
                    const cls = isActive
                        ? 'bg-emerald-500 text-white border-emerald-400 shadow-sm shadow-emerald-500/30'
                        : 'bg-white/5 text-zinc-300 border-white/10 hover:border-emerald-500/50 hover:text-white';
                    const label = v.tag ? `${v.tag} · ${v.name}` : (v.name || `版本 ${i + 1}`);
                    return `<button type="button" data-mv-variant-idx="${i}" class="px-2.5 py-1 rounded-lg border text-xs whitespace-nowrap flex-shrink-0 transition-all ${cls}">${esc(label)}</button>`;
                }).join('');
            variantsEl.querySelectorAll('[data-mv-variant-idx]').forEach(btn => {
                btn.onclick = () => {
                    const idx = Number(btn.getAttribute('data-mv-variant-idx'));
                    if (!Number.isNaN(idx)) onSelect(idx);
                };
            });
            if (!variantsEl._wheelBound) {
                variantsEl._wheelBound = true;
                variantsEl.addEventListener('wheel', (e) => {
                    if (variantsEl.scrollWidth <= variantsEl.clientWidth) return;
                    if (Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
                        e.preventDefault();
                        variantsEl.scrollLeft += e.deltaY;
                    }
                }, { passive: false });
            }
        }

        async function openSongMv(songInfo) {
            const modal = document.getElementById('discover-mv-modal');
            const titleEl = document.getElementById('discover-mv-title');
            const subEl = document.getElementById('discover-mv-subtitle');
            const container = document.getElementById('discover-mv-player');
            const searchBtn = document.getElementById('discover-mv-search-btn');
            if (!modal || !container) return;

            bindEscClose();
            pauseBackgroundMusicIfPlaying();
            resetMvHeaderControls();
            const source = String(songInfo?.source || 'wy').toLowerCase();
            const name = songInfo?.name || 'MV 播放';
            const singer = songInfo?.singer || '';
            if (titleEl) titleEl.textContent = name;
            if (subEl) subEl.textContent = singer;
            if (searchBtn) {
                searchBtn.onclick = () => {
                    closeMvModal();
                    window.switchTab?.('search');
                    window.performSearch?.(`${name} ${singer}`.trim(), source);
                };
            }
            const seq = ++mvLoadSeq;
            if (modal.parentElement !== document.body) {
                document.body.appendChild(modal);
            }
            destroyPlayer();
            const variantsEl = document.getElementById('discover-mv-variants');
            if (variantsEl) { variantsEl.innerHTML = ''; variantsEl.classList.add('hidden'); }
            container.innerHTML = '<div class="w-full h-full flex items-center justify-center text-white/70 text-xs gap-2"><i class="fas fa-spinner fa-spin"></i><span>正在获取歌曲 MV 列表...</span></div>';
            modal.classList.remove('hidden');

            try {
                const qs = new URLSearchParams({
                    source,
                    songmid: songInfo?.songmid || '',
                    name,
                    singer,
                    mvId: songInfo?.mvId || '',
                });
                if (Array.isArray(songInfo?.mvList) && songInfo.mvList.length) {
                    qs.set('mvList', JSON.stringify(songInfo.mvList));
                }
                const res = await fetch(`/api/music/mv/list?${qs.toString()}`, { headers: authHeaders() });
                const data = await res.json();
                if (seq !== mvLoadSeq || modal.classList.contains('hidden')) return;
                const variants = Array.isArray(data?.list) ? data.list : [];
                if (!variants.length) {
                    container.innerHTML = '<div class="w-full h-full flex items-center justify-center text-white/60 text-xs">未找到该歌曲的关联 MV</div>';
                    window.showInfo?.('未找到该歌曲的关联 MV');
                    return;
                }
                let activeIdx = 0;
                const playVariant = (idx) => {
                    activeIdx = idx;
                    const chosen = variants[idx];
                    if (!chosen) return;
                    if (titleEl) titleEl.textContent = chosen.name || name;
                    if (subEl) subEl.textContent = chosen.artist || singer;
                    renderMvVariants(variants, activeIdx, playVariant);
                    const nextSeq = ++mvLoadSeq;
                    void loadAndPlayMvById(chosen.id, chosen.source || source, chosen.name || name, nextSeq);
                };
                playVariant(0);
            } catch (err) {
                if (seq !== mvLoadSeq || modal.classList.contains('hidden')) return;
                const reason = typeof window.formatErrorReason === 'function'
                    ? window.formatErrorReason(err, '请检查网络连接或稍后重试')
                    : '请检查网络连接或稍后重试';
                if (typeof window.renderErrorState === 'function') {
                    container.innerHTML = window.renderErrorState({
                        title: '获取 MV 列表失败',
                        subtitle: reason,
                        retryAttr: 'data-mv-list-retry="1"',
                        wrapperClass: 'w-full h-full py-6 px-4 text-white/80'
                    });
                    const retryBtn = container.querySelector('[data-mv-list-retry]');
                    if (retryBtn) {
                        retryBtn.onclick = () => {
                            void openSongMv(songInfo);
                        };
                    }
                } else {
                    container.innerHTML = '<div class="w-full h-full flex items-center justify-center text-white/60 text-xs">获取 MV 列表失败</div>';
                }
                window.showError?.('获取 MV 列表失败');
            }
        }

        async function openMv(id, name, artist, source = 'wy') {
            const modal = document.getElementById('discover-mv-modal');
            const titleEl = document.getElementById('discover-mv-title');
            const subEl = document.getElementById('discover-mv-subtitle');
            const container = document.getElementById('discover-mv-player');
            const searchBtn = document.getElementById('discover-mv-search-btn');
            if (!modal || !container) return;
            if (source === 'ytm' && id) {
                window.open(`https://music.youtube.com/watch?v=${encodeURIComponent(id)}`, '_blank', 'noopener,noreferrer');
                return;
            }
            bindEscClose();
            pauseBackgroundMusicIfPlaying();
            resetMvHeaderControls();
            if (titleEl) titleEl.textContent = name || 'MV 播放';
            if (subEl) subEl.textContent = artist || '';
            if (searchBtn) {
                searchBtn.onclick = () => {
                    closeMvModal();
                    window.switchTab?.('search');
                    window.performSearch?.(`${name} ${artist}`.trim(), source);
                };
            }
            const variantsEl = document.getElementById('discover-mv-variants');
            if (variantsEl) { variantsEl.innerHTML = ''; variantsEl.classList.add('hidden'); }
            const seq = ++mvLoadSeq;
            if (modal.parentElement !== document.body) {
                document.body.appendChild(modal);
            }
            modal.classList.remove('hidden');
            await loadAndPlayMvById(id, source, name, seq);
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
            openSongMv,
            closeMvModal,
            setMvFilter,
        };
    }

    return { create };
})();
