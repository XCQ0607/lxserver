// 发现页个性化衍生雷达与种子选择器模块
window.DiscoverRadarModule = (function () {
    const SEED_HISTORY_KEY = 'lx_discover_seed_history';

    function create(ctx) {
        const {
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
        } = ctx;

        let songSearchTimer = null;
        let songSearchSeq = 0;
        let songDropdownResults = [];
        let songDropdownBound = false;

        function renderRadarSongs() {
            const el = document.getElementById('discover-radar-songs');
            const moreWrap = document.getElementById('discover-radar-more-wrap');
            const moreLabel = document.getElementById('discover-radar-more-label');
            if (!el) return;
            if (state.radarLoading) {
                if (moreWrap) moreWrap.classList.add('hidden');
                el.innerHTML = '<div class="col-span-full py-8 text-center t-text-muted text-sm"><i class="fas fa-circle-notch fa-spin text-emerald-500 mr-2"></i>正在根据你的曲库/多种子生成专属推荐...</div>';
                return;
            }
            const displaySongs = typeof getFilteredRadarSongs === 'function' ? getFilteredRadarSongs() : state.radarSongs;
            if (!displaySongs.length) {
                if (moreWrap) moreWrap.classList.add('hidden');
                el.innerHTML = '<div class="col-span-full py-6 text-center t-text-muted text-xs">选择上方模式或输入 1~5 首歌曲，点击「生成推荐」即可衍生专属歌单</div>';
                return;
            }
            const isOverview = state.subTab === 'overview';
            const previewLimit = 8;
            const visibleSongs = isOverview ? displaySongs.slice(0, previewLimit) : displaySongs;
            el.innerHTML = visibleSongs.map((s, i) => renderSongCard(s, i, 'radar')).join('');
            attachCardRatings(el);
            if (moreWrap) {
                const moreBtn = moreWrap.querySelector('button');
                if (isOverview) {
                    moreWrap.classList.toggle('hidden', displaySongs.length <= previewLimit);
                    if (moreLabel) moreLabel.textContent = `查看全部推荐（共 ${displaySongs.length} 首）›`;
                    if (moreBtn) moreBtn.onclick = () => window.DiscoverManager?.setSubTab('radar');
                } else {
                    moreWrap.classList.remove('hidden');
                    if (moreLabel) moreLabel.textContent = `继续加载更多推荐（已加载 ${state.radarSongs.length} 首）`;
                    if (moreBtn) moreBtn.onclick = () => window.DiscoverManager?.loadMoreRadar();
                }
            }
        }

        function dislikeRadarSong(idx) {
            const song = state.radarSongs[idx];
            if (!song) return;
            const key = trackExcludeKey(song);
            if (key && !state.radarExcludeIds.includes(key)) {
                state.radarExcludeIds.push(key);
            }
            state.radarSongs.splice(idx, 1);
            renderRadarSongs();
            if (window.DislikeManager?.addSong) {
                Promise.resolve(window.DislikeManager.addSong(song)).catch(() => { });
            }
            window.showInfo?.(`已跳过「${song.name}」`);
        }

        function syncUserPlaylistSelect() {
            const sel = document.getElementById('discover-radar-playlist-select');
            if (!sel) return;
            const data = window.currentListData || {};
            const options = [];
            if (Array.isArray(data.loveList) && data.loveList.length) options.push({ id: 'love', name: `我喜欢的音乐 (${data.loveList.length}首)` });
            if (Array.isArray(data.defaultList) && data.defaultList.length) options.push({ id: 'default', name: `默认试听列表 (${data.defaultList.length}首)` });
            for (const list of (data.userList || [])) {
                if (Array.isArray(list?.list) && list.list.length) {
                    options.push({ id: list.id, name: `${list.name} (${list.list.length}首)` });
                }
            }
            sel.innerHTML = options.length
                ? options.map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')
                : '<option value="">暂无可用歌单（请先收藏或播放歌曲）</option>';
        }

        async function collectAutoSeeds() {
            const seeds = [];
            const data = window.currentListData || {};
            const pool = [...(data.loveList || []), ...(data.defaultList || [])];
            if (window.currentPlayingSong?.name) seeds.push(window.currentPlayingSong);
            if (pool.length) {
                const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, 3);
                seeds.push(...shuffled);
            }
            if (!seeds.length && state.overview?.songs?.length) {
                seeds.push(state.overview.songs[0]);
            }
            return seeds;
        }

        function getRadarSongInputMode() {
            return state.radarSongInputMode === 'text' ? 'text' : 'tag';
        }

        function setRadarSongInputMode(mode) {
            state.radarSongInputMode = mode === 'text' ? 'text' : 'tag';
            const isText = state.radarSongInputMode === 'text';
            document.querySelectorAll('[data-radar-song-mode]').forEach(btn => {
                const active = btn.dataset.radarSongMode === state.radarSongInputMode;
                btn.classList.toggle('bg-emerald-500', active);
                btn.classList.toggle('text-white', active);
                btn.classList.toggle('t-text-muted', !active);
            });
            if (isText) {
                closeRadarSongDropdown();
            }
            renderRadarSongTags();
        }

        function parseMultiSongSeeds(rawText) {
            return String(rawText || '')
                .split(/[,，;；\n]+/)
                .map(part => part.trim())
                .filter(Boolean)
                .slice(0, 5)
                .map(item => {
                    const [name, singer] = item.split(/\s*-\s*/);
                    return { name: (name || '').trim(), singer: (singer || '').trim() };
                })
                .filter(s => s.name);
        }

        function leadArtistKey(singer) {
            return String(singer || '').split(/[、,，/&]/)[0]?.trim().toLowerCase() || '';
        }

        function trackExcludeKey(song) {
            const name = String(song?.name || '').trim().toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
            return name ? `${name}::${leadArtistKey(song?.singer)}` : '';
        }

        function pickRepresentativeSeeds(list, maxCount = 5) {
            const valid = (Array.isArray(list) ? list : []).filter(s => s?.name);
            if (!valid.length) return [];
            const loveKeys = new Set(((window.currentListData || {}).loveList || []).map(trackExcludeKey).filter(Boolean));
            const headEnd = Math.max(3, Math.ceil(valid.length * 0.3));
            const loved = valid.filter(s => loveKeys.has(trackExcludeKey(s)));
            const head = valid.slice(0, headEnd);
            const tail = valid.slice(headEnd);
            const candidates = [
                ...[...loved].sort(() => Math.random() - 0.5).slice(0, 2),
                ...[...head].sort(() => Math.random() - 0.5).slice(0, 3),
                ...[...tail].sort(() => Math.random() - 0.5).slice(0, 2),
                ...[...valid].sort(() => Math.random() - 0.5),
            ];
            const picked = [];
            const seenArtists = new Set();
            const seenTracks = new Set();
            for (const s of candidates) {
                if (picked.length >= maxCount) break;
                const tk = trackExcludeKey(s);
                const ak = leadArtistKey(s.singer);
                if (!tk || seenTracks.has(tk)) continue;
                if (ak && seenArtists.has(ak) && picked.length < Math.min(maxCount, 3)) continue;
                seenTracks.add(tk);
                if (ak) seenArtists.add(ak);
                picked.push(s);
            }
            return picked;
        }

        function renderRadarSeedsBar(seeds) {
            const bar = document.getElementById('discover-radar-seeds-bar');
            if (!bar) return;
            if (state.radarMode === 'song' || !Array.isArray(seeds) || !seeds.length) {
                bar.classList.add('hidden');
                bar.innerHTML = '';
                return;
            }
            bar.classList.remove('hidden');
            const canRemove = state.radarMode === 'playlist' && state.customPlaylistSeeds.length > 0;
            const prefix = state.radarMode === 'playlist'
                ? (state.customPlaylistSeeds.length ? '自选歌单种子：' : '随机抽样种子：')
                : '本次种子：';
            bar.innerHTML = `<span class="opacity-80">${prefix}</span>` + seeds.map((s, idx) => {
                const img = (typeof window.getImgUrl === 'function' ? window.getImgUrl(s) : '') || s.img || s.meta?.picUrl || '';
                return `
                <span class="inline-flex items-center gap-1.5 pl-1 pr-2 py-0.5 rounded-md t-bg-panel border t-border-main t-text-main max-w-[230px]" title="${esc(s.name)}${s.singer ? ' - ' + esc(s.singer) : ''}">
                    ${img ? `<img src="${esc(img)}" alt="${esc(s.name)}" onerror="this.remove()" class="w-4 h-4 rounded object-cover flex-shrink-0">` : ''}
                    ${s.source ? `<span class="text-[9px] px-1 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 flex-shrink-0">${esc(SOURCE_NAMES[s.source] || s.source)}</span>` : ''}
                    <span class="truncate">《${esc(s.name)}》${s.singer ? ` - ${esc(s.singer)}` : ''}</span>
                    ${canRemove ? `<button type="button" onclick="window.DiscoverManager?.removeCustomSeed(${idx})" class="ml-0.5 text-gray-400 hover:text-rose-500 flex-shrink-0" title="移除此种子">&times;</button>` : ''}
                </span>`;
            }).join('') + (canRemove
                ? `<button type="button" onclick="window.DiscoverManager?.clearCustomSeeds()" class="text-[11px] text-emerald-500 hover:underline ml-1">清空自选</button>`
                : '');
        }

        function renderRadarSongTags() {
            const tagsEl = document.getElementById('discover-radar-song-tags');
            const inp = document.getElementById('discover-radar-song-input');
            const clearBtn = document.getElementById('discover-radar-song-clear-btn');
            const isText = getRadarSongInputMode() === 'text';
            const seeds = Array.isArray(state.customSongSeeds) ? state.customSongSeeds : [];
            if (tagsEl) {
                tagsEl.classList.toggle('hidden', isText || seeds.length === 0);
                tagsEl.innerHTML = isText ? '' : seeds.map((s, idx) => {
                    const img = (typeof window.getImgUrl === 'function' ? window.getImgUrl(s) : '') || s.img || s.meta?.picUrl || '';
                    return `
                    <span class="inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium max-w-[210px] flex-shrink-0"
                        title="${esc(s.name)}${s.singer ? ' - ' + esc(s.singer) : ''}">
                        ${img ? `<img src="${esc(img)}" alt="${esc(s.name)}" onerror="this.remove()" class="w-3.5 h-3.5 rounded object-cover flex-shrink-0">` : ''}
                        ${s.source ? `<span class="text-[9px] px-1 rounded bg-emerald-500/20 text-emerald-700 dark:text-emerald-200 flex-shrink-0">${esc(SOURCE_NAMES[s.source] || s.source)}</span>` : ''}
                        <span class="truncate">${esc(s.name)}${s.singer ? ` - ${esc(s.singer)}` : ''}</span>
                        <button type="button" onclick="event.stopPropagation(); window.DiscoverManager?.removeCustomSeed(${idx})"
                            class="ml-0.5 w-4 h-4 inline-flex items-center justify-center rounded hover:bg-rose-500/20 text-emerald-600 dark:text-emerald-300 hover:text-rose-500 flex-shrink-0"
                            title="删除此标签">&times;</button>
                    </span>`;
                }).join('');
            }
            if (clearBtn) clearBtn.classList.toggle('hidden', isText || seeds.length === 0);
            if (inp) {
                if (isText) {
                    inp.placeholder = '输入歌名或歌手关键词，如：晴天 - 周杰伦, 夜曲';
                } else {
                    inp.placeholder = seeds.length >= 5
                        ? '已选满 5 首标签'
                        : (seeds.length > 0 ? '继续搜歌添加标签...' : '搜索歌名/歌手添加为标签（最多5首）...');
                }
            }
        }

        function bindRadarSongDropdownOutsideClick() {
            if (songDropdownBound) return;
            songDropdownBound = true;
            document.addEventListener('click', (e) => {
                const wrap = document.getElementById('discover-radar-song-wrap');
                if (wrap && !wrap.contains(e.target)) {
                    closeRadarSongDropdown();
                }
            });
        }

        function closeRadarSongDropdown() {
            document.getElementById('discover-radar-song-dropdown')?.classList.add('hidden');
        }

        function renderRadarSongDropdown(loading = false, query = '') {
            const dropdown = document.getElementById('discover-radar-song-dropdown');
            const listEl = document.getElementById('discover-radar-song-dropdown-list');
            if (!dropdown || !listEl) return;
            bindRadarSongDropdownOutsideClick();
            dropdown.classList.remove('hidden');
            if (loading) {
                listEl.innerHTML = '<div class="py-5 text-center t-text-muted text-xs"><i class="fas fa-circle-notch fa-spin text-emerald-500 mr-1.5"></i>正在搜索歌曲...</div>';
                return;
            }
            if (!songDropdownResults.length) {
                listEl.innerHTML = `<div class="py-5 text-center t-text-muted text-xs">未找到与「${esc(query)}」相关的歌曲</div>`;
                return;
            }
            const pickedKeys = new Set((state.customSongSeeds || []).map(trackExcludeKey));
            listEl.innerHTML = songDropdownResults.map((s, idx) => {
                const rawImg = (typeof window.getImgUrl === 'function' ? window.getImgUrl(s) : '') || s.img || s.meta?.picUrl || '';
                const imgHtml = window.CoverPlaceholder?.renderImg
                    ? window.CoverPlaceholder.renderImg({ src: rawImg, title: s.name, width: 120, height: 120, compact: true, className: 'w-8 h-8 rounded object-cover flex-shrink-0 bg-gray-200 dark:bg-gray-800' })
                    : `<img src="${esc(rawImg || '/music/assets/logo.svg')}" alt="${esc(s.name)}" class="w-8 h-8 rounded object-cover flex-shrink-0 bg-gray-200 dark:bg-gray-800">`;
                const picked = pickedKeys.has(trackExcludeKey(s));
                return `
                <button type="button" onclick="window.DiscoverManager?.addRadarSongTag(${idx})"
                    class="w-full flex items-center gap-2.5 p-1.5 rounded-lg text-left transition-colors ${picked ? 'bg-emerald-500/10 opacity-70' : 'hover:bg-emerald-500/10'}">
                    ${imgHtml}
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span class="font-medium text-xs t-text-main truncate">${esc(s.name)}</span>
                            ${s.source ? renderSourceTag(s.source) : ''}
                        </div>
                        <div class="text-[11px] t-text-muted truncate">${esc(s.singer || '未知歌手')}</div>
                    </div>
                    <span class="text-[11px] font-medium flex-shrink-0 ${picked ? 'text-emerald-500' : 't-text-muted'}">
                        ${picked ? '已添加' : '+ 添加'}
                    </span>
                </button>`;
            }).join('');
        }

        async function searchRadarSongDropdown(rawQuery) {
            const q = String(rawQuery || '').trim();
            if (!q) {
                closeRadarSongDropdown();
                return;
            }
            const seq = ++songSearchSeq;
            renderRadarSongDropdown(true, q);
            try {
                const apiBase = typeof window.API_BASE === 'string' ? window.API_BASE : '/api/music';
                const cfg = getDiscoverConfig();
                const searchable = (cfg.radarSources || []).filter(s => ['tx', 'wy', 'kg', 'kw', 'mg'].includes(s));
                const sources = (searchable.length ? searchable : ['tx', 'wy', 'kg']).slice(0, 3);
                const buckets = await Promise.all(sources.map(async (p) => {
                    try {
                        const r = await fetch(`${apiBase}/search?name=${encodeURIComponent(q)}&source=${p}&page=1&limit=8&type=song`, { headers: authHeaders() });
                        const d = await r.json();
                        const list = Array.isArray(d?.list) ? d.list : (Array.isArray(d) ? d : []);
                        return list.map(item => ({ ...item, source: item.source || p }));
                    } catch (_) {
                        return [];
                    }
                }));
                if (seq !== songSearchSeq) return;
                const merged = [];
                const seen = new Set();
                const maxLen = buckets.reduce((m, a) => Math.max(m, a.length), 0);
                for (let i = 0; i < maxLen; i++) {
                    for (const arr of buckets) {
                        const item = arr[i];
                        if (!item?.name) continue;
                        const k = trackExcludeKey(item) || `${item.source}:${item.songmid || item.id || item.name}`;
                        if (seen.has(k)) continue;
                        seen.add(k);
                        merged.push(item);
                        if (merged.length >= 15) break;
                    }
                    if (merged.length >= 15) break;
                }
                songDropdownResults = merged;
                renderRadarSongDropdown(false, q);
            } catch (_) {
                if (seq !== songSearchSeq) return;
                songDropdownResults = [];
                renderRadarSongDropdown(false, q);
            }
        }

        function addRadarSongTag(idx) {
            const s = songDropdownResults[idx];
            if (!s) return;
            const exists = state.customSongSeeds.some(x => trackExcludeKey(x) === trackExcludeKey(s));
            if (!exists) {
                if (state.customSongSeeds.length >= 5) {
                    window.showInfo?.('最多选择 5 首衍生种子');
                    return;
                }
                state.customSongSeeds.push(s);
            }
            const inp = document.getElementById('discover-radar-song-input');
            if (inp) {
                inp.value = '';
                inp.focus();
            }
            closeRadarSongDropdown();
            renderRadarSongTags();
            renderRadarSeedsBar(state.customSongSeeds);
        }

        function getSeedHistory() {
            try {
                const raw = localStorage.getItem(SEED_HISTORY_KEY);
                const arr = JSON.parse(raw || '[]');
                return Array.isArray(arr) ? arr.filter(x => x?.name) : [];
            } catch (_) {
                return [];
            }
        }

        function saveSeedHistory(seeds) {
            if (!Array.isArray(seeds) || !seeds.length) return;
            const cur = getSeedHistory();
            const map = new Map();
            for (const s of [...seeds, ...cur]) {
                const k = trackExcludeKey(s);
                if (!k || map.has(k)) continue;
                map.set(k, {
                    name: String(s.name),
                    singer: String(s.singer || ''),
                    source: s.source || '',
                    songId: s.songId || s.id || '',
                    img: s.img || '',
                });
                if (map.size >= 10) break;
            }
            try {
                localStorage.setItem(SEED_HISTORY_KEY, JSON.stringify([...map.values()]));
            } catch (_) { }
        }

        function renderRadarSeedHistory() {
            const el = document.getElementById('discover-radar-seed-history');
            const pickerHist = document.getElementById('discover-seed-picker-history');
            const history = getSeedHistory();
            if (pickerHist) {
                if (!history.length) {
                    pickerHist.classList.add('hidden');
                    pickerHist.innerHTML = '';
                } else {
                    pickerHist.classList.remove('hidden');
                    pickerHist.innerHTML = `<span class="opacity-80">最近：</span>` + history.slice(0, 6).map((s, idx) => `
                        <button type="button" onclick="window.DiscoverManager?.useSeedPickerHistory(${idx})"
                            class="px-2 py-0.5 rounded-full t-bg-main border t-border-main hover:border-emerald-500 t-text-muted hover:t-text-main transition-colors">
                            ${esc(s.name)}${s.singer ? ` - ${esc(s.singer)}` : ''}
                        </button>`).join('');
                }
            }
            if (!el) return;
            if (state.radarMode !== 'song' || !history.length) {
                el.classList.add('hidden');
                el.innerHTML = '';
                return;
            }
            el.classList.remove('hidden');
            el.innerHTML = `<span class="opacity-80">最近种子：</span>` + history.map((s, idx) => `
                <span class="inline-flex items-center gap-1 pl-2 pr-1.5 py-0.5 rounded-full t-bg-panel border t-border-main hover:border-emerald-500 t-text-muted hover:t-text-main transition-colors">
                    <button type="button" onclick="window.DiscoverManager?.useSeedHistory(${idx})" class="inline-flex items-center gap-1">
                        <i class="fas fa-clock-rotate-left text-[9px] text-emerald-500/80"></i>
                        <span>${esc(s.name)}${s.singer ? ` - ${esc(s.singer)}` : ''}</span>
                    </button>
                    <button type="button" onclick="window.DiscoverManager?.removeSeedHistory(${idx})" class="text-gray-400 hover:text-rose-500 px-0.5" title="删除记录">&times;</button>
                </span>`).join('') + `<button type="button" onclick="window.DiscoverManager?.clearSeedHistory()" class="text-[11px] t-text-muted hover:text-rose-500 ml-1">清空</button>`;
        }

        function getUserPlaylistTracksById(listId) {
            const data = window.currentListData || {};
            if (listId === 'love') return Array.isArray(data.loveList) ? data.loveList : [];
            if (listId === 'default') return Array.isArray(data.defaultList) ? data.defaultList : [];
            const found = (data.userList || []).find(l => String(l.id) === String(listId));
            return Array.isArray(found?.list) ? found.list : [];
        }

        function syncPickerPlaylistSelect() {
            const sel = document.getElementById('discover-seed-picker-pl-select');
            const mainSel = document.getElementById('discover-radar-playlist-select');
            if (!sel || !mainSel) return;
            sel.innerHTML = mainSel.innerHTML;
            if (mainSel.value) sel.value = mainSel.value;
        }

        function renderSeedPickerSelected() {
            const box = document.getElementById('discover-seed-picker-selected');
            const countEl = document.getElementById('discover-seed-picker-count');
            if (countEl) countEl.textContent = String(state.seedPickerDraft.length);
            if (!box) return;
            if (!state.seedPickerDraft.length) {
                box.innerHTML = '<span class="text-[11px] t-text-muted opacity-75">暂未选择歌曲，点击下方歌曲右侧「+ 选为种子」（最多 5 首）</span>';
                return;
            }
            box.innerHTML = state.seedPickerDraft.map((s, idx) => {
                const rawImg = (typeof window.getImgUrl === 'function' ? window.getImgUrl(s) : '') || s.img || s.meta?.picUrl || '';
                const imgHtml = window.CoverPlaceholder?.renderImg
                    ? window.CoverPlaceholder.renderImg({ src: rawImg, title: s.name, width: 100, height: 100, compact: true, className: 'w-5 h-5 rounded object-cover flex-shrink-0' })
                    : `<img src="${esc(rawImg || '/music/assets/logo.svg')}" alt="${esc(s.name)}" class="w-5 h-5 rounded object-cover flex-shrink-0">`;
                return `
                <div class="inline-flex items-center gap-1.5 pl-1 pr-2 py-0.5 rounded-lg t-bg-panel border border-emerald-500/40 text-xs max-w-[220px]">
                    ${imgHtml}
                    <span class="truncate font-medium t-text-main">${esc(s.name)}</span>
                    ${s.source ? `<span class="text-[9px] px-1 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 flex-shrink-0">${esc(SOURCE_NAMES[s.source] || s.source)}</span>` : ''}
                    <button type="button" onclick="window.DiscoverManager?.removeDraftSeed(${idx})" class="text-gray-400 hover:text-rose-500 flex-shrink-0">&times;</button>
                </div>`;
            }).join('');
        }

        function getSeedPickerCandidateList() {
            if (state.seedPickerTab === 'current') {
                const list = state.seedPickerExternal?.songs || [];
                const q = (document.getElementById('discover-seed-picker-current-filter')?.value || '').trim().toLowerCase();
                if (!q) return list;
                return list.filter(s => {
                    const hay = `${s.name || ''} ${s.singer || ''} ${s.albumName || s.meta?.albumName || ''}`.toLowerCase();
                    return hay.includes(q);
                });
            }
            if (state.seedPickerTab === 'search') {
                return state.seedPickerSearchResults || [];
            }
            const plId = document.getElementById('discover-seed-picker-pl-select')?.value || '';
            const list = getUserPlaylistTracksById(plId);
            const q = (document.getElementById('discover-seed-picker-pl-filter')?.value || '').trim().toLowerCase();
            if (!q) return list;
            return list.filter(s => {
                const hay = `${s.name || ''} ${s.singer || ''} ${s.albumName || s.meta?.albumName || ''}`.toLowerCase();
                return hay.includes(q);
            });
        }

        function renderSeedPickerList() {
            const el = document.getElementById('discover-seed-picker-list');
            if (!el) return;
            if (state.seedPickerTab === 'search' && state.seedPickerSearching) {
                el.innerHTML = '<div class="py-12 text-center t-text-muted text-xs flex items-center justify-center gap-2"><i class="fas fa-circle-notch fa-spin text-emerald-500"></i><span>正在搜索歌曲...</span></div>';
                return;
            }
            const candidates = getSeedPickerCandidateList();
            state._seedPickerCandidates = candidates.slice(0, 120);
            if (!state._seedPickerCandidates.length) {
                el.innerHTML = `<div class="py-12 text-center t-text-muted text-xs">${state.seedPickerTab === 'search' ? '输入歌名或歌手，选择平台后点击搜索' : '当前筛选下暂无歌曲'}</div>`;
                return;
            }
            const draftKeys = new Set(state.seedPickerDraft.map(trackExcludeKey));
            el.innerHTML = state._seedPickerCandidates.map((s, idx) => {
                const rawImg = (typeof window.getImgUrl === 'function' ? window.getImgUrl(s) : '') || s.img || s.meta?.picUrl || '';
                const imgHtml = window.CoverPlaceholder?.renderImg
                    ? window.CoverPlaceholder.renderImg({ src: rawImg, title: s.name, width: 120, height: 120, compact: true, className: 'w-10 h-10 rounded-lg object-cover flex-shrink-0 bg-gray-200 dark:bg-gray-800' })
                    : `<img src="${esc(rawImg || '/music/assets/logo.svg')}" alt="${esc(s.name)}" loading="lazy" class="w-10 h-10 rounded-lg object-cover flex-shrink-0 bg-gray-200 dark:bg-gray-800">`;
                const album = s.albumName || s.meta?.albumName || '';
                const picked = draftKeys.has(trackExcludeKey(s));
                return `
                <div onclick="window.DiscoverManager?.toggleDraftSeed(${idx})"
                     class="flex items-center gap-3 p-2 rounded-xl border transition-colors cursor-pointer ${picked ? 'border-emerald-500 bg-emerald-500/10' : 't-border-main t-bg-main/40 hover:border-emerald-500/50'}">
                    ${imgHtml}
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span class="font-semibold text-xs t-text-main truncate">${esc(s.name)}</span>
                            ${s.source ? renderSourceTag(s.source) : ''}
                            <span data-rating-badges data-seed-idx="${idx}" class="inline-flex items-center gap-1 flex-shrink-0"></span>
                        </div>
                        <div class="text-[11px] t-text-muted truncate mt-0.5">
                            ${esc(s.singer || '未知歌手')}${album ? ` · ${esc(album)}` : ''}
                        </div>
                    </div>
                    <button type="button" onclick="event.stopPropagation(); window.DiscoverManager?.toggleDraftSeed(${idx})"
                        class="px-2.5 py-1 rounded-lg text-[11px] font-semibold flex-shrink-0 transition-colors ${picked ? 'bg-emerald-500 text-white' : 'border t-border-main t-bg-panel t-text-main hover:border-emerald-500'}">
                        ${picked ? '<i class="fas fa-check mr-1"></i>已选' : '<i class="fas fa-plus mr-1 text-emerald-500"></i>选为种子'}
                    </button>
                </div>`;
            }).join('');

            if (window.RatingManager?.attachTag) {
                el.querySelectorAll('[data-rating-badges][data-seed-idx]').forEach(badgeEl => {
                    const s = state._seedPickerCandidates[Number(badgeEl.dataset.seedIdx)];
                    if (s) window.RatingManager.attachTag(badgeEl, s);
                });
            }
        }

        async function resolveRadarSeeds() {
            state.radarExcludeIds = [];
            if (state.radarMode === 'playlist') {
                const listId = document.getElementById('discover-radar-playlist-select')?.value;
                const list = getUserPlaylistTracksById(listId);
                if (Array.isArray(list) && list.length) {
                    state.radarExcludeIds = list.slice(0, 150).map(trackExcludeKey).filter(Boolean);
                }
                if (state.customPlaylistSeeds.length) {
                    return state.customPlaylistSeeds.slice(0, 5);
                }
                if (!Array.isArray(list) || !list.length) return [];
                return pickRepresentativeSeeds(list, 5);
            }
            if (state.radarMode === 'song') {
                if (getRadarSongInputMode() === 'text') {
                    const input = document.getElementById('discover-radar-song-input')?.value.trim() || '';
                    if (input) return parseMultiSongSeeds(input);
                    if (window.currentPlayingSong?.name) return [window.currentPlayingSong];
                    return [];
                }
                if (state.customSongSeeds.length) {
                    return state.customSongSeeds.slice(0, 5);
                }
                const input = document.getElementById('discover-radar-song-input')?.value.trim() || '';
                if (input) return [];
                if (window.currentPlayingSong?.name) {
                    state.customSongSeeds = [window.currentPlayingSong];
                    renderRadarSongTags();
                    return [window.currentPlayingSong];
                }
                return [];
            }
            const auto = await collectAutoSeeds();
            return pickRepresentativeSeeds(auto, 5);
        }

        async function generateRadar() {
            state.radarLoading = true;
            renderRadarSongs();
            try {
                const seeds = await resolveRadarSeeds();
                state.radarSeeds = seeds;
                renderRadarSeedsBar(seeds);
                if (state.radarMode === 'song' && seeds.length) {
                    saveSeedHistory(seeds);
                    renderRadarSeedHistory();
                }
                if (!seeds.length) {
                    if (state.radarMode === 'song') {
                        const q = document.getElementById('discover-radar-song-input')?.value.trim() || '';
                        if (getRadarSongInputMode() === 'text') {
                            window.showInfo?.('请输入歌名或歌手关键词，或先播放一首歌曲');
                        } else if (q) {
                            void searchRadarSongDropdown(q);
                            window.showInfo?.('请从搜索结果中选择歌曲标签，再生成推荐');
                        } else {
                            window.showInfo?.('请先搜索并选择 1~5 首歌曲标签，或先播放一首歌曲');
                        }
                    } else {
                        window.showInfo?.(state.radarMode === 'playlist' ? '所选歌单为空，请先选择有歌曲的歌单' : '请输入歌名，或先播放一首歌曲');
                    }
                    state.radarLoading = false;
                    renderRadarSongs();
                    return;
                }
                const cfg = getDiscoverConfig();
                const limitSel = Number(document.getElementById('discover-radar-limit')?.value) || 30;
                const res = await fetch('/api/music/discover/recommend', {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        seeds,
                        sources: cfg.radarSources,
                        convertOrder: cfg.convertOrder,
                        limit: limitSel,
                        excludeIds: state.radarExcludeIds,
                    }),
                });
                const data = await res.json();
                state.radarSongs = Array.isArray(data?.list) ? data.list : [];
                renderRadarSongs();
            } catch (err) {
                window.showError?.('生成推荐失败: ' + (err.message || '网络异常'));
            } finally {
                state.radarLoading = false;
                renderRadarSongs();
            }
        }

        async function loadMoreRadar() {
            if (state.radarLoadingMore) return [];
            state.radarLoadingMore = true;
            const label = document.getElementById('discover-radar-more-label');
            if (label) label.textContent = '加载中...';
            try {
                const poolSeeds = state.radarSongs.length
                    ? [...state.radarSongs].sort(() => Math.random() - 0.5).slice(0, 4)
                    : await resolveRadarSeeds();
                if (!poolSeeds.length) return [];
                const cfg = getDiscoverConfig();
                const res = await fetch('/api/music/discover/recommend', {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({
                        seeds: poolSeeds,
                        sources: cfg.radarSources,
                        convertOrder: cfg.convertOrder,
                        limit: 18,
                        excludeIds: state.radarExcludeIds,
                    }),
                });
                const data = await res.json();
                const added = dedupeAppend(state.radarSongs, data?.list || []);
                renderRadarSongs();
                if (added.length) window.showSuccess?.(`雷达已补充 ${added.length} 首推荐`);
                else window.showInfo?.('当前种子暂无更多不重复推荐');
                return added;
            } catch (err) {
                window.showError?.('加载更多推荐失败');
                return [];
            } finally {
                state.radarLoadingMore = false;
                if (label) label.textContent = '加载更多推荐';
            }
        }

        function setRadarMode(mode) {
            state.radarMode = mode;
            document.getElementById('discover-radar-playlist-wrap')?.classList.toggle('hidden', mode !== 'playlist');
            document.getElementById('discover-radar-song-wrap')?.classList.toggle('hidden', mode !== 'song');
            document.querySelectorAll('[data-radar-mode]').forEach(btn => {
                const active = btn.dataset.radarMode === mode;
                btn.classList.toggle('bg-emerald-500', active);
                btn.classList.toggle('text-white', active);
                btn.classList.toggle('t-bg-panel', !active);
                btn.classList.toggle('t-text-muted', !active);
            });
            if (mode === 'playlist') {
                syncUserPlaylistSelect();
                renderRadarSeedsBar(state.customPlaylistSeeds);
            }
            if (mode === 'song') {
                const inp = document.getElementById('discover-radar-song-input');
                if (getRadarSongInputMode() === 'tag' && window.currentPlayingSong?.name && !state.customSongSeeds.length && (!inp || !inp.value.trim())) {
                    state.customSongSeeds = [window.currentPlayingSong];
                }
                renderRadarSongTags();
                renderRadarSeedsBar(state.customSongSeeds);
            } else {
                closeRadarSongDropdown();
                if (mode === 'auto') renderRadarSeedsBar(state.radarSeeds);
            }
            renderRadarSeedHistory();
        }

        function onRadarSongInputChange() {
            clearTimeout(songSearchTimer);
            if (getRadarSongInputMode() === 'text') {
                closeRadarSongDropdown();
                return;
            }
            const q = document.getElementById('discover-radar-song-input')?.value.trim() || '';
            if (!q) {
                closeRadarSongDropdown();
                return;
            }
            songSearchTimer = setTimeout(() => {
                void searchRadarSongDropdown(q);
            }, 320);
        }

        function onRadarSongKeydown(e) {
            if (!e) return;
            const inp = document.getElementById('discover-radar-song-input');
            const isText = getRadarSongInputMode() === 'text';
            if (!isText && e.key === 'Backspace') {
                const val = inp?.value || '';
                if (!val && state.customSongSeeds.length > 0) {
                    e.preventDefault();
                    removeCustomSeed(state.customSongSeeds.length - 1);
                }
                return;
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                clearTimeout(songSearchTimer);
                if (isText) {
                    void generateRadar();
                    return;
                }
                const q = (inp?.value || '').trim();
                if (q) {
                    void searchRadarSongDropdown(q);
                } else if (state.customSongSeeds.length > 0) {
                    closeRadarSongDropdown();
                    void generateRadar();
                }
                return;
            }
            if (e.key === 'Escape') {
                closeRadarSongDropdown();
            }
        }

        function onRadarSongFocus() {
            if (getRadarSongInputMode() === 'text') return;
            const q = document.getElementById('discover-radar-song-input')?.value.trim() || '';
            if (q) {
                void searchRadarSongDropdown(q);
            }
        }

        function onRadarPlaylistChange() {
            state.customPlaylistSeeds = [];
            renderRadarSeedsBar([]);
        }

        function randomizePlaylistSeeds() {
            state.customPlaylistSeeds = [];
            void generateRadar();
        }

        function removeCustomSeed(idx) {
            if (state.radarMode === 'playlist') {
                state.customPlaylistSeeds.splice(idx, 1);
                renderRadarSeedsBar(state.customPlaylistSeeds);
            } else if (state.radarMode === 'song') {
                state.customSongSeeds.splice(idx, 1);
                renderRadarSongTags();
                renderRadarSeedsBar(state.customSongSeeds);
            }
        }

        function clearCustomSeeds() {
            if (state.radarMode === 'playlist') state.customPlaylistSeeds = [];
            if (state.radarMode === 'song') {
                state.customSongSeeds = [];
                const inp = document.getElementById('discover-radar-song-input');
                if (inp) inp.value = '';
                closeRadarSongDropdown();
                renderRadarSongTags();
            }
            renderRadarSeedsBar([]);
        }

        function useSeedHistory(idx) {
            const item = getSeedHistory()[idx];
            if (!item) return;
            const exists = state.customSongSeeds.some(s => trackExcludeKey(s) === trackExcludeKey(item));
            if (!exists) {
                if (state.customSongSeeds.length >= 5) state.customSongSeeds.shift();
                state.customSongSeeds.push(item);
            }
            setRadarSongInputMode('tag');
            renderRadarSongTags();
            renderRadarSeedsBar(state.customSongSeeds);
            void generateRadar();
        }

        function setSeedPickerTab(tab) {
            state.seedPickerTab = ['search', 'current'].includes(tab) ? tab : 'playlist';
            document.querySelectorAll('[data-seed-picker-tab]').forEach(btn => {
                const active = btn.dataset.seedPickerTab === state.seedPickerTab;
                btn.classList.toggle('bg-emerald-500', active);
                btn.classList.toggle('text-white', active);
                btn.classList.toggle('t-bg-main', !active);
                btn.classList.toggle('t-text-muted', !active);
                btn.classList.toggle('border', !active);
                btn.classList.toggle('t-border-main', !active);
            });
            document.getElementById('discover-seed-picker-current-bar')?.classList.toggle('hidden', state.seedPickerTab !== 'current');
            document.getElementById('discover-seed-picker-pl-bar')?.classList.toggle('hidden', state.seedPickerTab !== 'playlist');
            document.getElementById('discover-seed-picker-search-bar')?.classList.toggle('hidden', state.seedPickerTab !== 'search');
            renderSeedPickerList();
        }

        function openSeedPicker(tab = 'playlist', externalOptions = null) {
            const modal = document.getElementById('discover-seed-picker-modal');
            if (!modal) return;
            syncUserPlaylistSelect();
            syncPickerPlaylistSelect();
            const currentTabBtn = document.querySelector('[data-seed-picker-tab="current"]');
            if (externalOptions && Array.isArray(externalOptions.songs)) {
                state.seedPickerExternal = {
                    songs: externalOptions.songs,
                    label: externalOptions.label || '当前列表',
                };
                state.seedPickerDraft = [];
                if (currentTabBtn) currentTabBtn.classList.remove('hidden');
                const filterInp = document.getElementById('discover-seed-picker-current-filter');
                if (filterInp) filterInp.value = '';
                const tagsEl = document.getElementById('discover-seed-picker-current-tags');
                if (tagsEl) {
                    tagsEl.innerHTML = `
                        <span class="px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border border-cyan-500/30 text-[11px] font-semibold">${esc(state.seedPickerExternal.label)}</span>
                        <span class="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[11px] font-medium">共 ${externalOptions.songs.length} 首</span>`;
                }
                setSeedPickerTab('current');
            } else {
                if (currentTabBtn) currentTabBtn.classList.toggle('hidden', !(state.seedPickerExternal?.songs?.length));
                state.seedPickerDraft = state.radarMode === 'playlist'
                    ? [...state.customPlaylistSeeds]
                    : [...state.customSongSeeds];
                setSeedPickerTab(tab);
            }
            renderSeedPickerSelected();
            modal.classList.remove('hidden');
        }

        function closeSeedPicker() {
            document.getElementById('discover-seed-picker-modal')?.classList.add('hidden');
        }

        function toggleDraftSeed(idx) {
            const s = (state._seedPickerCandidates || [])[idx];
            if (!s) return;
            const k = trackExcludeKey(s);
            const existingIdx = state.seedPickerDraft.findIndex(x => trackExcludeKey(x) === k);
            if (existingIdx >= 0) {
                state.seedPickerDraft.splice(existingIdx, 1);
            } else {
                if (state.seedPickerDraft.length >= 5) {
                    window.showInfo?.('最多选择 5 首衍生种子');
                    return;
                }
                state.seedPickerDraft.push(s);
            }
            renderSeedPickerSelected();
            renderSeedPickerList();
        }

        function removeDraftSeed(idx) {
            state.seedPickerDraft.splice(idx, 1);
            renderSeedPickerSelected();
            renderSeedPickerList();
        }

        function clearSeedPicker() {
            state.seedPickerDraft = [];
            renderSeedPickerSelected();
            renderSeedPickerList();
        }

        function randomReplaceSeedPicker() {
            const pool = getSeedPickerCandidateList();
            if (!pool.length) {
                window.showInfo?.('当前列表暂无可抽样歌曲');
                return;
            }
            const shuffled = [...pool].sort(() => Math.random() - 0.5);
            state.seedPickerDraft = shuffled.slice(0, 5);
            renderSeedPickerSelected();
            renderSeedPickerList();
        }

        function randomFillSeedPicker() {
            const pool = getSeedPickerCandidateList();
            if (!pool.length) {
                window.showInfo?.('当前列表暂无可抽样歌曲');
                return;
            }
            const need = 5 - state.seedPickerDraft.length;
            if (need <= 0) {
                state.seedPickerDraft = pickRepresentativeSeeds(pool, 5);
            } else {
                const picked = pickRepresentativeSeeds(pool, 5);
                const seen = new Set(state.seedPickerDraft.map(trackExcludeKey));
                for (const s of picked) {
                    if (state.seedPickerDraft.length >= 5) break;
                    const k = trackExcludeKey(s);
                    if (!seen.has(k)) {
                        seen.add(k);
                        state.seedPickerDraft.push(s);
                    }
                }
            }
            renderSeedPickerSelected();
            renderSeedPickerList();
        }

        async function searchSeedPickerSongs() {
            const q = (document.getElementById('discover-seed-picker-search-input')?.value || '').trim();
            const src = document.getElementById('discover-seed-picker-search-src')?.value || 'all';
            if (!q) {
                window.showInfo?.('请输入要搜索的歌名或歌手');
                return;
            }
            state.seedPickerSearching = true;
            renderSeedPickerList();
            try {
                const apiBase = typeof window.API_BASE === 'string' ? window.API_BASE : '/api/music';
                const sources = src === 'all' ? ['tx', 'wy', 'kg', 'kw', 'mg'] : [src];
                const buckets = await Promise.all(sources.map(async (p) => {
                    try {
                        const r = await fetch(`${apiBase}/search?name=${encodeURIComponent(q)}&source=${p}&page=1&limit=15&type=song`, { headers: authHeaders() });
                        const d = await r.json();
                        const list = Array.isArray(d?.list) ? d.list : (Array.isArray(d) ? d : []);
                        return list.map(item => ({ ...item, source: item.source || p }));
                    } catch (_) {
                        return [];
                    }
                }));
                const merged = [];
                const seen = new Set();
                const maxLen = buckets.reduce((m, a) => Math.max(m, a.length), 0);
                for (let i = 0; i < maxLen; i++) {
                    for (const arr of buckets) {
                        const item = arr[i];
                        if (!item?.name) continue;
                        const k = `${item.source}:${item.songmid || item.id || item.name}`;
                        if (seen.has(k)) continue;
                        seen.add(k);
                        merged.push(item);
                    }
                }
                state.seedPickerSearchResults = merged;
            } catch (_) {
                window.showError?.('搜索歌曲失败');
                state.seedPickerSearchResults = [];
            } finally {
                state.seedPickerSearching = false;
                renderSeedPickerList();
            }
        }

        function useSeedPickerHistory(idx) {
            const item = getSeedHistory()[idx];
            if (!item) return;
            const inp = document.getElementById('discover-seed-picker-search-input');
            if (inp) inp.value = `${item.name}${item.singer ? ' ' + item.singer : ''}`.trim();
            void searchSeedPickerSongs();
        }

        function removeSeedHistory(idx) {
            const list = getSeedHistory();
            list.splice(idx, 1);
            try { localStorage.setItem(SEED_HISTORY_KEY, JSON.stringify(list)); } catch (_) { }
            renderRadarSeedHistory();
        }

        function clearSeedHistory() {
            try { localStorage.removeItem(SEED_HISTORY_KEY); } catch (_) { }
            renderRadarSeedHistory();
        }

        function confirmSeedPicker() {
            const picked = state.seedPickerDraft.slice(0, 5);
            if (!picked.length) {
                window.showInfo?.('请至少选择 1 首种子歌曲');
                return;
            }
            if (state.seedPickerTab !== 'current' && state.radarMode === 'playlist') {
                state.customPlaylistSeeds = picked;
                const pickerPl = document.getElementById('discover-seed-picker-pl-select')?.value;
                const mainPl = document.getElementById('discover-radar-playlist-select');
                if (pickerPl && mainPl) mainPl.value = pickerPl;
            } else {
                state.customSongSeeds = picked;
                setRadarMode('song');
                setRadarSongInputMode('tag');
                const inp = document.getElementById('discover-radar-song-input');
                if (inp) inp.value = '';
                renderRadarSongTags();
            }
            closeSeedPicker();
            if (state.subTab !== 'radar' && typeof window.DiscoverManager?.setSubTab === 'function') {
                window.DiscoverManager.setSubTab('radar');
            }
            renderRadarSeedsBar(picked);
            void generateRadar();
        }

        function openDiscoverWithSeed(song) {
            window.switchTab?.('discover');
            setSubTab('radar');
            const isLinkedSong = !!(song && (song.id || song.songId || song.songmid || song.source || song.img));
            const inp = document.getElementById('discover-radar-song-input');
            closeRadarSongDropdown();
            if (isLinkedSong) {
                state.customSongSeeds = [song];
                setRadarSongInputMode('tag');
                if (inp) inp.value = '';
            } else {
                state.customSongSeeds = [];
                setRadarSongInputMode('text');
                if (inp) inp.value = song?.name ? `${song.name}${song.singer ? ' - ' + song.singer : ''}` : '';
            }
            setRadarMode('song');
            renderRadarSongTags();
            renderRadarSeedsBar(state.customSongSeeds);
            void generateRadar();
        }

        return {
            renderRadarSongs,
            syncUserPlaylistSelect,
            generateRadar,
            loadMoreRadar,
            setRadarMode,
            setRadarSongInputMode,
            onRadarSongInputChange,
            onRadarSongKeydown,
            onRadarSongFocus,
            closeRadarSongDropdown,
            addRadarSongTag,
            onRadarPlaylistChange,
            randomizePlaylistSeeds,
            removeCustomSeed,
            clearCustomSeeds,
            useSeedHistory,
            useSeedPickerHistory,
            removeSeedHistory,
            clearSeedHistory,
            openSeedPicker,
            closeSeedPicker,
            setSeedPickerTab,
            toggleDraftSeed,
            removeDraftSeed,
            clearSeedPicker,
            randomFillSeedPicker,
            randomReplaceSeedPicker,
            searchSeedPickerSongs,
            confirmSeedPicker,
            renderSeedPickerList,
            openDiscoverWithSeed,
            dislikeRadarSong,
        };
    }

    return { create };
})();
