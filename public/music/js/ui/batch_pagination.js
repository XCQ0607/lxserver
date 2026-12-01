// Batch Selection and Deletion Functions
// Batch Selection and Deletion Functions
function handleBatchSelect(songId, isChecked) {
    const id = String(songId); // Force string ID
    if (isChecked) {
        window.selectedItems.add(id);
        // Cache song object if available in viewingPlaylist
        if (typeof viewingPlaylist !== 'undefined' && viewingPlaylist) {
            // Loose comparison just in case, though viewingPlaylist IDs should match render
            const song = window.viewingPlaylist.find(s => String(s.id) === id);
            if (song) window.selectedSongObjects.set(id, song);
        }
    } else {
        window.selectedItems.delete(id);
        window.selectedSongObjects.delete(id);
    }
    updateBatchToolbar();

    // Partial UI Update: Find rows and checkboxes with this song ID and update them
    // This handles both the grid row highlight and the checkbox state
    const elements = document.querySelectorAll(`[data-song-id="${id}"]`);
    elements.forEach(el => {
        if (el.classList.contains('grid')) {
            // It's a row
            if (isChecked) {
                el.classList.add('row-selected', 'ring-1', 'ring-emerald-500/30');
            } else {
                el.classList.remove('row-selected', 'ring-1', 'ring-emerald-500/30');
            }
        }
        if (el.classList.contains('batch-checkbox')) {
            // It's a checkbox
            el.checked = isChecked;
        }
    });
}

function refreshBatchUI() {
    // Check if song list detail is open
    const slDetail = document.getElementById('songlist-detail-view');
    const artistHeader = document.getElementById('artist-detail-header');
    const leaderboard = document.getElementById('view-leaderboard');
    if (leaderboard && !leaderboard.classList.contains('hidden')) {
        if (window.LeaderboardManager) window.LeaderboardManager.renderSongs();
    } else if (slDetail && !slDetail.classList.contains('hidden')) {
        if (window.SongListManager) window.SongListManager.renderDetail();
    } else if (artistHeader && !artistHeader.classList.contains('hidden')) {
        // Artist Detail Mode
        if (window.currentArtistSongsCache) {
            renderArtistSongsUI(window.currentArtistSongsCache);
        } else if (typeof loadArtistSongs === 'function' && window.currentArtistId) {
            loadArtistSongs(window.currentArtistId, window.currentArtistSource || 'wy', window.currentArtistOrder || 'hot');
        }
    } else {
        // Fallback to main renderResults (for search view)
        if (typeof renderResults === 'function' && window.viewingPlaylist) {
            renderResults(window.viewingPlaylist);
        }
    }
}

function toggleBatchMode() {
    window.batchMode = !window.batchMode;
    window.selectedItems.clear();
    window.selectedSongObjects.clear();

    refreshBatchUI();

    updateBatchToolbar();

    const toolbar = document.getElementById('batch-toolbar');
    if (toolbar) {
        toolbar.classList.toggle('hidden', !window.batchMode);
    }

    const slToolbar = document.getElementById('sl-batch-toolbar');
    if (slToolbar) {
        slToolbar.classList.toggle('hidden', !window.batchMode);
    }
}

function selectAllVisible() {
    let listToSelect = [];
    if (window.ListSearch && window.ListSearch.state.active && window.ListSearch.state.onlyShowMatches) {
        listToSelect = window.ListSearch.getDisplayList(window.viewingPlaylist).map(obj => obj.item);
    } else {
        listToSelect = window.viewingPlaylist;
    }

    listToSelect.forEach(item => {
        const id = String(item.id);
        window.selectedItems.add(id);
        window.selectedSongObjects.set(id, item);
    });

    refreshBatchUI();
    updateBatchToolbar();
}

function clearSelection() {
    window.selectedItems.clear();
    window.selectedSongObjects.clear();

    // updateBatchToolbar() 会被调用，这里也主动清零防遗漏
    const countEl = document.getElementById('batch-selected-count');
    const slCountEl = document.getElementById('sl-batch-selected-count');
    const lbCountEl = document.getElementById('lb-batch-selected-count');
    if (countEl) countEl.textContent = '0';
    if (slCountEl) slCountEl.textContent = '0';
    if (lbCountEl) lbCountEl.textContent = '0';

    // 重新渲染UI
    refreshBatchUI();
    updateBatchToolbar();
}

function exitBatchMode() {
    window.batchMode = false;
    clearSelection();

    const batchToolbar = document.getElementById('batch-toolbar');
    const slToolbar = document.getElementById('sl-batch-toolbar');
    const lbBatchToolbar = document.getElementById('lb-batch-toolbar');

    if (batchToolbar) batchToolbar.classList.add('hidden');
    if (slToolbar) slToolbar.classList.add('hidden');
    if (lbBatchToolbar) lbBatchToolbar.classList.add('hidden');

    // 恢复被隐藏的分页控件 (在排行榜中)
    const lbPagination = document.getElementById('lb-pagination');
    if (lbPagination) lbPagination.classList.remove('hidden');
}

function deselectAll() {
    clearSelection();
}

function updateBatchToolbar() {
    const size = window.selectedItems.size;

    // 搜索页计数
    const countEl = document.getElementById('batch-selected-count');
    if (countEl) countEl.textContent = size;

    // 歌单详情页计数
    const slCountEl = document.getElementById('sl-batch-selected-count');
    if (slCountEl) slCountEl.textContent = size;

    // 排行榜计数
    const lbCountEl = document.getElementById('lb-batch-selected-count');
    if (lbCountEl) lbCountEl.textContent = size;

    const deleteBtn = document.getElementById('batch-delete-btn');
    if (deleteBtn) {
        // Hide delete button in network search mode
        if (window.currentSearchScope === 'network') {
            deleteBtn.classList.add('hidden');
        } else {
            deleteBtn.classList.remove('hidden');
            const isDislike = typeof getCurrentActiveListId === 'function' && getCurrentActiveListId() === 'dislike_songs';
            deleteBtn.innerHTML = isDislike ? '<i class="fas fa-trash md:mr-1"></i><span class="hidden md:inline">批量取消</span>' : '<i class="fas fa-trash md:mr-1"></i><span class="hidden md:inline">批量删除</span>';
            deleteBtn.title = isDislike ? '批量取消' : '批量删除';
        }
    }
}

async function batchDeleteFromList() {
    const activeListId = typeof getCurrentActiveListId === 'function' ? getCurrentActiveListId() : null;
    const isDislike = activeListId === 'dislike_songs';

    if (window.selectedItems.size === 0) {
        showError(isDislike ? '请先选择要取消不喜欢的歌曲' : '请先选择要删除的歌曲');
        return;
    }

    if (!(await showSelect(isDislike ? '批量取消' : '批量删除', `确定要${isDislike ? '取消不喜欢' : '删除'}选中的 ${window.selectedItems.size} 首歌曲吗?`, { danger: true }))) {
        return;
    }

    // 公开列表删除需要管理员权限
    if (typeof requireAdminForOpenWrite === 'function') {
        if (!(await requireAdminForOpenWrite(isDislike ? '删除公开不喜欢列表中的歌曲' : '删除公开列表中的歌曲'))) return;
    }

    if (!activeListId || !currentListData) {
        showError('无法确定当前列表');
        return;
    }

    const idsToDelete = Array.from(window.selectedItems);

    if (activeListId === 'dislike_songs') {
        if (window.DislikeManager) {
            // [Fix] 先把要删除的歌曲对象收集好，避免循环中列表变动导致索引错乱
            const songsToRemove = Array.from(window.selectedSongObjects.values())
                .filter(s => idsToDelete.includes(String(s.id)));
            // 如果 selectedSongObjects 里没找到，兜底从 viewingPlaylist 中按 ID 查找
            if (songsToRemove.length === 0 && window.viewingPlaylist) {
                const idSet = new Set(idsToDelete);
                window.viewingPlaylist.forEach(s => {
                    if (idSet.has(String(s.id))) songsToRemove.push(s);
                });
            }
            let successCount = 0;
            for (const song of songsToRemove) {
                try {
                    await window.DislikeManager.removeSong(song);
                    successCount++;
                } catch (e) {
                    console.error('[Batch Dislike Remove] Failed for:', song.name, e);
                }
            }
            // [Fix] 一次性刷新 UI，而不是每首歌都触发重新渲染
            window.viewingPlaylist = window.DislikeManager.state.dislikeList || [];
            if (typeof renderResults === 'function') {
                renderResults(window.viewingPlaylist);
            }
            if (typeof refreshDislikeSidebarCount === 'function') {
                refreshDislikeSidebarCount();
            }
            if (typeof window.showToast === 'function' && successCount > 0) {
                window.showToast('success', `已批量取消 ${successCount} 首歌曲的不喜欢`);
            }
            if (typeof exitBatchMode === 'function') {
                exitBatchMode();
            }
        }
        return;
    }

    if (window.SyncManager.mode === 'local') {
        // Token authentication is sufficient; a saved plaintext password is not required.
        const authHeaders = getUserAuthHeaders();
        if (!authHeaders['x-user-token'] && !authHeaders['x-user-password']) {
            showError('请先登录本地账号');
            return;
        }

        try {
            await window.requestListSongRemoval(activeListId, idsToDelete);

            // Reload data from server
            const data = await window.SyncManager.sync();
            const oldUsername = currentListData ? currentListData.username : null;
            currentListData = data;
            if (oldUsername) currentListData.username = oldUsername; // Preserve username
            await window.ListStore.set(data).catch(e => console.error('[IDBStore] 保存失败:', e));
            renderMyLists(data);

            // Refresh current view
            handleListClick(activeListId, true, true);

            console.log('[Batch] 本地模式删除成功');

        } catch (e) {
            showError('批量删除失败: ' + e.message);
            console.error('[Batch] 删除错误:', e);
        }
    } else if (window.SyncManager.mode === 'remote') {
        // Remote mode: Modify cache, sync on next connection
        try {
            // Get current list
            const listToModify = getListById(activeListId);
            if (!listToModify) {
                throw new Error('找不到当前列表');
            }

            // Remove items from list
            const remainingItems = listToModify.filter(item => !idsToDelete.includes(item.id));
            setListById(activeListId, remainingItems);

            // Save to cache
            await window.ListStore.set(currentListData).catch(e => console.error('[IDBStore] 保存失败:', e));
            console.log('[Batch] WS模式:已修改缓存,下次连接时将同步');

            // If currently connected, push the change immediately
            if (window.SyncManager.client && window.SyncManager.client.isConnected) {
                try {
                    await pushDataChange();
                    console.log('[Batch] WS模式:实时推送成功');
                } catch (e) {
                    console.warn('[Batch] WS推送失败(将在下次连接时同步):', e);
                }
            }

            // Update UI
            renderMyLists(currentListData);
            handleListClick(activeListId, true, true);

        } catch (e) {
            showError('批量删除失败: ' + e.message);
            console.error('[Batch] WS删除错误:', e);
        }
    }

    // Clear selection and exit batch mode
    exitBatchMode();
}

// Helper: Get current active list ID
function getCurrentActiveListId() {
    // From UI context or currentSearchScope
    if (window.currentSearchScope === 'local_list') {
        // Should track which list is being viewed
        return window.currentViewingListId || null;
    }
    return null;
}

// Helper: Get list by ID
function getListById(listId) {
    if (!currentListData) return null;
    if (listId === 'default') return currentListData.defaultList;
    if (listId === 'love') return currentListData.loveList;
    const userList = currentListData.userList.find(l => l.id === listId);
    return userList ? userList.list : null;
}

// Helper: Set list by ID
function setListById(listId, newList) {
    if (!currentListData) return;
    if (listId === 'default') currentListData.defaultList = newList;
    else if (listId === 'love') currentListData.loveList = newList;
    else {
        const userList = currentListData.userList.find(l => l.id === listId);
        if (userList) userList.list = newList;
    }
}

// Pagination Functions
function scrollToSearchResultsTop() {
    const container = document.getElementById('search-results');
    if (container) {
        container.scrollTo({ top: 0, behavior: 'smooth' });
    }
}

function updatePaginationInfo(start, end, total, current, totalPages) {
    const pagedNetwork = typeof isPagedNetworkResult === 'function' && isPagedNetworkResult(window.viewingPlaylist);
    const showAll = typeof settings !== 'undefined' && settings && settings.itemsPerPage === 'all';
    const infoEl = document.getElementById('pagination-info');
    if (infoEl) {
        if (total === 0) {
            infoEl.textContent = '无结果';
        } else if (showAll) {
            infoEl.textContent = `已加载 ${total} ${pagedNetwork ? '首' : '条'}（全部显示）`;
        } else {
            // 显示 第 X / 共 Y 页 (Z 条)
            infoEl.textContent = pagedNetwork ? `第 ${current || 1} / 已加载 ${totalPages || 1} 页 (${total} 首)` : `第 ${current || 1} /  ${totalPages || 1} 页 (${total} 条)`;
        }
    }

    // 更新跳转输入框的状态
    const jumpInput = document.getElementById('jump-page-input');
    if (jumpInput) {
        const pageNum = current || 1;
        jumpInput.max = totalPages || 1;
        // 只有当输入框未获得焦点时才强制更新值，避免干扰用户输入
        if (document.activeElement !== jumpInput) {
            jumpInput.value = pageNum;
        }
    }

    const pageNum = current || 1;
    const pageCount = totalPages || 1;
    const isNetwork = window.currentSearchScope === 'network';
    const firstBtn = document.getElementById('search-btn-first');
    const prevBtn = document.getElementById('search-btn-prev');
    const jumpContainer = document.getElementById('page-jump-container');
    const nextBtn = document.getElementById('search-btn-next');
    const lastBtn = document.getElementById('search-btn-last');
    // 歌手/专辑搜索还能向后端追加下一页，下一页按钮要一直可用；歌曲搜索已一次取回，末页就禁用
    const canLoadSongs = pagedNetwork && window.networkSongSearch.state.providers.some(p => !p.done);
    const busy = pagedNetwork && (window.networkSongSearch.state.loading || window.networkSongSearch.navigating);
    const canAppendFromServer = isNetwork && (window.serverPagedSearch !== false || canLoadSongs);

    if (showAll) {
        if (firstBtn) firstBtn.classList?.add('hidden');
        if (prevBtn) prevBtn.classList?.add('hidden');
        if (jumpContainer) jumpContainer.classList?.add('hidden');
        if (lastBtn) lastBtn.classList?.add('hidden');
        if (nextBtn) {
            if (!isNetwork) {
                nextBtn.classList?.add('hidden');
            } else {
                nextBtn.classList?.remove('hidden');
                nextBtn.disabled = busy || !canAppendFromServer;
                nextBtn.innerHTML = busy
                    ? '<i class="fas fa-spinner fa-spin text-[10px]"></i><span>正在加载…</span>'
                    : canAppendFromServer
                        ? '<span>加载更多</span><i class="fas fa-chevron-down text-[10px]"></i>'
                        : '<span>已加载全部可用结果</span>';
            }
        }
        return;
    }

    if (firstBtn) {
        firstBtn.classList?.remove('hidden');
        firstBtn.disabled = pageNum <= 1;
    }
    if (prevBtn) {
        prevBtn.classList?.remove('hidden');
        prevBtn.disabled = pageNum <= 1;
    }
    if (jumpContainer) jumpContainer.classList?.remove('hidden');
    if (nextBtn) {
        nextBtn.classList?.remove('hidden');
        nextBtn.innerHTML = '<span class="hidden sm:inline">下一页</span><i class="fas fa-chevron-right text-[10px]"></i>';
        nextBtn.disabled = busy || (pageNum >= pageCount && !canAppendFromServer);
    }
    if (lastBtn) {
        lastBtn.classList?.remove('hidden');
        lastBtn.disabled = pageNum >= pageCount;
        lastBtn.title = pagedNetwork ? '已加载结果的末页' : '末页';
    }
}

function goToResultPage(page) {
    currentPage = page;
    window.currentPage = page;
    if (window.savedNetworkSearchState && window.currentSearchScope === 'network') {
        window.savedNetworkSearchState.page = page;
    }
    renderResults(window.viewingPlaylist);
    scrollToSearchResultsTop();
}

function firstPage() {
    if (currentPage !== 1) goToResultPage(1);
}

function lastPage() {
    const totalItems = window.viewingPlaylist ? window.viewingPlaylist.length : 0;
    const itemsPerPage = settings.itemsPerPage === 'all' ? totalItems : parseInt(settings.itemsPerPage);
    const totalPages = Math.max(1, Math.ceil((totalItems || 1) / (itemsPerPage || 1)));
    if (typeof isPagedNetworkResult === 'function' && isPagedNetworkResult(window.viewingPlaylist)) return window.goToNetworkResultPage(totalPages);
    if (currentPage !== totalPages) goToResultPage(totalPages);
}

async function nextPage() {
    if (typeof isPagedNetworkResult === 'function' && isPagedNetworkResult(window.viewingPlaylist)) return window.goToNetworkResultPage(currentPage + 1);
    const totalItems = window.viewingPlaylist ? window.viewingPlaylist.length : 0;
    const itemsPerPage = settings.itemsPerPage === 'all' ? totalItems : parseInt(settings.itemsPerPage);
    const totalPages = Math.ceil((totalItems || 1) / (itemsPerPage || 1));

    if (currentPage < totalPages) {
        currentPage++;
        renderResults(window.viewingPlaylist);
        scrollToSearchResultsTop();
    } else if (window.currentSearchScope === 'network' && window.serverPagedSearch !== false) {
        // 只有歌手/专辑这类「一次一页」的搜索才需要向后端追加；歌曲搜索的数据已一次性取回
        const btn = document.getElementById('search-btn-next');
        const oldHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> 加载中...';
            btn.disabled = true;
        }

        const showAll = typeof settings !== 'undefined' && settings && settings.itemsPerPage === 'all';
        const resultsEl = document.getElementById('search-results');
        const prevScrollTop = resultsEl ? resultsEl.scrollTop : 0;

        try {
            if (!showAll) {
                // 翻页时也让列表回到顶端，虽然是追加模式，但因为是用户主动点击下一页，体感上是进入新内容
                scrollToSearchResultsTop();
            }

            const nextNetPage = (window.currentNetworkPage || 1) + 1;
            await window.doSearch(nextNetPage, true);
            if (showAll && resultsEl) {
                resultsEl.scrollTop = prevScrollTop;
            }
        } finally {
            if (btn && !showAll) {
                btn.innerHTML = oldHtml;
                btn.disabled = false;
            }
        }
    }
}

function prevPage() {
    if (currentPage > 1) {
        goToResultPage(currentPage - 1);
    }
}

function jumpToPage() {
    const input = document.getElementById('jump-page-input');
    if (!input) return;
    let page = parseInt(input.value);

    const totalItems = window.viewingPlaylist ? window.viewingPlaylist.length : 0;
    const itemsPerPage = settings.itemsPerPage === 'all' ? totalItems : parseInt(settings.itemsPerPage);
    const totalPages = Math.ceil((totalItems || 1) / (itemsPerPage || 1));

    if (typeof isPagedNetworkResult === 'function' && isPagedNetworkResult(window.viewingPlaylist)) {
        const canLoad = window.networkSongSearch.state.providers.some(p => !p.done);
        return window.goToNetworkResultPage(Math.min(Math.max(1, page || 1), Math.max(1, totalPages + (canLoad ? 1 : 0))));
    }

    if (isNaN(page) || page < 1) page = 1;
    if (page > totalPages) page = totalPages;

    if (page !== currentPage) {
        currentPage = page;
        renderResults(window.viewingPlaylist);
        scrollToSearchResultsTop();
    }
    input.value = page;
}

// Settings: Items Per Page
function changeItemsPerPage(value) {
    const val = value === 'all' ? 'all' : parseInt(value);
    if (typeof window.updateSetting === 'function') {
        window.updateSetting('itemsPerPage', val);
    } else {
        settings.itemsPerPage = val;
        localStorage.setItem('lx_settings', JSON.stringify(settings));
    }
    currentPage = 1; // Reset to first page
    if (window.ListSearch) {
        window.ListSearch.config.itemsPerPage = val === 'all' ? 999999 : val;
    }

    const activeView = (function () {
        if (document.getElementById('songlist-detail-view') && !document.getElementById('songlist-detail-view').classList.contains('hidden')) return 'collection';
        if (document.getElementById('view-songlist') && !document.getElementById('view-songlist').classList.contains('hidden')) return 'songlist';
        if (document.getElementById('view-leaderboard') && !document.getElementById('view-leaderboard').classList.contains('hidden')) return 'leaderboard';
        return 'search';
    })();

    if (activeView === 'leaderboard' && window.LeaderboardManager) {
        window.LeaderboardManager.resetLocalPage();
        window.LeaderboardManager.renderSongs();
    } else if (activeView === 'collection' && window.SongListManager) {
        window.SongListManager.renderCurrentList();
    } else if (activeView === 'songlist' && window.SongListManager) {
        const searchInput = document.getElementById('songlist-search-input');
        if (searchInput && searchInput.value.trim()) {
            window.SongListManager.search(1);
        }
    } else if (window.viewingPlaylist || typeof viewingPlaylist !== 'undefined') {
        renderResults(window.viewingPlaylist || viewingPlaylist);
    }
}

// Load settings from localStorage
function loadSettings() {
    const saved = localStorage.getItem('lx_settings');
    if (saved) {
        try {
            settings = JSON.parse(saved);
        } catch (e) {
            console.error('Failed to load settings:', e);
        }
    }
}


async function handleBatchCollect() {
    const selectedCount = window.selectedItems.size;
    if (selectedCount === 0) {
        if (typeof showInfo === 'function') showInfo('请先选择歌曲');
        else alert('请先选择歌曲');
        return;
    }

    const musicInfos = Array.from(window.selectedSongObjects.values());

    // 复用 app.js 中的歌单选择弹窗
    if (typeof openPlaylistAddModal === 'function') {
        openPlaylistAddModal(musicInfos);
    } else {
        showError('收藏组件未就绪');
    }
}

// Export functions to window
window.handleBatchSelect = handleBatchSelect;
window.toggleBatchMode = toggleBatchMode;
window.selectAllVisible = selectAllVisible;
window.clearSelection = clearSelection;
window.exitBatchMode = exitBatchMode;
window.deselectAll = deselectAll;
window.batchDeleteFromList = batchDeleteFromList;
window.handleBatchCollect = handleBatchCollect;
// goToPage belongs to app.js, which loads after this module.
window.nextPage = nextPage;
window.prevPage = prevPage;
window.jumpToPage = jumpToPage;
window.changeItemsPerPage = changeItemsPerPage;
