/**
 * Leaderboard Manager for LX Music Web
 * 排行榜功能模块 — 风格与 SongListManager 保持一致
 */

window.LeaderboardManager = (function () {
    const API_BASE = '/api/music/leaderboard';

    let state = {
        source: 'wy',
        boards: [],          // 当前来源的榜单列表
        pinnedBoards: [],    // 用户固定的榜单列表 (持久化在 data.json)
        tempBoard: null,     // 从发现页跳转来的非默认列表临时条目
        pendingJump: null,   // 跨 Tab 跳转时的待选中目标
        currentBangid: null, // 当前选中榜单 bangid
        currentBoardName: '',
        songs: [],           // 当前榜单歌曲列表
        page: 1,             // 后端页码
        localPage: 1,        // 前端渲染页码
        total: 0,
        limit: 100,          // 后端一页加载数量限制
        loading: false,
    };

    let initialized = false;

    function authHeaders(extra = {}) {
        const base = typeof window.getUserAuthHeaders === 'function' ? window.getUserAuthHeaders() : {};
        return { ...base, ...extra };
    }

    function escAttr(str) {
        return String(str ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    }

    function escHtml(str) {
        if (typeof window.escapeHtmlText === 'function') return window.escapeHtmlText(str);
        return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // ==================== 初始化 ====================

    function init() {
        if (initialized) return;
        initialized = true;

        // 预加载 dislike 规则，供歌曲行的「不喜欢」按钮判定显示状态
        if (window.DislikeManager) window.DislikeManager.load();

        // 若通过 openBoard 触发初始化，优先使用跳转目标平台
        if (state.pendingJump && state.pendingJump.source) {
            state.source = state.pendingJump.source;
        } else {
            const cachedSource = localStorage.getItem('lb-source-select');
            state.source = cachedSource || 'wy';
        }

        // 同步 source select 的值
        const sel = document.getElementById('lb-source-select');
        if (sel) sel.value = state.source;
        loadPinnedBoards();
        loadBoards(state.source);
    }

    // ==================== 数据加载 ====================

    async function loadPinnedBoards() {
        try {
            const res = await fetch(`${API_BASE}/pins`, { headers: authHeaders() });
            if (!res.ok) return;
            const data = await res.json();
            if (data.success && Array.isArray(data.list)) {
                state.pinnedBoards = data.list;
                renderBoards(state.boards);
            }
        } catch (e) {
            console.warn('[Leaderboard] loadPinnedBoards failed:', e);
        }
    }

    async function togglePin(bangid, name, source) {
        const targetSource = String(source || state.source);
        const targetId = String(bangid || '');
        if (!targetSource || !targetId) return;
        try {
            const res = await fetch(`${API_BASE}/pin`, {
                method: 'POST',
                headers: authHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({ source: targetSource, bangid: targetId, name: name || targetId }),
            });
            if (res.status === 401) {
                window.showToast?.('error', '请先登录后再固定榜单');
                return;
            }
            const data = await res.json();
            if (!res.ok || !data.success) throw new Error(data.message || '操作失败');
            state.pinnedBoards = Array.isArray(data.list) ? data.list : [];
            if (data.pinned && state.tempBoard && state.tempBoard.source === targetSource && String(state.tempBoard.bangid) === targetId) {
                state.tempBoard = null;
            }
            renderBoards(state.boards);
            window.showToast?.('success', data.pinned ? '已固定到榜单顶部' : '已取消固定');
        } catch (e) {
            console.error('[Leaderboard] togglePin failed:', e);
            window.showToast?.('error', e.message || '固定榜单失败');
        }
    }

    function activateTargetBoard(source, bangid, name) {
        const targetId = String(bangid || '');
        const inDefault = (state.boards || []).find(b => String(b.bangid) === targetId);
        const inPinned = (state.pinnedBoards || []).find(p => p.source === source && String(p.bangid) === targetId);
        const resolvedName = name || inPinned?.name || inDefault?.name || targetId;
        if (!inDefault && !inPinned) {
            state.tempBoard = { source, bangid: targetId, name: resolvedName };
        } else {
            state.tempBoard = null;
        }
        renderBoards(state.boards);
        selectBoard(targetId, resolvedName);
        setTimeout(() => {
            document.getElementById(`lb-board-${targetId}`)?.scrollIntoView({ block: 'nearest' });
        }, 50);
    }

    function openBoard(source, bangid, name) {
        const targetSource = String(source || 'wy');
        const targetId = String(bangid || '');
        if (!targetId) return;
        const targetName = String(name || targetId);

        if (!initialized) {
            state.pendingJump = { source: targetSource, bangid: targetId, name: targetName };
            localStorage.setItem('lb-source-select', targetSource);
            init();
            return;
        }

        if (targetSource !== state.source) {
            state.source = targetSource;
            localStorage.setItem('lb-source-select', targetSource);
            const sel = document.getElementById('lb-source-select');
            if (sel) sel.value = targetSource;
            state.pendingJump = { source: targetSource, bangid: targetId, name: targetName };
            state.tempBoard = null;
            updateBoardTitle(targetName);
            loadBoards(targetSource);
            return;
        }

        activateTargetBoard(targetSource, targetId, targetName);
    }

    async function loadBoards(source) {
        state.source = source;
        state.boards = [];
        state.currentBangid = null;
        state.songs = [];
        state.localPage = 1;
        renderBoards([]);
        renderSongs([]);
        showBoardsLoading(true);

        try {
            const res = await fetch(`${API_BASE}/boards?source=${source}`);
            const data = await res.json();
            if (data.error) throw new Error(data.error);
            state.boards = data.list || [];

            if (state.pendingJump && state.pendingJump.source === source) {
                const jump = state.pendingJump;
                state.pendingJump = null;
                activateTargetBoard(jump.source, jump.bangid, jump.name);
            } else {
                state.tempBoard = null;
                renderBoards(state.boards);
                const pinnedForSource = (state.pinnedBoards || []).filter(p => p.source === source);
                if (pinnedForSource.length > 0) {
                    selectBoard(pinnedForSource[0].bangid, pinnedForSource[0].name);
                } else if (state.boards.length > 0) {
                    selectBoard(state.boards[0].bangid, state.boards[0].name);
                }
            }
        } catch (e) {
            console.error('[Leaderboard] loadBoards failed:', e);
            document.getElementById('lb-boards-list').innerHTML = typeof window.renderErrorState === 'function'
                ? window.renderErrorState({
                    title: '获取榜单列表失败',
                    subtitle: '请检查网络连接或稍后重试',
                    retryOnClick: 'window.LeaderboardManager.retryBoards()',
                    wrapperClass: 'py-10 px-3'
                })
                : `<div class="p-4 text-red-500 text-sm">加载失败: ${e.message}</div>`;
        } finally {
            showBoardsLoading(false);
        }
    }

    async function loadSongs(bangid, source, page = 1) {
        state.loading = true;
        state.page = page;

        const container = document.getElementById('lb-songs-list');
        if (page === 1) {
            state.localPage = 1;
            container.innerHTML = `
                <div class="flex items-center justify-center py-20">
                    <i class="fas fa-spinner fa-spin text-4xl text-emerald-500"></i>
                </div>`;
        }

        try {
            const url = `${API_BASE}/list?source=${source}&bangid=${encodeURIComponent(bangid)}&page=${page}`;
            const res = await fetch(url);
            const data = await res.json();
            if (data.error) throw new Error(data.error);

            if (page === 1) {
                state.songs = (data.list || []).map((song, idx) => {
                    if (!song.id || song.id === 'undefined') {
                        song.id = song.songmid || song.songId || song.hash || song.copyrightId || song.mid || `lb_${bangid}_${idx}`;
                    }
                    return song;
                });
            } else {
                const newSongs = (data.list || []).map((song, idx) => {
                    if (!song.id || song.id === 'undefined') {
                        song.id = song.songmid || song.songId || song.hash || song.copyrightId || song.mid || `lb_${bangid}_${state.songs.length + idx}`;
                    }
                    return song;
                });
                state.songs = [...state.songs, ...newSongs];
            }

            state.total = data.total || state.songs.length;
            state.limit = data.limit || 100;

            // 同步 viewingPlaylist 供批量操作全局函数使用
            window.viewingPlaylist = state.songs;

            // 初始化/复位搜索
            if (page === 1 && window.ListSearch) {
                window.ListSearch.init('leaderboard', {
                    renderCallback: () => {
                        renderSongs(state.songs);
                        renderPagination();
                    },
                    getCurrentPage: () => state.localPage,
                    paginationCallback: (targetPage, targetSongIndex) => {
                        state.localPage = targetPage;
                        renderSongs(state.songs);
                        renderPagination();
                        setTimeout(() => {
                            if (window.ListSearch) window.ListSearch.scrollToMatch(targetSongIndex);
                        }, 50);
                    },
                    getList: () => state.songs
                });
            }

            renderSongs(state.songs);
            renderPagination();
        } catch (e) {
            console.error('[Leaderboard] loadSongs failed:', e);
            container.innerHTML = typeof window.renderErrorState === 'function'
                ? window.renderErrorState({
                    title: '获取排行榜失败',
                    subtitle: '请检查网络连接或稍后重试',
                    retryOnClick: 'window.LeaderboardManager.retrySongs()',
                    wrapperClass: 'py-16'
                })
                : `<div class="text-center text-red-500 p-10">加载失败: ${e.message}</div>`;
        } finally {
            state.loading = false;
        }
    }

    // ==================== 渲染 ====================

    function renderBoards(boards) {
        const container = document.getElementById('lb-boards-list');
        if (!container) return;

        const pinnedList = (state.pinnedBoards || []).filter(p => p.source === state.source);
        const pinnedIds = new Set(pinnedList.map(p => String(p.bangid)));
        const defaultList = (boards || []).filter(b => !pinnedIds.has(String(b.bangid)));
        const tempItem = (state.tempBoard && state.tempBoard.source === state.source
            && !pinnedIds.has(String(state.tempBoard.bangid))
            && !(boards || []).some(b => String(b.bangid) === String(state.tempBoard.bangid)))
            ? state.tempBoard
            : null;

        const regularList = tempItem ? [tempItem, ...defaultList] : defaultList;

        if (pinnedList.length === 0 && regularList.length === 0) {
            container.innerHTML = '<div class="p-4 text-center t-text-muted text-sm">暂无榜单</div>';
            return;
        }

        const renderItem = (board, indexLabel, isPinned, isTemp = false) => {
            const bid = String(board.bangid);
            const isActive = String(state.currentBangid) === bid;
            return `
            <div id="lb-board-${escHtml(bid)}"
                onclick="window.LeaderboardManager.selectBoard('${escAttr(bid)}', '${escAttr(board.name)}')"
                class="lb-board-item flex items-center gap-1.5 px-2.5 py-2 rounded-lg cursor-pointer transition-all duration-200 group ${isActive ? 'active-option' : 'hover:t-bg-panel t-text-muted'}">
                <span class="text-xs font-mono w-5 text-center flex-shrink-0 ${isPinned ? 'text-emerald-500 font-bold' : (typeof indexLabel === 'number' && indexLabel <= 3 ? 'text-emerald-600 dark:text-emerald-500 font-bold' : 't-text-muted')}">${indexLabel}</span>
                <span class="text-sm font-medium truncate flex-1 ${isActive ? '' : 't-text-main group-hover:t-text-main'}" title="${escHtml(board.name)}">${escHtml(board.name)}</span>
                ${isTemp ? '<span class="text-[9px] px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-500 flex-shrink-0">新</span>' : ''}
                <button type="button"
                    onclick="event.stopPropagation(); window.LeaderboardManager.togglePin('${escAttr(bid)}', '${escAttr(board.name)}', '${escAttr(state.source)}')"
                    title="${isPinned ? '取消固定' : '固定到最上方'}"
                    class="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-opacity flex-shrink-0 ${isPinned ? 'text-emerald-500 opacity-100' : 't-text-muted opacity-60 sm:opacity-0 group-hover:opacity-100 hover:text-emerald-500'}">
                    <i class="fas fa-thumbtack text-[11px] ${isPinned ? '' : 'rotate-45'}"></i>
                </button>
            </div>`;
        };

        let html = '';
        if (pinnedList.length > 0) {
            html += pinnedList.map((b) => renderItem(b, '<i class="fas fa-thumbtack text-[10px]"></i>', true, false)).join('');
            if (regularList.length > 0) {
                html += `
                <div class="my-1.5 px-2 flex items-center gap-1.5 text-[10px] t-text-muted select-none opacity-75">
                    <span>——</span>
                    <span class="flex-1 border-t border-dashed t-border-main"></span>
                    <span>默认榜单</span>
                    <span class="flex-1 border-t border-dashed t-border-main"></span>
                    <span>——</span>
                </div>`;
            }
        }
        html += regularList.map((b, i) => {
            const isTemp = !!(tempItem && String(b.bangid) === String(tempItem.bangid));
            const num = isTemp ? '·' : (tempItem ? i : i + 1);
            return renderItem(b, num, false, isTemp);
        }).join('');

        container.innerHTML = html;
    }

    function renderSongs(songs) {
        const container = document.getElementById('lb-songs-list');
        if (!container) return;

        if (!songs || songs.length === 0) {
            container.innerHTML = state.currentBangid
                ? '<div class="flex items-center justify-center py-20 t-text-muted"><i class="fas fa-music text-4xl mb-3 opacity-30"></i><p class="mt-3">暂无歌曲</p></div>'
                : '<div class="flex items-center justify-center py-20 t-text-muted"><i class="fas fa-chart-bar text-4xl mb-3 opacity-30"></i><p class="mt-3">请从左侧选择一个榜单</p></div>';
            return;
        }

        const displayList = window.ListSearch && window.ListSearch.state && window.ListSearch.state.active && window.ListSearch.state.id === 'leaderboard'
            ? window.ListSearch.getDisplayList(songs)
            : songs.map((item, idx) => ({ item, originalIndex: idx }));

        const itemsPerPage = typeof settings !== 'undefined' ? (settings.itemsPerPage === 'all' ? displayList.length : parseInt(settings.itemsPerPage)) : 20;
        const totalItems = displayList.length;
        const totalPages = Math.ceil(totalItems / (itemsPerPage || 20)) || 1;

        if (state.localPage > totalPages) state.localPage = totalPages || 1;
        if (state.localPage < 1) state.localPage = 1;

        const startIndex = (state.localPage - 1) * itemsPerPage;
        const endIndex = Math.min(startIndex + itemsPerPage, totalItems);
        const pageList = displayList.slice(startIndex, endIndex);

        container.innerHTML = pageList.map(({ item: song, originalIndex: index }) => {
            const isSelected = window.selectedItems && window.selectedItems.has(String(song.id));
            const isMatched = window.ListSearch && window.ListSearch.isMatched(index);
            const isCurrentMatch = window.ListSearch && window.ListSearch.isCurrentMatch(index);

            const isDisliked = Boolean(window.DislikeManager && window.DislikeManager.isDisliked(song));

            let rowClass = 'flex items-center gap-2 sm:grid sm:grid-cols-12 md:gap-4 px-2.5 sm:px-3 py-2 sm:py-2.5 rounded-xl hover:t-bg-panel group transition-colors cursor-pointer border border-transparent ';
            if (isDisliked) rowClass += 'opacity-40 grayscale hover:opacity-80 transition-opacity ';
            if (isCurrentMatch) rowClass += 'search-current ';
            else if (isMatched) rowClass += 'search-match ';
            if (isSelected) rowClass += 'row-selected ring-1 ring-emerald-500/30 ';

            const rank = index + 1;
            const rankClass = rank <= 3 ? 'text-emerald-600 dark:text-emerald-500 font-black text-base' : 'text-gray-400 font-mono text-xs';

            const imgUrl = window.getImgUrl ? window.getImgUrl(song) : (song.img || song.albumImg || '/music/assets/logo.svg');

            return `
            <div id="lb-row-${index}" class="${rowClass}" data-song-id="${String(song.id)}"
                 onclick="window.LeaderboardManager.handleRowClick(${index})">
                <!-- 序号 -->
                <div class="w-5 flex-shrink-0 sm:w-auto sm:col-span-1 text-center flex items-center justify-center">
                    ${window.batchMode ? `
                        <input type="checkbox"
                               class="batch-checkbox w-4 h-4 text-emerald-600 rounded"
                               data-song-id="${String(song.id)}"
                               ${isSelected ? 'checked' : ''}
                               onclick="event.stopPropagation(); handleBatchSelect('${String(song.id)}', this.checked);">
                    ` : `<span class="${rankClass}">${rank}</span>`}
                </div>
                <!-- 封面 + 歌名 -->
                <div class="flex-1 min-w-0 sm:col-span-5 md:col-span-4 lg:col-span-4 flex items-center gap-2.5 sm:gap-3 pr-1 sm:pr-2">
                    <div class="w-11 h-11 sm:w-10 sm:h-10 md:w-12 md:h-12 flex-shrink-0 relative rounded-lg overflow-hidden shadow-sm border t-border-main group-hover:shadow-md transition-all group-hover:scale-105 duration-300">
                        <img data-src="${imgUrl}" src="${window.CoverPlaceholder?.buildSvg ? window.CoverPlaceholder.buildSvg({ title: song.name, width: 120, height: 120, compact: true }) : '/music/assets/logo.svg'}"
                             alt="${String(song.name || '').replace(/"/g, '&quot;')}"
                             data-fallback-title="${String(song.name || '').replace(/"/g, '&quot;')}"
                             data-fallback-w="120" data-fallback-h="120" data-fallback-compact="1"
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
                            ${window.getSourceTag ? window.getSourceTag(song.source || state.source) : ''}
                            ${window.getQualityTags ? window.getQualityTags(song) : ''}
                            <span class="flex-shrink-0 inline-flex items-center" data-server-badge="${window.ServerFileState ? window.ServerFileState.songKey(song) : ''}"></span>
                        </div>
                    </div>
                </div>
                <!-- 歌手 -->
                <div class="hidden sm:flex sm:col-span-3 md:col-span-3 lg:col-span-2 items-center text-xs md:text-sm t-text-muted overflow-hidden min-w-0">
                    ${window.createMarqueeHtml ? window.createMarqueeHtml(song.singer) : `<span class="truncate">${song.singer || '--'}</span>`}
                </div>
                <!-- 专辑 -->
                <div class="hidden lg:flex lg:col-span-2 items-center text-xs md:text-sm t-text-muted overflow-hidden min-w-0" title="${window.getSongAlbumName ? window.getSongAlbumName(song) : (song.albumName || (typeof song.album === 'string' ? song.album : (song.album?.name || '')))}">
                    ${(() => {
                        const alb = (window.getSongAlbumName ? window.getSongAlbumName(song) : (song.albumName || (typeof song.album === 'string' ? song.album : (song.album?.name || '')))) || '-';
                        return window.createMarqueeHtml ? window.createMarqueeHtml(alb) : `<span class="truncate">${alb}</span>`;
                    })()}
                </div>
                <!-- 时长 -->
                <div class="hidden md:flex md:col-span-2 lg:col-span-1 items-center justify-center text-xs md:text-sm font-mono t-text-muted min-w-0 text-center">
                    ${song.interval || '--:--'}
                </div>
                <!-- 操作 -->
                <div class="song-row-actions flex-shrink-0 sm:col-span-3 md:col-span-2 lg:col-span-2 flex items-center justify-end gap-0 sm:gap-1 opacity-100 sm:opacity-0 group-hover:opacity-100 transition-opacity" data-lb-actions-index="${index}">
                    <button class="hidden sm:inline-flex p-0.5 sm:p-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 rounded-lg text-emerald-600 dark:text-emerald-400 transition-colors items-center justify-center"
                            title="播放"
                            onclick="event.stopPropagation(); window.LeaderboardManager.playSong(${index})">
                        <i class="fas fa-play w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                    </button>
                    <button class="p-0.5 sm:p-1.5 hover:bg-blue-50 dark:hover:bg-blue-500/15 rounded-lg text-blue-600 dark:text-blue-400 transition-colors inline-flex items-center justify-center"
                            title="下载"
                            onclick="event.stopPropagation(); downloadSong(${JSON.stringify(song).replace(/"/g, '&quot;')})">
                        <i class="fas fa-download w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                    </button>
                    <button class="p-0.5 sm:p-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 rounded-lg text-emerald-500 transition-colors inline-flex items-center justify-center"
                            title="添加到歌单"
                            onclick="event.stopPropagation(); window.LeaderboardManager.addSongToPlaylist(${index})">
                        <i class="fas fa-plus w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                    </button>
                    <button class="p-0.5 sm:p-1.5 hover:bg-red-50 dark:hover:bg-red-500/15 rounded-lg ${(window.DislikeManager && window.DislikeManager.isDisliked(song)) ? 'text-red-500' : 'text-gray-400'} transition-colors inline-flex items-center justify-center"
                            title="${(window.DislikeManager && window.DislikeManager.isDisliked(song)) ? '取消不喜欢' : '不喜欢'}"
                            onclick="event.stopPropagation(); window.LeaderboardManager.dislikeSong(${index})">
                        <i class="fas fa-thumbs-down w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                    </button>
                </div>
            </div>
            `;
        }).join('');

        if (typeof window.lazyLoadImages === 'function') window.lazyLoadImages();
        if (typeof window.applyMarqueeChecks === 'function') window.applyMarqueeChecks();
        container.querySelectorAll('[data-lb-actions-index]').forEach(actions => {
            const song = state.songs[Number(actions.dataset.lbActionsIndex)];
            if (song && typeof window.createSongQueueActionsMenu === 'function') {
                actions.appendChild(window.createSongQueueActionsMenu(song, { actionsContainer: actions, includeRating: true }));
            }
        });
        window.ServerFileState?.paintBadges(container);
        window.SongMvManager?.hydrateContainer(container);
    }

    function renderPagination() {
        const firstBtn = document.getElementById('lb-btn-first');
        const prevBtn = document.getElementById('lb-btn-prev');
        const nextBtn = document.getElementById('lb-btn-next');
        const lastBtn = document.getElementById('lb-btn-last');
        const info = document.getElementById('lb-page-info');

        const displayList = window.ListSearch && window.ListSearch.state && window.ListSearch.state.active && window.ListSearch.state.id === 'leaderboard'
            ? window.ListSearch.getDisplayList(state.songs)
            : state.songs.map((item, idx) => ({ item, originalIndex: idx }));

        const itemsPerPage = typeof settings !== 'undefined' ? (settings.itemsPerPage === 'all' ? displayList.length : parseInt(settings.itemsPerPage)) : 20;
        const totalItems = displayList.length;
        const loadedPages = Math.ceil(totalItems / (itemsPerPage || 20)) || 1;
        const totalPages = Math.max(loadedPages, Math.ceil((state.total || totalItems) / (itemsPerPage || 20)) || 1);

        if (firstBtn) firstBtn.disabled = state.localPage <= 1;
        if (prevBtn) prevBtn.disabled = state.localPage <= 1;
        if (nextBtn) {
            // 当本地页数超出，且已经无法再次从后端拿到新数据时，才禁用“下一页”
            const canLoadMore = state.songs.length >= state.limit * state.page;
            nextBtn.disabled = state.localPage >= totalPages && !canLoadMore;
        }
        if (lastBtn) lastBtn.disabled = state.localPage >= totalPages;
        if (info) info.innerText = `第 ${state.localPage} 页 / 共 ${totalPages} 页`;
    }

    function showBoardsLoading(show) {
        const el = document.getElementById('lb-boards-loading');
        if (el) el.classList.toggle('hidden', !show);
    }

    function updateBoardActiveState(bangid) {
        document.querySelectorAll('.lb-board-item').forEach(el => {
            el.classList.remove('active-option');
            el.classList.add('hover:t-bg-panel', 't-text-muted');
        });
        const target = document.getElementById(`lb-board-${bangid}`);
        if (target) {
            target.classList.add('active-option');
            target.classList.remove('hover:t-bg-panel', 't-text-muted');
        }
    }

    function updateBoardTitle(name) {
        const el = document.getElementById('lb-board-title');
        if (el) el.innerText = name || '';
        const countEl = document.getElementById('lb-song-count');
        if (countEl) countEl.innerText = '';
    }

    function updateSongCountAfterLoad() {
        const countEl = document.getElementById('lb-song-count');
        if (countEl) countEl.innerText = `· ${state.songs.length} 首`;
    }

    // ==================== 提取的核心方法 ====================

    function selectBoard(bangid, name) {
        state.currentBangid = bangid;
        state.currentBoardName = name;
        state.page = 1;
        state.localPage = 1;
        state.songs = [];
        updateBoardActiveState(bangid);
        updateBoardTitle(name);
        if (window.ListSearch) window.ListSearch.resetState();
        loadSongs(bangid, state.source, 1).then(() => updateSongCountAfterLoad());
    }

    function playSong(index) {
        const displayList = window.ListSearch && window.ListSearch.state && window.ListSearch.state.active && window.ListSearch.state.id === 'leaderboard'
            ? window.ListSearch.getDisplayList(state.songs).map(item => item.item)
            : state.songs;

        const song = displayList[index];
        if (!song) return;

        if (typeof window.updatePlaylist === 'function') {
            const listWithSource = displayList.map(s => ({ ...s, source: s.source || state.source }));
            window.updatePlaylist(listWithSource, index, 'leaderboard', true);
        }
    }

    function playAll() {
        if (state.songs.length === 0) return;
        if (typeof window.updatePlaylist === 'function') {
            const listWithSource = state.songs.map(s => ({ ...s, source: s.source || state.source }));
            window.updatePlaylist(listWithSource, 0, 'leaderboard', false);
        }
    }

    function changePage(delta) {
        if (state.loading) return;

        const displayList = window.ListSearch && window.ListSearch.state && window.ListSearch.state.active && window.ListSearch.state.id === 'leaderboard'
            ? window.ListSearch.getDisplayList(state.songs)
            : state.songs.map((item, idx) => ({ item, originalIndex: idx }));

        const itemsPerPage = typeof settings !== 'undefined' ? (settings.itemsPerPage === 'all' ? displayList.length : parseInt(settings.itemsPerPage)) : 20;
        const totalItems = displayList.length;
        const totalPages = Math.ceil(totalItems / (itemsPerPage || 20)) || 1;

        const nextLocal = state.localPage + delta;

        if (delta > 0 && nextLocal > totalPages) {
            // 需要向后端加载更多
            const canLoadMore = state.songs.length >= state.limit * state.page;
            if (canLoadMore) {
                loadSongs(state.currentBangid, state.source, state.page + 1).then(() => {
                    state.localPage++; // 加载完后，本地页码加1
                    renderSongs(state.songs); // 刷新视图
                    renderPagination();       // 刷新底部页码标示
                    updateSongCountAfterLoad();
                    document.getElementById('lb-songs-container') && document.getElementById('lb-songs-container').scrollTo({ top: 0, behavior: 'smooth' });
                });
            }
        } else if (nextLocal >= 1 && nextLocal <= totalPages) {
            // 本地直接翻页面
            state.localPage = nextLocal;
            renderSongs(state.songs);
            renderPagination();
            document.getElementById('lb-songs-container') && document.getElementById('lb-songs-container').scrollTo({ top: 0, behavior: 'smooth' });
        }
    }

    async function goToBoundary(boundary) {
        if (state.loading || !state.songs.length) return;
        if (boundary === 'first') {
            state.localPage = 1;
        } else {
            const expectedTotal = Math.max(state.total || 0, state.songs.length);
            const requiredBackendPages = Math.max(1, Math.ceil(expectedTotal / (state.limit || expectedTotal || 1)));
            for (let page = state.page + 1; page <= requiredBackendPages; page++) {
                await loadSongs(state.currentBangid, state.source, page);
            }
            const displayList = window.ListSearch && window.ListSearch.state && window.ListSearch.state.active && window.ListSearch.state.id === 'leaderboard'
                ? window.ListSearch.getDisplayList(state.songs)
                : state.songs;
            const itemsPerPage = typeof settings !== 'undefined'
                ? (settings.itemsPerPage === 'all' ? displayList.length : parseInt(settings.itemsPerPage))
                : 20;
            state.localPage = Math.max(1, Math.ceil(displayList.length / (itemsPerPage || 20)));
        }
        renderSongs(state.songs);
        renderPagination();
        document.getElementById('lb-songs-container')?.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function changeSource() {
        const sel = document.getElementById('lb-source-select');
        if (!sel) return;
        state.source = sel.value;

        // 保存到缓存
        localStorage.setItem('lb-source-select', state.source);

        state.currentBangid = null;
        state.currentBoardName = '';
        state.songs = [];
        state.page = 1;
        updateBoardTitle('');
        loadBoards(state.source);
    }

    function handleRowClick(index) {
        if (window.batchMode) {
            const song = state.songs[index];
            if (!song) return;
            const id = String(song.id);
            const isChecked = !window.selectedItems.has(id);
            window.handleBatchSelect(id, isChecked);
        } else {
            playSong(index);
        }
    }

    function addSongToPlaylist(index) {
        const song = state.songs[index];
        if (!song || typeof window.openPlaylistAddModalForSongObject !== 'function') return;
        window.openPlaylistAddModalForSongObject({
            ...song,
            source: song.source || state.source
        });
    }


    // ==================== 公共方法 ====================

    return {
        get initialized() { return initialized; },

        init,
        changeSource,
        selectBoard,
        openBoard,
        togglePin,
        playSong,
        playAll,
        changePage,
        handleRowClick,
        addSongToPlaylist,
        goToBoundary,

        renderSongs: function () {
            renderSongs(state.songs);
            renderPagination();
        },

        /**
         * 切换某首歌的「不喜欢」状态。
         * 走 /api/music/dislike，与 Subsonic 评分联动共用同一份规则。
         */
        rateSong: function (index) { const song = state.songs[index]; if (song) window.RatingManager?.open(song); },
        dislikeSong: async function (index) {
            const song = state.songs[index];
            if (!song) return;
            const songObj = {
                ...song,
                source: song.source || state.source
            };
            if (typeof toggleDislikeSong === 'function') {
                await toggleDislikeSong(songObj);
                this.renderSongs();
            } else if (window.DislikeManager) {
                try {
                    const nowDisliked = await window.DislikeManager.toggleSong(songObj);
                    this.renderSongs();
                    if (typeof window.showToast === 'function') {
                        window.showToast('success', nowDisliked ? '已加入不喜欢' : '已移出不喜欢');
                    }
                } catch (e) {
                    console.error('[Leaderboard] dislike failed:', e);
                    if (typeof window.showToast === 'function') {
                        window.showToast('error', e.message || '操作失败');
                    }
                }
            }
        },

        resetLocalPage: function () {
            state.localPage = 1;
        },

        getCurrentList: function () {
            return state.songs;
        },

        getCurrentSource: function () {
            return state.source;
        },

        retryBoards: function () {
            loadBoards(state.source);
        },

        retrySongs: function () {
            if (state.currentBangid) {
                loadSongs(state.currentBangid, state.source, state.page);
            } else {
                loadBoards(state.source);
            }
        },
    };
})();

// ==================== 全局代理 ====================
function changeLeaderboardSource() { window.LeaderboardManager.changeSource(); }
function leaderboardChangePage(delta) { window.LeaderboardManager.changePage(delta); }
function playAllLeaderboard() { window.LeaderboardManager.playAll(); }

// ==================== 排行榜批量操作与搜索 ====================
function toggleLbBatchMode() {
    window.batchMode = !window.batchMode;
    const toolbar = document.getElementById('lb-batch-toolbar');

    // 隐藏其他干扰元素
    const prevNextBtn = document.getElementById('lb-pagination');

    if (window.batchMode) {
        toolbar.classList.remove('hidden');
        if (prevNextBtn) prevNextBtn.classList.add('hidden');
    } else {
        toolbar.classList.add('hidden');
        if (prevNextBtn) prevNextBtn.classList.remove('hidden');
        window.selectedItems.clear(); // 退出时清空选择
        document.getElementById('lb-batch-selected-count').innerText = '0';
    }
    window.LeaderboardManager.renderSongs();
}

function lbSelectAll() {
    if (!window.batchMode || !window.LeaderboardManager) return;

    const allSongs = window.LeaderboardManager.getCurrentList();
    if (!allSongs || allSongs.length === 0) return;

    // --- 逻辑对齐：当开启“仅显示匹配项”过滤时，全选应仅针对匹配项 ---
    let songsToOperate = allSongs;
    if (window.ListSearch && window.ListSearch.state.active &&
        window.ListSearch.state.id === 'leaderboard' && window.ListSearch.state.onlyShowMatches) {
        songsToOperate = window.ListSearch.getDisplayList(allSongs).map(obj => obj.item);
    }

    let isAllSelected = true;
    for (const song of songsToOperate) {
        if (!window.selectedItems.has(String(song.id))) {
            isAllSelected = false;
            break;
        }
    }

    if (isAllSelected) {
        songsToOperate.forEach(song => window.handleBatchSelect(String(song.id), false));
    } else {
        songsToOperate.forEach(song => window.handleBatchSelect(String(song.id), true));
    }
}

function lbToggleListSearch() {
    if (window.ListSearch) {
        window.ListSearch.toggleBar();
    }
}

// ==================== 手机端侧边栏切换 ====================
function toggleLbSidebar(force) {
    const sidebar = document.getElementById('lb-sidebar');
    const overlay = document.getElementById('lb-sidebar-overlay');
    if (!sidebar || !overlay) return;

    const isHidden = sidebar.classList.contains('-translate-x-full');
    const show = force !== undefined ? force : isHidden;

    if (show) {
        sidebar.classList.remove('-translate-x-full');
        overlay.classList.remove('hidden');
        setTimeout(() => {
            overlay.classList.add('opacity-100');
        }, 10);
    } else {
        sidebar.classList.add('-translate-x-full');
        overlay.classList.remove('opacity-100');
        setTimeout(() => {
            overlay.classList.add('hidden');
        }, 300);
    }
}
