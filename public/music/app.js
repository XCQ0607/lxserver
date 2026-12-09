/*
 * Copyright 2026 xcq0607 (https://github.com/xcq0607)
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

function checkForUpdates() {
    if (window.LxNotification && window.LxNotification.checkUpdates) {
        window.LxNotification.checkUpdates(true);
    } else {
        showinfo('通知服务未就绪，请稍后重试');
    }
}

const API_BASE = '/api/music';
let currentPage = 1;
window.currentPage = 1;
let currentSearch = { name: '', source: 'kw' };
let currentPlaylist = [];
let currentIndex = -1;
let preSelectedNextIndex = null; // 预先选定的下一首索引 (用于确保随机模式下的预读一致性)
let queuedNextSongs = []; // 通过「下一首播放」显式插队的歌曲引用队列 (按播放先后顺序)
let randomPlayedSongs = new Set(); // 当前随机轮次中已播放过的歌曲引用集合
let randomPlayHistory = []; // 随机模式下已播放过的歌曲引用栈 (用于上一首回溯)
window.viewingPlaylist = []; // Currently displayed list in UI
let currentPlayingScope = 'network'; // Scope for active playback
window.currentSearchScope = 'network'; // 'network', 'local_list', 'local_all' - Scope for UI view
let currentPlayingSong = null; // Track currently playing song independently of view
const DEFAULT_DOCUMENT_TITLE = document.title || 'LX Music Web';
window.batchCollectSongs = null; // Store songs for batch collection modal
window.playlistAddTargetSong = null; // Explicit single-song target from any song list
const audio = window.LXPlayback || document.getElementById('audio-player');
if (audio) {
    audio.setAttribute('playsinline', '');
    audio.setAttribute('webkit-playsinline', '');
    audio.preservesPitch = true;
    if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;
    if ('mozPreservesPitch' in audio) audio.mozPreservesPitch = true;
}
let currentPlaybackRate = 1.0;
let localPlaybackRateBeforeCast = null;
window.addEventListener('lx-cast-route', event => {
    if (event.detail.active) {
        localPlaybackRateBeforeCast = currentPlaybackRate;
        currentPlaybackRate = 1;
    } else if (localPlaybackRateBeforeCast !== null) {
        currentPlaybackRate = localPlaybackRateBeforeCast;
        localPlaybackRateBeforeCast = null;
    }
    if (lyricPlayer) {
        lyricPlayer.setPlaybackRate(currentPlaybackRate);
        if (!audio.paused) lyricPlayer.play(audio.currentTime * 1000);
    }
    updatePlaybackRateUI();
});
window.addEventListener('lx-cast-track', event => {
    if (!event.detail) return;
    currentPlayingSong = event.detail;
    window.currentPlayingSong = currentPlayingSong;
    const index = currentPlaylist.findIndex(song => song.id === currentPlayingSong.id);
    if (index >= 0) currentIndex = index;
    window.DiscoverManager?.onQueueTrackPlay?.(currentPlayingSong, index, currentPlaylist);
    updatePlayerInfo(currentPlayingSong, null);
    updateMediaSessionMetadata(currentPlayingSong);
});

// Initialize Unified Search for Global (Favorites/Search)
window.goToPage = function (page) {
    if (isPagedNetworkResult(window.viewingPlaylist)) return window.goToNetworkResultPage(page);
    currentPage = page;
    window.currentPage = page;
    // 歌曲搜索的结果已一次性取回，跳页只需本地重渲染；歌手/专辑仍要向后端追加
    if (window.serverPagedSearch === false && typeof goToResultPage === 'function') {
        goToResultPage(page);
        return;
    }
    if (typeof doSearch === 'function') doSearch(page);
};

function getSongAlbumName(song) {
    if (!song) return '';
    if (typeof song.albumName === 'string' && song.albumName.trim()) return song.albumName.trim();
    if (typeof song.album === 'string' && song.album.trim()) return song.album.trim();
    if (song.album && typeof song.album.name === 'string' && song.album.name.trim()) return song.album.name.trim();
    if (song.meta) {
        if (typeof song.meta.albumName === 'string' && song.meta.albumName.trim()) return song.meta.albumName.trim();
        if (typeof song.meta.album === 'string' && song.meta.album.trim()) return song.meta.album.trim();
        if (song.meta.album && typeof song.meta.album.name === 'string' && song.meta.album.name.trim()) return song.meta.album.name.trim();
    }
    return '';
}
window.getSongAlbumName = getSongAlbumName;

function initGlobalListSearch() {
    if (window.ListSearch) {
        window.ListSearch.init('global', {
            renderCallback: () => renderResults(window.viewingPlaylist),
            paginationCallback: (page, index) => {
                window.goToPage(page);
                setTimeout(() => window.ListSearch.scrollToMatch(index), 300);
            },
            getList: () => window.viewingPlaylist,
            itemsPerPage: settings.itemsPerPage === 'all' ? 999999 : parseInt(settings.itemsPerPage)
        });
    }
}

document.addEventListener('DOMContentLoaded', () => {
    initGlobalListSearch();
    if (window.DislikeManager) window.DislikeManager.load();
});

// Settings & Batch Selection
const DEFAULT_SETTINGS = {
    itemsPerPage: 20, // Default 20 items per page, can be 'all'
    defaultEntry: 'favorites', // 默认入口: 'search' | 'discover' | 'songlist' | 'leaderboard' | 'favorites' | 'localmusic'
    preferredQuality: 'flac', // 默认音质偏好
    enablePublicSources: true, // 是否显示公开源
    enableProxyPlayback: false, // 播放音乐代理
    enableProxyDownload: false, // 下载音乐代理
    enableAutoProxy: true, // 自动代理
    enableCustomProxy: false, // 是否启用自定义代理
    customProxyUrl: '', // 自定义代理URL模板，使用 {url} 作为原始URL占位符
    enableOnlyDownloadMode: true, // 仅下载模式
    downloadConcurrency: 3, // 缓存并发量 (1-5)
    localDownloadPlaybackMode: 'web', // 下载列表本地任务播放方式: 'web' | 'potplayer' | 'vlc' | 'iina'
    hotSearchLimit: 20, // 热搜显示数量
    lyricFontSize: 1.25, // 歌词字体大小 (rem)
    lyricFontFamily: '', // 词字体
    switchPlaylistOnSearchPlay: true, // 播放搜索歌曲时切换歌单 (默认开启)
    mergeAggregatedSearch: true, // 聚合搜索合并各平台的同一首歌 (默认开启)
    mergeSourcePriority: ['kw', 'kg', 'tx', 'wy', 'mg'], // 聚合搜索主平台显示优先级
    switchPlaylistOnSongListPlay: true, // 播放歌单/排行榜歌曲时切换歌单 (默认开启)
    discoverSongSources: ['kg', 'tx', 'wy', 'qishui'], // 发现页新歌推荐来源
    discoverPlaylistSources: ['tx', 'wy', 'kg', 'kw', 'qishui'], // 发现页歌单推荐来源
    discoverAlbumSources: ['wy', 'tx'], // 发现页新碟推荐来源
    discoverSceneSources: ['qishui', 'tx'], // 发现页场景电台来源
    discoverArtistSources: ['wy', 'tx', 'kg', 'kw'], // 发现页歌手来源
    discoverMvSources: ['wy', 'kw'], // 发现页 MV 来源
    discoverToplistSources: ['wy', 'tx'], // 发现页榜单速览来源
    discoverPodcastSources: ['wy', 'kg'], // 发现页精选播客来源
    discoverAppleCountry: 'cn', // Apple Music 榜单/新歌地区
    discoverExtraModules: ['podcasts', 'private', 'artists', 'mvs', 'toplists'], // 发现页扩展模块开关
    discoverAutoConvert: true, // 汽水音乐等无直链音源自动跨平台匹配可播音源
    discoverConvertOrder: ['tx', 'wy', 'kw', 'kg', 'mg'], // 发现页同源转换平台优先级
    autoFilterDislikedSongs: true, // 播放列表自动剔除不喜欢歌曲 (默认开启)
    autoResume: true, // 自动恢复进度 (默认开启)
    showSidebarSongInfo: false, // 展示侧边栏封面
    showTitleSongInfo: true, // 播放器有歌曲时标题栏显示歌曲与歌手 (默认开启)
    showTitleLyric: false, // 播放时标题栏显示当前歌词 (默认关闭)
    enableCrossfade: false, // 音频淡入淡出 (默认关闭，保持原声动态范围与稳定音量)
    keepScreenAwake: true, // 保持屏幕唤醒设置
    enableKeyboardShortcuts: true, // 按键快捷方式 (默认开启)
    showLyricTranslation: true, // 显示歌词翻译
    showLyricRoma: false, // 显示歌词罗马音
    swapLyricTransRoma: false, // 交换翻译与罗马音位置
    autoCompactPlaybar: true, // 自动精简控制栏 (默认开启)
    enableAutoSwitchSource: true, // 自动尝试换源 (默认开启)
    enableAutoSwitchApiSource: true, // 自动解析换源 (默认开启)
    enableAutoSkipOnError: true, // 失败自动下一曲 (默认开启)
    enableAutoDegradeQuality: true, // 自动降低音质 (默认开启)
    playbackErrorPriority: 'platform,quality,next', // 播放失败处理优先级
    enablePreloader: true, // 预读机制 (默认开启)
    disablePreloadSkip: true, // 预读失败仍在正式播放时重试
    enableSmtcLyric: true, // SMTC 歌词显示 (默认开启)
    // Visualizer Settings (Refactored)
    showFooterVisualizer: true,
    iosAdaptiveVisualizer: true, // iOS 设备自适应 (默认开启)
    footerVisualizerStyle: 'bars',
    showDetailVisualizer: false,
    detailVisualizerStyle: 'pulse',
    visualizerOpacity: 0.5,
    visualizerGlobalStyle: 'blocks',
    vuMeterTheme: 'study-nocturne',
    // Cache Settings
    enableServerCache: true, // 开启服务器缓存
    preferLocalLyrics: true, // 先读取服务器 music/cache/自定义曲库的 LRC
    enableServerLyricCache: true, // 开启服务器歌词文件缓存
    embedLyricToFile: true, // 下载时将歌词嵌入文件（标签+.lrc）
    serverCacheLocation: 'root', // 缓存位置: 'data' (synced) or 'root' (local)
    serverCacheNamingPattern: 'simple', // 缓存命名规则: standard | simple
    enableRemaster: false, // 启用下载目录歌曲洗版
    enableLyricCache: true,
    enableSongUrlCache: true,
    enableLyricGlow: true, // 歌词荧光效果 (默认开启)
    enablePersistentToken: false, // 启用持久化 Token 验证
    playerBackground: 'blur', // 播放页背景: 'blur', 'solid', 'dark'
    playerDynamicEffect: 'none', // 播放页动态效果: 'none','aurora','icons','bubbles','cosmos','waves'
    saveAccountSettingsToFile: true, // 同步账号设置到文件 (默认开启)
    autoUpdateNetworkList: false, // 自动更新网络歌单 (默认关闭)
    networkListAutoCheckInterval: '6h', // 网络歌单自动检测间隔
    favoriteSidebarOrder: [], // 我的收藏侧边栏子项排序
    preferServerCache: true, // 优先播放缓存歌曲 (默认开启)
    remoteSyncUrl: '', // 远程同步地址
    remoteSyncCode: '', // 远程同步连接码
    enableClientModeSync: false, // 客户端模式: 每次登陆本地账户都会模拟客户端向远程服务器发起同步请求
    lastRemoteSyncMode: 'merge_remote_local', // 上次使用的远程同步模式
    deduplicatePlaylistByQuality: true, // 同 ID 歌曲仅加入最高音质 (默认开启)
};

function normalizeDownloadConcurrency(value) {
    const parsed = parseInt(value, 10);
    if (!Number.isFinite(parsed)) return DEFAULT_SETTINGS.downloadConcurrency;
    return Math.min(5, Math.max(1, parsed));
}

function normalizeStoredSettings(nextSettings) {
    if (!nextSettings || typeof nextSettings !== 'object') return nextSettings;
    delete nextSettings.remasterRetryManifest;
    nextSettings.enableCrossfade = false;
    nextSettings.disablePreloadSkip = true;
    if (nextSettings.downloadConcurrency !== undefined) {
        nextSettings.downloadConcurrency = normalizeDownloadConcurrency(nextSettings.downloadConcurrency);
    }
    const validPatterns = ['standard', 'simple', 'singer_name_quality_album', 'singer_name', 'name_singer'];
    nextSettings.serverCacheNamingPattern = validPatterns.includes(nextSettings.serverCacheNamingPattern)
        ? nextSettings.serverCacheNamingPattern
        : 'simple';
    const vuThemes = ['study-nocturne', 'study-heritage', 'study-atelier', 'study-riviera', 'study-cobalt'];
    if (!vuThemes.includes(nextSettings.vuMeterTheme)) {
        nextSettings.vuMeterTheme = 'study-nocturne';
    }
    return nextSettings;
}

let settings = { ...DEFAULT_SETTINGS };

// 歌词原始数据，用于设置切换时重新渲染
let currentRawLrc = '';
let currentRawTlrc = '';
let currentRawRlrc = '';
let currentRawKlrc = ''; // 逐词歌词 (klyric/lxlyric)
let lastLyricSongId = null; // 追踪上次加载歌词的歌曲ID

let currentRecoveryState = null; // 播放失败自动恢复状态管理
let currentPlaybackErrorHandler = null; // 当前音频地址的错误恢复监听器
let currentPlaybackAbortController = null; // 当前播放请求的 URL 解析取消控制器
let shouldAutoRecoverPlayback = false;
let playbackRecoveryTriggeredForRequestId = 0;

let lastAudioDeviceChangeTime = 0;
let lastKnownAudioDevices = null;

async function setupAudioDeviceChangeListener() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) return;

    const handleDeviceChange = async () => {
        const now = Date.now();
        let deviceRemoved = false;
        let deviceAdded = false;
        try {
            if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
                const currentDevices = await navigator.mediaDevices.enumerateDevices();
                const currentAudioDevices = currentDevices.filter(d => d.kind === 'audiooutput' || d.kind === 'audioinput');
                if (lastKnownAudioDevices) {
                    if (currentAudioDevices.length < lastKnownAudioDevices.length) {
                        deviceRemoved = true;
                    } else if (currentAudioDevices.length > lastKnownAudioDevices.length) {
                        deviceAdded = true;
                    }
                }
                lastKnownAudioDevices = currentAudioDevices;
            }
        } catch (e) { }

        // 如果是新插入耳机/连接新设备，允许正常播放，不视为拔出断开
        if (deviceAdded) {
            console.log('[Audio] Audio device added (e.g. earphone connected). Keeping current playback state.');
            return;
        }

        // 当耳机/蓝牙断开时（设备减少），系统一般会自动暂停音频。
        // 为杜绝外放尴尬，若确认设备减少，或者设备减少期间处于恢复标记中，立即主动停播并记录时间戳
        if (deviceRemoved) {
            lastAudioDeviceChangeTime = now;
            console.log('[Audio] Audio device removed (e.g. earphone disconnected). Halting playback to prevent speaker blast.');
            shouldAutoRecoverPlayback = false;
            try {
                if (audio) audio.pause();
            } catch (e) { }
            if (typeof setPlayerStatus === 'function') setPlayerStatus('', false);
            if (typeof updatePlayButton === 'function') updatePlayButton(false);
            if ('mediaSession' in navigator) {
                navigator.mediaSession.playbackState = 'paused';
            }
            if (typeof lyricPlayer !== 'undefined' && lyricPlayer && typeof lyricPlayer.pause === 'function') {
                lyricPlayer.pause();
            }
        }
    };

    try {
        if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
            const devices = await navigator.mediaDevices.enumerateDevices();
            lastKnownAudioDevices = devices.filter(d => d.kind === 'audiooutput' || d.kind === 'audioinput');
        }
    } catch (e) { }

    if (typeof navigator.mediaDevices.addEventListener === 'function') {
        navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
    } else if ('ondevicechange' in navigator.mediaDevices) {
        navigator.mediaDevices.ondevicechange = handleDeviceChange;
    }
}

try {
    setupAudioDeviceChangeListener();
} catch (e) {
    console.warn('[Audio] Failed to setup audio device change listener:', e);
}

let isServerReconnecting = false;
let serverReconnectTimer = null;
let serverReconnectAbortCtrl = null;
let playbackStallDetectionTimer = null;
let lastKnownPlaybackTime = 0;

async function checkServerOnline() {
    for (let attempt = 0; attempt < 2; attempt++) {
        let tid;
        try {
            const controller = new AbortController();
            tid = setTimeout(() => controller.abort(), 5000);
            const res = await fetch('/api/music/auth/verify?t=' + Date.now(), {
                method: 'GET',
                cache: 'no-store',
                signal: controller.signal
            });
            return res.ok || res.status === 401 || res.status === 403;
        } catch (e) {
            if (attempt === 0) await new Promise(r => setTimeout(r, 300));
        } finally {
            clearTimeout(tid);
        }
    }
    return false;
}

async function reconnectServerAndResume(targetSong, resumeTime, targetQuality, targetIndex) {
    if (isServerReconnecting) return;
    isServerReconnecting = true;
    const startCounter = loadingRequestCounter;
    const targetSongId = cleanSongData(targetSong)?.id;
    console.log('[ServerReconnect] 启动服务端断线重连守护:', targetSong?.name, '断点位置:', resumeTime);

    setPlayerStatus('服务端连接中断，正在等待重连...', null, true);
    if (window.showToast) {
        window.showToast('info', '与服务器连接断开，正在尝试自动重连并恢复播放...', 4000);
    }

    if (serverReconnectTimer) {
        clearTimeout(serverReconnectTimer);
        serverReconnectTimer = null;
    }

    let retryCount = 0;
    const maxRetries = 150; // 最多尝试约 5-6 分钟

    const poll = async () => {
        if (!isServerReconnecting) return;
        if (loadingRequestCounter !== startCounter || (currentPlayingSong && cleanSongData(currentPlayingSong)?.id !== targetSongId)) {
            console.log('[ServerReconnect] 用户已切换歌曲，终止旧歌曲重连任务');
            isServerReconnecting = false;
            return;
        }

        retryCount++;
        const isOnline = await checkServerOnline();

        if (!isServerReconnecting) return;
        if (loadingRequestCounter !== startCounter || (currentPlayingSong && cleanSongData(currentPlayingSong)?.id !== targetSongId)) {
            console.log('[ServerReconnect] 用户已切换歌曲，终止旧歌曲重连任务');
            isServerReconnecting = false;
            return;
        }

        if (isOnline) {
            console.log('[ServerReconnect] 服务端已恢复在线！耗费尝试次数:', retryCount);
            isServerReconnecting = false;
            if (serverReconnectTimer) {
                clearTimeout(serverReconnectTimer);
                serverReconnectTimer = null;
            }

            // 若在断线重连期间或近期发生了音频设备变更（例如耳机拔出），保持暂停状态，防止外放
            if (Date.now() - lastAudioDeviceChangeTime < 4000) {
                console.log('[ServerReconnect] 检测到音频设备变动（如耳机断开），恢复已在线但不自动外放');
                setPlayerStatus('服务器已连接（已暂停）');
                updatePlayButton(false);
                return;
            }

            setPlayerStatus('服务器已连接，正在恢复播放...', null, true);
            if (window.showToast) {
                window.showToast('success', '服务器已重新上线，正在无缝恢复播放...', 3000);
            }

            // 保存恢复位置
            if (resumeTime > 0) {
                window._resumeInfo = {
                    time: resumeTime,
                    song: targetSong
                };
            }

            // 重新解析该歌曲并自动继续播放
            try {
                if (targetSong) {
                    await playSong(targetSong, targetIndex >= 0 ? targetIndex : currentIndex, targetQuality || currentQuality, false, true);
                }
            } catch (err) {
                console.error('[ServerReconnect] 恢复播放异常:', err);
            }
            return;
        }

        if (retryCount >= maxRetries) {
            isServerReconnecting = false;
            setPlayerStatus('重连超时');
            if (window.showToast) {
                window.showToast('error', '服务器重连超时，请检查服务状态', 4000);
            }
            return;
        }

        // 指数/平滑退避间隔: 前 5 次每 1.5 秒，之后每 2.5 秒
        const delay = retryCount < 5 ? 1500 : 2500;
        serverReconnectTimer = setTimeout(poll, delay);
    };

    poll();
}

function handleUnexpectedPlaybackPause() {
    const requestId = currentRecoveryState?.thisRequestId;
    const startCounter = loadingRequestCounter;
    if (!shouldAutoRecoverPlayback || !requestId || audio.ended || !audio.src) return false;
    if (playbackRecoveryTriggeredForRequestId === requestId) return false;

    // 1. 如果最近发生了音频设备变更（如耳机拔出、蓝牙断开，通常在 3.5 秒内），
    // 属于系统意图暂停以避免外放，绝对不能触发自动恢复，必须保持暂停状态！
    if (Date.now() - lastAudioDeviceChangeTime < 3500) {
        console.log('[Audio] Playback paused shortly after audio device change. Suppressing auto-recovery.');
        shouldAutoRecoverPlayback = false;
        return false;
    }

    // 记录暂停瞬间的断点位置
    const savedTime = Math.max(audio.currentTime || 0, lastKnownPlaybackTime || 0);

    shouldAutoRecoverPlayback = false;
    playbackRecoveryTriggeredForRequestId = requestId;
    if (currentPlaybackErrorHandler && typeof audio.removeEventListener === 'function') {
        audio.removeEventListener('error', currentPlaybackErrorHandler);
        // 暂停期间不恢复播放；保留当前歌曲的回调，供用户继续播放时重新挂载。
    }

    // 探测服务器是否掉线
    void (async () => {
        const isOnline = await checkServerOnline();
        if (currentRecoveryState?.thisRequestId !== requestId || loadingRequestCounter !== startCounter) return;
        if (!isOnline && currentPlayingSong) {
            reconnectServerAndResume(currentPlayingSong, savedTime, currentQuality, currentIndex);
            return;
        }

        // 如果服务器完全在线，且音频既没有触发 error 也没有处于卡顿超时，
        // 说明这是正常的用户/系统暂停（例如耳机拔出、锁屏暂停、蓝牙按键暂停、来电打断等），
        // 绝不能在服务器正常在线时误以为“链接异常”而重新调用 runRecoveryFlow 外放音乐！
        console.log('[Audio] Clean external/system pause detected while server is online. Preserving paused state.');
    })();

    return true;
}

// 从 localStorage 加载设置
try {
    const saved = localStorage.getItem('lx_settings');
    if (saved) {
        settings = normalizeStoredSettings({ ...settings, ...JSON.parse(saved) });
    }
} catch (e) {
    console.error('[Settings] 加载设置失败:', e);
}
window.settings = settings; // 显式挂载到 window
window.networkListUpdateMap = new Set();
let networkListAutoCheckTimer = null;
let networkListAutoCheckPeriod = null;

function escapeHtmlText(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;'
    })[ch]);
}

function parseNetworkListAutoCheckInterval(value) {
    const minIntervalMs = 30 * 1000;
    if (value === undefined || value === null) return 0;
    const raw = String(value).trim().toLowerCase();
    if (raw === '' || raw === '0' || raw === 'off' || raw === 'none' || raw === 'disable') return 0;

    // 支持复合时间字符串，如 1d6h30m, 2h30m, 1d12h, 45m, 6h 等
    const regex = /(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/g;
    let match;
    let totalMs = 0;
    let matchCount = 0;

    while ((match = regex.exec(raw)) !== null) {
        matchCount++;
        const count = parseFloat(match[1]);
        const unit = match[2];
        if (!Number.isFinite(count) || count < 0) return null;
        switch (unit) {
            case 'ms': totalMs += count; break;
            case 's': totalMs += count * 1000; break;
            case 'm': totalMs += count * 60 * 1000; break;
            case 'h': totalMs += count * 60 * 60 * 1000; break;
            case 'd': totalMs += count * 24 * 60 * 60 * 1000; break;
        }
    }

    // 如果匹配不到任何单位但纯是正数字，默认按小时算
    if (matchCount === 0) {
        if (/^\d+(\.\d+)?$/.test(raw)) {
            totalMs = parseFloat(raw) * 60 * 60 * 1000;
        } else {
            return null;
        }
    }

    return Math.max(totalMs, minIntervalMs);
}

function parseCompoundParts(value) {
    const raw = String(value || '6h').trim().toLowerCase();
    let days = 0;
    let hours = 0;
    let minutes = 0;

    const regex = /(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/g;
    let match;
    let matchedAny = false;
    while ((match = regex.exec(raw)) !== null) {
        matchedAny = true;
        const count = parseFloat(match[1]);
        const unit = match[2];
        if (unit === 'd') days += Math.floor(count);
        else if (unit === 'h') hours += Math.floor(count);
        else if (unit === 'm') minutes += Math.floor(count);
    }

    if (!matchedAny && /^\d+$/.test(raw)) {
        hours = parseInt(raw, 10);
    }

    return { days, hours, minutes };
}

function formatIntervalHumanReadable(value) {
    const raw = String(value || '6h').trim().toLowerCase();
    const { days, hours, minutes } = parseCompoundParts(raw);
    const parts = [];
    if (days > 0) parts.push(`${days}天`);
    if (hours > 0) parts.push(`${hours}小时`);
    if (minutes > 0) parts.push(`${minutes}分钟`);

    if (parts.length === 0) {
        // 尝试兜底单单位匹配 (例如 30s)
        const single = raw.match(/^(\d+)(ms|s)$/);
        if (single) {
            const unitMap = { ms: '毫秒', s: '秒' };
            return `${single[1]}${unitMap[single[2]] || single[2]}`;
        }
        return '6小时';
    }
    return parts.join(' ');
}

function updateIntervalPickerDisplay(val) {
    const raw = String(val || settings.networkListAutoCheckInterval || '6h').trim();
    const human = formatIntervalHumanReadable(raw);

    const triggerLabel = document.getElementById('interval-trigger-label');
    if (triggerLabel) triggerLabel.textContent = human;

    const badgeDisplay = document.getElementById('interval-badge-display');
    if (badgeDisplay) badgeDisplay.textContent = human;

    const preview = document.getElementById('interval-preview-text');
    if (preview) preview.textContent = human;

    // 同步天/时/分三个输入框
    const { days, hours, minutes } = parseCompoundParts(raw);
    const inputD = document.getElementById('compound-interval-days');
    const inputH = document.getElementById('compound-interval-hours');
    const inputM = document.getElementById('compound-interval-minutes');
    if (inputD) inputD.value = days;
    if (inputH) inputH.value = hours;
    if (inputM) inputM.value = minutes;

    // 高亮匹配的预设按钮
    document.querySelectorAll('.interval-preset-btn').forEach(btn => {
        const match = btn.getAttribute('onclick')?.includes(`'${raw}'`);
        if (match) {
            btn.classList.add('bg-emerald-500', 'text-white', 'border-emerald-500');
            btn.classList.remove('t-border-main');
        } else {
            btn.classList.remove('bg-emerald-500', 'text-white', 'border-emerald-500');
            btn.classList.add('t-border-main');
        }
    });
}

function toggleIntervalPopover(e) {
    if (e) e.stopPropagation();
    const panel = document.getElementById('interval-popover-panel');
    const chevron = document.getElementById('interval-chevron-icon');
    if (!panel) return;
    const isHidden = panel.classList.contains('hidden');
    if (isHidden) {
        panel.classList.remove('hidden');
        if (chevron) chevron.classList.add('rotate-180');
        updateIntervalPickerDisplay(settings.networkListAutoCheckInterval || '6h');
    } else {
        closeIntervalPopover();
    }
}

function closeIntervalPopover() {
    const panel = document.getElementById('interval-popover-panel');
    const chevron = document.getElementById('interval-chevron-icon');
    if (panel) panel.classList.add('hidden');
    if (chevron) chevron.classList.remove('rotate-180');
}

function selectIntervalPreset(val) {
    updateIntervalPickerDisplay(val);
    applyIntervalValue(val);
}

function getCompoundValueFromInputs() {
    const inputD = document.getElementById('compound-interval-days');
    const inputH = document.getElementById('compound-interval-hours');
    const inputM = document.getElementById('compound-interval-minutes');

    const d = Math.max(0, parseInt(inputD?.value || '0', 10) || 0);
    const h = Math.max(0, parseInt(inputH?.value || '0', 10) || 0);
    const m = Math.max(0, parseInt(inputM?.value || '0', 10) || 0);

    let parts = '';
    if (d > 0) parts += `${d}d`;
    if (h > 0) parts += `${h}h`;
    if (m > 0) parts += `${m}m`;

    if (!parts) parts = '30m'; // 至少保底30分钟
    return parts;
}

function clampCompoundInputValue(unit, rawVal, allowEmpty = false) {
    if (allowEmpty && (rawVal === '' || rawVal === null || rawVal === undefined)) {
        return '';
    }
    const maxMap = { d: 365, h: 23, m: 59 };
    const max = maxMap[unit] ?? 999;
    let num = parseInt(rawVal, 10);
    if (isNaN(num) || num < 0) {
        return 0;
    }
    if (num > max) {
        return max;
    }
    return num;
}

function onCompoundIntervalInput(unit) {
    if (unit) {
        const idMap = { d: 'compound-interval-days', h: 'compound-interval-hours', m: 'compound-interval-minutes' };
        const inputEl = document.getElementById(idMap[unit]);
        if (inputEl && inputEl.value !== '') {
            const clamped = clampCompoundInputValue(unit, inputEl.value, false);
            if (String(clamped) !== inputEl.value && parseInt(inputEl.value, 10) > (unit === 'h' ? 23 : unit === 'm' ? 59 : 365)) {
                inputEl.value = clamped;
            }
        }
    }
    const val = getCompoundValueFromInputs();
    const preview = document.getElementById('interval-preview-text');
    if (preview) preview.textContent = formatIntervalHumanReadable(val);
}

function onCompoundIntervalChange(unit) {
    const idMap = { d: 'compound-interval-days', h: 'compound-interval-hours', m: 'compound-interval-minutes' };
    const inputEl = document.getElementById(idMap[unit]);
    if (inputEl) {
        inputEl.value = clampCompoundInputValue(unit, inputEl.value, false);
    }
    onCompoundIntervalInput();
}

function stepCompoundInterval(unit, delta) {
    const idMap = { d: 'compound-interval-days', h: 'compound-interval-hours', m: 'compound-interval-minutes' };
    const inputEl = document.getElementById(idMap[unit]);
    if (!inputEl) return;

    let cur = clampCompoundInputValue(unit, inputEl.value, false);
    const maxMap = { d: 365, h: 23, m: 59 };
    const max = maxMap[unit] ?? 999;
    cur = Math.max(0, Math.min(max, cur + delta));
    inputEl.value = cur;
    onCompoundIntervalInput();
}

function applyIntervalPicker() {
    const val = getCompoundValueFromInputs();
    applyIntervalValue(val);
}

function applyIntervalValue(val) {
    const hiddenInput = document.getElementById('setting-network-list-auto-check-interval');
    if (hiddenInput) {
        hiddenInput.value = val;
    }
    updateSetting('networkListAutoCheckInterval', val);
    updateIntervalPickerDisplay(val);
    closeIntervalPopover();
    if (window.showToast) {
        window.showToast('success', `网络歌单检测间隔已设为: ${formatIntervalHumanReadable(val)}`, 2000);
    }
}

// 点击面板外部自动关闭 Popover
document.addEventListener('click', (e) => {
    const panel = document.getElementById('interval-popover-panel');
    const btn = document.getElementById('btn-open-interval-popover');
    if (!panel || panel.classList.contains('hidden')) return;
    if (!panel.contains(e.target) && !btn?.contains(e.target)) {
        closeIntervalPopover();
    }
});

function setupNetworkListAutoCheck() {
    const intervalMs = settings.autoUpdateNetworkList
        ? parseNetworkListAutoCheckInterval(settings.networkListAutoCheckInterval) : null;
    if (networkListAutoCheckTimer && intervalMs > 0 && networkListAutoCheckPeriod === intervalMs) return;
    if (networkListAutoCheckTimer) {
        clearInterval(networkListAutoCheckTimer);
        networkListAutoCheckTimer = null;
    }
    networkListAutoCheckPeriod = null;
    if (!settings.autoUpdateNetworkList) {
        return;
    }
    if (intervalMs === null || intervalMs <= 0) {
        return;
    }
    networkListAutoCheckTimer = setInterval(() => {
        checkNetworkListUpdates().catch(err => console.error('[AutoCheck] 网络歌单检测失败:', err));
    }, intervalMs);
    networkListAutoCheckPeriod = intervalMs;
    console.log('[AutoCheck] 已设置网络歌单自动检测间隔：', settings.networkListAutoCheckInterval, '(', intervalMs, 'ms )');
}

async function checkNetworkListUpdates(manual = false) {
    if (manual) {
        if (window.showToast) showToast('info', '已向服务端提交网络歌单检测任务...', 3000);
    }

    try {
        // 1. 触发服务端后台定时任务执行
        const res = await fetch(`${API_BASE}/tasks/trigger?id=network_list_autocheck`, {
            method: 'POST',
            headers: getUserAuthHeaders()
        });
        const result = await res.json();
        console.log('[Scheduler] 手动触发后台任务结果:', result);

        // 2. 从服务端拉取更新标记状态
        await syncServerNetworkListUpdates();

        if (manual) {
            if (result.success) {
                showSuccess(result.message || '网络歌单后台检测完成');
            } else {
                showError(result.message || '网络歌单检测失败');
            }
        }
    } catch (err) {
        console.warn('[CheckNetworkListUpdates] 服务端任务调用异常，降级到本地网页检测:', err);
        await checkNetworkListUpdatesFallback(manual);
    }
}

async function syncServerNetworkListUpdates() {
    try {
        const res = await fetch(`${API_BASE}/tasks/user-data?task=network_list_autocheck`, {
            headers: getUserAuthHeaders()
        });
        const data = await res.json();
        if (data && Array.isArray(data.updatedListIds)) {
            window.networkListUpdateMap.clear();
            for (const id of data.updatedListIds) {
                window.networkListUpdateMap.add(id);
            }
            if (typeof renderMyLists === 'function' && currentListData) {
                renderMyLists(currentListData);
            }
        }
    } catch (e) {
        console.warn('[Scheduler] 获取网络歌单更新状态失败:', e);
    }
}

/**
 * 格式化为北京时间 (UTC+8) 字符串
 */
function formatToBeijingTime(timestamp) {
    if (!timestamp || typeof timestamp !== 'number') return '--';
    try {
        const date = new Date(timestamp);
        return date.toLocaleString('zh-CN', {
            timeZone: 'Asia/Shanghai',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false
        });
    } catch (err) {
        const d = new Date(timestamp);
        return d.toLocaleTimeString();
    }
}

/**
 * 从服务端拉取后台任务状态并在前端展示北京时间
 */
async function refreshTaskScheduleStatus() {
    try {
        const res = await fetch(`${API_BASE}/tasks/status`, {
            headers: getUserAuthHeaders()
        });
        const data = await res.json();
        if (!data || !Array.isArray(data.tasks)) return;

        const task = data.tasks.find(t => t.id === 'network_list_autocheck');
        if (!task) return;

        const lastRunTextEl = document.getElementById('task-last-run-text');
        const nextRunTextEl = document.getElementById('task-next-run-text');

        if (lastRunTextEl) {
            if (task.isRunning) {
                lastRunTextEl.innerHTML = '<span class="text-emerald-500 animate-pulse font-medium"><i class="fas fa-spinner fa-spin mr-1"></i>正在执行后台检测...</span>';
            } else if (task.lastRunTime) {
                const bjTime = formatToBeijingTime(task.lastRunTime);
                lastRunTextEl.innerHTML = `上次执行: <span class="text-emerald-600 dark:text-emerald-400 font-semibold">${bjTime}</span>`;
            } else {
                lastRunTextEl.innerHTML = '上次执行: <span class="text-gray-400">尚未执行</span>';
            }
        }

        if (nextRunTextEl) {
            if (!task.enabled) {
                nextRunTextEl.innerHTML = '下次执行: <span class="text-gray-400">自动检测已关闭</span>';
            } else if (task.nextRunTime) {
                const bjTime = formatToBeijingTime(task.nextRunTime);
                nextRunTextEl.innerHTML = `下次执行: <span class="text-emerald-600 dark:text-emerald-400 font-semibold">${bjTime}</span>`;
            } else {
                nextRunTextEl.innerHTML = '下次执行: <span class="text-gray-400">等待调度</span>';
            }
        }
    } catch (e) {
        console.warn('[Scheduler] 拉取任务执行时间失败:', e);
    }
}

window.refreshTaskScheduleStatus = refreshTaskScheduleStatus;

// 兜底本地浏览器检测机制
async function checkNetworkListUpdatesFallback(manual = false) {
    if (!currentListData || !Array.isArray(currentListData.userList) || currentListData.userList.length === 0) {
        if (manual && window.showToast) showToast('info', '当前没有可检查的网络歌单', 3000);
        return;
    }

    const targetLists = currentListData.userList.filter(l => l && l.sourceListId && l.source);
    if (targetLists.length === 0) {
        if (manual && window.showToast) showToast('info', '当前没有可检查的网络歌单', 3000);
        return;
    }

    const changedLists = [];
    const failedLists = [];

    for (const list of targetLists) {
        try {
            const url = `${API_BASE}/songList/detail?source=${encodeURIComponent(list.source)}&id=${encodeURIComponent(list.sourceListId)}&page=1`;
            const res = await fetch(url);
            const data = await res.json();
            if (!data || !Array.isArray(data.list)) {
                throw new Error('远端歌单数据不完整');
            }

            const remoteList = data.list.map(item => {
                const formatted = formatSongToLxMusicStandard(item);
                if (!formatted.source) formatted.source = list.source;
                return formatted;
            });

            const localList = Array.isArray(list.list) ? list.list : [];
            // 用 Set 比较（顺序无关）
            const normalizeIds = (arr) => arr.map(s => String(s.id || s.songmid || '').trim()).sort().join('|');
            const sameIds = normalizeIds(localList) === normalizeIds(remoteList);
            if (!sameIds) {
                // 直接就地更新歌单歌曲及信息
                list.list = remoteList;
                if (data.info) {
                    if (data.info.name) list.name = data.info.name;
                    if (data.info.img || data.info.pic) list.Album = data.info.img || data.info.pic;
                }
                window.networkListUpdateMap.add(list.id);
                changedLists.push(list.name || list.id || list.sourceListId);
            }
        } catch (err) {
            console.error('[CheckNetworkListUpdates] 检查失败:', list.name || list.id || list.sourceListId, err);
            failedLists.push(list.name || list.id || list.sourceListId);
        }
    }

    if (changedLists.length > 0) {
        try {
            await pushDataChange();
        } catch (err) {
            console.error('[CheckNetworkListUpdates] 持久化更新歌单失败:', err);
        }
    }

    if (typeof renderMyLists === 'function') {
        renderMyLists(currentListData);
    }

    if (manual) {
        const changedListNames = changedLists.map(escapeHtmlText);
        const failedListNames = failedLists.map(escapeHtmlText);
        if (changedLists.length > 0) {
            showSuccess(`检测到 ${changedLists.length} 个歌单已更新：${changedListNames.join('、')}`);
        } else if (failedLists.length === 0) {
            showSuccess('所有网络歌单均为最新状态');
        }
        if (failedLists.length > 0) {
            showError(`部分歌单检测失败：${failedListNames.join('、')}`);
        }
    }
}

window.checkNetworkListUpdates = checkNetworkListUpdates;
window.syncServerNetworkListUpdates = syncServerNetworkListUpdates;



// Initial Sync for Server Cache Config
setTimeout(() => {
    if (window.updateServerCacheConfig) {
        console.log('[ServerCache] Syncing config:', settings.serverCacheLocation, settings.serverCacheNamingPattern);
        window.updateServerCacheConfig(settings.serverCacheLocation, settings.serverCacheNamingPattern);
    }
}, 2000);

// 页面加载后立即拉取服务端后台任务状态与歌单更新状态，并每隔 30 秒自动刷新
setTimeout(() => {
    syncServerNetworkListUpdates();
}, 500);
setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    refreshTaskScheduleStatus();
    syncServerNetworkListUpdates();
}, 30 * 1000);

window.batchMode = false;
window.selectedItems = new Set();
window.selectedSongObjects = new Map();
let expandBtnTimeout = null; // 展开按钮淡化计时器
let toggleLyricsBtnTimeout = null; // 歌词按钮淡化计时器

// ===== 认证相关代码 (Player Cookie Session + User Token) =====
let authEnabled = false;
// authToken 保留用于播放器登录 (player.password) 颁发的 session
let authToken = sessionStorage.getItem('lx_player_auth');
// 用户 Token：将明文密码传输改为 Token 验证
let userToken = localStorage.getItem('lx_user_token');

/**
 * 生成用户 API 请求所需的认证 Headers。
 * 优先使用 Token，若无 Token 则兼容旧的 x-user-password 方式。
 * 注意：此函数总是返回"真实用户"的凭证，不受 isViewingPublicFavorites 影响。
 * 若需要 _open 头，请在调用处手动覆盖 x-user-name。
 */
function getUserAuthHeaders() {
    // 始终优先使用已登录的真实用户
    let username = localStorage.getItem('lx_sync_user') || '';
    // 过滤掉 _open 假用户
    if (username === '_open') username = '';

    const adminPass = localStorage.getItem('lx_admin_password');

    const headers = {};
    if (userToken) {
        headers['x-user-name'] = username;
        headers['x-user-token'] = userToken;
    } else {
        const pass = localStorage.getItem('lx_sync_pass');
        if (username && pass) {
            headers['x-user-name'] = username;
            headers['x-user-password'] = pass;
        } else if (username) {
            headers['x-user-name'] = username;
        }
    }
    if (adminPass) {
        headers['x-frontend-auth'] = adminPass;
    }
    return headers;
}
window.getUserAuthHeaders = getUserAuthHeaders;

function isUserLoggedIn() {
    const user = localStorage.getItem('lx_sync_user');
    const token = localStorage.getItem('lx_user_token');
    const pass = localStorage.getItem('lx_sync_pass');
    return !!user && user !== '_open' && !!(token || pass);
}
window.isUserLoggedIn = isUserLoggedIn;

/**
 * 判断当前 library（收藏歌手/专辑）操作是否应该指向 _open 公开用户
 * 如果已经登录了普通账号，任何 Library 操作（歌手/专辑）始终属于个人账户，不属于 _open
 * 只有在未登录普通账号时，指向 _open 公开空间
 */
function isPublicLibraryContext() {
    if (isUserLoggedIn()) return false;
    return true;
}
window.isPublicLibraryContext = isPublicLibraryContext;



async function fetchPublicListData() {
    const enablePublicFavorites = !!window.lx_config?.['user.enablePublicFavorites'];
    const enablePublicNonAdminAccess = !!window.lx_config?.['user.enablePublicNonAdminAccess'];
    const isAdmin = !!localStorage.getItem('lx_admin_password');
    const isUserLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;

    if (!enablePublicFavorites) return false;

    // 如果开启了公开收藏，但没开启非管理员访问，且既没登录个人账号也没登录管理员，则不可访问公开收藏
    if (!enablePublicNonAdminAccess && !isAdmin && !isUserLoggedIn) {
        console.log('[PublicList] 未开启非管理员访问且未登录管理员/个人账号，禁止加载公开歌单');
        return false;
    }

    try {
        console.log('[PublicList] 正在获取 _open 公共歌单数据...');
        const headers = {};
        const adminPass = localStorage.getItem('lx_admin_password');
        if (adminPass) headers['x-frontend-auth'] = adminPass;
        headers['x-user-name'] = '_open';
        const res = await fetch('/api/user/list?user=_open', {
            headers,
            cache: 'no-store'
        });
        if (res.ok) {
            const listData = await res.json();
            if (listData) {
                listData.username = '_open';
                // 将公共列表保存为 window.publicListData，切换展示用
                window.publicListData = listData;
                currentListData = listData;
                window.currentListData = listData;
                renderMyLists(listData);
                console.log('[PublicList] 公共歌单数据加载成功');
                if (typeof loadLibraryData === 'function') {
                    await loadLibraryData();
                }
                return true;
            }
        }
    } catch (err) {
        console.warn('[PublicList] 加载公共歌单失败:', err);
    }
    return false;
}
window.fetchPublicListData = fetchPublicListData;

async function reloadUserFavorites() {
    try {
        if (!isUserLoggedIn()) {
            // 未登录个人账号时，加载 _open 公开歌单
            const loaded = await fetchPublicListData();
            if (loaded) return;
            currentListData = null;
            window.currentListData = null;
            renderMyLists(null);
            return;
        }

        // 1. 先恢复已缓存的个人数据（避免切换时白屏）
        if (window.myPersonalListData) {
            currentListData = window.myPersonalListData;
            window.currentListData = window.myPersonalListData;
            renderMyLists(window.myPersonalListData);
        } else {
            currentListData = null;
            window.currentListData = null;
        }

        // 2. 再从服务器拉最新数据
        const headers = typeof getUserAuthHeaders === 'function' ? getUserAuthHeaders() : {};
        delete headers['x-user-name'];
        const syncUser = localStorage.getItem('lx_sync_user');
        if (syncUser && syncUser !== '_open') {
            headers['x-user-name'] = syncUser;
        }
        const res = await fetch('/api/user/list', {
            headers,
            cache: 'no-store'
        });
        if (res.ok) {
            const listData = await res.json();
            if (listData) {
                currentListData = listData;
                window.currentListData = listData;
                window.myPersonalListData = listData;
                renderMyLists(listData);
                await window.ListStore.set(listData).catch(e => console.error('[IDBStore] 保存失败:', e));
                if (typeof loadLibraryData === 'function') {
                    await loadLibraryData();
                }
            }
        }
    } catch (e) {
        console.error('[ReloadFavorites] Error:', e);
    }
}
window.reloadUserFavorites = reloadUserFavorites;

window.isViewingPublicFavorites = false;

async function handleTogglePublicFavorites() {
    window.isViewingPublicFavorites = !window.isViewingPublicFavorites;
    if (window.isViewingPublicFavorites) {
        // 切换到公开列表之前，先保存当前个人数据
        if (currentListData && currentListData.username !== '_open') {
            window.myPersonalListData = currentListData;
        }
        showInfo('已切换至【公开收藏】列表 (_open)');
        const loaded = await fetchPublicListData();
        if (!loaded) {
            showError('加载公开收藏失败');
            window.isViewingPublicFavorites = false;
            // 恢复个人列表
            if (window.myPersonalListData) {
                currentListData = window.myPersonalListData;
                window.currentListData = window.myPersonalListData;
                renderMyLists(window.myPersonalListData);
            }
        } else {
            if (typeof loadLibraryData === 'function') {
                await loadLibraryData();
            }
        }
    } else {
        showInfo('已切换至【个人收藏】列表');
        await reloadUserFavorites();
        if (typeof loadLibraryData === 'function') {
            await loadLibraryData();
        }
    }
}
window.handleTogglePublicFavorites = handleTogglePublicFavorites;

let userTokenRefreshPromise = null;

async function ensureUserAuthToken(options = {}) {
    const force = options.force === true;
    const username = localStorage.getItem('lx_sync_user') || '';
    const password = localStorage.getItem('lx_sync_pass') || '';
    const token = typeof userToken !== 'undefined' ? userToken : localStorage.getItem('lx_user_token');

    if (token && !force) {
        try {
            const response = await fetch('/api/music/auth/verify', {
                headers: { 'x-user-token': token }, cache: 'no-store', signal: AbortSignal.timeout(5000)
            });
            const result = response.ok ? await response.json() : null;
            if ((localStorage.getItem('lx_sync_user') || '') !== username) return false;
            if (result?.valid && result.user === username) {
                userToken = token;
                return true;
            }
        } catch (_) { return false; }
    }

    if (!username || !password) {
        return false;
    }
    if (userTokenRefreshPromise) return userTokenRefreshPromise;

    userTokenRefreshPromise = (async () => {
        if (force) {
            userToken = null;
            localStorage.removeItem('lx_user_token');
        }
        try {
            const response = await fetch('/api/music/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password, mode: 'user' }),
                signal: AbortSignal.timeout(5000)
            });
            if (!response.ok) return false;

            const result = await response.json();
            if (!result.success || !result.token) return false;
            if ((localStorage.getItem('lx_sync_user') || '') !== username) return false;

            userToken = result.token;
            localStorage.setItem('lx_user_token', userToken);
            if (typeof updateUserUI === 'function') updateUserUI();
            return true;
        } catch (error) {
            console.warn('[Auth] Token 自动续签失败:', error);
            return false;
        } finally {
            userTokenRefreshPromise = null;
        }
    })();

    return userTokenRefreshPromise;
}
window.ensureUserAuthToken = ensureUserAuthToken;

async function restorePlaybackSession(allowRefresh = true, strict = false) {
    const expectedUser = localStorage.getItem('lx_sync_user') || '';
    const loggedIn = isUserLoggedIn();
    if (!loggedIn && !strict) return false;
    const checkAccount = () => {
        if ((localStorage.getItem('lx_sync_user') || '') !== expectedUser) {
            throw Object.assign(new Error('账号已切换，请重新发起下载'), { status: 409 });
        }
    };
    let valid;
    try {
        // Check the cookie alone: native audio cannot attach the API token header.
        const response = await fetch('/api/music/auth/verify', {
            cache: 'no-store', signal: AbortSignal.timeout(5000)
        });
        if (!response.ok) {
            if (strict) throw new Error('无法确认登录状态，请稍后重试');
            return false;
        }
        const session = await response.json();
        valid = session.valid === true && (!loggedIn || session.user === expectedUser);
    } catch (error) {
        if (strict) throw error;
        return false;
    }
    if (strict) checkAccount();
    if (valid !== false) return false;
    if (allowRefresh && loggedIn) {
        const token = (typeof userToken !== 'undefined' && userToken) || localStorage.getItem('lx_user_token');
        if (token) {
            try {
                // This endpoint issues a fresh native-media cookie for a valid API token.
                const response = await fetch('/api/music/auth/verify', {
                    headers: { 'x-user-token': token }, cache: 'no-store', signal: AbortSignal.timeout(5000)
                });
                const session = response.ok ? await response.json() : null;
                if (strict) checkAccount();
                if (session?.valid && session.user === expectedUser) return true;
            } catch (error) { if (error.status === 409) throw error; }
        }
        if (strict) checkAccount();
        if (localStorage.getItem('lx_sync_pass') && await ensureUserAuthToken({ force: true })) {
            if (strict) checkAccount();
            return true;
        }
    }
    throw Object.assign(new Error('登录已失效，请重新登录'), { status: 401 });
}
window.ensureDownloadSession = async () => {
    const account = localStorage.getItem('lx_sync_user') || '';
    const refreshed = await restorePlaybackSession(true, true);
    // Verify that the browser actually accepted the replacement cookie.
    if (refreshed) await restorePlaybackSession(false, true);
    if ((localStorage.getItem('lx_sync_user') || '') !== account) {
        throw Object.assign(new Error('账号已切换，请重新发起下载'), { status: 409 });
    }
};

/**
 * 更新顶部栏的用户状态显示 (登录按钮/用户名)
 */
function updateUserUI() {
    const loginBtn = document.getElementById('header-login-btn');
    const userDisplay = document.getElementById('header-user-display');
    const usernameEl = document.getElementById('header-username');

    if (!loginBtn || !userDisplay || !usernameEl) return;

    const username = localStorage.getItem('lx_sync_user');
    const token = localStorage.getItem('lx_user_token');

    if (token && username) {
        // 已登录
        loginBtn.classList.add('hidden');
        loginBtn.classList.remove('flex');
        userDisplay.classList.add('flex');
        userDisplay.classList.remove('hidden');
        usernameEl.innerText = username;
    } else {
        // 未登录
        loginBtn.classList.add('flex');
        loginBtn.classList.remove('hidden');
        userDisplay.classList.add('hidden');
        userDisplay.classList.remove('flex');
    }

    // 更新自定义目录开关显示状态
    if (typeof checkAndUpdateCustomDirUI === 'function') {
        checkAndUpdateCustomDirUI();
    }
    if (typeof loadSubsonicAddToDefaultPreference === 'function') {
        void loadSubsonicAddToDefaultPreference();
    }
}
window.updateUserUI = updateUserUI;

/**
 * 检查并更新「本地音乐」Tab 旁的自定义目录开关状态
 */
async function checkAndUpdateCustomDirUI() {
    let userEnableCustomDir = false;
    let localUserToken = typeof userToken !== 'undefined' ? userToken : localStorage.getItem('lx_user_token');

    if (localUserToken) {
        try {
            const vRes = await fetch('/api/user/auth/verify', {
                headers: { 'x-user-token': localUserToken }
            });
            const vData = await vRes.json();
            if (!vData.valid) {
                if (typeof ensureUserAuthToken === 'function') {
                    const refreshed = await ensureUserAuthToken({ force: true });
                    if (refreshed) {
                        console.log('[Auth] 用户 Token 已失效，已自动续签。');
                    }
                }
                // token 失效，重置权限
                window.userEnableAutoDownload = false;
            } else {
                userEnableCustomDir = !!vData.enableCustomMusicDir;
                window.userAllowOperateCustomDir = !!vData.allowOperateCustomMusicDir;
                window.userAllowWriteCustomDir = !!vData.allowWriteCustomMusicDir;
                window.userEnableAutoDownload = !!vData.enableAutoDownload;
            }
        } catch (e) {
            console.warn('[Auth] Token 验证失败:', e);
            window.userEnableAutoDownload = false;
        }
    } else {
        window.userEnableAutoDownload = false;
    }

    const switchContainer = document.getElementById('custom-dir-switch-container');
    const customDirSwitch = document.getElementById('user-custom-dir-switch');
    if (switchContainer) {
        const isUser = !!localUserToken;
        if (isUser && userEnableCustomDir) {
            switchContainer.classList.remove('hidden');
            switchContainer.classList.add('flex');

            const cachedActive = localStorage.getItem('lx_custom_dir_active') === 'true';
            if (customDirSwitch) {
                customDirSwitch.checked = cachedActive;
                if (cachedActive) {
                    if (window.CustomDirManager && typeof window.CustomDirManager.setActive === 'function') {
                        window.CustomDirManager.setActive(true);
                    } else if (window.LocalMusicManager && typeof window.LocalMusicManager.toggleCustomDirMode === 'function') {
                        window.LocalMusicManager.toggleCustomDirMode(true);
                    }
                }
            }
        } else {
            switchContainer.classList.add('hidden');
            switchContainer.classList.remove('flex');

            // 如果用户注销，则取消激活状态
            if (!isUser || !userEnableCustomDir) {
                if (customDirSwitch && customDirSwitch.checked) {
                    customDirSwitch.checked = false;
                    localStorage.setItem('lx_custom_dir_active', 'false');
                    if (window.CustomDirManager && typeof window.CustomDirManager.setActive === 'function') {
                        window.CustomDirManager.setActive(false);
                    } else if (window.LocalMusicManager && typeof window.LocalMusicManager.toggleCustomDirMode === 'function') {
                        window.LocalMusicManager.toggleCustomDirMode(false);
                    }
                }
            }
        }
    }

    // 更新同步下载按钮的可见状态
    updateSyncDownloadBtnVisibility();
}
window.checkAndUpdateCustomDirUI = checkAndUpdateCustomDirUI;

/**
 * 更新"同步下载"按钮的显示状态
 * 场景1（自定义目录模式 ON）：只要拥有自动下载权限即显示
 * 场景2（自定义目录模式 OFF）：分类为"下载(music)"时显示
 * 可在位置/分类/模式变化时调用以刷新状态
 */
function updateSyncDownloadBtnVisibility() {
    const btn = document.getElementById('lm-sync-download-btn');
    if (!btn) return;

    if (!window.userEnableAutoDownload) {
        btn.classList.add('hidden');
        return;
    }

    // 判断是否处于自定义目录模式
    const isCustomDirActive = !!(window.CustomDirManager && window.CustomDirManager.isActive);

    if (isCustomDirActive) {
        // 自定义目录模式：拥有自动下载权限即常驻显示
        btn.classList.remove('hidden');
        return;
    }

    // 普通模式：分类为"下载(music)"时显示
    // 注意：SD 存储位置（storageLocation）与本地列表目录筛选（lm-location-select）
    // 是两个独立设置，不要求匹配——用户可以在任意目录视图下点击同步下载入口
    const currentFolderFilter = (typeof window.LocalMusicManager !== 'undefined' && window.LocalMusicManager.filterFolder != null)
        ? window.LocalMusicManager.filterFolder
        : '';

    const shouldShow = currentFolderFilter === 'music';

    if (shouldShow) {
        btn.classList.remove('hidden');
    } else {
        btn.classList.add('hidden');
    }
}
window.updateSyncDownloadBtnVisibility = updateSyncDownloadBtnVisibility;


/**
 * 顶部栏退出登录处理 (带确认弹窗与全量缓存清理)
 */
async function handleHeaderLogout(e) {
    if (e) e.stopPropagation();
    if (typeof handleSyncLogout === 'function') {
        await handleSyncLogout(false);
    } else {
        const confirmed = typeof showSelect === 'function'
            ? await showSelect('退出同步账号', '确定要退出当前账号并清除同步凭证？', { danger: true })
            : confirm('确定要退出当前账号并清除同步凭证？');
        if (confirmed) {
            try {
                if (window.ListStore && typeof window.ListStore.remove === 'function') {
                    await window.ListStore.remove().catch(() => { });
                }
                if ('caches' in window) {
                    const keys = await caches.keys();
                    await Promise.all(keys.map(k => caches.delete(k)));
                }
            } catch (err) { }
            const agreementAccepted = localStorage.getItem('lx_agreement_accepted');
            localStorage.clear();
            window.dispatchEvent(new Event('ratingaccountchange'));
            sessionStorage.clear();
            if (agreementAccepted) localStorage.setItem('lx_agreement_accepted', agreementAccepted);
            window.location.reload();
        }
    }
}
window.handleHeaderLogout = handleHeaderLogout;

// 页面加载时：检查是否开启认证，若开启则显示登出按钮
(async () => {
    try {
        const response = await fetch('/api/music/config');
        const config = await response.json();
        window.lx_config = config; // 获取公共配置供权限模块使用
        authEnabled = config['player.enableAuth'] === true;

        // 若开启认证，显示登出按钮
        if (authEnabled) {
            const logoutBtn = document.getElementById('logout-btn');
            if (logoutBtn) {
                logoutBtn.classList.remove('hidden');
                logoutBtn.classList.add('flex');
            }
        }

        // 获取到公共配置后，立即刷新一次 UI 状态 (管理员按钮/设置项禁用等)
        if (typeof syncSettingsUI === 'function') syncSettingsUI();
        else if (typeof updateAdminUI === 'function') updateAdminUI();

        // 更新自定义目录开关显示状态
        await checkAndUpdateCustomDirUI();
        if (typeof loadSubsonicAddToDefaultPreference === 'function') {
            await loadSubsonicAddToDefaultPreference();
        }

        // [新增] 公开受限用户自动尝试从服务器拉取配置 (_open)
        if (config['user.enablePublicRestriction'] && !localStorage.getItem('lx_sync_user')) {
            console.log('[Auth] 检测到公开限制已开启，尝试拉取公共配置...');
            if (typeof fetchSettingsFromServer === 'function') {
                await fetchSettingsFromServer();
            }
        }

        // [新增] 检查公开收藏功能：若无账号登录且开启了公开收藏，尝试拉取公共歌单
        if (config['user.enablePublicFavorites'] && !isUserLoggedIn()) {
            console.log('[Auth] 检测到已开启公开收藏且无账号登录，正在拉取公共歌单...');
            const loaded = await fetchPublicListData();
            if (!loaded) {
                renderMyLists(null);
            }
        }

        // [新增] 客户端模式自动连接远程同步 (仅在已登录到本地账户时触发，防止 _open 访客同步)
        if (userToken && settings.enableClientModeSync && settings.remoteSyncUrl && settings.remoteSyncCode) {
            console.info('[Sync] Client mode enabled, auto-connecting to remote server...');
            // 降低延迟，只要认证完成后即可触发
            setTimeout(() => {
                if (typeof handleRemoteOverwriteConnect === 'function') {
                    handleRemoteOverwriteConnect(true);
                }
            }, 500);
        }

        // [新增] 更新 UI 上的用户名状态
        updateUserUI();

    } catch (error) {
        console.error('[Auth] 初始化检查失败:', error);
    }
})();

// 登出：调用服务端清除 Session，清除本地全量缓存，跳转到登录页
async function handleLogout() {
    try {
        await fetch('/api/music/auth/logout', { method: 'POST' });
    } catch (e) {
        console.error('[Auth] 登出请求失败:', e);
    }

    try {
        if (typeof audio !== 'undefined' && audio) {
            shouldAutoRecoverPlayback = false;
            audio.pause();
            audio.currentTime = 0;
            audio.src = '';
        }
        if (window.ListStore && typeof window.ListStore.remove === 'function') {
            await window.ListStore.remove().catch(() => { });
        }
        if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map(k => caches.delete(k)));
        }
    } catch (e) { }

    const agreementAccepted = localStorage.getItem('lx_agreement_accepted');
    localStorage.clear();
    window.dispatchEvent(new Event('ratingaccountchange'));
    sessionStorage.clear();
    if (agreementAccepted) localStorage.setItem('lx_agreement_accepted', agreementAccepted);

    const playerPath = (window.CONFIG && window.CONFIG['player.path']) || (window.lx_config && window.lx_config['player.path']) || '/';
    const normalizedPlayerPath = (playerPath === '/' || playerPath === '') ? '' : playerPath.replace(/\/+$/, '');
    window.location.replace(`${normalizedPlayerPath}/login`);
}
// ===== 认证代码结束 =====

// 音质选择器初始化
document.addEventListener('DOMContentLoaded', () => {
    loadSettings();
    // 音质选择器初始化
    const qualitySelect = document.getElementById('quality-select');
    if (qualitySelect && settings.preferredQuality) {
        qualitySelect.value = settings.preferredQuality;
    }

    // Initialize Proxy Settings UI
    const proxyPlayback = document.getElementById('toggle-proxy-playback');
    if (proxyPlayback) proxyPlayback.checked = settings.enableProxyPlayback;

    const proxyDownload = document.getElementById('toggle-proxy-download');
    if (proxyDownload) proxyDownload.checked = settings.enableProxyDownload;

    const autoProxy = document.getElementById('toggle-auto-proxy');
    if (autoProxy) autoProxy.checked = settings.enableAutoProxy;

    // Initialize Custom Proxy UI
    const customProxyToggle = document.getElementById('toggle-custom-proxy');
    if (customProxyToggle) customProxyToggle.checked = settings.enableCustomProxy;
    const customProxyInput = document.getElementById('custom-proxy-url-input');
    if (customProxyInput) customProxyInput.value = settings.customProxyUrl || '';
    const customProxyRow = document.getElementById('custom-proxy-url-row');
    if (customProxyRow) customProxyRow.classList.toggle('hidden', !settings.enableCustomProxy);

    const hotSearchLimitInput = document.getElementById('hot-search-limit-input');
    if (hotSearchLimitInput) {
        hotSearchLimitInput.value = (settings.hotSearchLimit !== undefined && settings.hotSearchLimit !== null) ? settings.hotSearchLimit : 20;
    }

    // Initialize SongList Manager
    if (window.SongListManager) {
        window.SongListManager.init();
    }

    // Initialize Lyric Font Size UI
    const lyricFontSizeSlider = document.getElementById('lyric-font-size-slider');
    const lyricFontSizeValue = document.getElementById('lyric-font-size-value');
    if (lyricFontSizeSlider && lyricFontSizeValue) {
        const size = settings.lyricFontSize || 1.25;
        lyricFontSizeSlider.value = size;
        lyricFontSizeValue.innerText = size;
        document.documentElement.style.setProperty('--lyric-font-size', `${size}rem`);
    }

    // Initialize Lyric Font Family UI
    const lyricFontFamilySelect = document.getElementById('lyric-font-family-select');
    if (lyricFontFamilySelect) {
        const fontFamily = settings.lyricFontFamily || '';
        // Check if value exists in default options, if not create it (unless empty)
        if (fontFamily) {
            let exists = Array.from(lyricFontFamilySelect.options).some(opt => opt.value === fontFamily);
            if (!exists) {
                const option = document.createElement('option');
                option.value = fontFamily;
                option.textContent = fontFamily; // Fallback display name
                lyricFontFamilySelect.add(option, null);
            }
            lyricFontFamilySelect.value = fontFamily;
            document.documentElement.style.setProperty('--lyric-font-family', fontFamily);
        }
    }

    // Initialize Progress & Volume Dragging
    const progressContainer = document.getElementById('progress-container');
    if (progressContainer) {
        progressContainer.addEventListener('mousedown', (e) => startDragging(e, 'progress'));
        progressContainer.addEventListener('touchstart', (e) => startDragging(e, 'progress'), { passive: false });
    }

    const volumeContainer = document.getElementById('volume-container');
    if (volumeContainer) {
        volumeContainer.addEventListener('mousedown', (e) => startDragging(e, 'volume'));
        volumeContainer.addEventListener('touchstart', (e) => startDragging(e, 'volume'), { passive: false });
    }

    window.addEventListener('mousemove', handleDragMove);
    window.addEventListener('touchmove', handleDragMove, { passive: false });
    window.addEventListener('mouseup', stopDragging);
    window.addEventListener('touchend', stopDragging);

    // 设置已由 loadSettings 同步。
    updateUserUI();
});

// Dragging Logic
let isDragging = null; // 'progress' or 'volume'
let dragPercentage = 0; // Temp value for progress smoothing
let lastSeekTime = 0; // Throttling for live seeking
let lastSeekPct = -1; // 上次执行 seek 时的进度百分比，用于避免原地抖动
const SEEK_THROTTLE_MS = 100; // How often to update audio position while dragging (ms)

function startDragging(e, type) {
    if (e.type === 'touchstart') e.preventDefault(); // Prevent scrolling while seeking
    isDragging = type;
    if (type === 'progress') lastSeekPct = -1; // 重置
    handleDragMove(e);
}

function stopDragging() {
    if (isDragging === 'progress' && Number.isFinite(dragPercentage)) {
        // 只有当最终位置与上次 seek 的位置差异较大时，才执行最后一次 seek
        if (Math.abs(dragPercentage - lastSeekPct) > 0.001) {
            audio.currentTime = dragPercentage * audio.duration;
            if (typeof lyricPlayer !== 'undefined' && lyricPlayer) {
                lyricPlayer.play(audio.currentTime * 1000);
            }
        }
    }
    isDragging = null;
    lastSeekPct = -1;
}

function handleDragMove(e) {
    if (!isDragging) return;

    if (e.type === 'touchmove') e.preventDefault(); // Prevent scrolling

    const clientX = e.type.startsWith('touch') ? e.touches[0].clientX : e.clientX;

    if (isDragging === 'progress') {
        const container = document.getElementById('progress-container');
        if (!container || !audio.duration || !Number.isFinite(audio.duration)) return;
        const rect = container.getBoundingClientRect();
        const x = clientX - rect.left;
        const pct = Math.max(0, Math.min(1, x / rect.width));

        dragPercentage = pct;

        // 1. Update UI immediately (Always smooth)
        document.getElementById('progress-bar').style.width = `${pct * 100}%`;
        document.getElementById('time-current').innerText = formatTime(pct * audio.duration);

        // 2. Throttled update of audio position (Live Seeking)
        const now = Date.now();
        if (now - lastSeekTime > SEEK_THROTTLE_MS) {
            // 只有当进度百分比发生较明显变化（大于 0.1%）时才执行 seek
            // 这可以防止鼠标微小抖动导致的“原地复读”感，并允许停下时正常播放（预览）
            if (Math.abs(pct - lastSeekPct) > 0.001) {
                audio.currentTime = pct * audio.duration;

                // 同步更新歌词进度
                if (typeof lyricPlayer !== 'undefined' && lyricPlayer) {
                    lyricPlayer.play(audio.currentTime * 1000);
                    // 强制歌词对齐但不等待平滑滚动，保持灵敏度
                    scrollToActiveLine(true);
                }

                lastSeekTime = now;
                lastSeekPct = pct;
            }
        }
    } else if (isDragging === 'volume') {
        const container = document.getElementById('volume-container');
        if (!container) return;
        const rect = container.getBoundingClientRect();
        const x = clientX - rect.left;
        const pct = Math.max(0, Math.min(1, x / rect.width));
        currentVolume = pct;
        audio.volume = pct;
        isMuted = false;
        updateVolumeUI();
        // Debounce saving if needed, but simple localstorage here
        localStorage.setItem('lx_volume', currentVolume.toString());
    }
}

// 切换代理设置
function changeProxyPlayback(enabled) {
    updateSetting('enableProxyPlayback', enabled);
}

function changeProxyDownload(enabled) {
    updateSetting('enableProxyDownload', enabled);
}

function changeAutoProxy(enabled) {
    updateSetting('enableAutoProxy', enabled);
}

function changeHotSearchLimit(value) {
    const limit = parseInt(value);
    // [Fix] Allow 0, Check Range 0-50
    if (!isNaN(limit) && limit >= 0 && limit <= 50) {
        updateSetting('hotSearchLimit', limit);
    } else {
        showError('请输入 0 到 50 之间的数字');
        // Reset input
        const input = document.getElementById('hot-search-limit-input');
        if (input) input.value = settings.hotSearchLimit || 20;
    }
}

function changeLyricFontSize(value) {
    const size = parseFloat(value);
    if (!isNaN(size)) {
        updateSetting('lyricFontSize', size);
    }
}

// 读取本地字体
/**
 * 通用加载本地字体逻辑
 * @param {string} targetSelectId - 目标下拉框的 ID，默认为设置页的 'lyric-font-family-select'
 * @param {HTMLElement} btnEl - 触发按钮的引用，用于显示加载动画
 */
async function loadLocalFonts(targetSelectId = 'lyric-font-family-select', btnEl = null) {
    if (!('queryLocalFonts' in window)) {
        showError('抱歉，您的浏览器不支持读取本地字体功能 (Local Font Access API)。\n建议使用 Chrome / Edge 浏览器，并确保在 HTTPS 环境下使用。');
        return;
    }

    const btn = btnEl || document.querySelector('button[onclick="loadLocalFonts()"]');
    const originalText = btn ? btn.innerHTML : '';

    try {
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i>读取中...';
        }

        const fonts = await window.queryLocalFonts();
        const fontSelect = document.getElementById(targetSelectId);
        if (!fontSelect) return;

        // Use a set to store unique families
        const fontFamilies = new Set();
        fonts.forEach(font => fontFamilies.add(font.family));

        // Sort alphabetically
        const sortedFamilies = Array.from(fontFamilies).sort();

        if (sortedFamilies.length === 0) {
            showError('未能获取到字体列表');
            return;
        }

        // Remove existing local fonts group if exists
        const oldGroup = fontSelect.querySelector('optgroup[data-source="local"]');
        if (oldGroup) {
            oldGroup.remove();
        }

        // Create a single group for local fonts
        const group = document.createElement('optgroup');
        group.dataset.source = 'local';
        group.label = `本地已安装字体 (${sortedFamilies.length})`;

        sortedFamilies.forEach(family => {
            const option = document.createElement('option');
            // 如果是歌词卡片，保持带引号格式；如果是设置页，保持原样（lyric-card.js 会处理字体族名称）
            option.value = targetSelectId === 'lc-font-select' ? `"${family}", sans-serif` : family;
            option.textContent = family;
            group.appendChild(option);
        });
        fontSelect.appendChild(group);

        showSuccess(`成功获取 ${sortedFamilies.length} 个本地字体！`);

    } catch (err) {
        console.error('[Font] Error loading fonts:', err);
        showError('获取字体失败: ' + err.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalText;
        }
    }
}

function changeLyricFontFamily(value) {
    updateSetting('lyricFontFamily', value.trim());
}

// 切换音质偏好
function changeQualityPreference(quality) {
    updateSetting('preferredQuality', quality);
}


// Tab Switching
function switchTab(tabId) {
    clearSearchDetailView();
    // Favorites entry opens the default favorite list (love / default) or guidance view
    if (tabId === 'favorites') {
        exitListSecondaryModes();
        const favList = document.getElementById('favorites-children');
        if (favList && (favList.style.height === '0px' || favList.style.height === '')) {
            toggleFavorites();
        }
        if (currentListData) {
            const targetListId = (Array.isArray(currentListData.loveList) && currentListData.loveList.length > 0)
                ? 'love'
                : (Array.isArray(currentListData.defaultList) ? 'default' : 'love');
            handleListClick(targetListId);
            return;
        } else {
            window._pendingDefaultFavoriteEntry = true;
        }
    } else {
        delete window._pendingDefaultFavoriteEntry;
    }

    document.querySelectorAll('[id^="view-"]').forEach(el => {
        el.classList.add('hidden');
        el.classList.remove('opacity-100');
        el.classList.add('opacity-0');
    });

    const activeView = document.getElementById(`view-${tabId}`);
    if (!activeView) return;
    window.PlayerNavigation?.record({ tab: tabId });
    if (tabId !== 'search') window.SearchRequests?.cancel();

    activeView.classList.remove('hidden');
    window.refreshSearchStatusVisibility?.();
    // small delay to allow display block to apply before opacity transition
    setTimeout(() => {
        activeView.classList.remove('opacity-0');
        activeView.classList.add('opacity-100');
        // [新增] 切换 Tab 时顺便检查并更新一次用户状态
        if (typeof updateUserUI === 'function') updateUserUI();
    }, 10);

    // [新增] 切换到设置页面时刷新一次管理员状态和设置项 UI
    if (tabId === 'settings') {
        if (typeof syncSettingsUI === 'function') syncSettingsUI();
        else if (typeof updateAdminUI === 'function') updateAdminUI();
    }

    // Reset Sidebar Highlight
    document.querySelectorAll('[id^="tab-"]').forEach(el => {
        el.classList.remove('active-tab', 'text-emerald-600');
        el.classList.add('t-text-muted');
    });
    const activeTab = document.getElementById(`tab-${tabId}`);
    if (activeTab) {
        activeTab.classList.add('active-tab');
        activeTab.classList.remove('t-text-muted');
    }

    // Clear any pending timeouts
    if (expandBtnTimeout) clearTimeout(expandBtnTimeout);
    if (toggleLyricsBtnTimeout) clearTimeout(toggleLyricsBtnTimeout);
    window.GlobalScrollTop?.sync();

    // Auto-exit secondary modes (search/batch) when switching tabs
    exitListSecondaryModes();

    // Mobile: Close sidebar when switching tabs except for favorites (which should show sub-lists)
    if (window.innerWidth <= 1024 && tabId !== 'favorites') {
        const sidebar = document.getElementById('main-sidebar');
        if (sidebar && !sidebar.classList.contains('-translate-x-full')) {
            toggleSidebar();
        }
    }

    // Always clear sub-item highlight when switching top-level tabs
    document.querySelectorAll('[data-sidebar-list-id]').forEach(el => {
        el.classList.remove('active-sub-item');
        el.classList.add('t-text-muted');
    });

    // Reset Search Scope if switching to search/settings explicitly
    if (tabId === 'search') {
        initGlobalListSearch(); // [New] 强制重置 ListSearch 为 'global' 模式
        currentSearchScope = 'network';
        window.refreshSearchStatusVisibility?.();
        document.getElementById('search-source').classList.remove('hidden');
        document.getElementById('search-type').classList.remove('hidden');
        document.getElementById('page-title').innerText = "搜索音乐";

        const searchInput = document.getElementById('search-input');
        const searchTypeEl = document.getElementById('search-type');
        const searchSourceEl = document.getElementById('search-source');

        // 如果存在已保存的网络搜索结果且有效，直接无缝恢复，不发网络请求
        if (window.savedNetworkSearchState && window.savedNetworkSearchState.list && window.savedNetworkSearchState.list.length > 0) {
            const state = window.savedNetworkSearchState;
            if (searchInput) searchInput.value = state.keyword || '';
            if (searchTypeEl && state.type) searchTypeEl.value = state.type;
            if (searchSourceEl && state.source) searchSourceEl.value = state.source;
            window.lastSearchMeta = state.meta;
            window.serverPagedSearch = state.serverPagedSearch;
            window.viewingPlaylist = state.list;
            currentPage = state.page || 1;
            window.currentPage = currentPage;

            if (state.type === 'singer') {
                renderSingerResults(state.list);
            } else if (state.type === 'album') {
                renderAlbumResults(state.list);
            } else {
                renderResults(state.list);
            }
        } else {
            if (searchInput) {
                searchInput.placeholder = "搜索歌曲、歌手...";
                // 如果搜索框内容为空，则展示初始热搜状态，避免由于重用搜索界面展示本地列表导致的残留
                if (!searchInput.value.trim()) {
                    showInitialSearchState();
                }
            }
        }
    } else if (tabId === 'discover') {
        document.getElementById('page-title').innerText = "发现音乐";
        window.DiscoverManager?.init();
    }

    if (tabId === 'songlist') {
        document.getElementById('page-title').innerText = "歌单";
    }

    if (tabId === 'leaderboard') {
        document.getElementById('page-title').innerText = "排行榜";
        if (window.LeaderboardManager && !window.LeaderboardManager.initialized) {
            window.LeaderboardManager.init();
        }
    }

    if (tabId === 'localmusic') {
        const isCustomActive = !!(window.CustomDirManager && window.CustomDirManager.isActive);
        document.getElementById('page-title').innerText = isCustomActive ? "自定义目录" : "本地音乐";
    }

    // Collapse Favorites if leaving
    if (tabId !== 'favorites') {
        const favList = document.getElementById('favorites-children');
        const arrow = document.getElementById('favorites-arrow');
        if (favList && favList.style.height !== '0px') {
            favList.style.height = '0px';
            if (arrow) arrow.style.transform = 'rotate(-90deg)';
        }
    } else {
        document.getElementById('page-title').innerText = '我的收藏';
    }

    // Title update (handled above for search, others here)
    if (tabId === 'settings') {
        document.getElementById('page-title').innerText = '设置';
        // 确保设置界面的自定义源列表是最新的
        if (typeof loadCustomSources === 'function') {
            loadCustomSources();
        }
    }

    if (tabId === 'about') {
        document.getElementById('page-title').innerText = '关于';
        loadAboutContent();
    }

    // Auto-exit batch mode when switching tabs (Redundant but safe)
    if (window.batchMode && typeof toggleBatchMode === 'function') {
        toggleBatchMode();
    }
}

/**
 * 退出列表的二级模式（搜索框和批量模式、排序模式）
 */
function exitListSecondaryModes() {
    if (window.glSortMode && typeof toggleGlobalSortMode === 'function') {
        toggleGlobalSortMode(false);
    }
    if (window.ListSearch && window.ListSearch.state.active) {
        window.ListSearch.resetState();
    }
    if (window.batchMode) {
        // 搜索/歌单界面退出
        const batchToolbar = document.getElementById('batch-toolbar');
        const slBatchToolbar = document.getElementById('sl-batch-toolbar');
        if ((batchToolbar && !batchToolbar.classList.contains('hidden')) || (slBatchToolbar && !slBatchToolbar.classList.contains('hidden'))) {
            if (typeof toggleBatchMode === 'function') toggleBatchMode();
        }

        // 排行榜界面退出
        const lbBatchToolbar = document.getElementById('lb-batch-toolbar');
        if (lbBatchToolbar && !lbBatchToolbar.classList.contains('hidden')) {
            if (typeof toggleLbBatchMode === 'function') toggleLbBatchMode();
        }
    }
}

function getPlayerBuildInfo() {
    const config = window.CONFIG || {};
    const version = typeof config.version === 'string' && config.version.trim() && config.version !== 'unknown'
        ? config.version.trim() : 'unknown';
    const buildHash = typeof config.buildHash === 'string' && /^[a-f0-9]{7,64}$/i.test(config.buildHash)
        ? config.buildHash : 'unknown';
    const label = version === 'unknown' ? '版本信息不可用' : version;
    return { version, buildHash, label };
}

// Load About Content
async function loadAboutContent() {
    const aboutContainer = document.getElementById('about-content');
    if (!aboutContainer) return;

    try {
        const response = await fetch('/music/about.md');
        if (!response.ok) throw new Error('Failed to load about.md');
        const text = await response.text();

        // Render Markdown or HTML directly
        const { version, buildHash } = getPlayerBuildInfo();
        let content = text.replace(/{{version}}/g, () => escapeHtmlText(version));
        content = content.replace(/{{buildHash}}/g, buildHash);

        if (content.trim().startsWith('<style') || content.trim().startsWith('<div') || content.trim().startsWith('<')) {
            aboutContainer.innerHTML = content;
        } else if (window.marked) {
            aboutContainer.innerHTML = window.marked.parse(content);
        } else {
            aboutContainer.innerText = content; // Fallback
        }
        aboutContainer.classList.remove('animate-pulse');
    } catch (e) {
        console.error('Failed to load about content:', e);
        aboutContainer.classList.remove('animate-pulse');
        aboutContainer.innerHTML = typeof window.renderErrorState === 'function'
            ? window.renderErrorState({
                title: '加载关于页面失败',
                subtitle: '请检查网络连接或稍后重试',
                retryOnClick: 'loadAboutContent()',
                wrapperClass: 'py-12'
            })
            : '<p class="text-red-500">加载关于页面失败，请稍后重试。</p>';
    }
}

// Set Version on Load
document.addEventListener('DOMContentLoaded', () => {
    const versionEl = document.getElementById('app-version');
    if (versionEl) {
        const { version, buildHash } = getPlayerBuildInfo();
        versionEl.innerText = version === 'unknown' ? '版本信息不可用' : `${version} Web`;
        if (buildHash !== 'unknown') {
            versionEl.title = `build ${buildHash}`;
        }
    }

    // 恢复搜索来源缓存
    const cachedSearchSource = localStorage.getItem('search-source');
    if (cachedSearchSource) {
        const searchSourceEl = document.getElementById('search-source');
        if (searchSourceEl) searchSourceEl.value = cachedSearchSource;
    }

    // 为展开按钮添加悬放恢复逻辑
    const expandBtn = document.getElementById('btn-expand-panel');
    if (expandBtn) {
        expandBtn.addEventListener('mouseenter', () => {
            if (expandBtnTimeout) clearTimeout(expandBtnTimeout);
            expandBtn.classList.remove('faint');
        });
        expandBtn.addEventListener('mouseleave', () => {
            const footer = document.getElementById('player-footer');
            if (footer && footer.classList.contains('translate-y-[110%]')) {
                startExpandBtnTimer();
            }
        });
    }

    // 为歌词页顶部导航按钮添加交互恢复逻辑（支持桌面端悬停与移动端触屏操作唤醒）
    getDetailNavActionButtons().forEach(btn => {
        btn.addEventListener('mouseenter', () => {
            if (toggleLyricsBtnTimeout) clearTimeout(toggleLyricsBtnTimeout);
            setDetailNavButtonsFaint(false);
        });
        btn.addEventListener('mouseleave', () => {
            const view = document.getElementById('view-player-detail');
            if (view && !view.classList.contains('translate-y-[100%]')) {
                startToggleLyricsBtnTimer();
            }
        });
    });

    // 移动端/桌面端屏幕操作时唤醒顶部导航按钮并重置自动隐藏倒计时
    const viewPlayerDetail = document.getElementById('view-player-detail');
    if (viewPlayerDetail) {
        const wakeUpLyricsBtn = () => {
            if (!isLyricViewOpen) return;
            setDetailNavButtonsFaint(false);
            startToggleLyricsBtnTimer();
        };

        ['touchstart', 'touchmove', 'click', 'mousemove'].forEach(evt => {
            viewPlayerDetail.addEventListener(evt, wakeUpLyricsBtn, { passive: true });
        });
    }
});

// ==================== 播放队列 (Queue) 逻辑 ====================
let isQueueRendered = false;

function toggleQueueDrawer(targetIndex = null) {
    const drawer = document.getElementById('queue-drawer');
    if (!drawer) return;

    const isHidden = drawer.classList.contains('translate-x-full');
    if (isHidden) {
        if (typeof closeSideDrawers === 'function') closeSideDrawers('queue-drawer');
        drawer.classList.remove('translate-x-full');
        if (typeof updateSideDrawerBackdrop === 'function') updateSideDrawerBackdrop();
        renderQueue();
        // 自动定位当前歌曲
        setTimeout(() => {
            if (Number.isInteger(targetIndex)) scrollToSongInQueue(targetIndex);
            else scrollToCurrentSongInQueue(false);
        }, 350); // 等待抽屉打开动画完成

        // Hide sidebar if open on mobile
        if (window.innerWidth <= 1024) {
            const sidebar = document.getElementById('main-sidebar');
            if (sidebar && !sidebar.classList.contains('-translate-x-full')) {
                toggleSidebar();
            }
        }
    } else {
        drawer.classList.add('translate-x-full');
        document.getElementById('queue-list')?.replaceChildren();
        if (typeof updateSideDrawerBackdrop === 'function') updateSideDrawerBackdrop();
    }
}
window.toggleQueueDrawer = toggleQueueDrawer;

function scrollToSongInQueue(index) {
    const item = document.getElementById('queue-list')?.children[index];
    if (!item) return;
    item.scrollIntoView({ behavior: 'smooth', block: 'center' });
    item.classList.add('ring-2', 'ring-emerald-500/50', 'ring-inset');
    setTimeout(() => item.classList.remove('ring-2', 'ring-emerald-500/50', 'ring-inset'), 1000);
}

function revealSongInQueue(index) {
    const drawer = document.getElementById('queue-drawer');
    if (!drawer) return;
    if (drawer.classList.contains('translate-x-full')) toggleQueueDrawer(index);
    else scrollToSongInQueue(index);
}

/**
 * 定位播放队列中当前播放的歌曲
 * @param {boolean} flash 是否显示闪烁提醒效果
 */
function scrollToCurrentSongInQueue(flash = true) {
    const listContainer = document.getElementById('queue-list');
    if (!listContainer) return;

    // 根据 renderQueue 中的 active 状态类名进行查找
    const activeItem = listContainer.querySelector('.border-emerald-500');
    if (activeItem) {
        activeItem.scrollIntoView({ behavior: 'smooth', block: 'center' });

        if (flash) {
            // 闪烁高亮提醒
            activeItem.classList.add('ring-2', 'ring-emerald-500/50', 'ring-inset');
            setTimeout(() => {
                activeItem.classList.remove('ring-2', 'ring-emerald-500/50', 'ring-inset');
            }, 1000);
        }
    } else if (flash) {
        showInfo('当前播放歌曲不在队列中或尚未渲染');
    }
}
window.scrollToCurrentSongInQueue = scrollToCurrentSongInQueue;


function renderQueue() {
    const listContainer = document.getElementById('queue-list');
    const countEl = document.getElementById('queue-count');
    if (!listContainer) return;
    if (countEl) countEl.innerText = `${currentPlaylist.length} SONGS`;
    if (document.getElementById('queue-drawer')?.classList.contains('translate-x-full')) {
        listContainer.replaceChildren();
        return;
    }

    if (!currentPlaylist || currentPlaylist.length === 0) {
        listContainer.innerHTML = `
            <div class="flex flex-col items-center justify-center py-20 opacity-30 select-none">
                <i class="fas fa-music text-4xl mb-4"></i>
                <p class="text-xs font-bold uppercase tracking-widest">队列为空</p>
            </div>
        `;
        if (countEl) countEl.innerText = '0 SONGS';
        return;
    }

    if (countEl) countEl.innerText = `${currentPlaylist.length} SONGS`;

    listContainer.innerHTML = currentPlaylist.map((song, index) => {
        const isActive = index === currentIndex;
        return `
            <div class="group flex items-center gap-3 p-3 rounded-xl transition-all hover:t-bg-item-hover cursor-pointer relative ${isActive ? 't-bg-item-hover border-l-4 border-emerald-500 pl-2' : ''}"
                 onclick="playSongFromQueue(${index})">
                
                <div class="w-10 h-10 rounded-lg overflow-hidden flex-shrink-0 relative">
                    <img src="${getThumbnailUrl(song)}"
                         onerror="this.src='/music/assets/logo.svg'" 
                         loading="lazy" fetchpriority="low"
                         class="w-full h-full object-cover">
                    ${isActive ? '<div class="absolute inset-0 bg-emerald-500/20 flex items-center justify-center"><div class="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-ping"></div></div>' : ''}
                </div>
                
                <div class="flex-1 min-w-0">
                    <div class="flex items-center gap-1.5 min-w-0">
                        <div class="min-w-0 overflow-hidden">${createMarqueeHtml(song.name, 'text-sm font-bold ' + (isActive ? 'text-emerald-500' : 't-text-main'))}</div>
                        ${window.SongMvManager ? window.SongMvManager.renderBadge(song) : ''}
                    </div>
                    <div class="flex items-center gap-1.5 mt-0.5 min-w-0 leading-tight">
                        ${createMarqueeHtml(song.singer, 'text-[11px] t-text-muted')}
                    </div>
                    <div data-rating-badges class="flex items-center gap-1 mt-0.5 overflow-hidden whitespace-nowrap">
                        ${getSourceTags(song, { compact: true, queueIndex: index })}
                        ${getQualityTags(song)}
                        <span class="flex-shrink-0 inline-flex items-center" data-server-badge="${window.ServerFileState ? window.ServerFileState.songKey(song) : ''}"></span>
                    </div>
                </div>

                <div class="flex items-center gap-1 opacity-100 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                    ${!isActive ? `<button onclick="event.stopPropagation(); enqueueSong(currentPlaylist[${index}], true)" class="p-2 text-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 rounded-lg transition-colors" title="下一首播放">
                        <i class="fas fa-step-forward text-xs"></i>
                    </button>` : ''}
                    <button onclick="event.stopPropagation(); openPlaylistAddModalForSongObject(currentPlaylist[${index}])" class="p-2 text-emerald-500 hover:bg-emerald-50 rounded-lg transition-colors" title="添加到歌单">
                        <i class="fas fa-plus text-xs"></i>
                    </button>
                    <button aria-label="从队列移除" title="从队列移除" onclick="event.stopPropagation(); removeFromQueue(${index})" class="p-2 text-gray-400 hover:text-red-500 transition-colors">
                        <i class="fas fa-trash-alt text-xs"></i>
                    </button>
                    <div class="p-2 text-gray-400 cursor-grab active:cursor-grabbing queue-drag-handle">
                        <i class="fas fa-grip-lines text-xs"></i>
                    </div>
                </div>
            </div>
        `;
    }).join('');
    window.ServerFileState?.paintBadges(listContainer);

    // Initialize/Update Sortable (Supports Mobile Touch)
    if (typeof Sortable !== 'undefined' && listContainer) {
        try {
            const oldSortable = Sortable.get(listContainer);
            if (oldSortable) oldSortable.destroy();
        } catch (e) { }

        Sortable.create(listContainer, {
            animation: 200,
            handle: '.queue-drag-handle',
            ghostClass: 'sortable-ghost-solid',
            chosenClass: 'sortable-chosen-item',
            dragClass: 'sortable-drag-item',
            forceFallback: true,
            fallbackOnBody: true,
            delay: 100,
            delayOnTouchOnly: true,
            touchStartThreshold: 3,
            onStart: () => {
                document.body.classList.add('select-none');
            },
            onEnd: (evt) => {
                document.body.classList.remove('select-none');
                const oldIndex = evt.oldIndex;
                const newIndex = evt.newIndex;
                if (oldIndex === newIndex) return;

                // Reorder currentPlaylist
                const movedItem = currentPlaylist.splice(oldIndex, 1)[0];
                currentPlaylist.splice(newIndex, 0, movedItem);

                // Update currentIndex if it was affected
                if (currentIndex === oldIndex) {
                    currentIndex = newIndex;
                } else if (oldIndex < currentIndex && newIndex >= currentIndex) {
                    currentIndex--;
                } else if (oldIndex > currentIndex && newIndex <= currentIndex) {
                    currentIndex++;
                }

                renderQueue();
                savePlaybackState();
                showInfo('播放顺序已更新');
            }
        });
    }

    // Update status to show hint if more than 1 item
    const tip = document.getElementById('queue-tip');
    if (tip) {
        if (currentPlaylist.length > 1) tip.classList.remove('hidden');
        else tip.classList.add('hidden');
    }

    // Apply dynamic marquee checks for the queue list
    applyMarqueeChecks();
}

function playSongFromQueue(index) {
    if (!currentPlaylist[index]) return;
    playSong(currentPlaylist[index], index);
}
window.playSongFromQueue = playSongFromQueue;

function removeFromQueue(index) {
    if (!currentPlaylist || index < 0 || index >= currentPlaylist.length) return;

    const removedId = currentPlaylist[index].id;
    currentPlaylist.splice(index, 1);

    // If we removed the currently playing song's index, we need to adjust currentIndex
    if (index === currentIndex) {
        // [Optional] Auto-play next or just stop? Here we just adjust index for next song
        // Typically people expect it to stay at same index but if it was last, wrap around
        if (currentPlaylist.length === 0) {
            currentIndex = -1;
            shouldAutoRecoverPlayback = false;
            try { audio.pause(); } catch (e) { }
        } else if (currentIndex >= currentPlaylist.length) {
            currentIndex = 0; // Wrap to start
        }
        // [Think] Should we auto-play next? Usually delete means "remove but keep playing current"
        // But if user clicks delete on current, maybe skip to next.
        // For now, let's keep playing but adjust index.
    } else if (index < currentIndex) {
        currentIndex--;
    }

    syncPlaybackQueueTrackers();
    preSelectedNextIndex = null;
    renderQueue();
    savePlaybackState(); // Save state after removal
    showSuccess('已从队列移除');
}
window.removeFromQueue = removeFromQueue;

async function clearQueue() {
    if (!currentPlaylist || currentPlaylist.length === 0) return;
    if (await showSelect('清空队列', '确定要清空当前播放队列吗？', { danger: true })) {
        currentPlaylist = [];
        currentIndex = -1;
        queuedNextSongs = [];
        preSelectedNextIndex = null;
        resetRandomPlayState();
        shouldAutoRecoverPlayback = false;
        try { audio.pause(); } catch (e) { }
        renderQueue();
        savePlaybackState(); // Save empty state
        showInfo('队列已清空');
    }
}
window.clearQueue = clearQueue;

// --- Native Drag & Drop Handlers (Removed, replaced by SortableJS) ---
// ===============================================

// Search Logic
function handleSearchKeyPress(e) {
    if (e.isComposing || e.keyCode === 229 || window.SearchSuggestions?.composing) return;
    if (e.key === 'Enter') {
        if (typeof hideSearchSuggestions === 'function') hideSearchSuggestions();
        doSearch();
    }
}

/**
 * 快速跳转到搜索页并执行查询
 * @param {string} query 搜索关键词
 * @param {string} source 可选，切换到指定搜索源
 */
function performSearch(query, source = null) {
    if (!query || query === '暂无播放' || query === '选择一首歌曲播放') return;

    // 预处理：移除括号及其内容 (支持中英文括号)，通常用于移除“歌曲名 (DJ版)”中的补充信息
    let cleanedQuery = query.replace(/\s*[\(\uff08].*?[\)\uff09]\s*/g, ' ').trim();
    // 避免因为移除内容导致的连续多余空格
    cleanedQuery = cleanedQuery.replace(/\s+/g, ' ');

    // 切换到搜索页
    switchTab('search');

    // 如果指定了源且属于支持的源，则更新选择框
    const sourceEl = document.getElementById('search-source');
    const validSources = ['kw', 'kg', 'tx', 'wy', 'mg'];
    if (source && sourceEl && validSources.includes(source)) {
        sourceEl.value = source;
    }

    // 重置搜索范围到全网搜索
    if (typeof currentSearchScope !== 'undefined') {
        currentSearchScope = 'network';
        window.refreshSearchStatusVisibility?.();
    }

    // 设置搜索框内容
    const searchInput = document.getElementById('search-input');
    if (searchInput) {
        searchInput.value = cleanedQuery || query; // 如果清理后为空，回退到原查询
        // 触发搜索
        doSearch();
    }
}
window.performSearch = performSearch;

/**
 * 点击歌曲关联的歌手名，优先跳转到对应平台（网易云/QQ）的歌手简介页；
 * 不支持歌手详情的平台则降级为搜索该歌手。
 * @param {string} rawSinger 歌手名
 * @param {string} source 音源标识 (wy/tx/kw/kg/mg...)
 * @param {Object|null} song 可选歌曲对象，若包含歌手ID可直接跳转
 * @param {{ skipPicker?: boolean }} options 可选项
 */
async function navigateToSongArtist(rawSinger, source, song = null, options = {}) {
    if (!rawSinger || rawSinger === '暂无播放' || rawSinger === '选择一首歌曲播放' || rawSinger === '未知歌手') return;

    const singers = String(rawSinger).split(/[、&,，]| \/ /).map(s => s.trim()).filter(Boolean);
    let targetSinger = singers[0] || String(rawSinger).trim();
    if (!options.skipPicker && singers.length > 1) {
        const selected = await showOptions('查看歌手', '识别到多个歌手，请选择要查看的对象：', singers.map(escapeHtmlText));
        if (!selected) return;
        targetSinger = selected;
    }

    const supportedSources = ['wy', 'tx'];
    if (!supportedSources.includes(source)) {
        performSearch(targetSinger, source);
        return;
    }

    const directArtistId = singers.length <= 1 ? (song?.artistId || song?.singerId || song?.singermid) : '';
    const activeViewEl = document.querySelector('[id^="view-"]:not(.hidden)');
    const previousTab = activeViewEl ? activeViewEl.id.replace(/^view-/, '') : 'search';

    switchTab('search');
    if (previousTab && previousTab !== 'search') {
        window.searchDetailOrigin = {
            scope: previousTab === 'discover' ? 'discover' : 'tab',
            fromDiscover: previousTab === 'discover',
            fromTab: previousTab
        };
    }
    const searchInput = document.getElementById('search-input');
    const searchType = document.getElementById('search-type');
    const searchSource = document.getElementById('search-source');
    if (searchInput) searchInput.value = targetSinger;
    if (searchType) searchType.value = 'singer';
    if (searchSource) {
        Array.from(searchSource.options).forEach(opt => {
            opt.disabled = false;
        });
        searchSource.value = source;
    }
    if (typeof currentSearchScope !== 'undefined') {
        currentSearchScope = 'network';
        window.refreshSearchStatusVisibility?.();
    }

    if (directArtistId && typeof enterArtist === 'function') {
        await enterArtist(String(directArtistId), source);
        return;
    }

    const resultsContainer = document.getElementById('search-results');
    if (resultsContainer) {
        resultsContainer.innerHTML = '<div class="flex flex-col items-center justify-center py-24 text-center t-text-muted"><i class="fas fa-circle-notch fa-spin text-3xl text-emerald-500 mb-3"></i><p class="text-sm">正在查找对应平台歌手信息...</p></div>';
    }

    try {
        const headers = {};
        if (typeof authToken !== 'undefined' && authToken) headers['x-user-token'] = authToken;
        if (typeof getUserAuthHeaders === 'function') Object.assign(headers, getUserAuthHeaders());
        const res = await fetch(`${API_BASE}/search?name=${encodeURIComponent(targetSinger)}&source=${encodeURIComponent(source)}&type=singer&page=1`, { headers });
        const data = await res.json();
        const list = Array.isArray(data) ? data : (Array.isArray(data?.list) ? data.list : []);
        const normalizedTarget = targetSinger.trim().toLowerCase();
        const matched = list.find(item => String(item.name || '').trim().toLowerCase() === normalizedTarget) || list[0];
        if (matched && matched.id && typeof enterArtist === 'function') {
            await enterArtist(String(matched.id), source);
            return;
        }
    } catch (_) {
        // 降级为普通歌手搜索
    }

    if (typeof doSearch === 'function') {
        doSearch();
    } else {
        performSearch(targetSinger, source);
    }
}
window.navigateToSongArtist = navigateToSongArtist;

let lastSearchResultList = null;
let lastSearchType = null;

function handleSearchTypeChange() {
    const typeSelect = document.getElementById('search-type');
    const sourceSelect = document.getElementById('search-source');
    if (!typeSelect || !sourceSelect) return;

    // 所有音源（wy/tx/kg/kw/mg 及聚合）均已支持歌曲/歌手/专辑搜索
    Array.from(sourceSelect.options).forEach(opt => { opt.disabled = false; });
    doSearch();
}
window.handleSearchTypeChange = handleSearchTypeChange;

const SOURCES = ['kw', 'kg', 'tx', 'wy', 'mg'];

function isPagedNetworkResult(list) {
    const detailVisible = ['artist-detail-header', 'album-detail-header'].some(id => {
        const header = document.getElementById(id);
        return header && !header.classList.contains('hidden');
    });
    return window.currentSearchScope === 'network' && !!window.networkSongSearch &&
        !detailVisible && !window.glSortMode && window.networkSongSearch.state.list === list;
}

function renderNetworkSearchFooter(visible) {
    const footer = document.getElementById('network-search-more');
    if (!footer) return;
    const showAll = typeof settings !== 'undefined' && settings && settings.itemsPerPage === 'all';
    footer.classList.toggle('hidden', !visible || showAll);
    if (!visible) return;
    const state = window.networkSongSearch.state;
    const remaining = state.providers.filter(provider => !provider.done);
    const failed = state.providers.filter(provider => provider.error);
    if (!showAll) {
        const info = document.getElementById('network-search-count');
        if (info) info.textContent = `已加载 ${state.list.length} 首` + (failed.length ? ` · ${failed.map(p => getSourceName(p.source)).join('、')}暂未加载成功` : '');
        const button = document.getElementById('network-search-load-more');
        if (button) {
            button.disabled = state.loading || window.networkSongSearch.navigating || !remaining.length;
            button.textContent = state.loading ? '正在加载…' : !remaining.length ? '已加载全部可用结果' : failed.length ? '加载更多 / 重试失败音源' : '加载更多';
        }
    }
    footer.setAttribute('aria-busy', String(state.loading));
    if (state.loading || window.networkSongSearch.navigating) {
        const next = document.getElementById('search-btn-next');
        if (next) next.disabled = true;
    }
}

async function searchNetworkSongs(keyword, source, headers, request, append = false) {
    const search = append ? window.networkSongSearch : window.PagedMusicSearch.create({
        keyword, sources: source === 'all' ? SOURCES : [source], limit: 30,
        merge: source === 'all' && settings.mergeAggregatedSearch !== false,
        preferredSources: typeof getMergeSourcePriority === 'function' ? getMergeSourcePriority() : undefined,
    });
    if (!append) window.networkSongSearch = search;
    const current = () => request.current() && window.networkSongSearch === search &&
        window.currentSearchScope === 'network';
    window.serverPagedSearch = false;
    window.lastSearchMeta = null;
    const loading = search.load({
        current,
        fetchPage: (provider, page, limit) => request.json(`${API_BASE}/search?name=${encodeURIComponent(keyword)}&source=${provider}&page=${page}&limit=${limit}&type=song`, headers, 10000),
        progress: (done, total) => window.setSearchStatus(`正在加载：${done}/${total} 个音源已完成`, true),
    });
    renderNetworkSearchFooter(append);
    await loading;
    if (!current()) {
        if (isPagedNetworkResult(window.viewingPlaylist)) renderNetworkSearchFooter(true);
        return;
    }
    const state = search.state;
    const failed = state.providers.filter(provider => provider.error);
    const message = `已加载 ${state.list.length} 首 · ${state.providers.filter(p => p.page > 0).length}/${state.providers.length} 个音源已返回` +
        (failed.length ? ` · ${failed.map(p => getSourceName(p.source)).join('、')}可重试` : '');
    window.setSearchStatus(message, false);
    if (!append) currentPage = 1;
    window.currentPage = currentPage;
    window.savedNetworkSearchState = {
        keyword, source, type: 'song', list: state.list, page: currentPage, meta: null, serverPagedSearch: false,
    };
    // The new round stays behind existing rows. Preserve scroll and selected IDs.
    const container = document.getElementById('search-results');
    const scrollTop = container?.scrollTop || 0;
    window.viewingPlaylist = state.list;
    if (append && window.ListSearch?.state.active) window.ListSearch.handleSearch();
    else renderResults(state.list);
    if (!state.list.length && failed.length && container) {
        const header = document.getElementById('search-results-header');
        if (header) header.classList.add('hidden');
        container.innerHTML = '<div class="dislike-empty-state"><i class="fas fa-exclamation-circle" aria-hidden="true"></i><p>暂未获得结果</p><small>部分音源加载失败，可点击下方按钮重试失败音源</small></div>';
    }
    if (append && container) container.scrollTop = scrollTop;
    renderNetworkSearchFooter(true);
}

window.loadMoreNetworkSongs = async function ({ navigation = false } = {}) {
    const search = window.networkSongSearch;
    if (!search || search.state.loading || (search.navigating && !navigation) || !isPagedNetworkResult(window.viewingPlaylist)) return;
    if (document.getElementById('search-input')?.value.trim() !== search.state.keyword) return;
    const request = window.SearchRequests.begin();
    const headers = { ...getUserAuthHeaders() };
    if (typeof authToken !== 'undefined' && authToken) headers['x-user-token'] = authToken;
    await searchNetworkSongs(search.state.keyword, window.savedNetworkSearchState?.source || 'all', headers, request, true);
    return request.current() && window.networkSongSearch === search;
};

window.goToNetworkResultPage = async function (page) {
    const search = window.networkSongSearch;
    if (!search || search.state.loading || search.navigating || !isPagedNetworkResult(window.viewingPlaylist)) return;
    const displayCount = () => window.ListSearch ? window.ListSearch.getDisplayList(search.state.list).length : search.state.list.length;
    const showAll = settings.itemsPerPage === 'all';
    const size = Math.max(1, parseInt(settings.itemsPerPage) || 20);
    const target = Math.max(1, Math.floor(Number(page) || 1));
    const originPage = currentPage;
    const current = () => window.networkSongSearch === search && isPagedNetworkResult(window.viewingPlaylist);
    search.navigating = true;
    const container = typeof document !== 'undefined' ? document.getElementById('search-results') : null;
    const savedScrollTop = container ? container.scrollTop : 0;
    try {
        // Fill a partial page before moving onto it, so newly fetched rows are
        // not silently skipped between the old last page and the next one.
        while ((showAll || displayCount() < target * size) && search.state.providers.some(p => !p.done)) {
            const before = search.state.list.length;
            const beforeDisplay = displayCount();
            const committed = await window.loadMoreNetworkSongs({ navigation: true });
            if (!committed || !current() || currentPage !== originPage) return;
            if (showAll || search.state.list.length === before || displayCount() === beforeDisplay || search.state.providers.some(p => p.error)) break;
        }
        if (!current()) return;
        if (showAll) {
            currentPage = 1;
            window.currentPage = 1;
            if (window.savedNetworkSearchState && window.currentSearchScope === 'network') {
                window.savedNetworkSearchState.page = 1;
            }
        } else {
            const maxPage = Math.max(1, Math.ceil(displayCount() / size));
            goToResultPage(Math.min(target, maxPage));
        }
    } finally {
        search.navigating = false;
        if (current()) {
            renderResults(search.state.list);
            if (showAll && container) container.scrollTop = savedScrollTop;
            renderNetworkSearchFooter(true);
        }
    }
};

//搜索歌曲
async function doSearch(page = 1, append = false) {
    const input = document.getElementById('search-input')?.value.trim() || '';
    if (!input) {
        // 搜索框为空时不进行任何操作，不回到主页
        return;
    }
    const request = window.SearchRequests.begin();
    window.setSearchStatus();
    renderNetworkSearchFooter(false);
    const typeEl = document.getElementById('search-type');
    const type = typeEl ? typeEl.value : 'song';

    // 触发搜索时隐藏联想词
    if (typeof hideSearchSuggestions === 'function') hideSearchSuggestions();

    // 新搜索开始，隐藏返回按钮并清空记录
    const backBtn = document.getElementById('search-back-btn');
    if (backBtn) backBtn.classList.add('hidden');
    lastSearchResultList = null;
    lastSearchType = null;

    // 只有在开启全新搜索（第一页且非追加模式）时才重置局部过滤状态
    if (window.ListSearch && page === 1 && !append) window.ListSearch.resetState();

    const resultsContainer = document.getElementById('search-results');

    // Local Search Logic
    const isLibrarySearch = currentSearchScope === 'lib_artists' || currentSearchScope === 'lib_albums';
    const isLocalSongSearch = type === 'song' && (currentSearchScope === 'local_list' || currentSearchScope === 'local_all');

    if (isLibrarySearch || isLocalSongSearch) {
        if (!input) {
            if (currentSearchScope === 'lib_artists') renderLibraryArtists(window.libraryData.artists);
            else if (currentSearchScope === 'lib_albums') renderLibraryAlbums(window.libraryData.albums);
            else renderResults(viewingPlaylist);
            return;
        }

        let targets = [];
        if (currentSearchScope === 'lib_artists') targets = window.libraryData.artists;
        else if (currentSearchScope === 'lib_albums') targets = window.libraryData.albums;
        else if (currentSearchScope === 'local_list') {
            const listId = window.currentViewingListId || 'default';
            if (listId === 'dislike_songs') {
                // [Fix] 不喜欢列表从 DislikeManager 读取
                targets = window.DislikeManager?.state.dislikeList || [];
            } else if (currentListData) {
                if (listId === 'default') targets = currentListData.defaultList;
                else if (listId === 'love') targets = currentListData.loveList;
                else {
                    const uList = currentListData.userList.find(l => l.id === listId);
                    if (uList) targets = uList.list;
                }
            }
        } else {
            if (currentListData) {
                targets = [
                    ...(currentListData.defaultList || []),
                    ...(currentListData.loveList || []),
                    ...(currentListData.userList || []).flatMap(l => l.list)
                ];
            }
        }

        const lower = input.toLowerCase();
        const filtered = targets.filter(item =>
            (item.name && item.name.toLowerCase().includes(lower)) ||
            (item.singer && item.singer.toLowerCase().includes(lower)) ||
            (item.artistName && item.artistName.toLowerCase().includes(lower)) ||
            (item.id && String(item.id).toLowerCase().includes(lower))
        );

        if (currentSearchScope === 'lib_artists') renderLibraryArtists(filtered);
        else if (currentSearchScope === 'lib_albums') renderLibraryAlbums(filtered);
        else renderResults(filtered);
        return;
    }

    // Network Search Logic
    const source = document.getElementById('search-source').value;
    localStorage.setItem('search-source', source);

    // 歌手/专辑/歌单沿用原分页；网络歌曲由独立状态管理器分批加载。
    const appendableServerSearch = type !== 'song';
    window.serverPagedSearch = appendableServerSearch;

    if (!input) {
        window.savedNetworkSearchState = null;
        showInitialSearchState();
        return;
    }

    if (!append) {
        currentSearch = { name: input, source };
        currentPage = 1;
        window.currentNetworkPage = page;
        resultsContainer.innerHTML = '<div class="flex items-center justify-center h-full"><i class="fas fa-spinner fa-spin text-4xl text-emerald-500"></i></div>';
    } else {
        window.currentNetworkPage = page;
    }

    const sourceName = typeof getSourceName === 'function' ? getSourceName(source) : source;
    if (source === 'all') {
        window.setSearchStatus(`已完成 0/${SOURCES.length} 个音源，找到 0 条结果`, true);
    } else {
        window.setSearchStatus(`正在搜索 ${sourceName}...`, true);
    }
    const failures = [];
    try {
        const headers = {};
        if (typeof authToken !== 'undefined' && authToken) headers['x-user-token'] = authToken;
        Object.assign(headers, getUserAuthHeaders());

        if (type === 'song') {
            clearSearchDetailView();
            await searchNetworkSongs(input, source, headers, request);
            return;
        }

        if (!append) clearSearchDetailView();

        const renderSearchByType = (searchType, items) => {
            if (searchType === 'singer') renderSingerResults(items);
            else if (searchType === 'album') renderAlbumResults(items);
            else renderResults(items);
        };

        const pageInfoEl = document.getElementById('page-info');
        let list = [];
        const isEntitySearch = type === 'singer' || type === 'album';
        const shouldMergeEntities = isEntitySearch && settings.mergeAggregatedSearch !== false && !!window.EntityMerge;
        const preferredSources = typeof getMergeSourcePriority === 'function' ? getMergeSourcePriority() : undefined;

        if (source === 'all') {
            if (pageInfoEl) pageInfoEl.innerText = '聚合搜索 (各源并发获取)...';

            let partial = [];
            let mergedList = [];
            let completed = 0;
            const rankEntitiesOrFallback = items => {
                if (isEntitySearch && window.EntityMerge) {
                    return window.EntityMerge.rank(items, input, { type, preferredSources });
                }
                return window.sortSearchResults ? window.sortSearchResults(items, input, false) : items;
            };

            const promises = SOURCES.map(async provider => {
                try {
                    const limitParam = isEntitySearch ? '&limit=20' : '';
                    const data = await request.json(`${API_BASE}/search?name=${encodeURIComponent(input)}&source=${provider}&page=${page}${limitParam}&type=${type}`, headers, 12000);
                    const arr = Array.isArray(data) ? data : (Array.isArray(data?.list) ? data.list : null);
                    if (!arr || data?.error) throw new Error('音源返回错误');
                    const items = arr.map(item => ({ ...item, source: provider }));
                    partial.push(...items);
                    if (shouldMergeEntities) {
                        mergedList = window.EntityMerge.mergeInto([], partial, { type, preferredSources });
                    }
                    const currentPool = shouldMergeEntities ? mergedList : partial;
                    if (request.current() && currentPool.length) {
                        const visible = rankEntitiesOrFallback(currentPool);
                        renderSearchByType(type, visible);
                    }
                    return items;
                } catch (error) {
                    failures.push(provider);
                    return [];
                } finally {
                    completed++;
                    if (request.current()) {
                        const count = (shouldMergeEntities ? mergedList : partial).length;
                        const countLabel = shouldMergeEntities ? `聚合后 ${count} 条结果` : `找到 ${count} 条结果`;
                        window.setSearchStatus(`已完成 ${completed}/${SOURCES.length} 个音源，${countLabel}`, true);
                    }
                }
            });
            await Promise.all(promises);
            if (!request.current()) return;
            if (failures.length === SOURCES.length) throw new Error('所有音源请求失败或超时，请重试或切换音源');
            if (type === 'singer' && shouldMergeEntities && typeof window.EntityMerge.getHomonymCandidates === 'function') {
                const homonymTargets = window.EntityMerge.getHomonymCandidates(partial, 80);
                if (homonymTargets.length > 0) {
                    window.setSearchStatus('正在校验重名歌手作品重合度...', true);
                    try {
                        const fpController = new AbortController();
                        const fpTimer = setTimeout(() => fpController.abort(), 6500);
                        const fpRes = await fetch(`${API_BASE}/singerFingerprints`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', ...headers },
                            body: JSON.stringify({ singers: homonymTargets }),
                            signal: fpController.signal,
                        });
                        clearTimeout(fpTimer);
                        if (fpRes.ok && request.current()) {
                            const fpData = await fpRes.json();
                            if (fpData?.fingerprints) {
                                mergedList = window.EntityMerge.mergeInto([], partial, {
                                    type: 'singer',
                                    preferredSources,
                                    fingerprints: fpData.fingerprints,
                                });
                            }
                        }
                    } catch (fpErr) {
                        // 指纹校验超时或失败时保持未误合的分组结果
                    }
                    if (!request.current()) return;
                }
            }
            list = rankEntitiesOrFallback(shouldMergeEntities ? mergedList : partial);
        } else {
            if (pageInfoEl && type === 'song') pageInfoEl.innerText = `正在取${sourceName}全部结果...`;
            const data = await request.json(`${API_BASE}/search?name=${encodeURIComponent(input)}&source=${source}&type=${type}&page=${page}`, headers);
            if (!request.current()) return;

            const songList = Array.isArray(data) ? data : (data && Array.isArray(data.list) ? data.list : null);

            if (!songList) {
                console.error('[Search] 后端返回数据格式错误:', data);
                throw new Error((data && (data.error || data.message)) || '搜索返回的数据格式错误');
            }

            list = songList.map(item => ({ ...item, source }));
            if (type === 'song') {
                window.lastSearchMeta = {
                    total: data.total || songList.length,
                    fetchedPages: data.fetchedPages || 1,
                    pageSize: data.pageSize || songList.length,
                    hasMore: data.hasMore || false,
                };
            }
        }

        if (!request.current()) return;
        const totalCount = list ? list.length : 0;
        let completionMsg = '';
        if (source === 'all') {
            const successCount = SOURCES.length - failures.length;
            const unitLabel = type === 'singer' ? '位歌手' : (type === 'album' ? '张专辑' : '条结果');
            const summaryPart = shouldMergeEntities ? `聚合后共 ${totalCount} ${unitLabel}` : `找到 ${totalCount} ${unitLabel}`;
            if (failures.length === 0) {
                completionMsg = `全部 ${SOURCES.length}/${SOURCES.length} 个音源成功，${summaryPart}`;
            } else {
                const failedNames = failures.map(s => (typeof getSourceName === 'function' ? getSourceName(s) : s)).join('、');
                completionMsg = `已完成 ${successCount}/${SOURCES.length} 个音源，${summaryPart}，${failedNames}源失败`;
            }
        } else {
            completionMsg = `找到 ${totalCount} 条结果`;
        }
        window.setSearchStatus(completionMsg, false);
        // 歌手/专辑/歌单仍支持 append 追加翻页
        if (append && appendableServerSearch && (type === 'singer' || type === 'album')) {
            if (list && list.length > 0) {
                list.forEach((item, idx) => {
                    if (!item.id || item.id === 'undefined') {
                        item.id = item.songmid || item.songId || item.hash || item.copyrightId || item.mid || item.mediaMid || `temp_${Date.now()}_${idx}_append`;
                    }
                });
            }
            const existingIds = new Set((window.viewingPlaylist || []).map(item => String(item.id)));
            const newItems = list.filter(item => !existingIds.has(String(item.id)));

            if (newItems.length > 0) {
                const combinedList = [...(window.viewingPlaylist || []), ...newItems];
                currentPage++;
                if (type === 'singer') renderSingerResults(combinedList);
                else if (type === 'album') renderAlbumResults(combinedList);
                else renderResults(combinedList);
                window.savedNetworkSearchState = {
                    keyword: input,
                    source: source,
                    type: type,
                    list: combinedList,
                    page: currentPage,
                    meta: window.lastSearchMeta || null,
                    serverPagedSearch: window.serverPagedSearch
                };
            } else {
                showInfo('没有更多搜索结果了');
            }
        } else {
            if (type === 'singer') renderSingerResults(list);
            else if (type === 'album') renderAlbumResults(list);
            else renderResults(list);
            if (type === 'song' && window.lastSearchMeta && window.lastSearchMeta.hasMore) {
                showInfo(`该平台报 ${window.lastSearchMeta.total} 条，本次取到 ${list.length} 条（受平台页数墙与取数预算限制，未全部取回）`);
            }
            window.savedNetworkSearchState = {
                keyword: input,
                source: source,
                type: type,
                list: list,
                page: currentPage,
                meta: window.lastSearchMeta || null,
                serverPagedSearch: window.serverPagedSearch
            };
        }
    } catch (e) {
        if (!request.current()) return;
        window.setSearchStatus(e.message || '搜索失败，请重试或切换音源', false);
        console.error('[Search] 搜索失败:', e);
        if (append) {
            try {
                showError(`搜索追加出错: ${e.message}`);
            } catch (err) {
                showError(`搜索追加出错: ${e.message}`);
            }
        } else {
            const hasExistingRows = resultsContainer.querySelector('table, tbody tr, .grid');
            if (!hasExistingRows) {
                resultsContainer.innerHTML = `<div class="text-center text-red-500 p-8">搜索出错: ${escapeHtmlText(e.message)}</div>`;
            }
        }
    }
}

function changePage(delta) {
    const source = document.getElementById('search-source').value;
    if (source === 'all') {
        showInfo('聚合搜索模式暂不支持翻页');
        return;
    }
    const newPage = currentPage + delta;
    if (newPage < 1) return;
    doSearch(newPage);
}

// ========== 热搜功能 ==========
let hotSearchMultiCache = {};
const HOT_SEARCH_SOURCES = ['wy', 'tx', 'kg', 'kw', 'mg'];
const HOT_SEARCH_CACHE_DURATION = 5 * 60 * 1000; // 5分钟缓存
const HOT_SEARCH_TABS = [
    { id: 'all', name: '全网聚合' },
    { id: 'wy', name: '网易云' },
    { id: 'tx', name: 'QQ' },
    { id: 'kg', name: '酷狗' },
    { id: 'kw', name: '酷我' },
    { id: 'mg', name: '咪咕' }
];

function normalizeHotSearchSource(source) {
    return HOT_SEARCH_TABS.some(tab => tab.id === source) ? source : 'all';
}

function renderDefaultSearchEmptyState(container) {
    if (!container) return;
    container.innerHTML = `
        <div class="dislike-empty-state">
            <i class="fas fa-music text-6xl opacity-20"></i>
            <p>输入关键词开始搜索音乐</p>
        </div>
    `;
}

function renderHotSearchShell(container, source, bodyHtml) {
    if (!container) return;
    const currentSource = normalizeHotSearchSource(source);
    container.innerHTML = `
        <div class="hot-search-container px-4 py-8 md:p-8">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6 pb-2 border-b t-border-main/50">
                <div class="flex items-center">
                    <i class="fas fa-fire text-orange-500 text-2xl mr-3"></i>
                    <h3 class="text-xl font-bold t-text-main">热门搜索</h3>
                </div>
                <!-- Platform Tabs -->
                <div class="flex items-center gap-1.5 overflow-x-auto hide-scrollbar pb-1">
                    ${HOT_SEARCH_TABS.map(tab => `
                        <button onclick="switchHotSearchTab('${tab.id}')"
                                class="px-3 py-1.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap ${currentSource === tab.id ? 'bg-emerald-500 text-white shadow-sm' : 't-bg-panel hover:t-bg-main t-text-muted border t-border-main'}">
                            ${tab.name}
                        </button>
                    `).join('')}
                </div>
            </div>
            ${bodyHtml}
        </div>
    `;
}

function renderHotSearchLoading(container, source = 'all') {
    renderHotSearchShell(container, source, `
        <div class="dislike-empty-state py-12">
            <i class="fas fa-spinner fa-spin text-4xl text-emerald-500"></i>
            <p>正在获取热门搜索...</p>
        </div>
    `);
}

async function fetchHotSearch(source = 'all', force = false) {
    if (!force && hotSearchMultiCache[source] && (Date.now() - hotSearchMultiCache[source].time < HOT_SEARCH_CACHE_DURATION)) {
        return hotSearchMultiCache[source].data;
    }

    try {
        if (source === 'all') {
            const promises = HOT_SEARCH_SOURCES.map(s =>
                fetch(`${API_BASE}/hotSearch?source=${s}`, { priority: 'low' })
                    .then(res => res.ok ? res.json() : { list: [] })
                    .then(d => ({ source: s, list: Array.isArray(d.list) ? d.list : [] }))
                    .catch(() => ({ source: s, list: [] }))
            );
            const results = await Promise.all(promises);

            // 交替合并多源热搜榜首（最热排在前面，去重）
            const combinedList = [];
            const seen = new Set();
            const maxLen = Math.max(...results.map(r => r.list.length), 0);

            for (let i = 0; i < maxLen; i++) {
                for (const res of results) {
                    const kw = res.list[i];
                    if (kw && typeof kw === 'string' && !seen.has(kw.trim().toLowerCase())) {
                        seen.add(kw.trim().toLowerCase());
                        combinedList.push(kw.trim());
                    }
                }
            }

            const allData = { source: 'all', list: combinedList };
            if (combinedList.length > 0) {
                hotSearchMultiCache['all'] = { time: Date.now(), data: allData };
            }
            return allData;
        } else {
            const res = await fetch(`${API_BASE}/hotSearch?source=${source}`, { priority: 'low' });
            if (!res.ok) {
                throw new Error(`获取热搜失败: ${res.status}`);
            }
            const data = await res.json();
            if (!data.source) data.source = source;
            if (Array.isArray(data.list) && data.list.length > 0) {
                hotSearchMultiCache[source] = { time: Date.now(), data };
            }
            return data;
        }
    } catch (e) {
        console.error('[HotSearch] 获取热搜失败:', e);
        return null;
    }
}

function renderHotSearch(data, source = 'all') {
    const container = document.getElementById('search-results');
    const header = document.getElementById('search-results-header');

    // 隐藏表头
    if (header) {
        header.classList.add('hidden');
    }

    if (!container) return;

    // [Fix] If limit is 0, treat as disabled and show default state
    if (settings.hotSearchLimit === 0) {
        renderDefaultSearchEmptyState(container);
        return;
    }

    const currentSource = normalizeHotSearchSource((data && data.source) || source);

    if (!data || !Array.isArray(data.list) || data.list.length === 0) {
        const isError = !data;
        renderHotSearchShell(container, currentSource, `
            <div class="dislike-empty-state py-12">
                <i class="fas fa-exclamation-circle text-4xl text-amber-500/80 mb-2" aria-hidden="true"></i>
                <p>${isError ? '获取热门搜索失败' : '暂无热门搜索内容'}</p>
                <small class="t-text-muted">${isError ? '请检查网络连接或稍后重试' : '该平台暂未返回热搜数据，可点击重试或切换其他平台'}</small>
                <button onclick="switchHotSearchTab('${currentSource}', true)"
                        class="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-emerald-500 hover:bg-emerald-600 text-white shadow-sm transition-all">
                    <i class="fas fa-sync-alt"></i>
                    <span>重试获取</span>
                </button>
            </div>
        `);
        return;
    }

    const limit = (settings.hotSearchLimit !== undefined && settings.hotSearchLimit !== null) ? settings.hotSearchLimit : 20;
    const keywords = data.list.slice(0, limit); // 使用设置的数量

    renderHotSearchShell(container, currentSource, `
        <div class="hot-search-list grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5 md:gap-3.5">
            ${keywords.map((keyword, index) => `
                <button onclick="handleHotSearchClick('${keyword.replace(/'/g, "\\'")}')" 
                        class="hot-search-item group flex items-center px-3 py-3 md:p-3.5 t-bg-panel hover:border-emerald-500/50 border t-border-main rounded-xl transition-all shadow-sm hover:shadow-md hover:-translate-y-0.5 overflow-hidden h-14">
                    <span class="rank flex-shrink-0 w-6 h-6 flex items-center justify-center rounded-full text-xs font-bold mr-3 ${index < 3 ? 'bg-gradient-to-r from-orange-400 to-red-500 text-white shadow-sm' : 'bg-gray-100 dark:bg-gray-800 text-gray-500'
        }">
                        ${index + 1}
                    </span>
                    <span class="keyword flex-1 text-left text-sm font-medium t-text-main group-hover:text-emerald-500 truncate">
                        ${keyword}
                    </span>
                    <i class="fas fa-search text-xs text-gray-400 group-hover:text-emerald-500 transition-colors ml-2"></i>
                </button>
            `).join('')}
        </div>
        <div class="mt-6 text-center">
            <button onclick="switchHotSearchTab('${currentSource}', true)" 
                    class="text-sm t-text-muted hover:text-emerald-500 transition-colors">
                <i class="fas fa-sync-alt mr-1"></i>
                刷新热搜
            </button>
        </div>
    `);

    // 动态检测溢出并应用滚动效果
    setTimeout(() => {
        const items = container.querySelectorAll('.hot-search-item .keyword');
        items.forEach(el => {
            if (el.scrollWidth > el.clientWidth) {
                const text = el.textContent.trim();
                el.classList.remove('truncate');
                // 使用 mask-image 实现渐变列表
                el.innerHTML = `
                    <div class="w-full overflow-hidden relative" style="mask-image: linear-gradient(to right, transparent 0%, black 5%, black 95%, transparent 100%); -webkit-mask-image: linear-gradient(to right, transparent 0%, black 5%, black 95%, transparent 100%);">
                        <div class="inline-block whitespace-nowrap animate-marquee hover-scroll-paused" style="will-change: transform;">
                             <span>${text}</span>
                             <span class="mx-8"></span>
                             <span>${text}</span>
                             <span class="mx-8"></span>
                        </div>
                    </div>
                `;
            }
        });
    }, 0);
}

function switchHotSearchTab(source = 'all', force = false) {
    const targetSource = normalizeHotSearchSource(source);
    const request = window.SearchRequests?.begin();
    window.setSearchStatus?.();
    const container = document.getElementById('search-results');
    const header = document.getElementById('search-results-header');
    if (header) {
        header.classList.add('hidden');
    }
    if (settings.hotSearchLimit === 0) {
        renderDefaultSearchEmptyState(container);
        return;
    }
    renderHotSearchLoading(container, targetSource);
    fetchHotSearch(targetSource, force).then(data => {
        if (request && !request.current()) return;
        renderHotSearch(data, targetSource);
    }).catch(() => {
        if (request && !request.current()) return;
        renderHotSearch(null, targetSource);
    });
}
window.switchHotSearchTab = switchHotSearchTab;

function handleHotSearchClick(keyword) {
    const searchInput = document.getElementById('search-input');
    if (searchInput) {
        searchInput.value = keyword;
        doSearch();
    }
}

function showInitialSearchState() {
    window.showInitialSearchState = showInitialSearchState;
    hideSearchSuggestions();
    const initialRequest = window.SearchRequests?.begin();
    window.setSearchStatus?.();
    window.networkSongSearch = null;
    renderNetworkSearchFooter(false);
    document.getElementById('search-pagination-bar')?.classList.add('hidden');
    const container = document.getElementById('search-results');
    const header = document.getElementById('search-results-header');

    // 隐藏表头
    if (header) {
        header.classList.add('hidden');
    }

    if (settings.hotSearchLimit === 0) {
        renderDefaultSearchEmptyState(container);
        return;
    }

    // 异步获取并显示热搜
    const sourceSelect = document.getElementById('search-source');
    const source = normalizeHotSearchSource(sourceSelect ? sourceSelect.value : 'all');

    // 显示加载状态（保留热搜头部与源切换栏）
    renderHotSearchLoading(container, source);

    fetchHotSearch(source).then(data => {
        if (initialRequest && !initialRequest.current()) return;
        renderHotSearch(data, source);
    }).catch(err => {
        if (initialRequest && !initialRequest.current()) return;
        console.error('[HotSearch] 显示热搜失败:', err);
        renderHotSearch(null, source);
    });
}


function getQualityTags(item) {
    const tags = [];
    // 兼容多种音质字段位置:
    // 1. types / _types (旧版/部分源)
    // 2. qualitys / _qualitys (新版/标准)
    // 3. meta.qualitys (收藏列表)
    // 聚合搜索合并出来的歌曲：取各平台音质的并集
    const merged = Array.isArray(item._alternates) && item._alternates.length && window.QualityManager;
    const rawTypes = merged ? window.QualityManager.getAvailableQualities(item).map(type => ({ type })) :
        item.types || item._types ||
        item.qualitys || item._qualitys ||
        (item.meta && (item.meta.qualitys || item.meta._qualitys)) ||
        {};

    // Normalize types check
    let has320 = false;
    let hasFlac = false;
    let hasHiRes = false;
    let hasAtmos = false;
    let hasMaster = false;

    if (Array.isArray(rawTypes)) {
        const isConcrete = t => !(t && t.isPlatformQuality);
        has320 = rawTypes.some(t => t.type === '320k');
        hasFlac = rawTypes.some(t => t.type === 'flac');
        hasHiRes = rawTypes.some(t => (t.type === 'flac24bit' || t.type === 'hires') && isConcrete(t));
        hasAtmos = rawTypes.some(t => (t.type === 'atmos' || t.type === 'atmos_plus') && isConcrete(t));
        hasMaster = rawTypes.some(t => t.type === 'master' && isConcrete(t));
    } else if (rawTypes && typeof rawTypes === 'object') {
        has320 = !!rawTypes['320k'];
        hasFlac = !!rawTypes['flac'];
        hasHiRes = !!(rawTypes['flac24bit'] && !rawTypes['flac24bit'].isPlatformQuality) || !!(rawTypes.hires && !rawTypes.hires.isPlatformQuality);
        hasAtmos = !!(rawTypes.atmos && !rawTypes.atmos.isPlatformQuality) || !!(rawTypes.atmos_plus && !rawTypes.atmos_plus.isPlatformQuality);
        hasMaster = !!(rawTypes.master && !rawTypes.master.isPlatformQuality);
    }

    // [New] 额外检查具体音质字段 (适用于本地歌曲或已确定音质的播放中歌曲)
    const q = item.quality || item.type;
    if (q) {
        if (q === 'master') hasMaster = true;
        else if (q === 'atmos' || q === 'atmos_plus') hasAtmos = true;
        else if (q === 'flac24bit' || q === 'hires') hasHiRes = true;
        else if (q === 'flac') hasFlac = true;
        else if (q === '320k') has320 = true;
    }

    if (hasMaster) tags.push('<span class="song-tag t-badge-purple border-purple-200 dark:border-purple-500/30 transition-colors">Master</span>');
    else if (hasAtmos) tags.push('<span class="song-tag t-badge-cyan border-cyan-200 dark:border-cyan-500/30 transition-colors">Atmos</span>');
    else if (hasHiRes) tags.push('<span class="song-tag t-badge-yellow border-yellow-200 dark:border-yellow-500/30 transition-colors">Hi-Res</span>');
    else if (hasFlac) tags.push('<span class="song-tag t-badge-green border-emerald-200 dark:border-emerald-500/30 transition-colors">无损</span>');
    else if (has320) tags.push('<span class="song-tag t-badge-blue border-blue-200 dark:border-blue-500/30 transition-colors">高品质</span>');

    return tags.join('');
}
window.getQualityTags = getQualityTags;

function getSourceTag(source) {
    const colors = {
        kw: 't-badge-yellow border-yellow-200 dark:border-yellow-500/30',
        kg: 't-badge-blue border-blue-200 dark:border-blue-500/30',
        tx: 't-badge-green border-green-200 dark:border-emerald-500/30',
        wy: 't-badge-red border-red-200 dark:border-red-500/30',
        mg: 't-badge-pink border-pink-200 dark:border-pink-500/30',
        apple: 't-badge-slate border-slate-300 dark:border-slate-500/30',
        deezer: 't-badge-purple border-purple-200 dark:border-purple-500/30'
    };
    const names = { kw: '酷我', kg: '酷狗', tx: 'QQ', wy: '网易', mg: '咪咕', apple: 'Apple', deezer: 'Deezer' };
    const color = colors[source] || 't-bg-main t-text-muted t-border-main';
    const name = names[source] || (source ? source.toUpperCase() : '未知');
    return `<span class="song-tag ${color}">${name}</span>`;
}
window.getSourceTag = getSourceTag;

// 聚合搜索合并出来的歌曲在多个平台都有：把各平台的标签都列出来，点击可查看全部平台版本
function getSourceTags(song, options = {}) {
    const members = window.SongMerge ? window.SongMerge.sources(song) : [song];
    if (members.length <= 1) return getSourceTag(members[0]?.source);
    const compact = !!options.compact || (members.length > 2 && window.innerWidth < 768);
    const innerHtml = compact
        ? getSourceTag(members[0].source) +
        `<span class="song-tag t-bg-main t-text-muted t-border-main">+${members.length - 1}</span>`
        : members.map(member => getSourceTag(member.source)).join('');
    if (options.interactive === false) return innerHtml;
    const names = members.map(member => getSourceName(member.source)).join('、');
    const queueAttr = Number.isInteger(options.queueIndex)
        ? ` onclick="event.stopPropagation(); openMergedSourcesModal(currentPlaylist[${options.queueIndex}], ${options.queueIndex}, { fromQueue: true })"`
        : '';
    return `<button type="button" class="merged-sources-trigger inline-flex items-center gap-1 flex-shrink-0 cursor-pointer hover:opacity-80 transition-opacity" title="点击查看全部 ${members.length} 个平台：${names}"${queueAttr}>${innerHtml}</button>`;
}
window.getSourceTags = getSourceTags;

const MERGE_SOURCE_DEFAULT_ORDER = ['kw', 'kg', 'tx', 'wy', 'mg'];
function normalizeMergeSourcePriority(order) {
    const valid = Array.isArray(order)
        ? order.filter(s => MERGE_SOURCE_DEFAULT_ORDER.includes(s))
        : [];
    const result = [];
    for (const source of [...valid, ...MERGE_SOURCE_DEFAULT_ORDER]) {
        if (!result.includes(source)) result.push(source);
    }
    return result;
}
function getMergeSourcePriority() {
    return normalizeMergeSourcePriority(settings.mergeSourcePriority);
}
function syncMergeSourcePriorityUI(enabled = settings.mergeAggregatedSearch !== false) {
    const wrap = document.getElementById('setting-merge-source-priority-wrap');
    if (wrap) wrap.classList.toggle('hidden', enabled === false);
    if (enabled !== false) renderMergeSourcePriorityTags();
}
function renderMergeSourcePriorityTags() {
    const container = document.getElementById('setting-merge-source-priority');
    if (!container) return;
    const colors = {
        kw: 't-badge-yellow border-yellow-200 dark:border-yellow-500/30',
        kg: 't-badge-blue border-blue-200 dark:border-blue-500/30',
        tx: 't-badge-green border-green-200 dark:border-emerald-500/30',
        wy: 't-badge-red border-red-200 dark:border-red-500/30',
        mg: 't-badge-pink border-pink-200 dark:border-pink-500/30',
        apple: 't-badge-slate border-slate-300 dark:border-slate-500/30',
        deezer: 't-badge-purple border-purple-200 dark:border-purple-500/30'
    };
    const names = { kw: '酷我', kg: '酷狗', tx: 'QQ', wy: '网易', mg: '咪咕', apple: 'Apple', deezer: 'Deezer' };
    const order = getMergeSourcePriority();
    container.innerHTML = order.map((source, idx) => `
        <div data-source="${source}" role="listitem"
            class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-grab active:cursor-grabbing touch-none transition-transform ${colors[source] || 't-bg-main t-text-muted t-border-main'}">
            <i class="fas fa-grip-vertical text-[10px] opacity-60" aria-hidden="true"></i>
            <span class="opacity-70 font-mono text-[10px]">${idx + 1}.</span>
            <span>${names[source] || source.toUpperCase()}</span>
        </div>
    `).join('');
    if (typeof Sortable !== 'undefined') {
        try {
            const oldSortable = Sortable.get(container);
            if (oldSortable) oldSortable.destroy();
        } catch (e) { /* ignore */ }
        Sortable.create(container, {
            animation: 150,
            ghostClass: 'opacity-40',
            onEnd: () => {
                const nextOrder = [...container.children].map(el => el.dataset.source).filter(Boolean);
                updateSetting('mergeSourcePriority', normalizeMergeSourcePriority(nextOrder));
            }
        });
    }
}
window.renderMergeSourcePriorityTags = renderMergeSourcePriorityTags;

const DISCOVER_CONVERT_ALL_SOURCES = ['tx', 'wy', 'kw', 'kg', 'mg'];
function normalizeDiscoverConvertOrder(order) {
    const valid = Array.isArray(order) ? order.filter(s => DISCOVER_CONVERT_ALL_SOURCES.includes(s)) : [];
    const seen = new Set(valid);
    for (const s of DISCOVER_CONVERT_ALL_SOURCES) {
        if (!seen.has(s)) valid.push(s);
    }
    return valid;
}

function renderDiscoverConvertOrderTags() {
    const container = document.getElementById('setting-discover-convert-order');
    if (!container) return;
    const colors = {
        kw: 't-badge-yellow border-yellow-200 dark:border-yellow-500/30',
        kg: 't-badge-blue border-blue-200 dark:border-blue-500/30',
        tx: 't-badge-green border-green-200 dark:border-emerald-500/30',
        wy: 't-badge-red border-red-200 dark:border-red-500/30',
        mg: 't-badge-pink border-pink-200 dark:border-pink-500/30',
        apple: 't-badge-slate border-slate-300 dark:border-slate-500/30',
        deezer: 't-badge-purple border-purple-200 dark:border-purple-500/30'
    };
    const names = { kw: '酷我', kg: '酷狗', tx: 'QQ', wy: '网易', mg: '咪咕', apple: 'Apple', deezer: 'Deezer' };
    const order = normalizeDiscoverConvertOrder(settings.discoverConvertOrder);
    container.innerHTML = order.map((source, idx) => `
        <div data-source="${source}" role="listitem"
            class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-grab active:cursor-grabbing touch-none transition-transform ${colors[source] || 't-bg-main t-text-muted t-border-main'}">
            <i class="fas fa-grip-vertical text-[10px] opacity-60" aria-hidden="true"></i>
            <span class="opacity-70 font-mono text-[10px]">${idx + 1}.</span>
            <span>${names[source] || source.toUpperCase()}</span>
        </div>
    `).join('');
    if (typeof Sortable !== 'undefined') {
        try { Sortable.get(container)?.destroy(); } catch (_) { }
        Sortable.create(container, {
            animation: 150,
            ghostClass: 'opacity-40',
            onEnd: () => {
                const next = [...container.children].map(el => el.dataset.source).filter(Boolean);
                updateSetting('discoverConvertOrder', normalizeDiscoverConvertOrder(next));
            }
        });
    }
}

function renderDiscoverSourcePills(settingKey, containerId, allowed) {
    const container = document.getElementById(containerId);
    if (!container) return;
    const names = {
        kg: '酷狗',
        tx: 'QQ',
        wy: '网易云',
        kw: '酷我',
        mg: '咪咕',
        apple: 'Apple Music',
        deezer: 'Deezer',
        qishui: '汽水',
        ytm: 'YT Music',
        listenbrainz: 'ListenBrainz',
        bili: 'B站',
        podcasts: '播客',
        private: '独家放送',
        artists: '歌手广场',
        mvs: 'MV精选',
        toplists: '榜单速览',
    };
    const current = Array.isArray(settings[settingKey]) && settings[settingKey].length
        ? settings[settingKey]
        : allowed;
    container.innerHTML = allowed.map(src => {
        const active = current.includes(src);
        return `
        <button type="button" onclick="window.toggleDiscoverSource('${settingKey}', '${src}', '${containerId}', ${JSON.stringify(allowed).replace(/"/g, '&quot;')})"
            class="px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${active ? 'bg-emerald-500 text-white border-emerald-500' : 't-bg-panel t-text-muted t-border-main hover:border-emerald-500/50'}">
            ${names[src] || src}
        </button>`;
    }).join('');
}

window.toggleDiscoverSource = function (settingKey, src, containerId, allowed) {
    const current = Array.isArray(settings[settingKey]) ? [...settings[settingKey]] : [...allowed];
    const idx = current.indexOf(src);
    if (idx >= 0) {
        if (current.length <= 1) {
            showInfo?.('每个板块至少保留一个启用来源');
            return;
        }
        current.splice(idx, 1);
    } else {
        current.push(src);
    }
    updateSetting(settingKey, current);
    renderDiscoverSourcePills(settingKey, containerId, allowed);
};

function renderFixedDiscoverSourceBadge(containerId, sources, note) {
    const container = document.getElementById(containerId);
    if (!container) return;
    const names = { kg: '酷狗', tx: 'QQ', wy: '网易云', kw: '酷我', qishui: '汽水', ytm: 'YT Music', bili: 'B站' };
    container.innerHTML = sources.map(src => `
        <span class="px-2.5 py-1 rounded-lg border text-xs font-medium bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30">
            ${names[src] || src}
        </span>`).join('') + (note ? `<span class="text-[11px] t-text-muted">${note}</span>` : '');
}

function renderDiscoverSettingsUI() {
    renderDiscoverSourcePills('discoverRadarSources', 'setting-discover-radar-sources', ['tx', 'wy', 'kg', 'kw', 'qishui', 'ytm', 'deezer']);
    renderDiscoverSourcePills('discoverSongSources', 'setting-discover-song-sources', ['kg', 'tx', 'wy', 'kw', 'mg', 'qishui', 'apple', 'deezer', 'ytm', 'bili']);
    renderDiscoverSourcePills('discoverPlaylistSources', 'setting-discover-playlist-sources', ['tx', 'wy', 'kg', 'kw', 'mg', 'qishui', 'ytm']);
    renderDiscoverSourcePills('discoverSceneSources', 'setting-discover-scene-sources', ['qishui', 'tx', 'kg', 'ytm', 'listenbrainz']);
    renderDiscoverSourcePills('discoverAlbumSources', 'setting-discover-album-sources', ['wy', 'tx', 'kg', 'apple', 'deezer', 'ytm', 'listenbrainz']);
    renderDiscoverSourcePills('discoverPodcastSources', 'setting-discover-podcast-sources', ['wy', 'kg']);
    renderFixedDiscoverSourceBadge('setting-discover-private-sources', ['wy'], '固定单源');
    renderDiscoverSourcePills('discoverArtistSources', 'setting-discover-artist-sources', ['wy', 'tx', 'kg', 'kw', 'deezer']);
    renderDiscoverSourcePills('discoverMvSources', 'setting-discover-mv-sources', ['wy', 'tx', 'kw', 'ytm']);
    renderDiscoverSourcePills('discoverToplistSources', 'setting-discover-toplist-sources', ['wy', 'tx', 'kg', 'kw', 'mg', 'apple', 'deezer', 'ytm']);
    renderDiscoverSourcePills('discoverExtraModules', 'setting-discover-extra-modules', ['podcasts', 'private', 'artists', 'mvs', 'toplists']);
    renderDiscoverConvertOrderTags();
}
window.renderDiscoverSourcePills = renderDiscoverSourcePills;
window.renderFixedDiscoverSourceBadge = renderFixedDiscoverSourceBadge;
window.renderDiscoverSettingsUI = renderDiscoverSettingsUI;

function closeMergedSourcesModal() {
    const modal = document.getElementById('merged-sources-modal');
    if (!modal) return;
    modal.classList.add('hidden');
    modal.classList.remove('flex');
}
window.closeMergedSourcesModal = closeMergedSourcesModal;

function openMergedSourcesModal(song, index = -1, options = {}) {
    const modal = document.getElementById('merged-sources-modal');
    const titleEl = document.getElementById('merged-sources-modal-title');
    const subtitleEl = document.getElementById('merged-sources-modal-subtitle');
    const listEl = document.getElementById('merged-sources-modal-list');
    if (!modal || !listEl || !song) return;

    const members = window.SongMerge ? window.SongMerge.sources(song) : [song];
    if (titleEl) titleEl.textContent = song.name || '多平台版本';
    if (subtitleEl) subtitleEl.textContent = `${song.singer || '未知歌手'} · 共 ${members.length} 个平台`;

    listEl.innerHTML = '';
    members.forEach((member, memberIdx) => {
        const single = { ...member };
        delete single._alternates;
        const row = document.createElement('div');
        row.className = 'flex items-center gap-3 p-2.5 sm:p-3 rounded-xl border t-border-main t-bg-main/40 hover:t-bg-item-hover transition-colors cursor-pointer';
        const thumbUrl = escapeHtmlText(getThumbnailUrl(single));
        const albumName = escapeHtmlText(getSongAlbumName(single) || '-');
        const duration = escapeHtmlText(single.interval || '--:--');
        const hostBadge = memberIdx === 0
            ? '<span class="song-tag t-bg-main t-text-muted t-border-main">主显示</span>'
            : '';

        row.innerHTML = `
            <div class="w-10 h-10 sm:w-11 sm:h-11 rounded-lg overflow-hidden flex-shrink-0">
                <img src="${thumbUrl}" onerror="this.src='/music/assets/logo.svg'" class="w-full h-full object-cover" alt="">
            </div>
            <div class="flex-1 min-w-0">
                <div class="flex items-center gap-1 flex-wrap">
                    ${getSourceTag(single.source)}
                    ${hostBadge}
                    ${getQualityTags(single)}
                </div>
                <div class="text-xs t-text-muted truncate mt-1">
                    <span>${albumName}</span>
                    <span class="mx-1 opacity-50">·</span>
                    <span class="font-mono">${duration}</span>
                </div>
            </div>
            <div class="flex items-center gap-1 flex-shrink-0">
                <button type="button" data-action="play" title="播放此平台"
                    class="w-8 h-8 rounded-lg flex items-center justify-center text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 transition-colors">
                    <i class="fas fa-play text-xs"></i>
                </button>
                <button type="button" data-action="download" title="下载此平台"
                    class="w-8 h-8 rounded-lg flex items-center justify-center text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/15 transition-colors">
                    <i class="fas fa-download text-xs"></i>
                </button>
                <button type="button" data-action="add" title="添加到歌单"
                    class="w-8 h-8 rounded-lg flex items-center justify-center text-emerald-500 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 transition-colors">
                    <i class="fas fa-plus text-xs"></i>
                </button>
            </div>
        `;

        const playThisPlatform = () => {
            closeMergedSourcesModal();
            if (!options.fromQueue && Array.isArray(viewingPlaylist) && index >= 0 && viewingPlaylist[index]) {
                const nextList = viewingPlaylist.map((item, i) => (i === index ? single : item));
                updatePlaylist(nextList, index, currentSearchScope);
                return;
            }
            const targetIdx = options.fromQueue && index >= 0 ? index : (currentIndex >= 0 ? currentIndex : 0);
            playSong(single, targetIdx);
        };
        row.addEventListener('click', playThisPlatform);
        row.querySelector('[data-action="play"]').addEventListener('click', e => { e.stopPropagation(); playThisPlatform(); });
        row.querySelector('[data-action="download"]').addEventListener('click', e => {
            e.stopPropagation();
            downloadSong(single);
        });
        row.querySelector('[data-action="add"]').addEventListener('click', e => {
            e.stopPropagation();
            closeMergedSourcesModal();
            openPlaylistAddModalForSongObject(single);
        });
        listEl.appendChild(row);
    });

    modal.classList.remove('hidden');
    modal.classList.add('flex');
}
window.openMergedSourcesModal = openMergedSourcesModal;

if (typeof document !== 'undefined') {
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            const modal = document.getElementById('merged-sources-modal');
            if (modal && !modal.classList.contains('hidden')) closeMergedSourcesModal();
        }
    });
}



function openMergedEntityModal(entity, type = 'singer') {
    const modal = document.getElementById('merged-sources-modal');
    const titleEl = document.getElementById('merged-sources-modal-title');
    const subtitleEl = document.getElementById('merged-sources-modal-subtitle');
    const listEl = document.getElementById('merged-sources-modal-list');
    if (!modal || !listEl || !entity) return;

    const members = window.EntityMerge ? window.EntityMerge.sources(entity) : [entity];
    const info = window.EntityMerge ? window.EntityMerge.summary(entity, type) : {};
    const typeLabel = type === 'album' ? '专辑' : '歌手';
    const typeBadgeCls = type === 'album'
        ? 't-badge-purple border-purple-200 dark:border-purple-500/30'
        : 't-badge-blue border-blue-200 dark:border-blue-500/30';

    if (titleEl) {
        titleEl.innerHTML = `<span class="inline-flex items-center gap-2 min-w-0"><span class="truncate">${escapeHtmlText(entity.name || `多平台${typeLabel}`)}</span><span class="song-tag ${typeBadgeCls}">${typeLabel}</span></span>`;
    }
    if (subtitleEl) {
        subtitleEl.textContent = type === 'album'
            ? `${info.artistName || '未知歌手'} · 共 ${members.length} 个平台`
            : `共 ${members.length} 个平台 · 点击可进入对应平台详情`;
    }

    listEl.innerHTML = '';
    members.forEach((member, memberIdx) => {
        const mSource = member.source || 'wy';
        const row = document.createElement('div');
        row.className = 'flex items-center gap-3 p-2.5 sm:p-3 rounded-xl border t-border-main t-bg-main/40 hover:t-bg-item-hover hover:border-emerald-500/40 transition-all cursor-pointer';
        const thumbUrl = escapeHtmlText(member.picUrl || info.picUrl || '/music/assets/logo.svg');
        const avatarCls = type === 'singer' ? 'rounded-full' : 'rounded-lg';
        const hostBadge = memberIdx === 0
            ? '<span class="song-tag t-badge-green border-emerald-200 dark:border-emerald-500/30">主显示</span>'
            : '';

        let metaTagsHtml = '';
        let subLine = '';
        if (type === 'singer') {
            if (member.albumSize) {
                metaTagsHtml += `<span class="song-tag t-badge-indigo border-indigo-200 dark:border-indigo-500/30">${member.albumSize} 专辑</span>`;
            }
            if (member.musicSize) {
                metaTagsHtml += `<span class="song-tag t-badge-cyan border-cyan-200 dark:border-cyan-500/30">${member.musicSize} 单曲</span>`;
            }
            const aliasText = Array.isArray(member.alias) && member.alias.length ? member.alias.join(' / ') : '';
            subLine = aliasText || `${getSourceName(mSource)} 歌手主页`;
        } else {
            if (member.size) {
                metaTagsHtml += `<span class="song-tag t-badge-purple border-purple-200 dark:border-purple-500/30">${member.size} 首</span>`;
            }
            const pubDate = member.publishTime ? formatAlbumDate(member.publishTime) : '';
            if (pubDate) {
                metaTagsHtml += `<span class="song-tag t-badge-orange border-orange-200 dark:border-orange-500/30">${escapeHtmlText(pubDate)}</span>`;
            }
            subLine = member.artistName || info.artistName || '未知歌手';
        }

        const isFav = type === 'singer'
            ? isArtistFavorited(member.id, mSource)
            : isAlbumFavorited(member.id, mSource);

        row.innerHTML = `
            <div class="w-11 h-11 sm:w-12 sm:h-12 ${avatarCls} overflow-hidden flex-shrink-0 border t-border-main">
                <img src="${thumbUrl}" onerror="this.src='/music/assets/logo.svg'" class="w-full h-full object-cover" alt="">
            </div>
            <div class="flex-1 min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-xs sm:text-sm font-bold t-text-main truncate max-w-[140px]">${escapeHtmlText(member.name || entity.name || '')}</span>
                    ${getSourceTag(mSource)}
                    ${hostBadge}
                </div>
                <div class="flex items-center gap-1 flex-wrap mt-1">
                    ${metaTagsHtml}
                    <span class="text-[11px] t-text-muted truncate">${escapeHtmlText(subLine)}</span>
                </div>
            </div>
            <div class="flex items-center gap-1.5 flex-shrink-0">
                <button type="button" data-action="fav" title="${isFav ? '取消收藏' : '收藏'}"
                    class="w-8 h-8 rounded-lg flex items-center justify-center ${isFav ? 'text-rose-500 bg-rose-500/10' : 't-text-muted hover:text-rose-500 hover:bg-rose-500/10'} transition-colors">
                    <i class="fas fa-heart text-xs"></i>
                </button>
                <button type="button" data-action="enter" title="进入详情"
                    class="px-2.5 h-8 rounded-lg flex items-center justify-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20 transition-colors">
                    <span>进入</span>
                    <i class="fas fa-chevron-right text-[10px]"></i>
                </button>
            </div>
        `;

        const enterThisPlatform = () => {
            closeMergedSourcesModal();
            if (type === 'singer') enterArtist(member.id, mSource);
            else enterAlbum(member.id, mSource, member);
        };
        row.addEventListener('click', enterThisPlatform);
        row.querySelector('[data-action="enter"]').addEventListener('click', e => {
            e.stopPropagation();
            enterThisPlatform();
        });
        const favBtn = row.querySelector('[data-action="fav"]');
        favBtn.addEventListener('click', async e => {
            e.stopPropagation();
            const favd = type === 'singer'
                ? await toggleArtistFavorite(member.id, mSource, member.name || '', member.picUrl || '')
                : await toggleAlbumFavorite(member.id, mSource, member.name || '', member.picUrl || '', member.artistName || '');
            favBtn.className = `w-8 h-8 rounded-lg flex items-center justify-center ${favd ? 'text-rose-500 bg-rose-500/10' : 't-text-muted hover:text-rose-500 hover:bg-rose-500/10'} transition-colors`;
            favBtn.title = favd ? '取消收藏' : '收藏';
        });
        listEl.appendChild(row);
    });

    modal.classList.remove('hidden');
    modal.classList.add('flex');
}
window.openMergedEntityModal = openMergedEntityModal;

function formatAlbumDate(raw) {
    if (!raw) return '';
    if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw.trim())) {
        return raw.trim().slice(0, 10);
    }
    const num = Number(raw);
    const d = Number.isFinite(num) && num > 0 ? new Date(num) : new Date(raw);
    if (Number.isNaN(d.getTime())) return String(raw);
    return d.toLocaleDateString();
}

function buildEntitySourceTags(entity, type, maxInline = 3) {
    const members = window.EntityMerge ? window.EntityMerge.sources(entity) : [entity];
    if (members.length <= 1) return getSourceTag(members[0]?.source || 'wy');
    const visible = members.slice(0, maxInline);
    const rest = members.length - visible.length;
    const tagsHtml = visible.map(m => getSourceTag(m.source)).join('') +
        (rest > 0 ? `<span class="song-tag t-badge-purple border-purple-200 dark:border-purple-500/30">+${rest}</span>` : '');
    const names = members.map(m => getSourceName(m.source)).join('、');
    return `<button type="button" data-action="merged-sources" class="merged-sources-trigger inline-flex items-center gap-1 flex-wrap justify-center cursor-pointer hover:opacity-85 transition-opacity" title="点击查看全部 ${members.length} 个平台：${escapeHtmlText(names)}">${tagsHtml}</button>`;
}

function renderSingerResults(list) {
    const container = document.getElementById('search-results');
    const header = document.getElementById('search-results-header');
    if (header) header.classList.add('hidden');
    hideAlbumDetailHeader();
    const paginationBar = document.getElementById('search-pagination-bar');
    if (paginationBar) paginationBar.classList.add('hidden');

    window.viewingPlaylist = list;

    if (!list || list.length === 0) {
        container.innerHTML = '<div class="flex flex-col items-center justify-center py-24 text-center t-text-muted"><i class="fas fa-user-slash text-4xl mb-3 opacity-40"></i><p>未找到相关歌手</p></div>';
        return;
    }

    container.innerHTML = '<div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5 md:gap-5 p-3 md:p-6"></div>';
    const grid = container.querySelector('div');
    list.forEach((singer) => {
        const info = window.EntityMerge ? window.EntityMerge.summary(singer, 'singer') : {
            name: singer.name,
            picUrl: singer.picUrl,
            aliases: Array.isArray(singer.alias) ? singer.alias : [],
            albumSize: singer.albumSize || 0,
            musicSize: singer.musicSize || 0,
            platformCount: 1,
        };
        const primarySource = singer.source || 'wy';
        const div = document.createElement('div');
        div.className = 'group relative flex flex-col items-center p-4 md:p-5 rounded-3xl t-bg-panel border t-border-main hover:border-emerald-500/40 shadow-sm hover:shadow-xl hover:-translate-y-1.5 transition-all duration-300 cursor-pointer overflow-hidden backdrop-blur-sm select-none';
        div.dataset.singerId = singer.id;
        div.dataset.singerSource = primarySource;
        div.onclick = () => enterArtist(singer.id, primarySource);

        const aliasHtml = info.aliases && info.aliases.length
            ? `<span class="text-[11px] t-text-muted text-center truncate w-full mt-0.5" title="${escapeHtmlText(info.aliases[0])}">${escapeHtmlText(info.aliases[0])}</span>`
            : '';

        const sourceTagsHtml = buildEntitySourceTags(singer, 'singer', 3);
        const multiBadgeHtml = info.platformCount > 1
            ? `<button type="button" data-action="merged-badge" title="已聚合 ${info.platformCount} 个平台，点击查看" class="absolute top-2.5 left-2.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold t-badge-purple border border-purple-200 dark:border-purple-500/30 shadow-sm z-10 hover:scale-105 transition-transform"><i class="fas fa-layer-group text-[9px]"></i><span>${info.platformCount} 平台</span></button>`
            : '';

        const favd = isArtistFavorited(singer.id, primarySource);
        const disd = isArtistDisliked(singer.id, primarySource);

        div.innerHTML = `
            <div class="absolute inset-0 bg-gradient-to-b from-emerald-500/5 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none"></div>
            ${multiBadgeHtml}
            <button type="button" data-action="fav" class="absolute top-2.5 right-2.5 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 ${favd ? 'bg-rose-500 text-white opacity-100' : 'bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-rose-500'}"
                    title="${favd ? '取消收藏' : '收藏歌手'}">
                <i class="fas fa-heart text-[11px]"></i>
            </button>
            <button type="button" data-action="dislike" class="absolute top-2.5 right-11 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 ${disd ? 'bg-gray-800 text-white opacity-100' : 'bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-gray-800'}"
                    title="${disd ? '取消不喜欢' : '不喜欢'}">
                <i class="fas fa-ban text-[11px]"></i>
            </button>

            <div class="relative mb-3 md:mb-4 mt-3">
                <div class="w-20 h-20 sm:w-24 sm:h-24 md:w-28 md:h-28 rounded-full overflow-hidden shadow-md ring-4 ring-black/5 dark:ring-white/5 group-hover:ring-emerald-500/40 group-hover:shadow-emerald-500/20 transition-all duration-500">
                    <img src="${escapeHtmlText(info.picUrl || '/music/assets/logo.svg')}"
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500" alt="">
                </div>
            </div>

            <span class="text-sm md:text-base font-bold t-text-main text-center truncate w-full group-hover:text-emerald-500 transition-colors" title="${escapeHtmlText(singer.name)}">${escapeHtmlText(singer.name)}</span>
            ${aliasHtml}

            <div class="flex items-center gap-1 mt-2.5 flex-wrap justify-center w-full">
                ${sourceTagsHtml}
            </div>
            ${(info.albumSize || info.musicSize) ? `
            <div class="flex items-center gap-1 mt-1.5 flex-wrap justify-center">
                ${info.albumSize ? `<span class="song-tag t-badge-indigo border-indigo-200 dark:border-indigo-500/30 gap-1"><i class="fas fa-compact-disc text-[9px]"></i>${info.albumSize} 专辑</span>` : ''}
                ${info.musicSize ? `<span class="song-tag t-badge-cyan border-cyan-200 dark:border-cyan-500/30 gap-1"><i class="fas fa-music text-[9px]"></i>${info.musicSize} 单曲</span>` : ''}
            </div>` : ''}
        `;

        div.querySelectorAll('[data-action="merged-sources"], [data-action="merged-badge"]').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                openMergedEntityModal(singer, 'singer');
            });
        });

        const favBtn = div.querySelector('[data-action="fav"]');
        const dislikeBtn = div.querySelector('[data-action="dislike"]');
        favBtn.addEventListener('click', async e => {
            e.stopPropagation();
            const nextFav = await toggleArtistFavorite(singer.id, primarySource, singer.name || '', info.picUrl || '');
            favBtn.className = 'absolute top-2.5 right-2.5 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 ' + (nextFav ? 'bg-rose-500 text-white opacity-100' : 'bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-rose-500');
            favBtn.title = nextFav ? '取消收藏' : '收藏歌手';
            if (nextFav && dislikeBtn) {
                dislikeBtn.className = 'absolute top-2.5 right-11 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-gray-800';
                dislikeBtn.title = '不喜欢';
            }
        });
        dislikeBtn.addEventListener('click', async e => {
            e.stopPropagation();
            const nextDis = await toggleArtistDislike(singer.id, primarySource, singer.name || '', info.picUrl || '');
            dislikeBtn.className = 'absolute top-2.5 right-11 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 ' + (nextDis ? 'bg-gray-800 text-white opacity-100' : 'bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-gray-800');
            dislikeBtn.title = nextDis ? '取消不喜欢' : '不喜欢';
            if (nextDis && favBtn) {
                favBtn.className = 'absolute top-2.5 right-2.5 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-rose-500';
                favBtn.title = '收藏歌手';
            }
        });

        grid.appendChild(div);
    });
}

function renderAlbumResults(list) {
    const container = document.getElementById('search-results');
    const header = document.getElementById('search-results-header');
    if (header) header.classList.add('hidden');
    hideAlbumDetailHeader();
    const paginationBar = document.getElementById('search-pagination-bar');
    if (paginationBar) paginationBar.classList.add('hidden');

    window.viewingPlaylist = list;

    if (!list || list.length === 0) {
        container.innerHTML = '<div class="flex flex-col items-center justify-center py-24 text-center t-text-muted"><i class="fas fa-compact-disc text-4xl mb-3 opacity-40"></i><p>未找到相关专辑</p></div>';
        return;
    }

    container.innerHTML = '<div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5 md:gap-5 p-3 md:p-6"></div>';
    const grid = container.querySelector('div');

    list.forEach((item) => {
        const info = window.EntityMerge ? window.EntityMerge.summary(item, 'album') : {
            name: item.name,
            picUrl: item.picUrl,
            artistName: item.artistName || item.singer || '',
            publishTime: item.publishTime || '',
            size: item.size || 0,
            platformCount: 1,
        };
        const itemSource = item.source || 'wy';
        const publishDate = formatAlbumDate(info.publishTime);
        const div = document.createElement('div');
        div.className = 'group relative flex flex-col p-3 md:p-3.5 rounded-2xl t-bg-panel border t-border-main hover:border-emerald-500/40 shadow-sm hover:shadow-xl hover:-translate-y-1.5 transition-all duration-300 cursor-pointer overflow-hidden select-none';
        div.onclick = () => enterAlbum(item.id, itemSource, item);

        const sourceTagsHtml = buildEntitySourceTags(item, 'album', 3);
        const topBadgeHtml = info.platformCount > 1
            ? `<button type="button" data-action="merged-badge" title="已聚合 ${info.platformCount} 个平台，点击查看" class="absolute top-2 left-2 inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold bg-black/65 backdrop-blur-md text-purple-200 border border-purple-400/40 rounded-md shadow-sm z-10 hover:bg-black/80 transition-colors"><i class="fas fa-layer-group text-[9px]"></i><span>${info.platformCount} 平台</span></button>`
            : `<span class="absolute top-2 left-2 px-2 py-0.5 text-[10px] font-semibold bg-black/60 backdrop-blur-md text-white rounded-md shadow-sm z-10">${escapeHtmlText(getSourceName(itemSource))}</span>`;

        const favd = isAlbumFavorited(item.id, itemSource);
        const disd = isAlbumDisliked(item.id, itemSource);

        div.innerHTML = `
            <div class="relative aspect-square rounded-xl overflow-hidden shadow-md mb-3 group-hover:shadow-emerald-500/10 transition-all">
                <img src="${escapeHtmlText(info.picUrl || '/music/assets/logo.svg')}"
                     onerror="this.src='/music/assets/logo.svg'"
                     class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" alt="">

                ${topBadgeHtml}

                <div class="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <div class="w-10 h-10 bg-emerald-500 rounded-full flex items-center justify-center text-white shadow-lg transform scale-75 group-hover:scale-100 transition-transform duration-300">
                        <i class="fas fa-play text-sm ml-0.5"></i>
                    </div>
                </div>

                <button type="button" data-action="fav" class="absolute top-2 right-2 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 ${favd ? 'bg-rose-500 text-white opacity-100' : 'bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-rose-500'}"
                        title="${favd ? '取消收藏' : '收藏专辑'}">
                    <i class="fas fa-heart text-xs"></i>
                </button>
                <button type="button" data-action="dislike" class="absolute top-2 right-10 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 ${disd ? 'bg-gray-800 text-white opacity-100' : 'bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-gray-800'}"
                        title="${disd ? '取消不喜欢' : '不喜欢'}">
                    <i class="fas fa-ban text-xs"></i>
                </button>
            </div>

            <h4 class="text-sm font-bold t-text-main line-clamp-1 group-hover:text-emerald-500 transition-colors leading-snug" title="${escapeHtmlText(item.name)}">
                ${escapeHtmlText(item.name)}
            </h4>

            <div class="flex items-center gap-1 mt-1.5 flex-wrap">
                ${sourceTagsHtml}
            </div>

            <div class="flex items-center gap-1 mt-1.5 flex-wrap">
                <span class="song-tag t-badge-cyan border-cyan-200 dark:border-cyan-500/30 gap-1 max-w-full" title="${escapeHtmlText(info.artistName || '未知歌手')}">
                    <i class="far fa-user text-[9px] flex-shrink-0"></i>
                    <span class="truncate max-w-[110px]">${escapeHtmlText(info.artistName || '未知歌手')}</span>
                </span>
                ${info.size ? `<span class="song-tag t-badge-purple border-purple-200 dark:border-purple-500/30 gap-1"><i class="fas fa-music text-[9px]"></i>${info.size} 首</span>` : ''}
                ${publishDate ? `<span class="song-tag t-badge-orange border-orange-200 dark:border-orange-500/30 gap-1"><i class="far fa-calendar-alt text-[9px]"></i>${escapeHtmlText(publishDate)}</span>` : ''}
            </div>
        `;

        div.querySelectorAll('[data-action="merged-sources"], [data-action="merged-badge"]').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                openMergedEntityModal(item, 'album');
            });
        });

        const favBtn = div.querySelector('[data-action="fav"]');
        const dislikeBtn = div.querySelector('[data-action="dislike"]');
        favBtn.addEventListener('click', async e => {
            e.stopPropagation();
            const nextFav = await toggleAlbumFavorite(item.id, itemSource, item.name || '', info.picUrl || '', info.artistName || '');
            favBtn.className = 'absolute top-2 right-2 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 ' + (nextFav ? 'bg-rose-500 text-white opacity-100' : 'bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-rose-500');
            favBtn.title = nextFav ? '取消收藏' : '收藏专辑';
            if (nextFav && dislikeBtn) {
                dislikeBtn.className = 'absolute top-2 right-10 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-gray-800';
                dislikeBtn.title = '不喜欢';
            }
        });
        dislikeBtn.addEventListener('click', async e => {
            e.stopPropagation();
            const nextDis = await toggleAlbumDislike(item.id, itemSource, item.name || '', info.picUrl || '', info.artistName || '');
            dislikeBtn.className = 'absolute top-2 right-10 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 ' + (nextDis ? 'bg-gray-800 text-white opacity-100' : 'bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-gray-800');
            dislikeBtn.title = nextDis ? '取消不喜欢' : '不喜欢';
            if (nextDis && favBtn) {
                favBtn.className = 'absolute top-2 right-2 w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-md z-10 bg-black/40 backdrop-blur-md text-white opacity-0 group-hover:opacity-100 hover:bg-rose-500';
                favBtn.title = '收藏专辑';
            }
        });

        grid.appendChild(div);
    });
}

function formatPlayCount(count) {
    if (!count) return '0';
    if (count > 100000000) return (count / 100000000).toFixed(1) + '亿';
    if (count > 10000) return (count / 10000).toFixed(1) + '万';
    return count;
}

function searchBySinger(name) {
    const input = document.getElementById('search-input');
    const type = document.getElementById('search-type');
    if (input && type) {
        input.value = name;
        type.value = 'song';
        handleSearchTypeChange();
    }
}
window.searchBySinger = searchBySinger;

let currentArtistId = null;
let currentArtistSource = 'wy';
let currentArtistInfo = null;
window.currentArtistId = null;
window.currentArtistSource = 'wy';
window.currentArtistOrder = 'hot';

async function enterArtist(id, source = 'wy', order = 'hot', tab = 'songs', isBack = false) {
    if (!['wy', 'tx', 'kg', 'mg'].includes(String(source || '').toLowerCase())) order = 'hot';
    window.SearchRequests?.cancel();
    renderNetworkSearchFooter(false);
    rememberSearchDetailOrigin();
    const typeEl = document.getElementById('search-type');

    // 记录返回状态 (仅当从非歌手列表进入 且 不是从子页面返回时)
    const existingArtistHeader = document.getElementById('artist-detail-header');
    if (!isBack && (!existingArtistHeader || existingArtistHeader.classList.contains('hidden'))) {
        lastSearchType = typeEl ? typeEl.value : 'singer';
        lastSearchResultList = [...(window.viewingPlaylist || [])];
        currentArtistInfo = null; // 重置缓存
        window.history.pushState({ ...window.history.state, page: 'search-detail' }, '');
    }

    const previousArtistOrder = window.currentArtistOrder || 'hot';
    const isDifferentArtist = String(currentArtistId || '') !== String(id) || currentArtistSource !== source;
    const isDifferentOrder = previousArtistOrder !== order;
    if (isDifferentArtist || (tab === 'songs' && isDifferentOrder)) {
        window.currentArtistSongsCache = null;
        window.artistSongsPage = 1;
        if (window.ListSearch) window.ListSearch.resetState();
    }
    if (isDifferentArtist) {
        window.currentArtistAlbumsCache = null;
    }

    currentArtistId = id;
    currentArtistSource = source;
    window.currentArtistId = id;
    window.currentArtistSource = source;
    window.currentArtistOrder = order;
    window.currentArtistTab = tab;
    const resultsContainer = document.getElementById('search-results');
    const header = document.getElementById('search-results-header');
    if (tab === 'songs') {
        if (header) header.classList.remove('hidden');
        const backBtn = document.getElementById('search-back-btn');
        if (backBtn) backBtn.classList.add('hidden');
    } else {
        if (header) header.classList.add('hidden');
    }
    if (typeof hideAlbumDetailHeader === 'function') hideAlbumDetailHeader();

    // 只有在没有缓存或者 ID 变化时才获取详情
    if (!currentArtistInfo || String(currentArtistInfo.id) !== String(id) || currentArtistInfo.source !== source) {
        // 如果还没有头部，显示加载
        if (!document.getElementById('artist-detail-header')) {
            resultsContainer.innerHTML = '<div class="flex items-center justify-center h-full"><i class="fas fa-spinner fa-spin text-4xl text-emerald-500"></i></div>';
        }

        try {
            const detailRes = await fetch(`${API_BASE}/artistDetail?id=${id}&source=${source}`);
            if (!detailRes.ok) throw new Error('Failed to fetch artist detail');
            currentArtistInfo = await detailRes.json();
        } catch (e) {
            showError(`获取歌手详情失败: ${e.message}`);
            goBackToSearch();
            return;
        }
    }

    // 渲染头部
    renderArtistHeader(currentArtistInfo, tab, order);

    // 加载具体内容
    if (tab === 'songs') {
        await loadArtistSongs(id, source, order);
    } else if (tab === 'albums') {
        await loadArtistAlbums(id, source);
    }

    const backBtn = document.getElementById('search-back-btn');
    if (backBtn) backBtn.classList.remove('hidden');
}

let artistScrollRaf = null;
let artistMiniBarHideTimeout = null;

function updateArtistMiniExpandButton(st) {
    const btn = document.getElementById('artist-mini-expand-btn');
    if (!btn) return;
    const atTop = st <= 20;
    btn.title = atTop ? '展开歌手详情卡片' : '回到列表顶部';
    const iconEl = btn.querySelector('i');
    const textEl = btn.querySelector('span');
    if (iconEl) iconEl.className = atTop ? 'fas fa-chevron-down text-[10px]' : 'fas fa-arrow-up text-[10px]';
    if (textEl) textEl.textContent = atTop ? '展开' : '顶部';
}

function handleArtistMiniExpandClick() {
    const searchResults = document.getElementById('search-results');
    const st = searchResults ? searchResults.scrollTop : 0;
    if (st > 20) {
        searchResults.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
        expandArtistDetailHeader();
    }
}
window.handleArtistMiniExpandClick = handleArtistMiniExpandClick;

function handleArtistScrollEvent() {
    if (artistScrollRaf) return;
    artistScrollRaf = requestAnimationFrame(() => {
        artistScrollRaf = null;
        const searchResults = document.getElementById('search-results');
        const artistContent = document.getElementById('artist-detail-content');
        const header = document.getElementById('artist-detail-header');
        const miniBar = document.getElementById('artist-mini-bar');
        if (!header && !miniBar) return;

        const st = Math.max(searchResults ? searchResults.scrollTop : 0, artistContent ? artistContent.scrollTop : 0);
        const collapseThreshold = 35;

        updateArtistMiniExpandButton(st);

        if (st > collapseThreshold) {
            collapseArtistDetailHeader();
        }
    });
}

function collapseArtistDetailHeader() {
    const header = document.getElementById('artist-detail-header');
    const miniBar = document.getElementById('artist-mini-bar');
    const searchResults = document.getElementById('search-results');
    const artistContent = document.getElementById('artist-detail-content');

    if (artistMiniBarHideTimeout) {
        clearTimeout(artistMiniBarHideTimeout);
        artistMiniBarHideTimeout = null;
    }

    if (header && !header.classList.contains('artist-hero-collapsed')) {
        header.classList.add('artist-hero-collapsed');
        header.style.maxHeight = '0px';
        header.style.opacity = '0';
        header.style.paddingTop = '0px';
        header.style.paddingBottom = '0px';
        header.style.borderBottomWidth = '0px';
        header.style.overflow = 'hidden';
        header.style.transform = 'translateY(-10px)';
        header.style.pointerEvents = 'none';
    }

    const st = Math.max(searchResults ? searchResults.scrollTop : 0, artistContent ? artistContent.scrollTop : 0);
    updateArtistMiniExpandButton(st);

    if (miniBar) {
        miniBar.classList.remove('hidden');
        requestAnimationFrame(() => {
            miniBar.classList.remove('opacity-0', '-translate-y-2', 'pointer-events-none');
            miniBar.classList.add('opacity-100', 'translate-y-0', 'pointer-events-auto');
        });
    }
}
window.collapseArtistDetailHeader = collapseArtistDetailHeader;

function expandArtistDetailHeader() {
    const header = document.getElementById('artist-detail-header');
    const miniBar = document.getElementById('artist-mini-bar');
    const searchResults = document.getElementById('search-results');

    if (artistMiniBarHideTimeout) {
        clearTimeout(artistMiniBarHideTimeout);
        artistMiniBarHideTimeout = null;
    }

    if (header) {
        header.classList.remove('artist-hero-collapsed');
        header.style.maxHeight = '600px';
        header.style.opacity = '1';
        header.style.paddingTop = '';
        header.style.paddingBottom = '';
        header.style.borderBottomWidth = '';
        header.style.transform = 'translateY(0)';
        header.style.pointerEvents = 'auto';
    }

    if (miniBar && !miniBar.classList.contains('opacity-0')) {
        miniBar.classList.add('opacity-0', '-translate-y-2', 'pointer-events-none');
        miniBar.classList.remove('opacity-100', 'translate-y-0', 'pointer-events-auto');
        artistMiniBarHideTimeout = setTimeout(() => {
            if (miniBar.classList.contains('opacity-0')) {
                miniBar.classList.add('hidden');
            }
        }, 300);
    }

    if (searchResults) {
        searchResults.scrollTo({ top: 0, behavior: 'smooth' });
    }
}
window.expandArtistDetailHeader = expandArtistDetailHeader;

function initArtistScrollListener() {
    const searchResults = document.getElementById('search-results');
    const artistContent = document.getElementById('artist-detail-content');
    if (searchResults) {
        searchResults.removeEventListener('scroll', handleArtistScrollEvent);
        searchResults.addEventListener('scroll', handleArtistScrollEvent, { passive: true });
    }
    if (artistContent) {
        artistContent.removeEventListener('scroll', handleArtistScrollEvent);
        artistContent.addEventListener('scroll', handleArtistScrollEvent, { passive: true });
    }
}

function hideArtistDetailHeader() {
    if (artistMiniBarHideTimeout) {
        clearTimeout(artistMiniBarHideTimeout);
        artistMiniBarHideTimeout = null;
    }
    const miniBar = document.getElementById('artist-mini-bar');
    if (miniBar) {
        miniBar.classList.add('hidden', 'opacity-0', '-translate-y-2', 'pointer-events-none');
        miniBar.classList.remove('opacity-100', 'translate-y-0', 'pointer-events-auto');
        miniBar.innerHTML = '';
    }
    const artistHeader = document.getElementById('artist-detail-header');
    if (artistHeader) {
        artistHeader.classList.add('hidden');
        artistHeader.classList.remove('artist-hero-collapsed');
        artistHeader.style.maxHeight = '';
        artistHeader.style.opacity = '';
        artistHeader.style.transform = '';
        artistHeader.style.pointerEvents = '';
        artistHeader.style.paddingTop = '';
        artistHeader.style.paddingBottom = '';
        artistHeader.style.borderBottomWidth = '';
        artistHeader.style.overflow = '';
        delete artistHeader.dataset.artistKey;
        artistHeader.innerHTML = '';
    }
    const searchResults = document.getElementById('search-results');
    const artistContent = document.getElementById('artist-detail-content');
    if (searchResults) searchResults.removeEventListener('scroll', handleArtistScrollEvent);
    if (artistContent) artistContent.removeEventListener('scroll', handleArtistScrollEvent);
}
window.hideArtistDetailHeader = hideArtistDetailHeader;
window.hideArtistMiniBar = hideArtistDetailHeader;

function updateArtistFavButtons(favd) {
    const mainBtn = document.getElementById('artist-header-fav-btn');
    if (mainBtn) {
        const base = 'absolute top-2 right-12 md:top-4 md:right-16 w-8 h-8 md:w-10 md:h-10 flex items-center justify-center rounded-full transition-all z-30 shadow-sm active:scale-90';
        mainBtn.className = base + ' ' + (favd ? 'bg-rose-500 text-white shadow-md shadow-rose-500/20' : 'bg-black/10 hover:bg-black/20 dark:bg-white/10 dark:hover:bg-white/20 t-text-main');
        mainBtn.title = favd ? '取消收藏' : '收藏歌手';
    }
    const miniBtn = document.getElementById('artist-mini-fav-btn');
    const miniIcon = miniBtn?.querySelector('i');
    if (miniBtn) {
        miniBtn.className = 'w-7 h-7 md:w-8 md:h-8 rounded-lg border flex items-center justify-center transition-all shadow-sm active:scale-95 ' + (favd ? 'border-rose-500 bg-rose-500 text-white shadow-rose-500/20' : 't-border-main t-bg-main hover:t-bg-track text-rose-500');
        if (miniIcon) miniIcon.className = 'fas fa-heart text-xs ' + (favd ? 'text-white' : 'text-rose-500');
        miniBtn.title = favd ? '取消收藏' : '收藏歌手';
    }
}
window.updateArtistFavButtons = updateArtistFavButtons;

function updateArtistDislikeButtons(disd) {
    const mainBtn = document.getElementById('artist-header-dislike-btn');
    if (mainBtn) {
        const base = 'absolute top-2 right-24 md:top-4 md:right-28 w-8 h-8 md:w-10 md:h-10 flex items-center justify-center rounded-full transition-all z-30 shadow-sm active:scale-90';
        mainBtn.className = base + ' ' + (disd ? 'bg-gray-800 text-white' : 'bg-black/10 hover:bg-black/20 dark:bg-white/10 dark:hover:bg-white/20 t-text-main');
        mainBtn.title = disd ? '取消不喜欢' : '不喜欢';
    }
    const miniBtn = document.getElementById('artist-mini-dislike-btn');
    if (miniBtn) {
        miniBtn.className = 'w-7 h-7 md:w-8 md:h-8 rounded-lg border t-border-main flex items-center justify-center transition-all shadow-sm active:scale-95 ' + (disd ? 'bg-gray-800 text-white' : 't-bg-main hover:t-bg-track t-text-muted hover:t-text-main');
        miniBtn.title = disd ? '取消不喜欢' : '不喜欢';
    }
}
window.updateArtistDislikeButtons = updateArtistDislikeButtons;

function renderArtistMiniBar(info, activeTab, order) {
    const miniBar = document.getElementById('artist-mini-bar');
    if (!miniBar || !info) return;

    const favd = isArtistFavorited(info.id, info.source);
    const disd = isArtistDisliked(info.id, info.source);
    const searchResults = document.getElementById('search-results');
    const isAtTop = (searchResults ? searchResults.scrollTop : 0) <= 20;

    miniBar.innerHTML = `
        <div class="flex items-center justify-between gap-2.5 md:gap-4 w-full">
            <!-- Left: Mini Avatar + Name + Stats -->
            <div class="flex items-center gap-2.5 min-w-0 flex-1">
                <div class="relative w-8 h-8 sm:w-9 sm:h-9 md:w-10 md:h-10 rounded-full overflow-hidden shadow-md flex-shrink-0 ring-2 ring-emerald-500/30">
                    <img src="${info.avatar || '/music/assets/logo.svg'}" 
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover" 
                         alt="${escapeHtmlText(info.name)}">
                </div>
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                        <span class="font-bold text-xs md:text-sm t-text-main truncate max-w-[120px] sm:max-w-xs md:max-w-md" title="${escapeHtmlText(info.name)}">
                            ${escapeHtmlText(info.name)}
                        </span>
                        <span class="hidden sm:inline-block px-1.5 py-0.2 rounded text-[9px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                            歌手
                        </span>
                    </div>
                    <div class="text-[10px] md:text-[11px] t-text-muted truncate flex items-center gap-2">
                        <span><i class="fas fa-music text-emerald-500/80 mr-0.5"></i>${info.musicSize || 0} 歌曲</span>
                        <span><i class="fas fa-compact-disc text-blue-500/80 mr-0.5"></i>${info.albumSize || 0} 专辑</span>
                    </div>
                </div>
            </div>

            <!-- Middle: Quick Tabs (Songs / Albums) & Hot/New -->
            <div class="flex items-center gap-1 sm:gap-2 flex-shrink-0">
                <div class="flex p-0.5 t-bg-main rounded-lg border t-border-main shadow-sm">
                    <button onclick="enterArtist('${info.id}', '${info.source}', '${order}', 'songs')" 
                            class="px-2.5 py-1 text-xs font-bold rounded-md transition-all ${activeTab === 'songs' ? 'bg-emerald-500 text-white shadow-sm' : 't-text-muted hover:t-bg-track'}">
                        歌曲
                    </button>
                    <button onclick="enterArtist('${info.id}', '${info.source}', '${order}', 'albums')" 
                            class="px-2.5 py-1 text-xs font-bold rounded-md transition-all ${activeTab === 'albums' ? 'bg-emerald-500 text-white shadow-sm' : 't-text-muted hover:t-bg-track'}">
                        专辑
                    </button>
                </div>
                ${activeTab === 'songs' && ['wy', 'tx', 'kg', 'mg'].includes(String(info.source || '').toLowerCase()) ? `
                <div class="hidden sm:flex p-0.5 t-bg-main rounded-lg border t-border-main shadow-sm">
                    <button onclick="enterArtist('${info.id}', '${info.source}', 'hot', 'songs')" 
                            class="px-2 py-1 text-[11px] font-bold rounded-md transition-all ${order === 'hot' ? 'bg-emerald-500 text-white shadow-sm' : 't-text-muted hover:t-bg-track'}">
                        热门
                    </button>
                    <button onclick="enterArtist('${info.id}', '${info.source}', 'time', 'songs')" 
                            class="px-2 py-1 text-[11px] font-bold rounded-md transition-all ${order === 'time' ? 'bg-emerald-500 text-white shadow-sm' : 't-text-muted hover:t-bg-track'}">
                        最新
                    </button>
                </div>
                ` : ''}
            </div>

            <!-- Right: Action Buttons -->
            <div class="flex items-center gap-1.5 md:gap-2 flex-shrink-0">
                <!-- Mini Top / Expand Button -->
                <button id="artist-mini-expand-btn"
                        onclick="handleArtistMiniExpandClick()"
                        class="px-2 md:px-2.5 py-1.5 rounded-lg border t-border-main t-bg-main hover:t-bg-track t-text-muted hover:t-text-main text-xs flex items-center gap-1 transition-all shadow-sm active:scale-95"
                        title="${isAtTop ? '展开歌手详情卡片' : '回到列表顶部'}">
                    <i class="fas ${isAtTop ? 'fa-chevron-down' : 'fa-arrow-up'} text-[10px]"></i>
                    <span class="hidden sm:inline">${isAtTop ? '展开' : '顶部'}</span>
                </button>

                <!-- Mini Favorite -->
                <button id="artist-mini-fav-btn"
                        onclick="(async () => {
                            const f = await toggleArtistFavorite('${info.id}', '${info.source}', '${info.name.replace(/'/g, "\\'")}', '${(info.avatar || '').replace(/'/g, "\\'")}');
                            updateArtistFavButtons(f);
                        })()"
                        class="w-7 h-7 md:w-8 md:h-8 rounded-lg border flex items-center justify-center transition-all shadow-sm active:scale-95 ${favd ? 'border-rose-500 bg-rose-500 text-white shadow-rose-500/20' : 't-border-main t-bg-main hover:t-bg-track text-rose-500'}"
                        title="${favd ? '取消收藏' : '收藏歌手'}">
                    <i class="fas fa-heart text-xs ${favd ? 'text-white' : 'text-rose-500'}"></i>
                </button>

                <!-- Mini Dislike -->
                <button id="artist-mini-dislike-btn"
                        onclick="(async () => {
                            const d = await toggleArtistDislike('${info.id}', '${info.source}', '${info.name.replace(/'/g, "\\'")}', '${(info.avatar || '').replace(/'/g, "\\'")}');
                            updateArtistDislikeButtons(d);
                        })()"
                        class="w-7 h-7 md:w-8 md:h-8 rounded-lg border t-border-main flex items-center justify-center transition-all shadow-sm active:scale-95 ${disd ? 'bg-gray-800 text-white' : 't-bg-main hover:t-bg-track t-text-muted hover:t-text-main'}"
                        title="${disd ? '取消不喜欢' : '不喜欢'}">
                    <i class="fas fa-ban text-xs"></i>
                </button>

                <!-- Mini Back -->
                ${(() => {
                    const backMeta = getSearchDetailBackMeta('artist');
                    return `<button onclick="goBackToSearch()"
                        class="px-2 md:px-2.5 py-1.5 rounded-lg border t-border-main t-bg-main hover:t-bg-track t-text-muted hover:t-text-main text-xs flex items-center gap-1 transition-all shadow-sm active:scale-95"
                        title="${backMeta.title}">
                    <i class="fas fa-arrow-left text-[10px]"></i>
                    <span class="hidden md:inline">${backMeta.label}</span>
                </button>`;
                })()}
            </div>
        </div>
    `;
}

function renderArtistHeader(info, activeTab, order) {
    const artistHeader = document.getElementById('artist-detail-header');
    const container = document.getElementById('search-results');
    const header = document.getElementById('search-results-header');
    if (!artistHeader || !container || !info) return;

    if (activeTab === 'songs') {
        if (header) header.classList.remove('hidden');
        const backBtn = document.getElementById('search-back-btn');
        if (backBtn) backBtn.classList.add('hidden');
    } else {
        if (header) header.classList.add('hidden');
    }

    const artistKey = `${info.source}:${info.id}`;
    const keepCollapsed = !artistHeader.classList.contains('hidden')
        && artistHeader.dataset.artistKey === artistKey
        && artistHeader.classList.contains('artist-hero-collapsed');
    artistHeader.dataset.artistKey = artistKey;

    artistHeader.classList.remove('hidden');
    if (keepCollapsed) {
        artistHeader.classList.add('artist-hero-collapsed');
        artistHeader.style.maxHeight = '0px';
        artistHeader.style.opacity = '0';
        artistHeader.style.paddingTop = '0px';
        artistHeader.style.paddingBottom = '0px';
        artistHeader.style.borderBottomWidth = '0px';
        artistHeader.style.overflow = 'hidden';
        artistHeader.style.transform = 'translateY(-10px)';
        artistHeader.style.pointerEvents = 'none';
    } else {
        artistHeader.classList.remove('artist-hero-collapsed');
        artistHeader.style.maxHeight = '600px';
        artistHeader.style.opacity = '1';
        artistHeader.style.paddingTop = '';
        artistHeader.style.paddingBottom = '';
        artistHeader.style.borderBottomWidth = '';
        artistHeader.style.overflow = '';
        artistHeader.style.transform = 'translateY(0)';
        artistHeader.style.pointerEvents = 'auto';

        const miniBar = document.getElementById('artist-mini-bar');
        if (miniBar) {
            miniBar.classList.add('hidden', 'opacity-0', '-translate-y-2', 'pointer-events-none');
            miniBar.classList.remove('opacity-100', 'translate-y-0', 'pointer-events-auto');
        }
    }

    let headerHtml = `
        <div class="relative p-6 md:p-8 t-bg-panel/50 border-b t-border-main overflow-hidden group/header">
            <!-- Small Absolute Back Button -->
            <button onclick="goBackToSearch()" class="absolute top-2 left-2 md:top-4 md:left-4 w-8 h-8 md:w-10 md:h-10 flex items-center justify-center rounded-full bg-emerald-500 hover:bg-emerald-600 text-white transition-all z-30 shadow-md active:scale-90" title="${getSearchDetailBackMeta('artist').title}">
                <i class="fas fa-arrow-left"></i>
            </button>
            <!-- Collapse Button (Artist) -->
            <button id="artist-header-collapse-btn"
                onclick="collapseArtistDetailHeader()"
                class="absolute top-2 right-2 md:top-4 md:right-4 w-8 h-8 md:w-10 md:h-10 flex items-center justify-center rounded-full bg-black/10 hover:bg-black/20 dark:bg-white/10 dark:hover:bg-white/20 t-text-main transition-all z-30 shadow-sm active:scale-90"
                title="收起歌手详情卡片">
                <i class="fas fa-chevron-up"></i>
            </button>
            <!-- Favorite Button (Artist) -->
            <button id="artist-header-fav-btn"
                onclick="(async () => { 
                    const favd = await toggleArtistFavorite('${info.id}', '${info.source}', '${info.name.replace(/'/g, "\\'")}', '${(info.avatar || '').replace(/'/g, "\\'")}'); 
                    updateArtistFavButtons(favd);
                })()"
                class="absolute top-2 right-12 md:top-4 md:right-16 w-8 h-8 md:w-10 md:h-10 flex items-center justify-center rounded-full ${isArtistFavorited(info.id, info.source) ? 'bg-rose-500 text-white shadow-md shadow-rose-500/20' : 'bg-black/10 hover:bg-black/20 dark:bg-white/10 dark:hover:bg-white/20 t-text-main'} transition-all z-30 shadow-sm active:scale-90"
                title="${isArtistFavorited(info.id, info.source) ? '取消收藏' : '收藏歌手'}">
                <i class="fas fa-heart"></i>
            </button>

            <!-- Dislike Button (Artist) -->
            <button id="artist-header-dislike-btn"
                onclick="(async () => { 
                    const disd = await toggleArtistDislike('${info.id}', '${info.source}', '${info.name.replace(/'/g, "\\'")}', '${(info.avatar || '').replace(/'/g, "\\'")}'); 
                    updateArtistDislikeButtons(disd);
                })()"
                class="absolute top-2 right-24 md:top-4 md:right-28 w-8 h-8 md:w-10 md:h-10 flex items-center justify-center rounded-full ${isArtistDisliked(info.id, info.source) ? 'bg-gray-800 text-white' : 'bg-black/10 hover:bg-black/20 dark:bg-white/10 dark:hover:bg-white/20 t-text-main'} transition-all z-30 shadow-sm active:scale-90"
                title="${isArtistDisliked(info.id, info.source) ? '取消不喜欢' : '不喜欢'}">
                <i class="fas fa-ban"></i>
            </button>

            <div id="artist-main-layout" class="flex flex-col md:flex-row gap-6 md:gap-8 items-center md:items-start text-center md:text-left transition-all duration-500">
                <div id="artist-avatar-container" class="w-32 h-32 md:w-40 md:h-40 rounded-full overflow-hidden shadow-2xl ring-4 ring-emerald-500/20 flex-shrink-0 transition-all duration-500 origin-center">
                    <img src="${info.avatar || '/music/assets/logo.svg'}" 
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover">
                </div>
                <div class="flex-1 min-w-0">
                    <h2 id="artist-name-display" class="text-3xl md:text-4xl font-black t-text-main mb-2 transition-all duration-500 origin-left">${info.name}</h2>
                    <div id="artist-collapsible-section" class="transition-all duration-500 opacity-100 max-h-[500px]">
                        <div id="artist-stats-bar" class="flex flex-wrap justify-center md:justify-start gap-3 mb-3 text-sm font-medium transition-all duration-500">
                            <span class="px-3 py-1 rounded-full t-bg-main t-text-muted border t-border-main">
                                <i class="fas fa-music mr-1.5 text-emerald-500"></i>${info.musicSize} 歌曲
                            </span>
                            <span class="px-3 py-1 rounded-full t-bg-main t-text-muted border t-border-main">
                                <i class="fas fa-compact-disc mr-1.5 text-blue-500"></i>${info.albumSize} 专辑
                            </span>
                        </div>
                        <div class="relative group">
                            <p id="artist-bio-text" class="text-sm t-text-muted leading-relaxed line-clamp-3 overflow-y-auto max-h-32 transition-all cursor-pointer bg-black/5 dark:bg-white/5 p-3 rounded-lg custom-scrollbar" 
                            onclick="this.classList.toggle('line-clamp-3')" title="点击展开/收起详情">
                                ${info.desc || '暂无简介'}
                            </p>
                        </div>
                    </div>
                </div>
            </div>
            
            <div id="artist-tabs-bar" class="flex items-end justify-between mt-8 pt-6 border-t t-border-main transition-all duration-500 relative z-40" style="min-height: 48px;">
                <div class="flex gap-8">
                    <button onclick="enterArtist('${info.id}', '${info.source}', '${order}', 'songs')" 
                            class="pb-2 text-sm font-bold transition-all relative ${activeTab === 'songs' ? 't-text-main' : 't-text-muted hover:t-text-main'}">
                        所有歌曲
                        ${activeTab === 'songs' ? '<div class="absolute bottom-0 left-0 right-0 h-1 bg-emerald-500 rounded-full"></div>' : ''}
                    </button>
                    <button onclick="enterArtist('${info.id}', '${info.source}', '${order}', 'albums')" 
                            class="pb-2 text-sm font-bold transition-all relative ${activeTab === 'albums' ? 't-text-main' : 't-text-muted hover:t-text-main'}">
                        所有专辑
                        ${activeTab === 'albums' ? '<div class="absolute bottom-0 left-0 right-0 h-1 bg-emerald-500 rounded-full"></div>' : ''}
                    </button>
                </div>
                
                ${activeTab === 'songs' && ['wy', 'tx', 'kg', 'mg'].includes(String(info.source || '').toLowerCase()) ? `
                <div class="flex p-1 mb-1 t-bg-main rounded-lg border t-border-main shadow-sm relative z-50">
                    <button onclick="enterArtist('${info.id}', '${info.source}', 'hot', 'songs')" 
                            class="px-4 py-1.5 text-xs font-bold rounded-md transition-all ${order === 'hot' ? 'bg-emerald-500 text-white shadow-sm' : 't-text-muted hover:t-bg-track'}">
                        热门
                    </button>
                    <button onclick="enterArtist('${info.id}', '${info.source}', 'time', 'songs')" 
                            class="px-4 py-1.5 text-xs font-bold rounded-md transition-all ${order === 'time' ? 'bg-emerald-500 text-white shadow-sm' : 't-text-muted hover:t-bg-track'}">
                        最新
                    </button>
                </div>
                ` : ''}
            </div>
        </div>
    `;
    artistHeader.innerHTML = headerHtml;

    container.innerHTML = `
        <div id="artist-detail-content" class="min-h-[calc(100vh-160px)] pb-60">
            <div class="flex items-center justify-center py-10">
                <i class="fas fa-spinner fa-spin text-2xl text-emerald-500"></i>
            </div>
        </div>
    `;

    renderArtistMiniBar(info, activeTab, order);
    initArtistScrollListener();
}

async function loadArtistSongs(id, source, order, forceFetch = false) {
    // Check if we can use cache to speed up UI transitions (like batch mode toggle)
    if (!forceFetch && window.currentArtistSongsCache && window.currentArtistId === id && window.currentArtistOrder === order && window.currentArtistSource === source) {
        renderArtistSongsUI(window.currentArtistSongsCache);
        return;
    }

    renderArtistSongsLoading();

    try {
        const res = await fetch(`${API_BASE}/artistSongs?id=${id}&source=${source}&order=${order}`);
        if (!res.ok) throw new Error('Failed to fetch songs');
        const list = await res.json();

        const isCurrentRequest = String(window.currentArtistId) === String(id)
            && window.currentArtistSource === source
            && window.currentArtistOrder === order
            && window.currentArtistTab === 'songs';
        if (!isCurrentRequest) return;

        // [Fix] 唯一 ID
        list.forEach((item, idx) => {
            if (!item.id || item.id === 'undefined') {
                item.id = item.songmid || item.songId || item.hash || item.copyrightId || item.mid || item.mediaMid || `art_${id}_${idx}`;
            }
        });

        // 缓存当前结果
        window.currentArtistSongsCache = list;
        window.currentArtistId = id;
        window.currentArtistSource = source;
        window.currentArtistOrder = order;
        window.artistSongsPage = 1; // 重置到第1页

        renderArtistSongsUI(list, 1);
    } catch (e) {
        showError(`加载歌曲失败: ${e.message}`);
        goBackToSearch();
    }
}

function renderArtistSongsLoading() {
    const content = document.getElementById('artist-detail-content');
    if (!content) return;
    window.viewingPlaylist = [];
    content.innerHTML = `
        <div class="flex items-center justify-center py-12 t-text-muted">
            <i class="fas fa-spinner fa-spin text-2xl text-emerald-500 mr-3"></i>
            <span class="text-sm font-medium">正在加载歌曲...</span>
        </div>
    `;
}

function renderArtistSongsUI(list, page) {
    const content = document.getElementById('artist-detail-content');
    if (!content) return;

    window.viewingPlaylist = list;

    if (!list || list.length === 0) {
        content.innerHTML = '<div class="text-center py-10 t-text-muted">暂无歌曲</div>';
        return;
    }

    // 前端分页逻辑
    const totalItems = list.length;
    let itemsPerPage = (settings && settings.itemsPerPage === 'all') ? totalItems : parseInt((settings && settings.itemsPerPage) || 20);
    if (!itemsPerPage || itemsPerPage <= 0) itemsPerPage = 20;
    const totalPages = Math.ceil(totalItems / itemsPerPage);

    // 使用传入的 page 或者全局 artistSongsPage，默认第1页
    if (page !== undefined) window.artistSongsPage = page;
    if (!window.artistSongsPage || window.artistSongsPage < 1) window.artistSongsPage = 1;
    if (window.artistSongsPage > totalPages) window.artistSongsPage = totalPages;

    const currentPage = window.artistSongsPage;
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = Math.min(startIndex + itemsPerPage, totalItems);

    // Apply filtering logic from ListSearch
    const fullIndexedList = window.ListSearch ? window.ListSearch.getDisplayList(list) : list.map((item, index) => ({ item, originalIndex: index }));
    const indexedDisplayList = fullIndexedList.slice(startIndex, endIndex);

    let html = `
        <div class="space-y-1">
            ${indexedDisplayList.map((obj) => {
        const { item, originalIndex: index } = obj;
        const isSelected = window.selectedItems.has(String(item.id));
        const isMatched = window.ListSearch && window.ListSearch.isMatched(index);
        const isCurrentMatch = window.ListSearch && window.ListSearch.isCurrentMatch(index);

        const isDisliked = Boolean(window.DislikeManager && window.DislikeManager.isDisliked(item));

        let rowClass = 'flex items-center gap-2 sm:grid sm:grid-cols-12 md:gap-4 px-2.5 sm:px-3 py-2 sm:py-2.5 rounded-xl hover:t-bg-panel transition-all group cursor-pointer border border-transparent ';
        if (isDisliked && window.currentViewingListId !== 'dislike_songs') rowClass += 'opacity-40 grayscale hover:opacity-80 transition-opacity ';
        if (isCurrentMatch) rowClass += 'search-current ';
        else if (isMatched) rowClass += 'search-match ';
        if (isSelected) rowClass += 'row-selected ring-1 ring-emerald-500/30 ';

        return `
                <div class="${rowClass}" data-song-id="${item.id}" data-artist-song-index="${index}" onclick="window.batchMode ? handleBatchSelect('${item.id}', !window.selectedItems.has('${item.id}')) : playFromView(${index})">
                    <!-- Index -->
                    <div class="w-5 flex-shrink-0 sm:w-auto sm:col-span-1 text-center flex items-center justify-center font-mono text-[11px] sm:text-xs t-text-muted group-hover:t-text-main">
                        ${window.batchMode ? `
                            <input type="checkbox" 
                                   class="batch-checkbox w-4 h-4 text-emerald-600 rounded" 
                                   data-song-id="${item.id}"
                                   ${isSelected ? 'checked' : ''}
                            onclick="event.stopPropagation(); handleBatchSelect('${String(item.id)}', this.checked);">
                        ` : `<span class="index-num group-hover:hidden">${index + 1}</span><i class="fas fa-play text-emerald-500 hidden group-hover:block text-[10px]"></i>`}
                    </div>

                    <!-- Title -->
                    <div class="flex-1 min-w-0 sm:col-span-5 md:col-span-4 lg:col-span-4 flex items-center gap-2.5 sm:gap-3 pr-1 sm:pr-2">
                        <div class="w-11 h-11 sm:w-10 sm:h-10 md:w-12 md:h-12 rounded-lg overflow-hidden flex-shrink-0 shadow-sm relative">
                            <img src="${item.img || '/music/assets/logo.svg'}" 
                                 onerror="this.src='/music/assets/logo.svg'" 
                                 class="w-full h-full object-cover">
                            <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                <i class="fas fa-play text-white text-xs"></i>
                            </div>
                        </div>
                        <div class="min-w-0 flex-1 flex flex-col justify-center overflow-hidden">
                            <div class="flex items-center gap-1 min-w-0 font-bold t-text-main text-sm md:text-base leading-tight group-hover:text-emerald-600 transition-colors">
                                <span class="truncate min-w-0">${item.name}</span>
                                ${window.SongMvManager ? window.SongMvManager.renderBadge(item) : ''}
                            </div>
                            <div class="sm:hidden flex items-center gap-1.5 mt-0.5 min-w-0 leading-tight">
                                <span class="text-[11px] t-text-muted truncate">${item.singer || ''}</span>
                            </div>
                            <div data-rating-badges class="flex items-center gap-1 mt-0.5 md:mt-1 overflow-hidden whitespace-nowrap">
                                ${getSourceTag ? getSourceTag(item.source) : ''}
                                ${getQualityTags ? getQualityTags(item) : ''}
                                <span class="flex-shrink-0 inline-flex items-center" data-server-badge="${window.ServerFileState ? window.ServerFileState.songKey(item) : ''}"></span>
                            </div>
                        </div>
                    </div>

                    <!-- Artist -->
                    <div class="hidden sm:flex sm:col-span-3 md:col-span-3 lg:col-span-2 text-xs md:text-sm t-text-muted items-center truncate min-w-0">
                        ${item.singer}
                    </div>

                    <!-- Album -->
                    <div class="hidden lg:flex lg:col-span-2 text-xs md:text-sm t-text-muted items-center truncate min-w-0" title="${getSongAlbumName(item)}">
                        ${getSongAlbumName(item) || '-'}
                    </div>

                    <!-- Duration -->
                    <div class="hidden md:flex md:col-span-2 lg:col-span-1 items-center justify-center text-xs md:text-sm font-mono t-text-muted min-w-0 text-center">
                        ${item.interval || '--:--'}
                    </div>

                    <!-- Actions -->
                    <div class="artist-song-actions song-row-actions flex-shrink-0 sm:col-span-3 md:col-span-2 lg:col-span-2 flex items-center justify-end gap-0 sm:gap-1 opacity-100 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                        <button class="hidden sm:inline-flex p-0.5 sm:p-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 rounded-lg text-emerald-600 dark:text-emerald-400 transition-colors items-center justify-center" title="播放" onclick="event.stopPropagation(); playFromView(${index})">
                            <i class="fas fa-play w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                        </button>
                        <button class="p-0.5 sm:p-1.5 hover:bg-blue-50 dark:hover:bg-blue-500/15 rounded-lg text-blue-600 dark:text-blue-400 transition-colors inline-flex items-center justify-center" title="下载" onclick="event.stopPropagation(); downloadSong(${JSON.stringify(item).replace(/"/g, '&quot;')})">
                            <i class="fas fa-download w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                        </button>
                        <button class="p-0.5 sm:p-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 rounded-lg text-emerald-500 dark:text-emerald-400 transition-colors inline-flex items-center justify-center" title="添加到歌单" onclick="event.stopPropagation(); openPlaylistAddModalForSong(${index})">
                            <i class="fas fa-plus w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                        </button>
                        <button class="p-0.5 sm:p-1.5 hover:bg-red-50 dark:hover:bg-red-500/15 rounded-lg ${(isDisliked) ? 'text-red-500' : 'text-gray-400'} transition-colors inline-flex items-center justify-center"
                                title="${(isDisliked) ? '取消不喜欢' : '不喜欢'}"
                                onclick="event.stopPropagation(); toggleDislikeSong(${JSON.stringify(item).replace(/"/g, '&quot;')})">
                            <i class="fas fa-thumbs-down w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                        </button>
                    </div>
                </div>
            `;
    }).join('')}
        </div>

        <!-- 歌手详情内部分页控件 -->
        <div class="mt-2 flex-shrink-0 flex items-center justify-center gap-2 md:gap-4">
            <button onclick="artistSongsFirstPage()" title="首页"
                class="text-gray-500 hover:text-emerald-600 disabled:opacity-30 transition-colors ${currentPage <= 1 ? 'opacity-30 pointer-events-none' : ''}">
                <i class="fas fa-angles-left"></i><span class="hidden md:inline ml-1">首页</span>
            </button>
            <button onclick="artistSongsPrevPage()"
                class="text-gray-500 hover:text-emerald-600 disabled:opacity-30 transition-colors ${currentPage <= 1 ? 'opacity-30 pointer-events-none' : ''}">
                <i class="fas fa-chevron-left"></i> 上一页
            </button>
            <span class="text-xs t-text-muted font-mono">显示 ${startIndex + 1}-${endIndex} 首，共 ${totalItems} 首</span>
            <button onclick="artistSongsNextPage()"
                class="text-gray-500 hover:text-emerald-600 disabled:opacity-30 transition-colors ${currentPage >= totalPages ? 'opacity-30 pointer-events-none' : ''}">
                下一页 <i class="fas fa-chevron-right"></i>
            </button>
            <button onclick="artistSongsLastPage()" title="末页"
                class="text-gray-500 hover:text-emerald-600 disabled:opacity-30 transition-colors ${currentPage >= totalPages ? 'opacity-30 pointer-events-none' : ''}">
                <span class="hidden md:inline mr-1">末页</span><i class="fas fa-angles-right"></i>
            </button>
        </div>
    `;
    content.innerHTML = html;

    // Init Marquee if needed (though we use truncate here)
    if (window.applyMarqueeChecks) applyMarqueeChecks();
    if (typeof initArtistScrollListener === 'function') initArtistScrollListener();
    content.querySelectorAll('[data-artist-song-index]').forEach(row => {
        const songItem = list[Number(row.dataset.artistSongIndex)];
        const actions = row.querySelector('.artist-song-actions');
        if (songItem && actions) {
            actions.appendChild(createSongQueueActionsMenu(songItem, { actionsContainer: actions, includeRating: true }));
        }
    });
    window.ServerFileState?.paintBadges(content);
}
window.renderArtistSongsUI = renderArtistSongsUI;

// 歌手详情页内部翻页函数
function artistSongsPrevPage() {
    const list = window.currentArtistSongsCache;
    if (!list) return;
    if (!window.artistSongsPage || window.artistSongsPage <= 1) return;
    renderArtistSongsUI(list, window.artistSongsPage - 1);
}
function artistSongsFirstPage() {
    const list = window.currentArtistSongsCache;
    if (list && (window.artistSongsPage || 1) !== 1) renderArtistSongsUI(list, 1);
}
function artistSongsNextPage() {
    const list = window.currentArtistSongsCache;
    if (!list) return;
    const totalItems = list.length;
    let itemsPerPage = (settings && settings.itemsPerPage === 'all') ? totalItems : parseInt((settings && settings.itemsPerPage) || 20);
    if (!itemsPerPage || itemsPerPage <= 0) itemsPerPage = 20;
    const totalPages = Math.ceil(totalItems / itemsPerPage);
    if ((window.artistSongsPage || 1) >= totalPages) return;
    renderArtistSongsUI(list, (window.artistSongsPage || 1) + 1);
}
function artistSongsLastPage() {
    const list = window.currentArtistSongsCache;
    if (!list) return;
    const totalItems = list.length;
    let itemsPerPage = (settings && settings.itemsPerPage === 'all') ? totalItems : parseInt((settings && settings.itemsPerPage) || 20);
    if (!itemsPerPage || itemsPerPage <= 0) itemsPerPage = 20;
    renderArtistSongsUI(list, Math.max(1, Math.ceil(totalItems / itemsPerPage)));
}
window.artistSongsPrevPage = artistSongsPrevPage;
window.artistSongsNextPage = artistSongsNextPage;
window.artistSongsFirstPage = artistSongsFirstPage;
window.artistSongsLastPage = artistSongsLastPage;

const ARTIST_ALBUM_PAGE_SIZE = 50;
const ARTIST_ALBUM_MAX_PAGES = 100;

function renderArtistAlbumsLoading(loaded = 0, total = 0) {
    const content = document.getElementById('artist-detail-content');
    if (!content) return;
    const progressText = loaded > 0
        ? '正在加载全部专辑，已读取 ' + loaded + (total > 0 ? '/' + total : '') + ' 张...'
        : '正在加载全部专辑...';
    const wrapper = document.createElement('div');
    const icon = document.createElement('i');
    const label = document.createElement('span');
    wrapper.className = 'flex items-center justify-center py-12 t-text-muted';
    icon.className = 'fas fa-spinner fa-spin text-2xl text-emerald-500 mr-3';
    label.className = 'text-sm font-medium';
    label.textContent = progressText;
    wrapper.append(icon, label);
    content.replaceChildren(wrapper);
}

async function fetchAllArtistAlbums(id, source, signal, onProgress) {
    const albums = [];
    const albumKeys = new Set();
    let total = 0;

    for (let page = 1; page <= ARTIST_ALBUM_MAX_PAGES; page++) {
        const query = new URLSearchParams({ id: String(id), source, page: String(page) });
        const res = await fetch(API_BASE + '/artistAlbums?' + query.toString(), { signal });
        if (!res.ok) throw new Error('Failed to fetch artist albums page ' + page);

        const data = await res.json();
        const pageList = Array.isArray(data.list) ? data.list : [];
        const previousCount = albums.length;
        total = Math.max(total, Number(data.total) || 0);

        pageList.forEach((album, index) => {
            const albumId = album.id ?? album.mid;
            const key = albumId !== undefined && albumId !== null && albumId !== ''
                ? source + ':' + albumId
                : source + ':page:' + page + ':index:' + index;
            if (albumKeys.has(key)) return;
            albumKeys.add(key);
            albums.push({ ...album, source: album.source || source });
        });

        if (typeof onProgress === 'function') onProgress(albums.length, total);

        const reachedTotal = total > 0 && albums.length >= total;
        const pageExhausted = pageList.length < ARTIST_ALBUM_PAGE_SIZE;
        const noNewAlbums = albums.length === previousCount;
        if (pageList.length === 0 || reachedTotal || pageExhausted || noNewAlbums) break;
    }

    return { list: albums, total: total || albums.length };
}



async function loadArtistAlbums(id, source, forceFetch = false) {
    if (!forceFetch && window.currentArtistAlbumsCache && String(window.currentArtistId) === String(id) && window.currentArtistSource === source) {
        renderArtistAlbumsUI(window.currentArtistAlbumsCache);
        return;
    }

    renderArtistAlbumsLoading();

    try {
        const data = await fetchAllArtistAlbums(id, source, undefined, (loaded, total) => {
            const stillViewingArtist = String(window.currentArtistId) === String(id) && window.currentArtistSource === source;
            if (window.currentArtistTab === 'albums' && stillViewingArtist) {
                renderArtistAlbumsLoading(loaded, total);
            }
        });
        const list = data.list;
        const stillViewingArtist = String(window.currentArtistId) === String(id) && window.currentArtistSource === source;
        if (!stillViewingArtist) return;

        window.currentArtistAlbumsCache = list;
        window.currentArtistAlbumsTotal = data.total;

        if (window.currentArtistTab === 'albums') {
            renderArtistAlbumsUI(list);
        }
    } catch (e) {
        const stillViewingArtist = String(window.currentArtistId) === String(id) && window.currentArtistSource === source;
        if (stillViewingArtist) {
            showError(`加载专辑失败: ${e.message}`);
            goBackToSearch();
        } else {
            console.warn('[ArtistAlbums] 已离开歌手页，忽略专辑加载失败:', e);
        }
    }
}

function renderArtistAlbumsUI(list) {
    const content = document.getElementById('artist-detail-content');
    if (!content) return;

    if (!list || list.length === 0) {
        content.innerHTML = '<div class="text-center py-10 t-text-muted">暂无专辑</div>';
        return;
    }

    const artistName = currentArtistInfo?.name || '';
    const html = `
        <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6 p-2 md:p-4 animate-in fade-in duration-300">
            ${list.map((album, index) => {
        const albumId = album.id ?? album.mid;
        const albumSource = album.source || window.currentArtistSource || 'wy';
        const albumName = album.name || '未知专辑';
        const favorited = isAlbumFavorited(albumId, albumSource);
        return `
                <div class="artist-album-card group flex flex-col p-3 rounded-2xl transition-all hover:t-bg-panel hover:shadow-lg cursor-pointer border border-transparent hover:border-emerald-500/20" data-album-index="${index}">
                    <div class="aspect-square rounded-xl overflow-hidden shadow-md mb-3 relative bg-gray-100 dark:bg-gray-800">
                        <img src="${escapeHtmlText(getImgUrl(album))}"
                             onerror="this.src='/music/assets/logo.svg'" 
                             class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500">
                        <div class="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                             <div class="w-12 h-12 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-lg transform translate-y-4 group-hover:translate-y-0 transition-transform duration-300">
                                <i class="fas fa-play"></i>
                             </div>
                        </div>
                        <div class="absolute top-1 right-1 md:top-1.5 md:right-1.5 flex gap-1 md:gap-1.5">
                            <button type="button" class="artist-album-download-btn w-8 h-8 rounded-full bg-black/45 hover:bg-emerald-500 text-white flex items-center justify-center opacity-100 sm:opacity-0 group-hover:opacity-100 transition-all shadow-sm disabled:opacity-60 disabled:cursor-wait" data-album-index="${index}" title="下载本专辑全部歌曲">
                                <i class="fas fa-download text-xs"></i>
                            </button>
                            <button type="button" class="artist-album-favorite-btn w-8 h-8 rounded-full flex items-center justify-center transition-all shadow-sm ${favorited ? 'bg-rose-500 text-white opacity-100' : 'bg-black/45 hover:bg-rose-500 text-white opacity-100 sm:opacity-0 group-hover:opacity-100'}" data-album-index="${index}" title="${favorited ? '取消收藏' : '收藏专辑'}">
                                <i class="fas fa-heart text-xs"></i>
                            </button>
                        </div>
                    </div>
                    <span class="text-sm font-bold t-text-main line-clamp-2 h-10 leading-5 mb-1 group-hover:text-emerald-600 transition-colors" title="${escapeHtmlText(albumName)}">${escapeHtmlText(albumName)}</span>
                    <div class="flex items-center justify-between mt-1">
                        <span class="text-[10px] t-text-muted">${escapeHtmlText(album.publishTime || '')}</span>
                        <span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 font-bold">${album.total ?? album.count ?? album.size ?? album.songCount ?? 0} 首</span>
                    </div>
                </div>
            `;
    }).join('')}
        </div>
    `;
    content.innerHTML = html;

    content.querySelectorAll('.artist-album-card').forEach(card => {
        card.addEventListener('click', () => {
            const album = list[Number(card.dataset.albumIndex)];
            if (album) enterAlbum(album.id ?? album.mid, album.source || window.currentArtistSource || 'wy', {
                name: album.name,
                artistName: album.artistName || album.singer || artistName,
                picUrl: getImgUrl(album),
                publishTime: album.publishTime || '',
                total: album.total ?? album.count ?? album.songCount ?? 0
            });
        });
    });
    content.querySelectorAll('.artist-album-download-btn').forEach(button => {
        button.addEventListener('click', async event => {
            event.stopPropagation();
            const album = list[Number(button.dataset.albumIndex)];
            if (album) await downloadArtistAlbumSongs(album, button);
        });
    });
    content.querySelectorAll('.artist-album-favorite-btn').forEach(button => {
        button.addEventListener('click', async event => {
            event.stopPropagation();
            const album = list[Number(button.dataset.albumIndex)];
            if (!album) return;
            const albumId = album.id ?? album.mid;
            const albumSource = album.source || window.currentArtistSource || 'wy';
            const favorited = await toggleAlbumFavorite(albumId, albumSource, album.name || '未知专辑', getImgUrl(album), album.artistName || album.singer || artistName);
            button.className = 'artist-album-favorite-btn w-8 h-8 rounded-full flex items-center justify-center transition-all shadow-sm ' + (favorited ? 'bg-rose-500 text-white opacity-100' : 'bg-black/45 hover:bg-rose-500 text-white opacity-100 sm:opacity-0 group-hover:opacity-100');
            button.title = favorited ? '取消收藏' : '收藏专辑';
        });
    });
    if (typeof initArtistScrollListener === 'function') initArtistScrollListener();
}
window.renderArtistAlbumsUI = renderArtistAlbumsUI;

async function downloadArtistAlbumSongs(album, button) {
    if (typeof window.batchDownloadSongs !== 'function') {
        showError('批量下载功能未就绪');
        return;
    }

    const albumId = album.id ?? album.mid;
    const albumSource = album.source || window.currentArtistSource || 'wy';
    const albumName = album.name || '未知专辑';
    if (albumId === undefined || albumId === null || albumId === '') {
        showError(`专辑「${albumName}」缺少有效 ID，无法下载`);
        return;
    }
    const icon = button?.querySelector('i');
    if (button) button.disabled = true;
    if (icon) icon.className = 'fas fa-spinner fa-spin text-xs';

    try {
        const query = new URLSearchParams({ id: String(albumId), source: albumSource });
        const res = await fetch(API_BASE + '/albumSongs?' + query.toString());
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        const rawSongs = Array.isArray(data.list) ? data.list : (Array.isArray(data) ? data : []);
        if (rawSongs.length === 0) {
            showError(`专辑「${albumName}」没有可下载的歌曲`);
            return;
        }

        const songs = rawSongs.map(song => ({
            ...song,
            source: song.source || albumSource,
            albumName: song.albumName || albumName,
            meta: {
                ...(song.meta || {}),
                albumId: song.meta?.albumId || song.albumId || albumId,
                albumName: song.meta?.albumName || albumName
            }
        }));
        await window.batchDownloadSongs(songs, {
            clearSelection: false,
            selectionLabel: `专辑「${albumName}」共 ${songs.length} 首歌曲`
        });
    } catch (e) {
        console.error('[ArtistAlbums] 读取专辑歌曲失败:', albumName, e);
        showError(`读取专辑「${albumName}」失败: ${e.message}`);
    } finally {
        if (button) button.disabled = false;
        if (icon) icon.className = 'fas fa-download text-xs';
    }
}
window.downloadArtistAlbumSongs = downloadArtistAlbumSongs;

let albumScrollHandlerBound = false;
let albumScrollRaf = null;
let miniBarHideTimeout = null;

function updateAlbumMiniExpandButton(st) {
    const btn = document.getElementById('album-mini-expand-btn');
    if (!btn) return;
    const atTop = st <= 20;
    btn.title = atTop ? '展开专辑详情卡片' : '回到列表顶部';
    const iconEl = btn.querySelector('i');
    const textEl = btn.querySelector('span');
    if (iconEl) iconEl.className = atTop ? 'fas fa-chevron-down text-[10px]' : 'fas fa-arrow-up text-[10px]';
    if (textEl) textEl.textContent = atTop ? '展开' : '顶部';
}

function handleAlbumMiniExpandClick() {
    const searchResults = document.getElementById('search-results');
    const st = searchResults ? searchResults.scrollTop : 0;
    if (st > 20) {
        searchResults.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
        expandAlbumDetailHeader();
    }
}
window.handleAlbumMiniExpandClick = handleAlbumMiniExpandClick;

function handleAlbumScrollEvent() {
    if (albumScrollRaf) return;
    albumScrollRaf = requestAnimationFrame(() => {
        albumScrollRaf = null;
        const container = document.getElementById('search-results');
        const albumHeader = document.getElementById('album-detail-header');
        const miniBar = document.getElementById('album-mini-bar');
        if (!container || !window.currentAlbumInfo) return;

        const st = container.scrollTop;
        const collapseThreshold = 35;

        updateAlbumMiniExpandButton(st);

        if (st > collapseThreshold) {
            collapseAlbumDetailHeader();
        }
    });
}

function collapseAlbumDetailHeader() {
    const albumHeader = document.getElementById('album-detail-header');
    const miniBar = document.getElementById('album-mini-bar');
    const container = document.getElementById('search-results');

    if (miniBarHideTimeout) {
        clearTimeout(miniBarHideTimeout);
        miniBarHideTimeout = null;
    }

    // Smoothly collapse Big Hero Header
    if (albumHeader && !albumHeader.classList.contains('album-hero-collapsed')) {
        albumHeader.classList.add('album-hero-collapsed');
        albumHeader.style.maxHeight = '0px';
        albumHeader.style.opacity = '0';
        albumHeader.style.overflow = 'hidden';
        albumHeader.style.transform = 'translateY(-10px)';
        albumHeader.style.pointerEvents = 'none';
    }

    updateAlbumMiniExpandButton(container ? container.scrollTop : 0);

    // Show Mini Bar
    if (miniBar) {
        miniBar.classList.remove('hidden');
        requestAnimationFrame(() => {
            miniBar.classList.remove('opacity-0', '-translate-y-2', 'pointer-events-none');
            miniBar.classList.add('opacity-100', 'translate-y-0', 'pointer-events-auto');
        });
    }
}
window.collapseAlbumDetailHeader = collapseAlbumDetailHeader;

function expandAlbumDetailHeader() {
    const albumHeader = document.getElementById('album-detail-header');
    const miniBar = document.getElementById('album-mini-bar');
    const container = document.getElementById('search-results');

    if (miniBarHideTimeout) {
        clearTimeout(miniBarHideTimeout);
        miniBarHideTimeout = null;
    }

    if (albumHeader) {
        albumHeader.classList.remove('album-hero-collapsed');
        albumHeader.style.maxHeight = '600px';
        albumHeader.style.opacity = '1';
        albumHeader.style.overflow = '';
        albumHeader.style.transform = 'translateY(0)';
        albumHeader.style.pointerEvents = 'auto';
    }

    if (miniBar && !miniBar.classList.contains('opacity-0')) {
        miniBar.classList.add('opacity-0', '-translate-y-2', 'pointer-events-none');
        miniBar.classList.remove('opacity-100', 'translate-y-0', 'pointer-events-auto');
        miniBarHideTimeout = setTimeout(() => {
            if (miniBar.classList.contains('opacity-0')) {
                miniBar.classList.add('hidden');
            }
        }, 300);
    }

    if (container) {
        container.scrollTo({ top: 0, behavior: 'smooth' });
    }
}
window.expandAlbumDetailHeader = expandAlbumDetailHeader;

function initAlbumScrollListener() {
    const container = document.getElementById('search-results');
    if (!container || albumScrollHandlerBound) return;
    container.addEventListener('scroll', handleAlbumScrollEvent, { passive: true });
    albumScrollHandlerBound = true;
}

function cleanupAlbumScrollListener() {
    const container = document.getElementById('search-results');
    if (container && albumScrollHandlerBound) {
        container.removeEventListener('scroll', handleAlbumScrollEvent);
        albumScrollHandlerBound = false;
    }
}

function hideAlbumDetailHeader() {
    if (typeof hideArtistMiniBar === 'function') {
        hideArtistMiniBar();
    }
    if (miniBarHideTimeout) {
        clearTimeout(miniBarHideTimeout);
        miniBarHideTimeout = null;
    }
    const miniBar = document.getElementById('album-mini-bar');
    if (miniBar) {
        miniBar.classList.add('hidden', 'opacity-0', '-translate-y-2', 'pointer-events-none');
        miniBar.classList.remove('opacity-100', 'translate-y-0', 'pointer-events-auto');
        miniBar.innerHTML = '';
    }

    const albumHeader = document.getElementById('album-detail-header');
    if (albumHeader) {
        albumHeader.classList.add('hidden');
        albumHeader.classList.remove('album-hero-collapsed');
        albumHeader.style.maxHeight = '';
        albumHeader.style.opacity = '';
        albumHeader.style.overflow = '';
        albumHeader.style.transform = '';
        albumHeader.style.pointerEvents = '';
        albumHeader.style.transition = '';
        albumHeader.innerHTML = '';
    }

    window.currentAlbumInfo = null;
    window.currentAlbumSongs = null;
    cleanupAlbumScrollListener();
}
window.hideAlbumDetailHeader = hideAlbumDetailHeader;

// Sidebar destinations reuse the search view, including its sticky detail bars.
function clearSearchDetailView() {
    window.searchDetailOrigin = null;
    hideAlbumDetailHeader();
    hideArtistDetailHeader();
    window.tempAlbumContext = null;
    window.tempArtistContext = null;
    const backBtn = document.getElementById('search-back-btn');
    if (backBtn) backBtn.classList.add('hidden');
}

function rememberSearchDetailOrigin() {
    if (window.searchDetailOrigin) return;
    window.searchDetailOrigin = {
        scope: currentSearchScope,
        listId: window.currentViewingListId,
        list: [...(window.viewingPlaylist || [])],
        type: document.getElementById('search-type')?.value,
    };
}

function getSearchDetailBackMeta(detailType = 'album') {
    if (detailType === 'artist' && window.tempAlbumContext) {
        return { label: '返回专辑', title: '返回专辑详情' };
    }
    if (detailType === 'album' && window.tempArtistContext) {
        return { label: '返回歌手', title: '返回歌手详情' };
    }

    const origin = window.searchDetailOrigin;
    if (origin?.fromDiscover || origin?.scope === 'discover' || origin?.fromTab === 'discover' || (detailType === 'album' && window.currentAlbumInfo?.fromDiscover)) {
        return { label: '返回发现', title: '返回发现页' };
    }
    if (origin?.fromTab) {
        const tabLabels = {
            songlist: { label: '返回歌单', title: '返回歌单广场' },
            leaderboard: { label: '返回榜单', title: '返回排行榜' },
            local: { label: '返回本地', title: '返回本地音乐' },
            discover: { label: '返回发现', title: '返回发现页' },
            settings: { label: '返回设置', title: '返回设置' },
            about: { label: '返回关于', title: '返回关于' }
        };
        if (tabLabels[origin.fromTab]) return tabLabels[origin.fromTab];
    }
    if (origin?.listId === 'dislike_artists' || origin?.listId === 'dislike_albums') {
        return { label: '返回列表', title: '返回不喜欢列表' };
    }
    if (origin?.scope === 'lib_artists') {
        return { label: '返回收藏', title: '返回收藏歌手' };
    }
    if (origin?.scope === 'lib_albums') {
        return { label: '返回收藏', title: '返回收藏专辑' };
    }
    if (origin?.scope === 'local_list') {
        return { label: '返回歌单', title: '返回歌单列表' };
    }
    if (origin?.scope === 'network') {
        return { label: '返回搜索', title: '返回搜索结果' };
    }
    return { label: '返回', title: '返回上一页' };
}

function updateAlbumHeaderFavButton(favorited) {
    // Hero Favorite Button
    const btn = document.getElementById('album-header-fav-btn');
    const textEl = document.getElementById('album-header-fav-text');
    const icon = btn?.querySelector('i');
    if (btn) {
        if (favorited) {
            btn.className = 'px-3.5 py-2 rounded-xl border border-rose-500 bg-rose-500 text-white font-medium text-xs md:text-sm flex items-center gap-2 transition-all shadow-md shadow-rose-500/20 active:scale-95';
            if (icon) icon.className = 'fas fa-heart text-white';
            if (textEl) textEl.textContent = '已收藏';
            btn.title = '取消收藏';
        } else {
            btn.className = 'px-3.5 py-2 rounded-xl border t-border-main t-bg-main hover:t-bg-track t-text-main font-medium text-xs md:text-sm flex items-center gap-2 transition-all shadow-sm active:scale-95';
            if (icon) icon.className = 'fas fa-heart text-rose-500';
            if (textEl) textEl.textContent = '收藏专辑';
            btn.title = '收藏专辑';
        }
    }

    // Mini Favorite Button
    const miniBtn = document.getElementById('album-mini-fav-btn');
    const miniIcon = miniBtn?.querySelector('i');
    if (miniBtn) {
        if (favorited) {
            miniBtn.className = 'w-7 h-7 md:w-8 md:h-8 rounded-lg border border-rose-500 bg-rose-500 text-white flex items-center justify-center transition-all shadow-sm shadow-rose-500/20 active:scale-95';
            if (miniIcon) miniIcon.className = 'fas fa-heart text-xs text-white';
            miniBtn.title = '取消收藏';
        } else {
            miniBtn.className = 'w-7 h-7 md:w-8 md:h-8 rounded-lg border t-border-main t-bg-main hover:t-bg-track text-rose-500 flex items-center justify-center transition-all shadow-sm active:scale-95';
            if (miniIcon) miniIcon.className = 'fas fa-heart text-xs text-rose-500';
            miniBtn.title = '收藏专辑';
        }
    }
}
window.updateAlbumHeaderFavButton = updateAlbumHeaderFavButton;

function renderAlbumMiniBar(info) {
    const miniBar = document.getElementById('album-mini-bar');
    if (!miniBar || !info) return;

    const sourceNames = { kw: '酷我音乐', kg: '酷狗音乐', tx: 'QQ音乐', wy: '网易云音乐', mg: '咪咕音乐' };
    const sourceLabel = sourceNames[info.source] || (info.source ? info.source.toUpperCase() : '网易云');
    const favorited = isAlbumFavorited(info.id, info.source);
    const searchResults = document.getElementById('search-results');
    const isAtTop = (searchResults ? searchResults.scrollTop : 0) <= 20;

    miniBar.innerHTML = `
        <div class="flex items-center justify-between gap-2.5 md:gap-4 w-full">
            <!-- Left: Mini Cover + Title + Singer -->
            <div class="flex items-center gap-2.5 min-w-0 flex-1">
                <div class="relative w-8 h-8 sm:w-9 sm:h-9 md:w-10 md:h-10 rounded-xl overflow-hidden shadow-md flex-shrink-0 ring-1 ring-black/10 dark:ring-white/10">
                    <img src="${escapeHtmlText(info.picUrl || '/music/assets/logo.svg')}" 
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover" 
                         alt="${escapeHtmlText(info.name)}">
                </div>
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                        <span class="font-bold text-xs md:text-sm t-text-main truncate max-w-[120px] sm:max-w-xs md:max-w-md" title="${escapeHtmlText(info.name)}">
                            ${escapeHtmlText(info.name)}
                        </span>
                        <span class="hidden sm:inline-block px-1.5 py-0.2 rounded text-[9px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                            ${escapeHtmlText(sourceLabel)}
                        </span>
                    </div>
                    <div class="text-[10px] md:text-[11px] t-text-muted truncate flex items-center gap-1">
                        <span>歌手：</span>
                        <span class="font-medium text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                              onclick="navigateToAlbumArtist('${escapeHtmlText(info.artistName)}', '${info.source}', '${info.artistId || ''}')"
                              title="查看歌手「${escapeHtmlText(info.artistName)}」">
                            ${escapeHtmlText(info.artistName || '未知歌手')}
                        </span>
                    </div>
                </div>
            </div>

            <!-- Right: Mini Action Buttons -->
            <div class="flex items-center gap-1.5 md:gap-2 flex-shrink-0">
                <!-- Mini Top / Expand Button -->
                <button id="album-mini-expand-btn"
                        onclick="handleAlbumMiniExpandClick()"
                        class="px-2 md:px-2.5 py-1.5 rounded-lg border t-border-main t-bg-main hover:t-bg-track t-text-muted hover:t-text-main text-xs flex items-center gap-1 transition-all shadow-sm active:scale-95"
                        title="${isAtTop ? '展开专辑详情卡片' : '回到列表顶部'}">
                    <i class="fas ${isAtTop ? 'fa-chevron-down' : 'fa-arrow-up'} text-[10px]"></i>
                    <span class="hidden sm:inline">${isAtTop ? '展开' : '顶部'}</span>
                </button>

                <!-- Mini Play All -->
                <button onclick="playAlbumAll()"
                        class="px-2.5 md:px-3 py-1.5 rounded-lg bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition-all active:scale-95"
                        title="播放全部">
                    <i class="fas fa-play text-[10px]"></i>
                    <span class="hidden sm:inline text-xs">播放全部</span>
                </button>

                <!-- Mini Favorite -->
                <button id="album-mini-fav-btn"
                        onclick="toggleAlbumHeaderFavorite()"
                        class="w-7 h-7 md:w-8 md:h-8 rounded-lg border flex items-center justify-center transition-all shadow-sm active:scale-95 ${favorited ? 'border-rose-500 bg-rose-500 text-white shadow-rose-500/20' : 't-border-main t-bg-main hover:t-bg-track text-rose-500'}"
                        title="${favorited ? '取消收藏' : '收藏专辑'}">
                    <i class="fas fa-heart text-xs ${favorited ? 'text-white' : 'text-rose-500'}"></i>
                </button>

                <!-- Mini Download -->
                <button onclick="downloadCurrentAlbumSongs()"
                        class="w-7 h-7 md:w-8 md:h-8 rounded-lg border t-border-main t-bg-main hover:t-bg-track t-text-main flex items-center justify-center transition-all shadow-sm active:scale-95"
                        title="下载专辑全部歌曲">
                    <i class="fas fa-download text-xs text-emerald-600"></i>
                </button>

                <!-- Mini Back -->
                ${(() => {
                    const backMeta = getSearchDetailBackMeta('album');
                    return `<button onclick="goBackToSearch()"
                        class="px-2 md:px-2.5 py-1.5 rounded-lg border t-border-main t-bg-main hover:t-bg-track t-text-muted hover:t-text-main text-xs flex items-center gap-1 transition-all shadow-sm active:scale-95"
                        title="${backMeta.title}">
                    <i class="fas fa-arrow-left text-[10px]"></i>
                    <span class="hidden md:inline">${backMeta.label}</span>
                </button>`;
                })()}
            </div>
        </div>
    `;
}

function renderAlbumDetailHeader(info) {
    const albumHeader = document.getElementById('album-detail-header');
    if (!albumHeader || !info) return;

    window.currentAlbumInfo = info;

    const sourceNames = { kw: '酷我音乐', kg: '酷狗音乐', tx: 'QQ音乐', wy: '网易云音乐', mg: '咪咕音乐' };
    const sourceLabel = sourceNames[info.source] || (info.source ? info.source.toUpperCase() : '网易云');
    const favorited = isAlbumFavorited(info.id, info.source);

    const platformBadge = `<span class="absolute top-2 left-2 px-2 py-0.5 text-[10px] font-bold bg-black/60 backdrop-blur-md text-white rounded-lg shadow-sm z-10">${escapeHtmlText(sourceLabel)}</span>`;

    albumHeader.innerHTML = `
        <div class="relative p-4 md:p-6 border-b t-border-main t-bg-panel/60 backdrop-blur-md overflow-hidden group/album-header">
            <!-- Ambient top-right glow -->
            <div class="absolute -right-12 -top-12 w-52 h-52 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none"></div>
            <!-- Collapse Button (Album) -->
            <button id="album-header-collapse-btn"
                onclick="collapseAlbumDetailHeader()"
                class="absolute top-2 right-2 md:top-4 md:right-4 w-8 h-8 md:w-10 md:h-10 flex items-center justify-center rounded-full bg-black/10 hover:bg-black/20 dark:bg-white/10 dark:hover:bg-white/20 t-text-main transition-all z-30 shadow-sm active:scale-90"
                title="收起专辑详情卡片">
                <i class="fas fa-chevron-up"></i>
            </button>

            <div class="flex flex-col md:flex-row gap-4 md:gap-6 items-center md:items-start text-center md:text-left relative z-10">
                <!-- Album Cover -->
                <div class="relative w-28 h-28 md:w-36 md:h-36 rounded-2xl overflow-hidden shadow-xl ring-2 ring-black/5 dark:ring-white/10 flex-shrink-0 group/cover">
                    <img src="${escapeHtmlText(info.picUrl || '/music/assets/logo.svg')}" 
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover transition-transform duration-500 group-hover/cover:scale-105"
                         alt="${escapeHtmlText(info.name)}">
                    <div class="absolute inset-0 bg-black/30 opacity-0 group-hover/cover:opacity-100 transition-opacity flex items-center justify-center cursor-pointer" onclick="playAlbumAll()">
                        <div class="w-11 h-11 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-lg transform translate-y-2 group-hover/cover:translate-y-0 transition-transform duration-300">
                            <i class="fas fa-play text-sm ml-0.5"></i>
                        </div>
                    </div>
                    ${platformBadge}
                </div>

                <!-- Info & Actions -->
                <div class="flex-1 min-w-0 flex flex-col justify-between self-stretch py-0.5">
                    <div>
                        <!-- Top Tags Row -->
                        <div class="flex flex-wrap items-center justify-center md:justify-start gap-2 mb-2">
                            <span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 tracking-wider">
                                专辑
                            </span>
                            <span class="px-2 py-0.5 rounded-md text-[10px] font-medium bg-gray-500/10 t-text-muted border t-border-main">
                                ${escapeHtmlText(sourceLabel)}
                            </span>
                            ${info.publishTime ? `
                            <span class="flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] t-text-muted bg-gray-500/10 border t-border-main">
                                <i class="far fa-calendar-alt text-emerald-500/80"></i>
                                <span>${escapeHtmlText(info.publishTime)}</span>
                            </span>` : ''}
                            <span class="flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] t-text-muted bg-gray-500/10 border t-border-main">
                                <i class="fas fa-music text-emerald-500/80"></i>
                                <span>共 ${info.total || 0} 首歌曲</span>
                            </span>
                        </div>

                        <!-- Album Name -->
                        <h1 class="text-xl md:text-2xl lg:text-3xl font-black t-text-main leading-snug tracking-tight mb-2 select-text" title="${escapeHtmlText(info.name)}">
                            ${escapeHtmlText(info.name)}
                        </h1>

                        <!-- Singer Name -->
                        <div class="flex items-center justify-center md:justify-start gap-1.5 text-xs md:text-sm mb-3">
                            <span class="t-text-muted">歌手：</span>
                            <span class="font-bold text-emerald-600 hover:text-emerald-500 hover:underline cursor-pointer transition-colors inline-flex items-center gap-1"
                                  onclick="navigateToAlbumArtist('${escapeHtmlText(info.artistName)}', '${info.source}', '${info.artistId || ''}')"
                                  title="查看歌手「${escapeHtmlText(info.artistName)}」">
                                <i class="fas fa-user-circle"></i>
                                <span>${escapeHtmlText(info.artistName || '未知歌手')}</span>
                            </span>
                        </div>

                        <!-- Description (if any) -->
                        ${info.desc ? `
                        <div class="relative mb-3 max-w-3xl">
                            <p class="text-xs t-text-muted leading-relaxed line-clamp-2 hover:line-clamp-none cursor-pointer bg-black/5 dark:bg-white/5 p-2.5 rounded-xl transition-all"
                               onclick="this.classList.toggle('line-clamp-2')" title="点击展开/收起完整简介">
                                ${escapeHtmlText(info.desc)}
                            </p>
                        </div>` : ''}
                    </div>

                    <!-- Action Toolbar -->
                    <div class="flex flex-wrap items-center justify-center md:justify-start gap-2.5 pt-2">
                        <!-- Play All -->
                        <button onclick="playAlbumAll()"
                                class="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white font-bold text-xs md:text-sm shadow-md shadow-emerald-500/20 flex items-center gap-2 transition-all active:scale-95"
                                title="播放专辑内全部歌曲">
                            <i class="fas fa-play text-xs"></i>
                            <span>播放全部</span>
                        </button>

                        <!-- Favorite Album -->
                        <button id="album-header-fav-btn"
                                onclick="toggleAlbumHeaderFavorite()"
                                class="px-3.5 py-2 rounded-xl border t-border-main font-medium text-xs md:text-sm flex items-center gap-2 transition-all shadow-sm active:scale-95 ${favorited ? 'border-rose-500 bg-rose-500 text-white shadow-md shadow-rose-500/20' : 't-bg-main hover:t-bg-track t-text-main'}"
                                title="${favorited ? '取消收藏' : '收藏专辑'}">
                            <i class="fas fa-heart ${favorited ? 'text-white' : 'text-rose-500'}"></i>
                            <span id="album-header-fav-text">${favorited ? '已收藏' : '收藏专辑'}</span>
                        </button>

                        <!-- Download All -->
                        <button id="album-header-download-btn"
                                onclick="downloadCurrentAlbumSongs()"
                                class="px-3.5 py-2 rounded-xl border t-border-main t-bg-main hover:t-bg-track t-text-main font-medium text-xs md:text-sm flex items-center gap-2 transition-all shadow-sm active:scale-95"
                                title="下载本专辑所有歌曲">
                            <i class="fas fa-download text-emerald-600"></i>
                            <span class="hidden sm:inline">下载专辑</span>
                        </button>

                        <!-- Back Button -->
                        ${(() => {
                            const backMeta = getSearchDetailBackMeta('album');
                            return `<button onclick="goBackToSearch()"
                                class="px-3.5 py-2 rounded-xl border t-border-main t-bg-main hover:t-bg-track t-text-muted hover:t-text-main font-medium text-xs md:text-sm flex items-center gap-1.5 transition-all shadow-sm active:scale-95"
                                title="${backMeta.title}">
                            <i class="fas fa-arrow-left text-xs"></i>
                            <span>${backMeta.label}</span>
                        </button>`;
                        })()}
                    </div>
                </div>
            </div>
        </div>
    `;

    albumHeader.style.maxHeight = '600px';
    albumHeader.style.opacity = '1';
    albumHeader.style.overflow = '';
    albumHeader.style.transform = 'translateY(0)';
    albumHeader.style.pointerEvents = 'auto';
    albumHeader.style.transition = 'max-height 0.4s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.3s ease, transform 0.3s ease';
    albumHeader.classList.remove('hidden', 'album-hero-collapsed');

    renderAlbumMiniBar(info);
    initAlbumScrollListener();
}
window.renderAlbumDetailHeader = renderAlbumDetailHeader;

function playAlbumAll() {
    if (!window.currentAlbumSongs || window.currentAlbumSongs.length === 0) {
        showInfo('当前专辑没有可播放的歌曲');
        return;
    }
    updatePlaylist(window.currentAlbumSongs, 0, 'album', false);
}
window.playAlbumAll = playAlbumAll;

async function toggleAlbumHeaderFavorite() {
    if (!window.currentAlbumInfo) return;
    const info = window.currentAlbumInfo;
    const favorited = await toggleAlbumFavorite(info.id, info.source, info.name, info.picUrl, info.artistName);
    updateAlbumHeaderFavButton(favorited);
}
window.toggleAlbumHeaderFavorite = toggleAlbumHeaderFavorite;

async function downloadCurrentAlbumSongs() {
    if (!window.currentAlbumSongs || window.currentAlbumSongs.length === 0) {
        showError('当前专辑没有可下载的歌曲');
        return;
    }
    const btn = document.getElementById('album-header-download-btn');
    const icon = btn?.querySelector('i');
    if (btn) btn.disabled = true;
    if (icon) icon.className = 'fas fa-spinner fa-spin text-emerald-600';
    try {
        await window.batchDownloadSongs(window.currentAlbumSongs, {
            clearSelection: false,
            selectionLabel: `专辑「${window.currentAlbumInfo?.name || '未知专辑'}」共 ${window.currentAlbumSongs.length} 首歌曲`
        });
    } catch (e) {
        showError(`下载专辑失败: ${e.message}`);
    } finally {
        if (btn) btn.disabled = false;
        if (icon) icon.className = 'fas fa-download text-emerald-600';
    }
}
window.downloadCurrentAlbumSongs = downloadCurrentAlbumSongs;

async function navigateToAlbumArtist(singerName, source, artistId) {
    if (!singerName || singerName === '未知歌手') return;

    let targetArtistId = artistId || window.currentAlbumInfo?.artistId;
    let targetSource = source || window.currentAlbumInfo?.source || 'wy';

    // 如果还没有 ID，尝试从歌曲列表中查找
    if (!targetArtistId && window.currentAlbumSongs && window.currentAlbumSongs.length > 0) {
        const songWithId = window.currentAlbumSongs.find(s => s.artistId || s.singerId || s.singermid);
        if (songWithId) {
            targetArtistId = songWithId.artistId || songWithId.singerId || songWithId.singermid;
        }
    }

    if (targetArtistId && typeof enterArtist === 'function') {
        // 暂存当前专辑上下文，以便从歌手页点击返回时能恢复专辑
        window.tempAlbumContext = {
            id: window.currentAlbumInfo?.id,
            source: window.currentAlbumInfo?.source || targetSource,
            initialInfo: window.currentAlbumInfo ? { ...window.currentAlbumInfo } : null
        };
        hideAlbumDetailHeader();
        enterArtist(targetArtistId, targetSource);
        return;
    }

    // 兜底：若确实无法获取歌手 ID，降级为搜索歌手
    hideAlbumDetailHeader();
    const searchInput = document.getElementById('search-input');
    const searchType = document.getElementById('search-type');
    const searchSource = document.getElementById('search-source');
    if (searchInput) searchInput.value = singerName;
    if (searchType) searchType.value = 'singer';
    if (searchSource && targetSource && targetSource !== 'all') searchSource.value = targetSource;
    doSearch();
}
window.navigateToAlbumArtist = navigateToAlbumArtist;
window.searchSingerByName = navigateToAlbumArtist;

async function enterAlbum(id, source = 'wy', initialInfo = null, isBack = false) {
    window.SearchRequests?.cancel();
    renderNetworkSearchFooter(false);
    rememberSearchDetailOrigin();
    // 保存进入专辑前的上下文，如果是从歌手页进入，则记录歌手 ID
    const artistHeader = document.getElementById('artist-detail-header');
    const isArtistDetailVisible = artistHeader && !artistHeader.classList.contains('hidden');
    if (isArtistDetailVisible) {
        window.tempArtistContext = {
            id: window.currentArtistId,
            source: window.currentArtistSource,
            tab: window.currentArtistTab || 'albums',
            order: window.currentArtistOrder || 'hot'
        };
    } else if (!window.tempAlbumContext) {
        window.tempArtistContext = null;
    }

    const typeEl = document.getElementById('search-type');
    if (!isArtistDetailVisible && !window.tempAlbumContext) {
        lastSearchType = typeEl ? typeEl.value : 'album';
        lastSearchResultList = [...(window.viewingPlaylist || [])];
    }
    if (!isBack) window.history.pushState({ ...window.history.state, page: 'search-detail' }, '');

    // This header is a permanent layout node required when reopening an artist.
    hideArtistDetailHeader();

    const resultsContainer = document.getElementById('search-results');
    resultsContainer.innerHTML = '<div class="flex items-center justify-center h-full"><i class="fas fa-spinner fa-spin text-4xl text-emerald-500"></i></div>';

    // 如果传入了初始元数据，先预渲染头部
    if (initialInfo) {
        renderAlbumDetailHeader({
            id,
            source,
            name: initialInfo.name || '正在加载专辑...',
            artistName: initialInfo.artistName || initialInfo.singer || '',
            artistId: initialInfo.artistId || initialInfo.singerId || '',
            publishTime: initialInfo.publishTime || '',
            picUrl: initialInfo.picUrl || initialInfo.img || getImgUrl(initialInfo),
            desc: initialInfo.desc || '',
            total: initialInfo.total || initialInfo.count || initialInfo.songCount || 0
        });
    }

    try {
        const res = await fetch(`${API_BASE}/albumSongs?id=${id}&source=${source}`);
        if (!res.ok) throw new Error('Failed to fetch album songs');
        const data = await res.json();
        const rawSongs = data.list || (Array.isArray(data) ? data : []);

        const songList = rawSongs.map((song, idx) => {
            if (!song.id || song.id === 'undefined') {
                song.id = song.songmid || song.songId || song.hash || song.copyrightId || song.mid || song.mediaMid || `alb_${id}_${idx}`;
            }
            return {
                ...song,
                source: song.source || source,
                albumName: song.albumName || data.name || (data.info && data.info.name) || (rawSongs[0] && (rawSongs[0].albumName || rawSongs[0].meta?.albumName)) || '未知专辑'
            };
        });

        // 提取专辑完整信息
        const firstSong = songList[0] || {};
        const albumName = data.name || data.info?.name || data.info?.title || initialInfo?.name || firstSong.albumName || firstSong.meta?.albumName || '未知专辑';
        const artistName = data.singer || data.artist || data.artistName || data.info?.singer || data.info?.artist || data.info?.artistName || initialInfo?.artistName || initialInfo?.singer || firstSong.singer || firstSong.meta?.singer || '未知歌手';
        const artistId = data.artistId || data.singerId || data.singermid || data.info?.artistId || data.info?.singerId || initialInfo?.artistId || initialInfo?.singerId || firstSong.artistId || firstSong.singerId || firstSong.meta?.artistId;
        const publishTime = data.publishTime || data.pubTime || data.aDate || data.info?.publishTime || data.info?.pubTime || initialInfo?.publishTime || firstSong.publishTime || firstSong.meta?.publishTime || '';
        const picUrl = data.picUrl || data.img || data.cover || data.info?.picUrl || data.info?.img || initialInfo?.picUrl || initialInfo?.img || getImgUrl(firstSong) || '/music/assets/logo.svg';
        const desc = data.desc || data.description || data.info?.desc || data.info?.description || initialInfo?.desc || '';
        const songCount = data.total || data.count || songList.length;

        window.currentAlbumInfo = {
            id,
            source,
            name: albumName,
            artistName,
            artistId,
            publishTime,
            picUrl,
            desc,
            total: songCount,
            fromDiscover: Boolean(initialInfo?.fromDiscover || window.searchDetailOrigin?.fromDiscover)
        };
        window.currentAlbumSongs = songList;

        // 渲染完整专辑头部
        renderAlbumDetailHeader(window.currentAlbumInfo);

        // 渲染歌曲列表
        renderResults(songList);
        const pageInfoEl = document.getElementById('page-info');
        if (pageInfoEl) pageInfoEl.innerText = `专辑「${albumName}」共 ${songList.length} 首`;

        // [新增] 如果该专辑已收藏，则异步丰富其元数据
        if (isAlbumFavorited(id, source)) {
            updateAlbumLibraryMeta(id, source, data);
        }

        const backBtn = document.getElementById('search-back-btn');
        if (backBtn) backBtn.classList.add('hidden'); // 专辑详情有大卡片顶部的返回按钮，隐藏表头内多余的返回按键
    } catch (e) {
        showError(`获取专辑歌曲失败: ${e.message}`);
        hideAlbumDetailHeader();
        goBackToSearch();
    }
}
window.enterAlbum = enterAlbum;

function goBackToSearch(fromPopState = false) {
    if (!fromPopState && window.history.state && window.history.state.page === 'search-detail') {
        try {
            window.history.back();
            return; // Restore once, in popstate, after the history entry changes.
        } catch (e) {
            console.warn('history.back error:', e);
        }
    }

    // 隐藏专辑与歌手详情头部及浮动栏
    hideAlbumDetailHeader();
    hideArtistDetailHeader();

    // 1. 如果有暂存的专辑上下文（从专辑点击歌手进入歌手页后返回），恢复专辑页
    if (window.tempAlbumContext) {
        const ctx = window.tempAlbumContext;
        window.tempAlbumContext = null;
        if (ctx.id) {
            enterAlbum(ctx.id, ctx.source || 'wy', ctx.initialInfo, true);
            return;
        }
    }

    // 2. 如果有暂存的歌手上下文（从歌手页进入专辑后的返回），优先返回歌手页
    if (window.tempArtistContext) {
        const ctx = window.tempArtistContext;
        window.tempArtistContext = null;
        enterArtist(ctx.id, ctx.source, ctx.order, ctx.tab, true);
        return;
    }

    const backBtn = document.getElementById('search-back-btn');
    if (backBtn) backBtn.classList.add('hidden');

    const origin = window.searchDetailOrigin;
    window.searchDetailOrigin = null;
    if (origin) {
        if (origin.fromDiscover || origin.scope === 'discover') {
            window.switchTab?.('discover');
            return;
        }
        if (origin.scope === 'tab' && origin.fromTab) {
            window.switchTab?.(origin.fromTab);
            return;
        }
        currentSearchScope = origin.scope;
        window.refreshSearchStatusVisibility?.();
        lastSearchResultList = origin.list;
        lastSearchType = origin.type;
        currentArtistId = null;
        if (origin.scope === 'lib_artists') return handleArtistLibraryClick();
        if (origin.scope === 'lib_albums') return handleAlbumLibraryClick();
        if (origin.listId === 'dislike_artists') return handleDislikeArtistsClick();
        if (origin.listId === 'dislike_albums') return handleDislikeAlbumsClick();
        if (origin.scope === 'local_list' && origin.listId) return handleListClick(origin.listId, true, true);
    }

    // 恢复搜索/收藏结果列表
    if (lastSearchResultList && lastSearchResultList.length > 0) {
        const header = document.getElementById('search-results-header');
        if (header) header.classList.remove('hidden');

        if (currentSearchScope === 'lib_artists') {
            renderLibraryArtists(lastSearchResultList);
        } else if (currentSearchScope === 'lib_albums') {
            renderLibraryAlbums(lastSearchResultList);
        } else if (lastSearchType === 'singer') {
            renderSingerResults(lastSearchResultList);
        } else if (lastSearchType === 'album') {
            renderAlbumResults(lastSearchResultList);
        } else {
            const savedSongs = window.networkSongSearch?.state.list;
            const restorePaged = currentSearchScope === 'network' && savedSongs &&
                savedSongs.length === lastSearchResultList.length &&
                savedSongs.every((song, index) => song.id === lastSearchResultList[index].id);
            renderResults(restorePaged ? savedSongs : lastSearchResultList);
        }

        const pageInfoEl = document.getElementById('page-info');
        if (pageInfoEl) {
            if (currentSearchScope === 'lib_artists') pageInfoEl.innerText = `收藏歌手`;
            else if (currentSearchScope === 'lib_albums') pageInfoEl.innerText = `收藏专辑`;
            else pageInfoEl.innerText = `搜索结果`;
        }
    } else if (window.savedNetworkSearchState && window.savedNetworkSearchState.list && window.savedNetworkSearchState.list.length > 0) {
        const state = window.savedNetworkSearchState;
        const searchInput = document.getElementById('search-input');
        const searchTypeEl = document.getElementById('search-type');
        const searchSourceEl = document.getElementById('search-source');
        if (searchInput) searchInput.value = state.keyword || '';
        if (searchTypeEl && state.type) searchTypeEl.value = state.type;
        if (searchSourceEl && state.source) searchSourceEl.value = state.source;
        window.lastSearchMeta = state.meta;
        window.serverPagedSearch = state.serverPagedSearch;
        window.viewingPlaylist = state.list;
        currentPage = state.page || 1;
        window.currentPage = currentPage;

        if (state.type === 'singer') {
            renderSingerResults(state.list);
        } else if (state.type === 'album') {
            renderAlbumResults(state.list);
        } else {
            renderResults(state.list);
        }
    } else {
        // 兜底：若暂存列表丢失，根据搜索框内容重新搜索
        const searchInput = document.getElementById('search-input');
        if (searchInput && searchInput.value.trim()) {
            doSearch();
        }
    }

    lastSearchResultList = null;
    lastSearchType = null;
    currentArtistId = null;
}
window.goBackToSearch = goBackToSearch;

window.enterArtist = enterArtist;

// Helper for loose image paths
function getImgUrl(item) {
    if (!item) return '/music/assets/logo.svg';
    const s = item;
    // 优先从标准 meta 获取
    let rawUrl = (s.meta && s.meta.picUrl) ||
        s.img || s.pic || s.picUrl || s.picture ||
        (s.album && (s.album.picUrl || s.album.img || s.album.pic)) ||
        (s.al && (s.al.picUrl || s.al.img)) ||
        (s.meta && (s.meta.img || s.meta.pic));

    // 本地或缓存歌曲若未提前注入 pic，根据 filename 动态拼接服务端封面接口
    if (!rawUrl && (s.filename || s._localFilename)) {
        const fn = s.filename || s._localFilename;
        if (s.hasCover !== false) {
            const isCustom = s.isCustomDir || s._isCustomDir || s._isCustom || s.customMusic || s.source === 'custom' || s.folder === 'custom' ||
                (typeof s.url === 'string' && s.url.startsWith('/api/music/custom/file'));
            const basePath = isCustom ? '/api/music/custom/cover' : '/api/music/cache/cover';
            const username = (window.currentListData && window.currentListData.username) || localStorage.getItem('lx_sync_user') || '';
            const browseLoc = (!isCustom && (s._localLocation === 'root' || s._localLocation === 'data'))
                ? `&browseLocation=${encodeURIComponent(s._localLocation)}` : '';
            rawUrl = `${basePath}?filename=${encodeURIComponent(fn)}&user=${encodeURIComponent(username)}${browseLoc}`;
        }
    }

    if (!rawUrl) return '/music/assets/logo.svg';

    // 协议自动补全与 HTTPS 升级（防止 mixed-content 与移动端/车机下载阻断）
    if (typeof rawUrl === 'string') {
        if (/\{size\}|%7Bsize%7D/i.test(rawUrl)) {
            rawUrl = rawUrl.replace(/\{size\}|%7Bsize%7D/gi, '400');
        }
        if (rawUrl.startsWith('//')) {
            rawUrl = (window.location ? window.location.protocol : 'https:') + rawUrl;
        } else if (rawUrl.startsWith('http://') && window.location && window.location.protocol === 'https:') {
            rawUrl = rawUrl.replace(/^http:\/\//i, 'https://');
        }
        if ((window.lx_config?.['proxy.cover.auto'] !== false) && /^https?:\/\//i.test(rawUrl)) {
            const src = String(s._discoverSource || s.source || '').toLowerCase();
            let shouldProxy = ['ytm', 'deezer', 'apple', 'listenbrainz'].includes(src);
            if (!shouldProxy) {
                try {
                    const host = new URL(rawUrl).hostname.toLowerCase();
                    shouldProxy = ['googleusercontent.com', 'ggpht.com', 'ytimg.com', 'youtube.com', 'dzcdn.net', 'mzstatic.com', 'coverartarchive.org', 'archive.org', 'scdn.co', 'spotifycdn.com']
                        .some(suffix => host === suffix || host.endsWith('.' + suffix));
                } catch (_) { /* ignore */ }
            }
            if (shouldProxy) {
                rawUrl = `/api/music/cover?url=${encodeURIComponent(rawUrl)}`;
            }
        }
    }

    return authorizeMediaUrl(rawUrl) || '/music/assets/logo.svg';
}
window.getImgUrl = getImgUrl;
function getThumbnailUrl(song, size = 96) {
    const url = getImgUrl(song);
    try {
        const parsed = new URL(url, window.location.href);
        if (parsed.origin === window.location.origin && ['/api/music/cache/cover', '/api/music/custom/cover'].includes(parsed.pathname)) {
            parsed.searchParams.set('size', String(size));
            return parsed.pathname + parsed.search;
        }
        if (/\.music\.126\.net$/.test(parsed.hostname)) parsed.searchParams.set('param', `${size}y${size}`);
        // QQ CDN does not serve arbitrary dimensions (96x96 returns 404).
        if (parsed.hostname === 'y.gtimg.cn' && size <= 150) {
            parsed.pathname = parsed.pathname.replace(/(T\d{3}R)\d+x\d+(M)/, (_, prefix, suffix) => `${prefix}150x150${suffix}`);
        }
        return parsed.href;
    } catch { return url; }
}
window.getThumbnailUrl = getThumbnailUrl;

// Removed duplicate toggleDislikeSong

// Global Playlist Sort Mode State
window.glSortMode = false;
window.glSortWorkList = null;
window.glSortableInstance = null;

function toggleGlobalSortMode(force) {
    const activeListId = window.currentViewingListId;
    const isLocalList = currentSearchScope === 'local_list' && activeListId && (
        activeListId === 'default' || activeListId === 'love' || (currentListData?.userList?.some(l => l.id === activeListId))
    );

    if (force !== undefined) {
        window.glSortMode = Boolean(force);
    } else {
        window.glSortMode = !window.glSortMode;
    }

    if (window.glSortMode && !isLocalList) {
        window.glSortMode = false;
        showError('仅支持在我的收藏歌单（如我的喜爱、默认列表、自定义歌单）中调整顺序');
        return;
    }

    const sortToolbar = document.getElementById('gl-sort-toolbar');
    const hashBtn = document.getElementById('gl-sort-hash-btn');
    const sortIconBtn = document.getElementById('gl-sort-icon-btn');
    const paginationBar = document.getElementById('search-pagination-bar');

    if (window.glSortMode) {
        if (window.batchMode && typeof toggleBatchMode === 'function') toggleBatchMode();
        if (window.ListSearch && window.ListSearch.isOpen) window.ListSearch.closeBar();

        let currentSongs = [];
        if (activeListId === 'default') currentSongs = currentListData?.defaultList || [];
        else if (activeListId === 'love') currentSongs = currentListData?.loveList || [];
        else {
            const u = currentListData?.userList?.find(l => l.id === activeListId);
            currentSongs = u ? (u.list || []) : [];
        }

        if (!currentSongs || currentSongs.length === 0) {
            window.glSortMode = false;
            showError('当前歌单为空，无法排序');
            return;
        }

        window.glSortWorkList = JSON.parse(JSON.stringify(currentSongs));
        if (sortToolbar) sortToolbar.classList.remove('hidden');
        if (hashBtn) hashBtn.classList.add('text-emerald-500', 'bg-emerald-500/10', 'font-bold');
        if (sortIconBtn) sortIconBtn.classList.add('text-emerald-500', 'font-bold');
        if (paginationBar) paginationBar.classList.add('hidden');

        renderResults(window.glSortWorkList);
    } else {
        if (window.glSortableInstance) {
            try { window.glSortableInstance.destroy(); } catch (e) { }
            window.glSortableInstance = null;
        }
        window.glSortWorkList = null;
        if (sortToolbar) sortToolbar.classList.add('hidden');
        if (hashBtn) hashBtn.classList.remove('text-emerald-500', 'bg-emerald-500/10', 'font-bold');
        if (sortIconBtn) sortIconBtn.classList.remove('text-emerald-500', 'font-bold');
        if (paginationBar) paginationBar.classList.remove('hidden');

        let currentSongs = [];
        if (activeListId === 'default') currentSongs = currentListData?.defaultList || [];
        else if (activeListId === 'love') currentSongs = currentListData?.loveList || [];
        else {
            const u = currentListData?.userList?.find(l => l.id === activeListId);
            currentSongs = u ? (u.list || []) : [];
        }
        renderResults(currentSongs);
    }
}
window.toggleGlobalSortMode = toggleGlobalSortMode;

function moveGlobalSongToPosition(oldIndex, targetPos) {
    if (!window.glSortWorkList || window.glSortWorkList.length === 0) return;
    if (isNaN(targetPos) || targetPos < 1) targetPos = 1;
    if (targetPos > window.glSortWorkList.length) targetPos = window.glSortWorkList.length;
    const newIndex = targetPos - 1;
    if (oldIndex === newIndex) return;

    const [item] = window.glSortWorkList.splice(oldIndex, 1);
    window.glSortWorkList.splice(newIndex, 0, item);
    renderResults(window.glSortWorkList);
}
window.moveGlobalSongToPosition = moveGlobalSongToPosition;

async function saveGlobalSortOrder() {
    const listId = window.currentViewingListId;
    if (!listId || !window.glSortWorkList) return;

    const btn = document.getElementById('gl-sort-save-btn');
    const originalHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i><span>保存中...</span>';
    }

    try {
        const orderedSongIds = window.glSortWorkList.map(s => String(s.id || s.songmid || s.songId || s.hash));
        const res = await fetch('/api/music/user/list/reorder', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...getUserAuthHeaders()
            },
            body: JSON.stringify({
                listId: listId,
                orderedSongIds: orderedSongIds
            })
        });

        if (!res.ok) {
            const errText = await res.text();
            throw new Error(errText || '保存失败');
        }

        if (currentListData) {
            if (listId === 'default') {
                currentListData.defaultList = window.glSortWorkList;
            } else if (listId === 'love') {
                currentListData.loveList = window.glSortWorkList;
            } else {
                const target = currentListData.userList?.find(l => l.id === listId);
                if (target) target.list = window.glSortWorkList;
            }
        }

        showSuccess('歌单排序已成功保存');
        toggleGlobalSortMode(false);
    } catch (err) {
        console.error('[Sort] 保存歌单排序失败:', err);
        showError('保存排序失败: ' + (err.message || '网络错误'));
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalHtml;
        }
    }
}
window.saveGlobalSortOrder = saveGlobalSortOrder;

function createSongQueueActionsMenu(item, { mergedCount = 0, onMergedSources = null, actionsContainer = null, includeRating = true } = {}) {
    const menu = document.createElement('details');
    menu.className = 'queue-actions';
    const mergedMenuBtn = mergedCount
        ? `<button type="button" data-merged-sources>查看全部平台 (${mergedCount})</button>`
        : '';
    menu.innerHTML = `<summary aria-label="更多歌曲操作" title="更多歌曲操作"><i class="fas fa-ellipsis-v" aria-hidden="true"></i></summary><div class="queue-actions-menu t-bg-panel border t-border-main">${mergedMenuBtn}<button type="button" data-queue-next>下一首播放</button><button type="button" data-queue-add>加入播放队列</button></div>`;
    menu.addEventListener('click', event => event.stopPropagation());
    const mergedBtn = menu.querySelector('[data-merged-sources]');
    if (mergedBtn && typeof onMergedSources === 'function') {
        mergedBtn.onclick = () => { menu.open = false; onMergedSources(); };
    }
    menu.querySelector('[data-queue-next]').onclick = () => { enqueueSong(item, true); menu.open = false; };
    menu.querySelector('[data-queue-add]').onclick = () => { enqueueSong(item); menu.open = false; };

    const popup = menu.querySelector('.queue-actions-menu');
    if (includeRating) {
        const rateButton = document.createElement('button');
        rateButton.type = 'button';
        rateButton.className = 'rating-menu-item';
        popup.appendChild(rateButton);
        window.RatingManager?.attach(rateButton, item);
    }

    if (typeof popup.showPopover === 'function') {
        popup.setAttribute('popover', 'auto');
        menu.addEventListener('toggle', () => {
            if (!menu.open) { if (popup.matches(':popover-open')) popup.hidePopover(); return; }
            popup.showPopover();
            const anchor = menu.querySelector('summary').getBoundingClientRect();
            const bounds = popup.getBoundingClientRect();
            const footerTop = document.getElementById('player-footer').getBoundingClientRect().top;
            const bottom = Math.min(window.innerHeight - 8, footerTop - 8);
            popup.style.left = Math.max(8, Math.min(anchor.right - bounds.width, window.innerWidth - bounds.width - 8)) + 'px';
            popup.style.top = Math.max(8, Math.min(anchor.bottom + 4, bottom - bounds.height)) + 'px';
        });
        popup.addEventListener('toggle', () => { if (!popup.matches(':popover-open')) menu.open = false; });
    }

    if (actionsContainer) {
        for (const button of [...actionsContainer.querySelectorAll('button')]) {
            if (!['下载', '不喜欢', '取消不喜欢', '删除'].includes(button.title)) continue;
            const label = document.createElement('span');
            label.textContent = ' ' + button.title;
            button.appendChild(label);
            popup.appendChild(button);
        }
    }
    return menu;
}
window.createSongQueueActionsMenu = createSongQueueActionsMenu;

// List search logic is now handled by ListSearch service in list_search.js
function renderResults(list) {
    const container = document.getElementById('search-results');
    const header = document.getElementById('search-results-header');
    if (header) header.classList.remove('hidden');
    // 专辑歌曲列表渲染时也需要隐藏 album-detail-header（由 enterAlbum 单独管理显示）
    // 搜索歌曲时恢复底部分页栏显示（非排序模式下）
    const paginationBar = document.getElementById('search-pagination-bar');
    if (paginationBar && !window.glSortMode) paginationBar.classList.remove('hidden');
    const pagedNetwork = isPagedNetworkResult(list);
    renderNetworkSearchFooter(pagedNetwork);
    // 重置歌手详情分页（进入歌曲搜索视图时清空）
    window.artistSongsPage = 1;
    // Update Header
    if (header) {
        header.classList.remove('hidden');
    }

    container.innerHTML = '';

    if (list && list.length > 0) {
        list.forEach((item, idx) => {
            if (!item.id || item.id === 'undefined') {
                item.id = item.songmid || item.songId || item.hash || item.copyrightId || item.mid || item.mediaMid || `temp_${Date.now()}_${idx}`;
            }
        });
    }

    window.viewingPlaylist = list;

    if (!list || list.length === 0) {
        const emptyDislike = window.currentViewingListId === 'dislike_songs' && !document.getElementById('gl-local-search-input')?.value?.trim() && !document.getElementById('search-input')?.value?.trim();
        if (emptyDislike) {
            if (header) header.classList.add('hidden');
            container.innerHTML = '<div class="dislike-empty-state"><i class="fas fa-music" aria-hidden="true"></i><p>还没有不喜欢任何歌曲</p><small>在歌曲操作菜单中点击“不喜欢”即可添加</small></div>';
        } else {
            if (header) header.classList.add('hidden');
            container.innerHTML = '<div class="dislike-empty-state"><i class="fas fa-search" aria-hidden="true"></i><p>未找到相关结果</p><small>试试更换关键词或切换其他音源</small></div>';
        }
        updatePaginationInfo(0, 0, 0, 1, 1);
        return;
    }

    // Applying Unified Filter with original index preservation BEFORE pagination
    const indexedDisplayList = (window.glSortMode || !window.ListSearch) ? list.map((item, index) => ({ item, originalIndex: index })) : window.ListSearch.getDisplayList(list);

    // Pagination (Sort Mode displays all items to enable dragging & reordering)
    const totalItems = indexedDisplayList.length;
    let pageList = indexedDisplayList;
    let totalPages = 1;
    let startIndex = 0;
    let endIndex = totalItems;

    if (!window.glSortMode) {
        let itemsPerPage = settings.itemsPerPage === 'all' ? totalItems : parseInt(settings.itemsPerPage);
        if (itemsPerPage <= 0) itemsPerPage = 20;
        totalPages = Math.ceil(totalItems / (itemsPerPage || 1));

        if (currentPage > totalPages) currentPage = totalPages || 1;
        if (currentPage < 1) currentPage = 1;

        startIndex = (currentPage - 1) * itemsPerPage;
        endIndex = Math.min(startIndex + itemsPerPage, totalItems);
        pageList = indexedDisplayList.slice(startIndex, endIndex);
    }

    pageList.forEach((obj, pageIndex) => {
        const { item, originalIndex: actualIndexInOriginal } = obj;
        const row = document.createElement('div');
        row.id = `gl-row-${actualIndexInOriginal}`;
        row.dataset.songId = String(item.id);

        const isMatched = !window.glSortMode && window.ListSearch && window.ListSearch.isMatched(actualIndexInOriginal);
        const isCurrentMatch = !window.glSortMode && window.ListSearch && window.ListSearch.isCurrentMatch(actualIndexInOriginal);
        const isSelected = !window.glSortMode && window.selectedItems && window.selectedItems.has(String(item.id));

        const isDisliked = Boolean(window.DislikeManager && window.DislikeManager.isDisliked(item));

        let rowClass = 'flex items-center gap-2 sm:grid sm:grid-cols-12 md:gap-4 px-2.5 sm:px-3 py-2 sm:py-2.5 rounded-xl hover:t-bg-panel group transition-colors cursor-pointer border border-transparent ';
        if (window.glSortMode) rowClass += 'sort-row select-none ';
        if (isDisliked && window.currentViewingListId !== 'dislike_songs') rowClass += 'opacity-40 grayscale hover:opacity-80 transition-opacity ';
        if (isCurrentMatch) rowClass += 'search-current ';
        else if (isMatched) rowClass += 'search-match ';
        if (isSelected) rowClass += 'row-selected ring-1 ring-emerald-500/30 ';

        row.className = rowClass;

        // Add click listener for the row
        row.onclick = (e) => {
            if (window.glSortMode) return;
            if (window.batchMode) {
                const id = String(item.id);
                const isChecked = !window.selectedItems.has(id);
                window.handleBatchSelect(id, isChecked);
            } else {
                playFromView(actualIndexInOriginal);
            }
        };

        // Image
        const imgUrl = getThumbnailUrl(item);

        row.innerHTML = `
            <!-- Index / Drag Handle -->
            <div class="${window.glSortMode ? 'w-auto' : 'w-5 flex-shrink-0'} sm:w-auto sm:col-span-1 text-center font-mono t-text-muted text-[11px] sm:text-xs md:text-sm flex items-center justify-center">
                ${window.glSortMode ? `
                    <div class="flex items-center justify-center gap-1 w-full">
                        <span class="sort-handle cursor-grab active:cursor-grabbing text-emerald-500 hover:text-emerald-400 p-1 flex items-center justify-center touch-none" title="按住拖拽排序">
                            <i class="fas fa-grip-vertical text-sm"></i>
                        </span>
                        <input type="number" min="1" max="${totalItems}" value="${actualIndexInOriginal + 1}"
                               class="gl-sort-pos-input w-9 text-center bg-gray-100 dark:bg-gray-800 border border-emerald-500/50 rounded text-xs py-0.5 px-0.5 t-text-main font-bold focus:outline-none focus:ring-1 focus:ring-emerald-500 select-all"
                               title="输入目标序号后按回车跳转"
                               onclick="event.stopPropagation(); this.select();"
                               onchange="window.moveGlobalSongToPosition(${actualIndexInOriginal}, parseInt(this.value))"
                               onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
                    </div>
                ` : (window.batchMode ? `
                    <input type="checkbox" 
                           class="batch-checkbox w-4 h-4 text-emerald-600 rounded" 
                           data-song-id="${item.id}"
                           ${isSelected ? 'checked' : ''}
                    onclick="event.stopPropagation(); handleBatchSelect('${String(item.id)}', this.checked);">
                ` : `<span class="index-num">${actualIndexInOriginal + 1}</span>`)}
            </div>

            <!-- Title (Image + Text) -->
            <div class="flex-1 min-w-0 sm:col-span-5 md:col-span-4 lg:col-span-4 flex items-center overflow-hidden pr-1 sm:pr-2">
                <div class="relative w-11 h-11 sm:w-10 sm:h-10 md:w-12 md:h-12 mr-2.5 sm:mr-3 md:mr-4 flex-shrink-0 group cursor-pointer">
                     <img data-src="${escapeHtmlText(imgUrl)}" data-original-src="${escapeHtmlText(getImgUrl(item))}" src="${window.CoverPlaceholder?.buildSvg ? window.CoverPlaceholder.buildSvg({ title: item.name, width: 120, height: 120, compact: true }) : '/music/assets/logo.svg'}"
                          loading="lazy" fetchpriority="low"
                          data-fallback-title="${escapeHtmlText(item.name)}"
                          data-fallback-w="120" data-fallback-h="120" data-fallback-compact="1"
                          class="lazy-image w-full h-full rounded-lg object-cover shadow-sm group-hover:shadow-md transition-all group-hover:scale-105 duration-300" 
                          alt="${escapeHtmlText(item.name)}"
                          onerror="window.CoverPlaceholder ? window.CoverPlaceholder.applyFallback(this) : (this.src='/music/assets/logo.svg')">
                     <div class="absolute inset-0 bg-black/20 rounded-lg hidden group-hover:flex items-center justify-center transition-all">
                        <i class="fas fa-play text-white text-xs md:text-sm"></i>
                     </div>
                </div>
                <div class="min-w-0 flex-1 flex flex-col justify-center overflow-hidden">
                    <div class="flex items-center gap-1.5 min-w-0 font-bold t-text-main text-sm md:text-base leading-tight hover:text-emerald-600 transition-colors">
                         <div class="min-w-0 overflow-hidden">${createMarqueeHtml(item.name)}</div>
                         ${window.SongMvManager ? window.SongMvManager.renderBadge(item) : ''}
                    </div>
                    <div class="sm:hidden flex items-center gap-1.5 mt-0.5 min-w-0 leading-tight">
                         ${createMarqueeHtml(item.singer, 'text-[11px] t-text-muted')}
                    </div>
                    <div data-rating-badges class="flex items-center gap-1 mt-0.5 md:mt-1 pr-1 sm:pr-2 overflow-hidden whitespace-nowrap">
                         ${getSourceTags(item)}
                         ${getQualityTags(item)}
                         <span class="flex-shrink-0 inline-flex items-center" data-server-badge="${window.ServerFileState ? window.ServerFileState.songKey(item) : ''}"></span>
                    </div>
                </div>
            </div>

            <!-- Artist (Hidden on Mobile) -->
            <div class="hidden sm:flex sm:col-span-3 md:col-span-3 lg:col-span-2 t-text-muted text-xs md:text-sm items-center hover:text-emerald-600 transition-colors cursor-pointer overflow-hidden min-w-0"
                 title="${item.singer}"
                 onclick="event.stopPropagation(); document.getElementById('search-input').value = '${item.singer.replace(/'/g, "\\'")}'; doSearch();">
                ${createMarqueeHtml(item.singer)}
            </div>

            <!-- Album (Hidden until LG) -->
            <div class="hidden lg:flex lg:col-span-2 t-text-muted text-xs md:text-sm items-center overflow-hidden min-w-0" title="${getSongAlbumName(item)}">
                ${createMarqueeHtml ? createMarqueeHtml(getSongAlbumName(item) || '-') : `<span class="truncate">${getSongAlbumName(item) || '-'}</span>`}
            </div>

            <!-- Duration (Hidden until MD) -->
            <div class="hidden md:flex md:col-span-2 lg:col-span-1 t-text-muted text-xs md:text-sm font-mono items-center justify-center min-w-0 text-center">
                ${item.interval || '--:--'}
            </div>

            <!-- Actions -->
            <div class="song-row-actions flex-shrink-0 sm:col-span-3 md:col-span-2 lg:col-span-2 flex items-center justify-end gap-0 sm:gap-1 opacity-100 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                <button class="hidden sm:inline-flex p-1 sm:p-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 rounded-lg text-emerald-600 dark:text-emerald-400 transition-colors items-center justify-center" 
                        title="播放" 
                        onclick="event.stopPropagation(); playFromView(${actualIndexInOriginal})">
                    <i class="fas fa-play w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                </button>
                <button class="p-1 sm:p-1.5 hover:bg-blue-50 dark:hover:bg-blue-500/15 rounded-lg text-blue-600 dark:text-blue-400 transition-colors inline-flex items-center justify-center" 
                        title="下载" 
                        onclick="event.stopPropagation(); downloadSong(${JSON.stringify(item).replace(/"/g, '&quot;')})">
                    <i class="fas fa-download w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                </button>
                <button class="add-to-playlist-btn p-1 sm:p-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 rounded-lg text-emerald-500 dark:text-emerald-400 transition-colors inline-flex items-center justify-center"
                        title="添加到歌单">
                    <i class="fas fa-plus w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                </button>
                <button class="p-1 sm:p-1.5 hover:bg-red-50 dark:hover:bg-red-500/15 rounded-lg ${(isDisliked) ? 'text-red-500' : 'text-gray-400'} transition-colors inline-flex items-center justify-center"
                        title="${(isDisliked) ? '取消不喜欢' : '不喜欢'}"
                        onclick="event.stopPropagation(); toggleDislikeSong(${JSON.stringify(item).replace(/"/g, '&quot;')})">
                    <i class="fas fa-thumbs-down w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                </button>
                ${currentSearchScope !== 'network' && window.currentViewingListId !== 'dislike_songs' ? `
                <button class="delete-song-btn p-1 sm:p-1.5 hover:bg-red-50 dark:hover:bg-red-500/15 rounded-lg text-red-600 dark:text-red-400 transition-colors inline-flex items-center justify-center"
                        title="删除">
                    <i class="fas fa-trash w-3.5 h-3.5 text-center leading-[0.875rem]"></i>
                </button>
                ` : ''}
            </div>
        `;

        const mergedSourcesTrigger = row.querySelector('.merged-sources-trigger');
        if (mergedSourcesTrigger) {
            mergedSourcesTrigger.addEventListener('click', event => {
                event.stopPropagation();
                openMergedSourcesModal(item, actualIndexInOriginal);
            });
        }

        const actions = row.querySelector('.song-row-actions');
        if (actions) {
            const mergedCount = Array.isArray(item._alternates) && item._alternates.length ? item._alternates.length + 1 : 0;
            const menu = createSongQueueActionsMenu(item, {
                mergedCount,
                onMergedSources: () => openMergedSourcesModal(item, actualIndexInOriginal),
                actionsContainer: actions,
                includeRating: true
            });
            window.RatingManager?.attachTag(row.querySelector('[data-rating-badges]'), item);
            actions.appendChild(menu);
        }
        const addToPlaylistBtn = row.querySelector('.add-to-playlist-btn');
        if (addToPlaylistBtn) {
            addToPlaylistBtn.onclick = (event) => {
                event.stopPropagation();
                openPlaylistAddModalForSong(actualIndexInOriginal);
            };
        }
        const deleteSongBtn = row.querySelector('.delete-song-btn');
        if (deleteSongBtn) {
            deleteSongBtn.onclick = (event) => {
                event.stopPropagation();
                deleteSingleSong(String(item.id));
            };
        }

        container.appendChild(row);
    });

    if (window.glSortMode && typeof Sortable !== 'undefined') {
        if (window.glSortableInstance) {
            try { window.glSortableInstance.destroy(); } catch (e) { }
        }
        window.glSortableInstance = new Sortable(container, {
            handle: '.sort-handle',
            animation: 150,
            ghostClass: 'sort-ghost',
            dragClass: 'sort-drag',
            onEnd: function (evt) {
                const { oldIndex, newIndex } = evt;
                if (oldIndex === newIndex || oldIndex == null || newIndex == null) return;
                const moved = window.glSortWorkList.splice(oldIndex, 1)[0];
                window.glSortWorkList.splice(newIndex, 0, moved);
                renderResults(window.glSortWorkList);
            }
        });
    }

    // Update pagination info
    if (!window.glSortMode) {
        updatePaginationInfo(startIndex + 1, endIndex, totalItems, currentPage, totalPages);
    }

    // Init Lazy Loader
    lazyLoadImages(container);
    applyMarqueeChecks(container);
    window.ServerFileState?.paintBadges(container);
    window.SongMvManager?.hydrateContainer(container);
}

/**
 * 搜索结果页「不喜欢」按钮的全局处理函数。
 * renderResults 里的按钮通过 JSON.stringify 把整个 song 对象传进来，
 * 这里调用 DislikeManager.toggleSong 后重新渲染当前搜索结果。
 */
async function toggleDislikeSong(song) {
    if (!song || !window.DislikeManager) return;

    // 检查登录状态：若未登录本地账号，友好提示并引导去登录
    if (typeof isUserLoggedIn === 'function' && !isUserLoggedIn()) {
        if (typeof window.showToast === 'function') {
            window.showToast('info', '请先登录本地账号后再使用不喜欢功能');
        }
        // 自动引导跳转到设置-登录区域
        if (typeof switchTab === 'function') {
            switchTab('settings');
            setTimeout(() => {
                const el = document.getElementById('btn-mode-local');
                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 150);
        }
        return;
    }

    try {
        const nowDisliked = await window.DislikeManager.toggleSong(song);
        // [Fix] 如果当前正在查看不喜欢列表，更新 viewingPlaylist 到最新的 dislikeList
        if (window.currentViewingListId === 'dislike_songs') {
            window.viewingPlaylist = window.DislikeManager.state.dislikeList || [];
        }
        // 重新渲染搜索结果（保持当前列表状态）
        if (typeof renderResults === 'function' && Array.isArray(window.viewingPlaylist)) {
            renderResults(window.viewingPlaylist);
        }
        if (typeof window.renderArtistSongsUI === 'function' && window.currentArtistSongsCache) {
            window.renderArtistSongsUI(window.currentArtistSongsCache);
        }
        // [Fix] 实时刷新侧边栏不喜欢数量徽标
        if (typeof refreshDislikeSidebarCount === 'function') {
            refreshDislikeSidebarCount();
        }
        if (typeof window.showToast === 'function') {
            window.showToast('success', nowDisliked ? '已加入不喜欢' : '已移出不喜欢');
        }
    } catch (e) {
        console.error('[Search] dislike failed:', e);
        if (e.isAuthError || e.status === 401 || (e.message && e.message.includes('401'))) {
            if (typeof window.showToast === 'function') {
                window.showToast('warning', '请先登录本地账号');
            }
            if (typeof switchTab === 'function') {
                switchTab('settings');
                setTimeout(() => {
                    const el = document.getElementById('btn-mode-local');
                    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, 150);
            }
        } else {
            if (typeof window.showToast === 'function') {
                window.showToast('error', '操作失败：' + (e.message || '未知错误'));
            }
        }
    }
}
window.toggleDislikeSong = toggleDislikeSong;

// Generic Marquee Helper
function createMarqueeHtml(text, className = '') {
    // Return a container marked for dynamic checking
    // different screens are different, so we check overflow after render
    // Added min-w-0 to prevent flex item from expanding beyond parent
    const safeText = escapeHtmlText(text);
    return `<div class="truncate dynamic-marquee min-w-0 ${className}" data-text="${safeText}">${safeText}</div>`;
}
//滚动显示
function applyMarqueeChecks(root = document) {
    // Wait for render
    setTimeout(() => {
        const scope = root || document;
        const elements = scope.querySelectorAll('.dynamic-marquee.truncate');
        elements.forEach(el => {
            if (el.scrollWidth > el.clientWidth) {
                const text = el.getAttribute('data-text') || el.innerText;

                // 必须保留 overflow-hidden 以限制宽度
                el.classList.remove('truncate');
                el.classList.add('overflow-hidden');

                // 使用 mask-image 实现边缘渐隐效果
                const maskStyle = 'mask-image: linear-gradient(to right, transparent 0%, black 5%, black 95%, transparent 100%); -webkit-mask-image: linear-gradient(to right, transparent 0%, black 5%, black 95%, transparent 100%);';

                const wrapper = document.createElement('div');
                wrapper.className = 'w-full relative';
                wrapper.setAttribute('style', maskStyle);
                const track = document.createElement('div');
                track.className = 'inline-block whitespace-nowrap animate-marquee';
                const firstText = document.createElement('span');
                firstText.textContent = text;
                const firstGap = document.createElement('span');
                firstGap.className = 'mx-8';
                const secondText = document.createElement('span');
                secondText.textContent = text;
                const secondGap = document.createElement('span');
                secondGap.className = 'mx-8';
                track.append(firstText, firstGap, secondText, secondGap);
                wrapper.appendChild(track);
                el.replaceChildren(wrapper);
            }
        });
    }, 50);
}
window.applyMarqueeChecks = applyMarqueeChecks;

// Re-check marquees on resize
window.addEventListener('resize', () => {
    clearTimeout(window._marqueeResizeTimer);
    window._marqueeResizeTimer = setTimeout(applyMarqueeChecks, 300);
});

// Lazy Loading Logic
let imageObserver;

function lazyLoadImages(root = document) {
    const scope = root || document;
    const loadImage = (img) => {
        const src = img.getAttribute('data-src');
        if (!src) return;
        if (img.src && img.src.includes('logo.svg')) {
            img.classList.add('is-placeholder');
        }
        img.onload = () => {
            img.classList.remove('is-placeholder', 'opacity-0');
            img.removeAttribute('data-src');
        };
        img.onerror = () => {
            const original = img.getAttribute('data-original-src');
            img.removeAttribute('data-original-src');
            if (original && original !== src) {
                img.src = original;
                return;
            }
            if (window.CoverPlaceholder?.applyFallback && (img.dataset.fallbackTitle || img.alt)) {
                window.CoverPlaceholder.applyFallback(img);
                return;
            }
            img.onerror = null;
            img.onload = null;
            img.src = '/music/assets/logo.svg';
            img.classList.add('is-placeholder');
            img.removeAttribute('data-src');
        };
        img.src = src;
    };

    if ('IntersectionObserver' in window) {
        if (!imageObserver) {
            imageObserver = new IntersectionObserver((entries, observer) => {
                entries.forEach(entry => {
                    if (entry.isIntersecting) {
                        loadImage(entry.target);
                        observer.unobserve(entry.target);
                    }
                });
            }, {
                rootMargin: '100px 0px', // Load before it comes into view
                threshold: 0.01
            });
        }

        const images = scope.querySelectorAll('img.lazy-image[data-src]');
        images.forEach(img => {
            // Check if element is already within viewport / visible
            const rect = img.getBoundingClientRect();
            if (rect.top < (window.innerHeight || document.documentElement.clientHeight) + 150 && rect.bottom > -50) {
                loadImage(img);
            } else {
                imageObserver.observe(img);
            }
        });
    } else {
        // Fallback for older browsers
        const images = scope.querySelectorAll('img.lazy-image[data-src]');
        images.forEach(loadImage);
    }
}
window.lazyLoadImages = lazyLoadImages;
window.unobserveLazyImages = function (root = document) {
    if (!imageObserver) return;
    const scope = root || document;
    scope.querySelectorAll('img.lazy-image').forEach(img => imageObserver.unobserve(img));
};

// List search logic is now handled by ListSearch service


// Playback Logic
let currentLoadingSongId = null; // Track currently loading song
let loadingRequestCounter = 0;   // To identify unique play requests
let currentLoadingRequestId = 0; // Track latest request ID

let currentQuality = null; // 当前播放音质 (从 settings.preferredQuality 动态获取)
let currentSourceType = 'normal'; // 当前链接来源类型: 'normal' | 'cache' | 'server_cache'
let currentCacheFolder = 'cache'; // server_cache 时区分目录: 'cache' 缓存副本 | 'music' 已下载文件
let hintTimeout = null;

// 获取来源类型的中文描述
function getSourceTypeText(sourceType, folder) {
    const map = {
        'server_cache': folder === 'custom' ? '自定义目录文件' : (folder === 'music' ? '已下载文件' : '服务器缓存'),
        'cache': '浏览器链接缓存',
        'normal': '在线解析',
        'openlist': 'OpenList 已备份文件'
    };
    return map[sourceType] || '解析成功';
}

// --- Expiration & Prefetch Management ---
/**
 * 探活 URL 是否依然有效 (不下载数据，仅检查响应状态)
 * @param {string} url 
 * @returns {Promise<boolean>}
 */
async function probeUrl(url) {
    if (!url) return false;
    // 本地 API 或 代理路径通常被认为有效
    if (url.startsWith('/') || url.includes(window.location.host)) return true;

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000); // 5秒超时

        // 使用 Range 请求 0-1 字节，以最小代价触发 CORS 检查和链接有效性验证
        const response = await fetch(url, {
            method: 'GET',
            headers: { 'Range': 'bytes=0-1' },
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        response.body?.cancel()?.catch(() => { });

        // 返回 200 或 206 表示链接依然可用
        return response.ok;
    } catch (e) {
        console.warn(`[Probe] URL probe failed: ${url.substring(0, 40)}...`, e.message);
        return false;
    }
}

const prefetchManager = {
    generation: 0,
    cache: new Map(), // Map<songId, {url, quality, sourceType, timestamp}>
    bufferer: new Audio(), // 隐藏的缓冲器，用于预加载数据流

    init() {
        this.bufferer.muted = true;
        this.bufferer.preload = 'auto'; // 强制浏览器尽可能多地预缓冲
    },

    key(song, quality) {
        const cleaned = cleanSongData(song);
        return JSON.stringify([cleaned.source || '', String(cleaned.id), quality]);
    },

    set(song, quality, data) {
        this.cache.set(this.key(song, quality), { ...data, timestamp: Date.now() });

        const isExplicitLocalUrl = url => typeof url === 'string' && (url.startsWith('/api/music/cache/file/') || url.startsWith('/api/music/custom/file'));
        const activeSong = typeof currentPlayingSong !== 'undefined' ? currentPlayingSong : null;
        const activeIsLocal = !!(activeSong && (activeSong.isLocal || isExplicitLocalUrl(activeSong.url)));
        const nextIsLocal = !!(song && (song.isLocal || isExplicitLocalUrl(song.url))) || isExplicitLocalUrl(data?.url);

        // 核心升级：触发数据流预加载（已在缓冲同一地址时不重置，避免重复拉取；本地/自定义目录流跳过双路并发预缓冲）
        if (data.url && !activeIsLocal && !nextIsLocal && this.bufferer.src !== data.url) {
            console.log(`[Prefetch] Pre-loading data stream for ID: ${song.id}`);
            this.bufferer.src = data.url;
            this.bufferer.load(); // 诱导浏览器开始填充缓冲区
        }

        if (this.cache.size > 5) {
            const oldestKey = this.cache.keys().next().value;
            this.cache.delete(oldestKey);
        }
    },
    get(song, quality) {
        const key = this.key(song, quality);
        const data = this.cache.get(key);
        if (data && (Date.now() - data.timestamp < 30 * 60 * 1000)) {
            const explicitLocal = song.isLocal || song.url?.startsWith('/api/music/cache/file/') || song.url?.startsWith('/api/music/custom/file');
            if (settings.preferServerCache === false && !explicitLocal &&
                (data.sourceType === 'server_cache' || data.sourceType === 'openlist')) {
                this.cache.delete(key);
                return null;
            }
            return data;
        }
        this.cache.delete(key);
        return null;
    },
    invalidate(song, quality, expected) {
        const key = this.key(song, quality);
        // 只清除本次播放使用的记录，保留并发预读写入的新结果。
        if (expected && this.cache.get(key) === expected) this.cache.delete(key);
    },
    stop() {
        this.generation++;
        this.bufferer.removeAttribute('src');
        this.bufferer.load();
    },
    clear() {
        this.stop();
        this.cache.clear();
    }
};
prefetchManager.init(); // 立即初始化缓冲器

// Identify one song file during retries without retaining query credentials.
function getPlaybackCacheFileKey(url, folderHint) {
    if (typeof url !== 'string' || !url) return null;
    try {
        const page = window.location.href;
        const media = new URL(url, page);
        if (media.origin !== new URL(page).origin) return null;
        if (media.pathname === '/api/music/custom/file' || media.pathname.startsWith('/api/music/custom/file/')) {
            const rawFilename = media.searchParams.get('filename') ||
                (media.pathname.startsWith('/api/music/custom/file/')
                    ? decodeURIComponent(media.pathname.slice('/api/music/custom/file/'.length))
                    : '');
            return rawFilename ? JSON.stringify(['custom', rawFilename]) : null;
        }
        const folder = media.searchParams.get('folder') || folderHint;
        if (!media.pathname.startsWith('/api/music/cache/file/') ||
            (folder !== 'cache' && folder !== 'music')) return null;
        const filename = decodeURIComponent(media.pathname.slice(media.pathname.lastIndexOf('/') + 1));
        return filename ? JSON.stringify([folder, filename]) : null;
    } catch (_) { return null; }
}

const samePlaybackQuality = (left, right) => {
    const tier = quality => quality === 'flac24bit' ? 'hires' : quality;
    return tier(left) === tier(right);
};

// Resolve platform-specific quality names even without the optional merge module.
function getPlaybackRequestQuality(song, quality) {
    if (window.SongMerge?.requestQuality) return window.SongMerge.requestQuality(song, quality);
    if (!['hires', 'flac24bit'].includes(quality)) return quality;
    const manager = window.QualityManager;
    const own = manager?.getOwnQualities ? manager.getOwnQualities(song)
        : manager?.getAvailableQualities?.({ ...song, _alternates: undefined });
    return own && !own.includes(quality) ? own.find(q => ['hires', 'flac24bit'].includes(q)) || quality : quality;
}

function checkPlaybackStillCurrent(options) {
    if (options.isCurrent?.() === false) {
        throw Object.assign(new Error('Playback selection superseded'), { name: 'AbortError' });
    }
}

const completedPlaybackHints = new Map();
const canonicalPlaybackTier = quality => quality === 'flac24bit' ? 'hires' : quality;
const playbackAccount = () => {
    const owner = getUserAuthHeaders()['x-user-name'];
    return owner && !['default', '_open', 'open'].includes(owner) ? owner : '';
};
const cacheLookupUnavailable = () => Object.assign(new Error('服务器缓存暂时无法连接，请重试'), { code: 'CACHE_LOOKUP_UNAVAILABLE' });

async function checkPlaybackCache(members, quality, exactQuality, signal, excludedFiles) {
    const songs = members.map(member => {
        const { id, source, name, singer, interval } = cleanSongData(member);
        return { id, source, name, singer, interval };
    });
    const body = JSON.stringify({
        songs, quality, exactQuality,
        excludeFiles: excludedFiles ? [...excludedFiles].slice(0, 8) : undefined,
        allowCrossSource: settings.enableAutoSwitchSource !== false
    });
    const headers = getUserAuthHeaders();
    const sameAccount = auth => auth['x-user-name'] === headers['x-user-name'];
    const attempt = auth => fetch(`${API_BASE}/cache/select`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body, signal,
    });
    const assertAccount = auth => {
        if (!sameAccount(auth)) throw Object.assign(new Error('Playback account changed'), { name: 'AbortError' });
    };
    try {
        let res = await attempt(headers);
        if (res.status === 401 && !signal.aborted && headers['x-user-name']) {
            // Bound this request even if the shared renewal finishes later.
            let onAbort;
            const stopped = new Promise(resolve => {
                onAbort = () => resolve(false);
                signal.addEventListener('abort', onAbort, { once: true });
            });
            try {
                if (await Promise.race([ensureUserAuthToken({ force: true }), stopped]) && !signal.aborted) {
                    const renewed = getUserAuthHeaders();
                    assertAccount(renewed);
                    res = await attempt(renewed);
                }
            } finally { signal.removeEventListener('abort', onAbort); }
        }
        // A renewal outliving this cache budget is neither a cache miss nor final auth denial.
        if (res.status === 401 && signal.aborted) return { unavailable: true };
        if (res.status === 401 || res.status === 403) {
            throw Object.assign(new Error('登录已失效，请重新登录'), { status: res.status });
        }
        const result = res.ok ? await res.json() : null;
        assertAccount(getUserAuthHeaders());
        return res.ok ? result : { unavailable: true };
    } catch (error) {
        if (error?.status === 401 || error?.status === 403 || (error?.name === 'AbortError' && !signal.aborted)) throw error;
        return { unavailable: true };
    }
}

async function resolvePlaybackCache(song, quality, options = {}) {
    checkPlaybackStillCurrent(options);
    if (settings.preferServerCache === false) return null;
    const alternates = settings.enableAutoSwitchSource === false || !Array.isArray(song._alternates) ? [] : song._alternates;
    // A resolved prefetch track is the actual media identity, even when the
    // provider matching step returned slightly different recording metadata.
    const resolved = settings.enableAutoSwitchSource === false ? null : options.resolvedSong;
    const primary = resolved || song;
    const members = [primary];
    const seen = new Set([cleanSongData(primary).id]);
    for (const candidate of [...(resolved ? [song] : []), ...alternates]) {
        try {
            const identity = cleanSongData(candidate);
            if (!identity || seen.has(identity.id) || typeof identity.id !== 'string' || !identity.id.trim() || identity.id.length > 384 || /[\x00-\x1f]/.test(identity.id) ||
                !/^[a-z][a-z0-9]{0,15}$/.test(identity.source || '') ||
                [identity.name, identity.singer].some(value => value !== undefined && (typeof value !== 'string' || value.length > 512))) continue;
            seen.add(identity.id);
            members.push(candidate);
            if (members.length === 8) break;
        } catch (_) { /* Invalid alternate metadata must not invalidate the primary. */ }
    }
    const exact = options.foregroundCache !== true && !!options.exactQuality;
    const owner = playbackAccount();
    const contextKey = () => JSON.stringify([playbackAccount(), settings.serverCacheLocation || '',
    settings.enableAutoSwitchSource !== false, canonicalPlaybackTier(quality), members.map(member => {
        const track = cleanSongData(member);
        return [track.id, track.source, track.name, track.singer, track.interval];
    })]);
    const context = contextKey();
    const known = () => {
        const hint = completedPlaybackHints.get(context);
        if (!hint || hint.expires <= Date.now() || options.excludedFiles?.has(hint.fileKey) ||
            (exact && !samePlaybackQuality(hint.result.quality, quality))) return null;
        return hint.result;
    };
    if (options.foregroundCache && !options.excludedFiles?.size) {
        const ready = known();
        if (ready && samePlaybackQuality(ready.quality, quality)) return ready;
    }
    const lookup = async ms => {
        const signal = AbortSignal.timeout(ms);
        const hit = await checkPlaybackCache(members, quality, exact, signal, options.excludedFiles);
        checkPlaybackStillCurrent(options);
        if (contextKey() !== context || settings.preferServerCache === false) {
            throw Object.assign(new Error('Cache selection superseded'), { name: 'AbortError' });
        }
        return signal.aborted ? { unavailable: true } : hit;
    };
    let hit;
    try {
        hit = await lookup(1200);
        if (hit?.unavailable && options.foregroundCache) {
            const fallback = known();
            if (fallback) return fallback;
            hit = await lookup(2200);
            if (hit?.unavailable) throw cacheLookupUnavailable();
        }
    } catch (error) {
        if (error?.status === 401 || error?.status === 403) completedPlaybackHints.clear();
        throw error;
    }
    if (hit?.unavailable) return null;
    const key = getPlaybackCacheFileKey(hit?.url, hit?.folder);
    const member = hit && members[hit.memberIndex];
    if (!hit?.exists || !key || !Number.isInteger(hit.memberIndex) || !member || options.excludedFiles?.has(key) ||
        !window.QualityManager.QUALITY_PRIORITY.includes(hit.quality) ||
        (settings.enableAutoSwitchSource === false && (hit.isCollision || member !== song)) ||
        (exact && !samePlaybackQuality(hit.quality, quality))) {
        completedPlaybackHints.delete(context);
        return null;
    }
    const result = {
        url: authorizeMediaUrl(hit.url), quality: hit.quality, sourceType: 'server_cache',
        folder: hit.folder, songInfo: member, switchedSource: member !== song, originalSource: song.source, verifiedPlaybackCache: true
    };
    if (owner) {
        if (completedPlaybackHints.size >= 24) completedPlaybackHints.delete(completedPlaybackHints.keys().next().value);
        completedPlaybackHints.set(context, { result, fileKey: key, expires: Date.now() + 30000 });
    }
    return result;
}

async function refreshPrefetchedCache(song, result, quality = result.quality, options = {}) {
    // Explicit library files do not need a lookup.
    if ((song.isLocal || song.url?.startsWith('/api/music/cache/file/') || song.url?.startsWith('/api/music/custom/file')) && song.url) return result;
    // A prefetched local result is a hint, not proof the same file still exists.
    const cached = await resolvePlaybackCache(song, quality, { ...options, resolvedSong: result.songInfo });
    if (cached) return { ...result, ...cached, sourceName: undefined, sourceId: undefined, hasMoreSources: false, triedPlatforms: undefined };
    if (result.sourceType === 'server_cache' ||
        (settings.preferServerCache === false && result.sourceType === 'openlist') ||
        (settings.enableAutoSwitchSource === false && result.switchedSource) ||
        (options.exactQuality && !samePlaybackQuality(result.quality, quality))) return null;
    return result;
}

// --- URL Fetching Logic (Unified Resolution) ---

/**
 * 统一的歌曲解析入口，支持播放和预读调用
 * 包含：本地/服务器缓存检查、在线解析、自动降级逻辑
 */
async function resolveSongUrl(song, quality, isSilent = false, isRetry = false, disableFallback = false, options = {}) {
    const triedCandidates = new Set();
    try {
        if (song._alternates?.length && window.SongMerge) {
            if (settings.preferServerCache !== false && !options.skipPlaybackCache && isRetry !== 'local_retry' && isRetry !== 'download') {
                const hit = await resolvePlaybackCache(song, options.cacheQuality || quality, {
                    ...options, exactQuality: options.exactCacheQuality ?? options.exactQuality ?? !!isRetry,
                });
                if (hit) return hit;
            }
            const candidates = await window.SongMerge.candidates(song, quality);
            let lastError = null;
            for (const candidate of candidates) {
                triedCandidates.add(candidate);
                const startedAt = Date.now();
                try {
                    const candidateQuality = window.SongMerge.requestQuality(candidate, quality);
                    const result = await fetchSongUrl(candidate, candidateQuality, isRetry, isSilent, { ...options, skipPlaybackCache: true });
                    if (result.errorMsg) throw new Error(result.errorMsg);
                    if (result.sourceType === 'normal') window.SongMerge.record(candidate.source, true, Date.now() - startedAt);
                    const triedPlatforms = [...new Set([...triedCandidates].map(member => member.source).filter(Boolean))];
                    return candidate === song ? { ...result, triedPlatforms } : { ...result, triedPlatforms, songInfo: candidate, switchedSource: true, originalSource: song.source };
                } catch (candidateError) {
                    if (candidateError.errorCode === 'NO_AVAILABLE_SOURCE' && candidates.length < 2) throw candidateError;
                    window.SongMerge.record(candidate.source, false, 0);
                    lastError = candidateError;
                }
            }
            throw lastError || new Error('No playable candidate');
        }
        const result = await fetchSongUrl(song, quality, isRetry, isSilent, options);
        if (result.errorMsg) throw new Error(result.errorMsg);
        return result;
    } catch (error) {
        if (triedCandidates.size) {
            error.triedPlatforms = [...new Set([...triedCandidates].map(candidate => candidate.source).filter(Boolean))];
        }
        if (disableFallback || error.code === 'CACHE_LOOKUP_UNAVAILABLE' || error.errorCode === 'NO_AVAILABLE_SOURCE' || error.name === 'AbortError' || error.status === 401 || error.status === 403) {
            throw error;
        }

        // 默认降级/换源的 fallback 逻辑 (用于预读或下载等不直接受播放器重试接管的场景)
        const isPlatformNotSupported = error.message && (
            error.message.includes('未找到支持') ||
            error.message.includes('not supported')
        );

        // 解析降级/换源优先级
        const order = (settings.playbackErrorPriority || 'platform,quality,next').split(',');
        const steps = [];
        for (const key of order) {
            if (key === 'quality' && !options.exactQuality && settings.enableAutoDegradeQuality !== false) {
                steps.push('degrade');
            } else if (key === 'platform' && settings.enableAutoSwitchSource !== false) {
                steps.push('switch_platform');
            }
        }

        const fallbackRetryMode = (isRetry === 'local_retry' || isRetry === 'download') ? isRetry : true;

        for (const step of steps) {
            if (step === 'degrade') {
                const nextQuality = isPlatformNotSupported ? null : window.QualityManager.getNextLowerQuality(quality, song);
                if (nextQuality) {
                    if (!isSilent) {
                        const fromName = window.QualityManager.getQualityDisplayName(quality);
                        const toName = window.QualityManager.getQualityDisplayName(nextQuality);
                        RecoveryToast.show(song, `从 ${fromName} 降级到 ${toName} 播放...`, {
                            triedPlatform: song.source,
                            quality: nextQuality,
                            status: 'trying'
                        });
                    }
                    return await resolveSongUrl(song, nextQuality, isSilent, fallbackRetryMode, false, { ...options, cacheQuality: nextQuality, exactCacheQuality: true, skipPlaybackCache: false });
                }
            } else if (step === 'switch_platform') {
                // Requested-quality filtering can leave lower-quality alternatives untried.
                const matches = await findOtherSourceMatches(song, isSilent, {
                    excludePlatforms: [...new Set([...triedCandidates].map(candidate => candidate.source))],
                });
                const untried = matches.filter(candidate => !triedCandidates.has(candidate));
                if (!untried.length) continue;
                if (!isSilent) {
                    console.log(`[AutoSource] 原始源解析失败，准备尝试全网匹配: ${song.name}`);
                    RecoveryToast.show(song, '原始源解析失败，正在全网搜索备选源...');
                }
                for (const matchedSong of untried) {
                    const targetPlatform = getSourceName(matchedSong.source);
                    if (!isSilent) {
                        RecoveryToast.show(matchedSong, `找到备选源，尝试从 [${targetPlatform}] 播放...`, {
                            triedPlatform: matchedSong.source,
                            status: 'trying'
                        });
                    }
                    const bestNextQuality = options.exactQuality ? quality : window.QualityManager.getBestQuality(matchedSong, settings.preferredQuality || 'flac');
                    let matchedResult;
                    try {
                        triedCandidates.add(matchedSong);
                        matchedResult = await fetchSongUrl(matchedSong, bestNextQuality, fallbackRetryMode, isSilent, { ...options, skipPlaybackCache: false });
                        if (matchedResult.errorMsg) throw new Error(matchedResult.errorMsg);
                    } catch (_) { continue; }
                    return {
                        ...matchedResult,
                        songInfo: matchedSong,
                        switchedSource: true,
                        originalSource: song.source
                    };
                }
            }
        }

        throw error;
    }
}

async function resolveDownloadSongUrl(song, quality, isSilent = true) {
    const tried = new Set();
    let lastError = null;

    const requestedQuality = quality || settings.preferredQuality || 'flac';
    const qualityPriority = window.QualityManager?.QUALITY_PRIORITY || ['flac', '320k', '128k'];
    const startIndex = qualityPriority.indexOf(requestedQuality);
    const qualitiesToTry = startIndex >= 0 ? qualityPriority.slice(startIndex) : [requestedQuality];

    const trySingle = async (candidateSong, targetQuality) => {
        const candidateId = candidateSong.id || candidateSong.songmid || candidateSong.songId || candidateSong.hash || candidateSong.copyrightId || candidateSong.mid || candidateSong.mediaMid || `${candidateSong.name || ''}_${candidateSong.singer || ''}_${candidateSong.interval || ''}`;
        const key = `${candidateSong.source || ''}_${candidateId}_${targetQuality}`;
        if (tried.has(key)) return null;
        tried.add(key);

        try {
            const result = await fetchSongUrl(candidateSong, targetQuality, 'download', isSilent);
            if (result.errorMsg) throw new Error(result.errorMsg);
            return result;
        } catch (err) {
            if (err.errorCode === 'NO_AVAILABLE_SOURCE') throw err;
            lastError = err;
            console.warn(`[DownloadResolve] 解析失败: ${candidateSong.name} via ${candidateSong.source} (${targetQuality})`, err);
            return null;
        }
    };

    // 0. 聚合搜索合并出来的歌曲：先在各平台的条目里按「有该音质、可解析、历史最快」的顺序找所请求音质
    if (song._alternates?.length) {
        for (const candidate of await window.SongMerge.candidates(song, requestedQuality)) {
            const mergedExact = await trySingle(candidate, window.SongMerge.requestQuality(candidate, requestedQuality));
            if (!mergedExact) continue;
            return candidate === song ? mergedExact : { ...mergedExact, songInfo: candidate, switchedSource: true, originalSource: song.source };
        }
    }

    // 1. 先在原平台尝试所请求音质
    const originalExact = await trySingle(song, requestedQuality);
    if (originalExact) return originalExact;

    // 2. 原平台没有该音质时，优先在备选源中寻找所请求音质（而非立即降级原源）
    let matches = [];
    if (settings.enableAutoSwitchSource !== false) {
        matches = await findOtherSourceMatches(song, isSilent, { ignoreSupportedFilter: true });
        for (const matchedSong of matches) {
            const matchedExact = await trySingle(matchedSong, requestedQuality);
            if (matchedExact) {
                return {
                    ...matchedExact,
                    songInfo: matchedSong,
                    switchedSource: true,
                    originalSource: song.source
                };
            }
        }
    }

    // 3. 所有候选源均无目标音质时，再按音质降级阶梯逐级尝试（原源与备选源共同兜底）
    if (window.QualityManager && settings.enableAutoDegradeQuality !== false) {
        for (const lowerQuality of qualitiesToTry.slice(1)) {
            const fallbackOriginal = await trySingle(song, lowerQuality);
            if (fallbackOriginal) return fallbackOriginal;

            for (const matchedSong of matches) {
                const fallbackMatched = await trySingle(matchedSong, lowerQuality);
                if (fallbackMatched) {
                    return {
                        ...fallbackMatched,
                        songInfo: matchedSong,
                        switchedSource: true,
                        originalSource: song.source
                    };
                }
            }
        }
    }

    throw lastError || new Error('未找到可下载的备选源');
}

function normalizeSongMatchText(value) {
    return String(value || '')
        .toLowerCase()
        .replace(/[（(].*?[）)]/g, '')
        .replace(/[\s·・,，.。!！?？:：;；'"‘’“”《》<>【】[\]()（）\-_/\\]/g, '');
}

function isSingerMatch(sourceSinger, targetSinger) {
    const sourceText = normalizeSongMatchText(sourceSinger);
    const targetText = normalizeSongMatchText(targetSinger);
    if (!targetText) return true;
    if (!sourceText) return false;
    if (sourceText.includes(targetText) || targetText.includes(sourceText)) return true;

    const splitSinger = value => String(value || '')
        .toLowerCase()
        .split(/[、,，/&／|;；]+/)
        .map(normalizeSongMatchText)
        .filter(Boolean);
    const sourceParts = splitSinger(sourceSinger);
    const targetParts = splitSinger(targetSinger);
    return sourceParts.some(sourcePart => targetParts.some(targetPart => sourcePart.includes(targetPart) || targetPart.includes(sourcePart)));
}

function getSongMatchScore(item, song) {
    const targetName = normalizeSongMatchText(song.name);
    const itemName = normalizeSongMatchText(item.name);
    if (!targetName || !itemName) return -1;
    if (!itemName.includes(targetName) && !targetName.includes(itemName)) return -1;

    if (!isSingerMatch(item.singer, song.singer)) return -1;

    const targetDuration = timeToSeconds(song.interval);
    const itemDuration = timeToSeconds(item.interval);
    let durationScore = 0;
    if (targetDuration > 0 && itemDuration > 0) {
        const durationDiff = Math.abs(targetDuration - itemDuration);
        if (durationDiff > 8) return -1;
        durationScore = 8 - durationDiff;
    }

    let nameScore = 0;
    if (itemName === targetName) nameScore = 20;
    else if (itemName.includes(targetName) || targetName.includes(itemName)) nameScore = 10;

    const sameAlbum = item.albumName && song.albumName && normalizeSongMatchText(item.albumName) === normalizeSongMatchText(song.albumName);
    return nameScore + durationScore + (sameAlbum ? 3 : 0);
}

function getSongDurationDiff(item, song) {
    const targetDuration = timeToSeconds(song.interval);
    const itemDuration = timeToSeconds(item.interval);
    if (targetDuration <= 0 || itemDuration <= 0) return null;
    return Math.abs(targetDuration - itemDuration);
}

/**
 * 跨平台寻找相同歌曲的匹配逻辑
 * 基本规则：歌名+歌手+时长匹配
 */
async function findOtherSourceMatch(song, isSilent = false) {
    const matches = await findOtherSourceMatches(song, isSilent);
    return matches[0] || null;
}

async function findOtherSourceMatches(song, isSilent = false, options = {}) {
    const excluded = new Set(options.excludePlatforms || []);
    // Keep known untried members fast; only search other platforms once exhausted.
    if (Array.isArray(song._alternates) && song._alternates.length) {
        const remaining = [song, ...song._alternates].filter(member => !excluded.has(member.source));
        if (remaining.length) return remaining;
    }
    if (!song.name || !song.singer) return [];

    try {
        // 1. 获取当前自定义源支持解析的平台（支持的平台）
        const list = await fetchCustomSources();
        let supportedPlatforms = null;
        if (Array.isArray(list)) {
            supportedPlatforms = new Set();
            list.forEach(src => {
                if (src.enabled && src.status === 'success' && Array.isArray(src.supportedSources)) {
                    src.supportedSources.forEach(platform => {
                        if (!(src.disabledSources || []).includes(platform)) supportedPlatforms.add(platform);
                    });
                }
            });
        }

        // 2. 切换到和当前不同源，并且根据优先级排列 (网易、QQ、酷我、酷狗、咪咕)
        const baseOrder = ['wy', 'tx', 'kw', 'kg', 'mg'];
        const searchSourcesOrdered = baseOrder.filter(s => s !== song.source && !excluded.has(s));

        // 3. 过滤出自定义源支持解析的平台
        let searchSources = searchSourcesOrdered;
        if (supportedPlatforms && !options.ignoreSupportedFilter) {
            searchSources = searchSourcesOrdered.filter(s => supportedPlatforms.has(s));
        }

        // 4. 如果发现没有其他支持的平台可供切换
        if (searchSources.length === 0) {
            console.log(`[AutoSource] 换源跳过：没有其他自定义源支持的平台。当前源: ${song.source}`);
            if (!isSilent) showError('未找到自定义源下支持的平台下的对应歌曲');
            return [];
        }

        const query = `${song.name} ${song.singer}`;
        const headers = { 'Content-Type': 'application/json' };
        Object.assign(headers, getUserAuthHeaders());

        if (!isSilent) showInfo('正在自动尝试换源匹配...');

        const searchPromises = searchSources.map(s =>
            fetch(`${API_BASE}/search?name=${encodeURIComponent(query)}&source=${s}&page=1&limit=20`, { headers })
                .then(res => res.json())
                .then(data => (data.list || []).map(item => ({ ...item, source: s })))
                .catch(() => [])
        );

        const allResults = await Promise.all(searchPromises);
        const flatResults = allResults.flat();

        if (flatResults.length === 0) return [];

        const matches = [];

        // 匹配算法
        for (const item of flatResults) {
            const score = getSongMatchScore(item, song);
            if (score < 0) continue;

            const durationDiff = getSongDurationDiff(item, song);
            console.log(`[AutoSource] 匹配成功: ${item.name} via ${item.source} (score: ${score}, 时长误差: ${durationDiff === null ? '未知' : `${durationDiff}s`})`);
            matches.push({ ...item, _matchScore: score });
        }

        if (matches.length === 0) {
            console.log(`[AutoSource] 未找到合适的匹配结果 (Total searched: ${flatResults.length})`);
        }
        return matches.sort((a, b) => (b._matchScore || 0) - (a._matchScore || 0));
    } catch (e) {
        console.warn('[AutoSource] 匹配逻辑执行出错:', e);
        return [];
    }
}

/**
 * 辅助：将 mm:ss 转换为秒数
 */
function timeToSeconds(timeStr) {
    if (!timeStr || !timeStr.includes(':')) return 0;
    const parts = timeStr.split(':');
    if (parts.length === 2) {
        return parseInt(parts[0]) * 60 + parseInt(parts[1]);
    }
    return 0;
}

/**
 * 辅助：获取源名称
 */
function getSourceName(source) {
    const names = { kw: '酷我', kg: '酷狗', tx: 'QQ', wy: '网易', mg: '咪咕' };
    return names[source] || source.toUpperCase();
}

/**
 * 统一应用代理逻辑，处理 HTTPS 环境下的 HTTP 链接及跨域限制 (CORS) 问题
 * 增强：开启自动代理后，通过探测链接可用性（包括跨域兼容性）来自动决定是否启用服务器代理
 */
function authorizeMediaUrl(url) {
    if (!url) return url;
    let parsed;
    try { parsed = new URL(url, window.location.href); } catch { return ''; }
    if (parsed.origin !== window.location.origin || !parsed.pathname.startsWith('/api/music/')) return url;
    // Native media and downloads use the same-origin HttpOnly session cookie.
    parsed.searchParams.delete('token');
    return parsed.pathname + parsed.search + parsed.hash;
}
window.authorizeMediaUrl = authorizeMediaUrl;

async function applyAutoProxy(url, song) {
    if (!url) return authorizeMediaUrl(url);

    // 已经过代理或为本地路径的无需处理
    if (url.startsWith('/api/music/download') || url.startsWith('/') || url.includes(window.location.host)) {
        return authorizeMediaUrl(url);
    }

    // 优先级 1：如果手动开启了“播放音乐代理”，则无条件走代理 (用于解决 IP 封锁或跨域限制)
    if (settings.enableProxyPlayback) {
        console.log(`[Proxy] Forced proxy enabled for: ${song.name}`);
        // 如果同时启用了自定义代理，优先使用（客户端直接请求，不经服务器中转）
        if (settings.enableCustomProxy && settings.customProxyUrl) {
            const proxyUrl = settings.customProxyUrl.replace('{url}', url);
            console.log(`[Proxy] Custom proxy applied (forced): ${song.name} -> ${proxyUrl}`);
            return proxyUrl;
        }
        const filename = `${song.singer} - ${song.name}.mp3`;
        return authorizeMediaUrl(`/api/music/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(filename)}&inline=1`);
    }

    const isHttpsEnv = window.location.protocol === 'https:';
    const isHttpLink = url.startsWith('http://');

    // 优先级 2：自动检测并处理跨域风险 (CORS) 或 混合内容 (Mixed Content)
    if (settings.enableAutoProxy) {
        // 探测流程：检测该 URL 是否能被当前浏览器直接访问
        // 如果是 HTTPS 环境下的 HTTP 链接，先尝试升级 https 探测，否则直接探测原链接
        const probeUrl = (isHttpsEnv && isHttpLink) ? url.replace('http://', 'https://') : url;

        console.log(`[Proxy] Auto-proxy evaluating (CORS/Safety probe): ${song.name}`);

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2000); // 2秒探测超时
        try {
            // 如果此处 fetch 报错（如 CORS policy block），则会进入 catch
            const response = await fetch(probeUrl, {
                method: 'GET',
                headers: { 'Range': 'bytes=0-1' }, // 轻量探测
                signal: controller.signal
            });
            response.body?.cancel()?.catch(() => { });

            if (response.ok) {
                console.log(`[Proxy] Probe Success (Direct Play): ${song.name} via ${probeUrl}`);
                return probeUrl;
            }
        } catch (e) {
            // 探测失败：可能是跨域拦截、证书错误、或者源不支持 HTTPS
            console.warn(`[Proxy] Probe failed (CORS risk or unreachable), falling back to server proxy: ${song.name}`, e.message);
        } finally {
            clearTimeout(timeoutId);
        }

        // 回退逻辑：探测失败后根据设置启用自定义代理或服务器代理
        if (settings.enableCustomProxy && settings.customProxyUrl) {
            const proxyUrl = settings.customProxyUrl.replace('{url}', url);
            console.log(`[Proxy] Custom proxy fallback: ${song.name} -> ${proxyUrl}`);
            return proxyUrl;
        }

        console.log(`[Proxy] Server proxy fallback: ${song.name}`);
        const filename = `${song.singer} - ${song.name}.mp3`;
        return authorizeMediaUrl(`/api/music/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(filename)}&inline=1`);
    }

    return authorizeMediaUrl(url);
}

function addPlaybackCapture(url, originalUrl, offer) {
    if (!/^[a-f0-9]{32}$/.test(offer || '') || !url.startsWith('/api/music/download?')) return null;
    const relay = new URL(url, window.location.href);
    if (relay.searchParams.get('inline') !== '1' || relay.searchParams.get('url') !== originalUrl) return null;
    relay.searchParams.set('capture', offer);
    return relay.pathname + relay.search;
}

async function fetchSongUrl(song, quality, isRetry = false, isSilent = false, options = {}) {
    checkPlaybackStillCurrent(options);
    const cleanedSong = cleanSongData(song);
    const cacheKey = `lx_url_${cleanedSong.id}_${quality}`;

    // 0. 本地文件/带有本地播放 URL 的歌曲：直接播放本地文件，无需走在线 API 解析
    const isCustomUrl = !!song.url?.startsWith('/api/music/custom/file');
    const isLocalOnly = song.source === 'local' || song.source === 'custom' || song._isCustomDir || song.folder === 'custom' || isCustomUrl ||
        (song.isLocal && !['wy', 'tx', 'kw', 'kg', 'mg', 'bd'].includes(song.source));
    if ((song.isLocal || song.url?.startsWith('/api/music/cache/file/') || isCustomUrl) && song.url && (!isRetry || isLocalOnly)) {
        console.log(`[Cache] Direct Local File Hit: ${song.name}`);
        let localUrl = await applyAutoProxy(song.url, song);
        checkPlaybackStillCurrent(options);
        const localFolder = (song._isCustomDir || song.folder === 'custom' || isCustomUrl || /folder=custom/.test(song.url))
            ? 'custom'
            : ((/folder=music/.test(song.url) || song.folder === 'music') ? 'music' : 'cache');
        const actualQuality = song.quality || quality;
        return { url: localUrl, sourceType: 'server_cache', quality: actualQuality, folder: localFolder };
    }

    const shouldBypassServerCache = isRetry === 'local_retry' || isRetry === 'download';

    if (settings.preferServerCache !== false && !shouldBypassServerCache && !options.skipPlaybackCache) {
        const hit = await resolvePlaybackCache(song, options.cacheQuality || quality, {
            ...options, exactQuality: options.exactCacheQuality ?? options.exactQuality ?? !!isRetry,
        });
        if (hit) return hit;
    }

    // OpenList remains an optional remote fallback, never part of local selection.
    if (settings.preferServerCache !== false && !isRetry) {
        const cached = await checkServerCache(cleanedSong, quality, !!options.exactQuality, true, options.signal);
        checkPlaybackStillCurrent(options);
        if (cached.exists && !cached.isCollision && cached.origin === 'openlist' && cached.url) {
            const openlistUrl = await applyAutoProxy(cached.url, song);
            checkPlaybackStillCurrent(options);
            return {
                url: openlistUrl, sourceType: 'openlist',
                quality: cached.quality || quality, folder: cached.folder
            };
        }
    }

    const allowLinkCache = !isRetry && settings.enableSongUrlCache !== false;
    if (allowLinkCache) {
        let cachedUrl = localStorage.getItem(cacheKey);
        if (cachedUrl) {
            console.log(`[Cache] Link Hit: ${cleanedSong.name} (${quality})`);
            // 核心修复：命中本地缓存时也必须应用代理逻辑，否则 HTTPS 下无法播放 HTTP 缓存链接
            cachedUrl = await applyAutoProxy(cachedUrl, song);
            checkPlaybackStillCurrent(options);
            return { url: cachedUrl, sourceType: 'cache', quality };
        }
    }

    const reqId = Math.random().toString(36).slice(2) + Date.now().toString(36);
    let progressEs = null;
    try {
        progressEs = new EventSource(`/api/music/progress?reqId=${reqId}`);
        progressEs.onmessage = (e) => {
            if (isSilent || options.isCurrent?.() === false) return;
            try {
                const attempt = JSON.parse(e.data);
                const songNamePrefix = attempt.name || song.name || '';
                const msg = `[${songNamePrefix}] ${attempt.message || (attempt.status === 'success' ? '解析成功' : '解析失败')}`;

                // 若处于换源试错常驻提示中，将进度同步至常驻卡片，避免底层露出绿色普通 Toast
                if (typeof RecoveryToast !== 'undefined' && RecoveryToast.isActive()) {
                    const sourceName = attempt.sourceName || attempt.name;
                    if (sourceName && sourceName !== song.name) {
                        RecoveryToast.show(song, `[${sourceName}] ${attempt.status === 'success' ? '解析成功' : '尝试失败'}...`, {
                            triedPlatform: sourceName,
                            quality: quality,
                            status: attempt.status === 'success' ? 'success' : (attempt.status === 'fail' ? 'failed' : 'trying')
                        });
                    } else if (attempt.status === 'success') {
                        RecoveryToast.updateStatusText(`[${sourceName || '备选源'}] 解析成功，准备播放...`);
                    } else if (attempt.status === 'fail') {
                        RecoveryToast.updateStatusText(`[${sourceName || '备选源'}] 解析失败`);
                    }
                    return;
                }

                if (attempt.status === 'success') showSuccess(msg);
                else showError(msg);
            } catch (_) { }
        };
    } catch (_) { }

    const headers = { 'Content-Type': 'application/json' };
    // 携带认证信息 (Token 或密码)
    Object.assign(headers, getUserAuthHeaders());
    headers['x-req-id'] = reqId;

    // [Fix] 给予 SSE 连接极短的建连时间，确保并发请求下后端能优先捕获到 SSE 客户端
    await new Promise(r => setTimeout(r, 50));

    try {
        checkPlaybackStillCurrent(options);
        const currentPlatform = song.source;
        let excludeApiSources = options?.excludeApiSources;
        if (!excludeApiSources && currentRecoveryState && currentRecoveryState.currentSong?.source === currentPlatform) {
            excludeApiSources = currentRecoveryState.triedApiSourcesByPlatform?.[currentPlatform] || [];
        }

        const requestReadThrough = options.requestReadThrough === true && !!headers['x-user-name'] &&
            settings.enableServerCache === true && !settings.enableOnlyDownloadMode &&
            (settings.enableProxyPlayback || settings.enableAutoProxy) && !(settings.enableCustomProxy && settings.customProxyUrl);
        const request = {
            method: 'POST',
            headers,
            ...(options.signal && { signal: options.signal }),
            body: JSON.stringify({
                songInfo: song,
                quality,
                ...(requestReadThrough && { requestReadThrough }),
                enableAutoSwitchApiSource: settings.enableAutoSwitchApiSource !== false,
                excludeApiSources: Array.isArray(excludeApiSources) ? excludeApiSources : []
            })
        };
        let res = await fetch(`${API_BASE}/url`, request);
        checkPlaybackStillCurrent(options);
        if (res.status === 401 && await ensureUserAuthToken({ force: true })) {
            checkPlaybackStillCurrent(options);
            const renewed = getUserAuthHeaders();
            if (renewed['x-user-name'] !== headers['x-user-name']) {
                throw Object.assign(new Error('Playback account changed'), { name: 'AbortError' });
            }
            res = await fetch(`${API_BASE}/url`, { ...request, headers: { ...headers, ...renewed } });
        }

        if (!res.ok) {
            let errorMsg = `HTTP ${res.status}`;
            let result = {};
            try {
                result = await res.json();
                if (result.error) errorMsg = result.error;
            } catch (e) { }
            throw { message: errorMsg, status: res.status, errorCode: result.errorCode, attempts: result.attempts };
        }

        const result = await res.json();
        if (result.url) {
            // 使用异步统一代理函数
            const relay = await applyAutoProxy(result.url, song);
            checkPlaybackStillCurrent(options);
            if (getUserAuthHeaders()['x-user-name'] !== headers['x-user-name']) {
                throw Object.assign(new Error('Playback account changed'), { name: 'AbortError' });
            }
            const captureUrl = requestReadThrough ? addPlaybackCapture(relay, result.url, result.readThrough) : null;
            const finalUrl = captureUrl || relay;

            // Never persist a short-lived capture offer or start its duplicate download.
            if (!captureUrl && settings.enableSongUrlCache !== false) {
                try {
                    localStorage.setItem(cacheKey, finalUrl);
                    updateStorageStatsUI();
                } catch (e) { }
            }
            if (!captureUrl && settings.enableServerCache && isRetry !== 'download' && !finalUrl.includes('/api/music/cache/file/')) {
                // [Fix] 传递原始 result.url 而非经过 applyAutoProxy 处理后的相对代理路径，
                // 否则后端下载器会因无法识别相对路径而报 ERR_INVALID_URL 错误。
                triggerServerCache(song, result.url, quality);
            }
            console.log(`[Resolve] Online Success: ${song.name} via ${result.sourceName || 'Unknown'}`);
            return {
                url: finalUrl,
                ...(captureUrl && { relayUrl: relay }),
                sourceType: 'normal',
                quality: result.type || quality,
                sourceName: result.sourceName,
                sourceId: result.sourceId,
                hasMoreSources: !!result.hasMoreSources,
                requestedSource: result.requestedSource || song.source,
                downloadSource: result.downloadSource || song.source,
                songInfo: song,
                errorMsg: result.errorMsg
            };
        }
        throw new Error('服务器未返回播放链接');
    } finally {
        if (progressEs) { progressEs.close(); progressEs = null; }
    }
}

function syncPlaybackQueueTrackers() {
    if (!Array.isArray(currentPlaylist) || currentPlaylist.length === 0) {
        queuedNextSongs = [];
        randomPlayedSongs.clear();
        randomPlayHistory = [];
        return;
    }
    const activeSet = new Set(currentPlaylist);
    queuedNextSongs = queuedNextSongs.filter(item => activeSet.has(item));
    for (const item of [...randomPlayedSongs]) {
        if (!activeSet.has(item)) randomPlayedSongs.delete(item);
    }
    randomPlayHistory = randomPlayHistory.filter(item => activeSet.has(item));
}

function resetRandomPlayState() {
    randomPlayedSongs.clear();
    randomPlayHistory = [];
    if (Array.isArray(currentPlaylist) && currentIndex >= 0 && currentIndex < currentPlaylist.length) {
        const currentSong = currentPlaylist[currentIndex];
        if (currentSong) randomPlayedSongs.add(currentSong);
    }
}

function recordSongPlayed(song) {
    if (!song) return;
    const queuedIdx = queuedNextSongs.indexOf(song);
    if (queuedIdx !== -1) {
        queuedNextSongs.splice(queuedIdx, 1);
    }
    if (playMode === 'random' && Array.isArray(currentPlaylist) && currentPlaylist.includes(song)) {
        if (randomPlayHistory[randomPlayHistory.length - 1] !== song) {
            randomPlayHistory.push(song);
        }
        randomPlayedSongs.add(song);
    }
}

function getQueuedNextIndex() {
    if (!Array.isArray(currentPlaylist) || currentPlaylist.length === 0 || queuedNextSongs.length === 0) {
        return -1;
    }
    const currentSong = currentIndex >= 0 ? currentPlaylist[currentIndex] : null;
    while (queuedNextSongs.length > 0) {
        const target = queuedNextSongs[0];
        const idx = currentPlaylist.indexOf(target);
        if (idx === -1 || (currentPlaylist.length > 1 && idx === currentIndex && target === currentSong)) {
            queuedNextSongs.shift();
            continue;
        }
        return idx;
    }
    return -1;
}

function getNextIndex() {
    if (!currentPlaylist || currentPlaylist.length === 0) return -1;

    // 显式「下一首播放」插队在所有播放模式下都优先于常规切歌逻辑
    const queuedNextIdx = getQueuedNextIndex();
    if (queuedNextIdx !== -1) {
        return queuedNextIdx;
    }

    // [Random Prefetch Fix] 如果处于随机播放模式，且已有预选内容，优先返回预选
    if (playMode === 'random' && preSelectedNextIndex !== null) {
        if (preSelectedNextIndex >= 0 && preSelectedNextIndex < currentPlaylist.length) {
            const candidate = currentPlaylist[preSelectedNextIndex];
            if (currentPlaylist.length === 1 || (preSelectedNextIndex !== currentIndex && !randomPlayedSongs.has(candidate))) {
                return preSelectedNextIndex;
            }
        }
        preSelectedNextIndex = null; // 重置失效索引
    }

    let nextIndex;
    switch (playMode) {
        case 'single':
            nextIndex = currentIndex;
            break;
        case 'random':
            if (currentPlaylist.length === 1) {
                nextIndex = 0;
            } else {
                let candidates = [];
                for (let i = 0; i < currentPlaylist.length; i++) {
                    if (i !== currentIndex && !randomPlayedSongs.has(currentPlaylist[i])) {
                        candidates.push(i);
                    }
                }
                if (candidates.length === 0) {
                    randomPlayedSongs.clear();
                    if (currentIndex >= 0 && currentIndex < currentPlaylist.length && currentPlaylist[currentIndex]) {
                        randomPlayedSongs.add(currentPlaylist[currentIndex]);
                    }
                    for (let i = 0; i < currentPlaylist.length; i++) {
                        if (i !== currentIndex) candidates.push(i);
                    }
                }
                nextIndex = candidates[Math.floor(Math.random() * candidates.length)];
            }
            break;
        case 'order':
            nextIndex = currentIndex + 1;
            if (nextIndex >= currentPlaylist.length) return -1;
            break;
        case 'list':
        default:
            nextIndex = currentIndex + 1;
            if (nextIndex >= currentPlaylist.length) nextIndex = 0;
            break;
    }
    return nextIndex;
}

// Prefetch next song helper (Recursive Discovery)
async function prefetchNextSong(startFromIndex = null, depth = 0, generation = null) {
    if (settings.enablePreloader === false || depth > 5) return;
    if (generation === null) {
        prefetchManager.stop();
        generation = prefetchManager.generation;
    }
    if (generation !== prefetchManager.generation) return;
    const playlist = currentPlaylist.slice();
    const originIndex = currentIndex;
    const originMode = playMode;
    const isCurrent = () => settings.enablePreloader !== false &&
        generation === prefetchManager.generation && originIndex === currentIndex && originMode === playMode &&
        playlist.length === currentPlaylist.length && playlist.every((song, index) => song === currentPlaylist[index]);

    let targetIndex = startFromIndex;
    if (targetIndex === null) {
        targetIndex = getNextIndex();
        // [Random Prefetch Fix] 如果是随机模式，且尚未有预选结果，将本次生成的索引存入预选
        if (playMode === 'random' && preSelectedNextIndex === null) {
            preSelectedNextIndex = targetIndex;
        }
    }
    if (targetIndex === -1 || targetIndex === currentIndex) return;

    const nextSong = currentPlaylist[targetIndex];
    if (!nextSong) return;

    try {
        const targetQual = window.QualityManager.getBestQuality(nextSong, settings.preferredQuality || 'flac');
        const canCommit = () => isCurrent() && targetQual === window.QualityManager.getBestQuality(nextSong, settings.preferredQuality || 'flac');

        // 1. 检查内存缓存
        let result = prefetchManager.get(nextSong, targetQual);
        if (result) {
            const alive = await probeUrl(result.url);
            if (!canCommit()) return;
            if (alive) {
                prefetchManager.set(nextSong, targetQual, result);
                return;
            }
            prefetchManager.invalidate(nextSong, targetQual, result);
        }

        // 2. 复用统一解析逻辑 (resolveSongUrl)，且开启静默模式
        const exactQuality = settings.enableAutoDegradeQuality === false;
        const cacheOptions = {
            isCurrent: canCommit, exactQuality,
            cacheQuality: exactQuality ? targetQual : settings.preferredQuality || targetQual
        };
        result = await resolveSongUrl(nextSong, targetQual, true, false, false, cacheOptions);
        if (!canCommit()) return;

        // 3. 探活获取到的链接
        const alive = await probeUrl(result.url);
        if (!canCommit()) return;
        if (!alive) {
            localStorage.removeItem(`lx_url_${cleanSongData(nextSong).id}_${targetQual}`);
            result = await resolveSongUrl(nextSong, targetQual, true, true, false, { ...cacheOptions, skipPlaybackCache: true });
            if (!canCommit()) return;
        }

        prefetchManager.set(nextSong, targetQual, result);
        const sourceDesc = getSourceTypeText(result.sourceType, result.folder);
        console.log(`[Prefetch] Readied: ${nextSong.name} (${result.quality} / ${sourceDesc})`);

    } catch (e) {
        if (!isCurrent()) return;
        // 预读失败可能只是临时断网，不能据此让前台播放永久跳过这首歌。
        console.warn(`[Prefetch] Could not preload [${nextSong.name}]:`, e.message);
        if (e.errorCode === 'NO_AVAILABLE_SOURCE' || e.name === 'AbortError' || e.status === 401 || e.status === 403) return;

        // 递归探测
        const followingIndex = (targetIndex + 1) >= currentPlaylist.length ? 0 : targetIndex + 1;
        if (followingIndex !== currentIndex) {
            return prefetchNextSong(followingIndex, depth + 1, generation);
        }
    }
}

// --- Server Cache Helpers ---
async function checkServerCache(song, quality, exactQuality = false, includeOpenlist = false, signal = undefined) {
    try {
        const params = new URLSearchParams({
            name: song.name,
            singer: song.singer,
            source: song.source,
            songmid: song.songmid || (song.meta && (song.meta.songmid || song.meta.songId)) || '',
            songId: song.songId || (song.meta && song.meta.songId) || song.id,
            quality: quality || '',
            includeOpenlist: includeOpenlist ? '1' : '0',
            openlistOnly: includeOpenlist ? '1' : '0'
        });
        // 时长用于在同名的缓存记录里挑出同一版
        if (song.interval) params.append('interval', song.interval);
        if (exactQuality) params.append('exactQuality', '1');
        const headers = {};
        Object.assign(headers, getUserAuthHeaders());

        const res = await fetch(`/api/music/cache/check?${params}`, { headers, signal });
        if (res.ok) {
            const data = await res.json();
            return data; // 返回完整数据对象，包含 exists, isCollision, url 等
        }
    } catch (e) {
        if (e?.name !== 'AbortError' && !signal?.aborted) {
            console.error('[ServerCache] Check failed:', e);
        }
    }
    return { exists: false };
}

/**
 * 管理员权限验证通用处理逻辑
 * 如果检测到 403 错误，弹出密码输入框并保存密码后重试
 */
async function handleAdminAuth(message) {
    const pass = await showInput('管理员身份验证', message, {
        placeholder: '请输入后台管理密码',
        inputType: 'password'
    });
    if (pass) {
        try {
            const response = await fetch('/api/admin/verify', {
                method: 'POST',
                headers: { 'x-frontend-auth': pass }
            });

            if (response.ok) {
                localStorage.setItem('lx_admin_password', pass);
                updateAdminUI(); // 更新 UI 状态
                return true;
            } else {
                const result = await response.json();
                showError(result.error || '密码验证失败');
                return false;
            }
        } catch (err) {
            console.error('Admin verification error:', err);
            showError('服务器验证出错，请稍后重试');
            return false;
        }
    }
    return false;
}
window.handleAdminAuth = handleAdminAuth;

/**
 * 如果当前正在操作 _open 公开用户数据，且未登录管理员，则弹出登录设置并返回 false。
 * 已登录管理员返回 true，允许继续操作。
 */
async function requireAdminForOpenWrite(action) {
    const isOpen = currentListData?.username === '_open' || window.isViewingPublicFavorites;
    if (!isOpen) return true; // 不是 _open 数据，无需验证
    if (localStorage.getItem('lx_admin_password')) return true; // 已登录管理员
    // 弹出管理员登录弹窗
    const authorized = await handleAdminAuth(`该操作需要管理员权限：${action || '修改公开内容'}`);
    return authorized;
}
window.requireAdminForOpenWrite = requireAdminForOpenWrite;

// 管理员登录处理
async function handleAdminLogin() {
    const authorized = await handleAdminAuth('请输入管理员密码进行登录验证');
    if (authorized) {
        showSuccess('管理员已登录');
        updateAdminUI();
        syncSettingsUI();
        if (typeof renderCustomSources === 'function') renderCustomSources();

        // 未登录用户账号时：管理员应载入 _open 公开列表并对其操作
        if (!isUserLoggedIn()) {
            const loaded = await fetchPublicListData();
            if (loaded) {
                await loadLibraryData();
            }
        }
        if (typeof window.LocalMusicManager?.fetchData === 'function') {
            window.LocalMusicManager.fetchData(true);
        }
        // 已登录用户账号时：不改变当前展示列表，管理员密码仅用于操作授权
    }
}
window.handleAdminLogin = handleAdminLogin;

// 管理员退出登录处理
async function handleAdminLogout() {
    if (!(await showSelect('管理员登出', '确定要退出管理员身份吗？'))) return;
    localStorage.removeItem('lx_admin_password');
    updateAdminUI();
    syncSettingsUI();

    // [核心新增] 如果当前使用的是 _open 公共列表，登出管理员后锁定列表显示
    if (window.lx_config?.['user.enablePublicFavorites'] && (!userToken || !localStorage.getItem('lx_sync_user'))) {
        const enablePublicNonAdminAccess = !!window.lx_config?.['user.enablePublicNonAdminAccess'];
        if (!enablePublicNonAdminAccess) {
            currentListData = null;
            window.currentListData = null;
            if (typeof renderMyLists === 'function') {
                renderMyLists(null);
            }
        } else {
            fetchPublicListData();
        }
    }
    if (typeof window.LocalMusicManager?.fetchData === 'function') {
        window.LocalMusicManager.fetchData(true);
    }

    showSuccess('管理员已登出');
}
window.handleAdminLogout = handleAdminLogout;

// 更新管理员相关 UI 元素
function updateAdminUI() {
    const isAdmin = !!localStorage.getItem('lx_admin_password');
    const isPublic = !currentListData?.username || currentListData?.username === 'default';

    // 自定义源部分的标签和按钮
    const adminTag = document.getElementById('settings-admin-tag');
    const loginBtn = document.getElementById('btn-admin-login');
    const logoutBtn = document.getElementById('btn-admin-logout');
    const scopeTag = document.getElementById('settings-source-scope-tag');

    if (adminTag) adminTag.classList.toggle('hidden', !isAdmin);
    if (logoutBtn) logoutBtn.classList.toggle('hidden', !isAdmin);
    if (loginBtn) {
        // 只要未登录管理员，就显示「管理员登录」按钮
        loginBtn.classList.toggle('hidden', isAdmin);
    }
    const manageBtn = document.getElementById('btn-custom-source-manage');
    if (manageBtn) {
        const isPublicRestrictionEnabled = !!window.lx_config?.['user.enablePublicRestriction'];
        const isUser = !!userToken;
        // 如果开启了公开限制，且既不是管理员也不是登录用户，则隐藏管理入口（或之后显示锁定界面）
        // 这里根据用户要求，只要登录了就不隐藏
        const isRestricted = isPublicRestrictionEnabled && !isAdmin && !isUser;
        manageBtn.classList.toggle('hidden', isRestricted);
    }
    if (scopeTag) {
        scopeTag.classList.toggle('hidden', !isPublic);
    }

    // [新增] 处于登录/同步状态时，将相关输入框和连接按钮变灰防止重复操作
    const isLocalLoggedIn = !!userToken && !isPublic;
    const isRemoteConnected = (window.SyncManager && window.SyncManager.mode === 'remote' && window.SyncManager.client?.isConnected) ||
        (window.currentRemoteOverwriteClient && window.currentRemoteOverwriteClient.isConnected);

    // 情况 A: 本地登录框 - 只要本地已登录，就禁用本地输入框和登录按钮 (必须要先退出登录才能换号)
    const loginInputIds = ['sync-local-user', 'sync-local-pass'];
    loginInputIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.disabled = isLocalLoggedIn;
            if (isLocalLoggedIn) {
                el.classList.add('opacity-40', 'cursor-not-allowed', 'grayscale');
                el.parentElement?.classList.add('pointer-events-none');
            } else {
                el.classList.remove('opacity-40', 'cursor-not-allowed', 'grayscale');
                el.parentElement?.classList.remove('pointer-events-none');
            }
        }
    });

    const localLoginBtn = document.querySelector('#sync-form-local button');
    if (localLoginBtn) {
        localLoginBtn.disabled = isLocalLoggedIn;
        if (isLocalLoggedIn) localLoginBtn.classList.add('opacity-30', 'pointer-events-none', 'grayscale');
        else localLoginBtn.classList.remove('opacity-30', 'pointer-events-none', 'grayscale');
    }

    const disableMainRemote = isRemoteConnected || isLocalLoggedIn;
    ['sync-remote-url', 'sync-remote-code'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.disabled = disableMainRemote;
            if (disableMainRemote) {
                el.classList.add('opacity-40', 'cursor-not-allowed', 'grayscale');
                el.parentElement?.classList.add('pointer-events-none');
            } else {
                el.classList.remove('opacity-40', 'cursor-not-allowed', 'grayscale');
                el.parentElement?.classList.remove('pointer-events-none');
            }
        }
    });

    // 2. 弹窗内的远程同步输入框：在远程已连接或开启了客户端模式时锁定输入
    const disableModalInputs = isRemoteConnected || settings.enableClientModeSync;
    const modalInputIds = ['remote-overwrite-url', 'remote-overwrite-code'];
    modalInputIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.disabled = disableModalInputs;
            if (disableModalInputs) {
                el.classList.add('opacity-40', 'cursor-not-allowed', 'grayscale');
                el.parentElement?.classList.add('pointer-events-none');
            } else {
                el.classList.remove('opacity-40', 'cursor-not-allowed', 'grayscale');
                el.parentElement?.classList.remove('pointer-events-none');
            }
        }
    });

    // 客户端模式勾选框本身：只要当前没有处于活动连接传输中，用户就可以随时勾选或取消勾选
    const clientModeToggle = document.getElementById('setting-client-mode-sync');
    if (clientModeToggle) {
        clientModeToggle.disabled = isRemoteConnected;
        if (isRemoteConnected) {
            clientModeToggle.classList.add('opacity-40', 'cursor-not-allowed', 'grayscale');
            clientModeToggle.parentElement?.classList.add('pointer-events-none');
        } else {
            clientModeToggle.classList.remove('opacity-40', 'cursor-not-allowed', 'grayscale');
            clientModeToggle.parentElement?.classList.remove('pointer-events-none');
        }
    }


    const modeBtnIds = ['btn-mode-local', 'btn-mode-remote'];
    modeBtnIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            if (isLocalLoggedIn || isRemoteConnected) {
                el.style.opacity = '0.5';
                el.style.pointerEvents = 'none';
                el.classList.add('grayscale');
            } else {
                el.style.opacity = '1';
                el.style.pointerEvents = 'auto';
                el.classList.remove('grayscale');
            }
        }
    });

    // 3. 处理操作按钮的禁用状态 (分为主界面按钮和弹窗按钮)
    const mainActionButtons = [
        document.querySelector('#sync-remote-step1 button'),
        document.querySelector('#sync-remote-step2 button')
    ];
    mainActionButtons.forEach(btn => {
        if (btn) {
            btn.disabled = disableMainRemote;
            if (disableMainRemote) btn.classList.add('opacity-30', 'pointer-events-none', 'grayscale');
            else btn.classList.remove('opacity-30', 'pointer-events-none', 'grayscale');
        }
    });

    const modalActionButtons = [
        document.querySelector('#remote-overwrite-step1 button'),
        document.querySelector('button[onclick^="handleRemoteOverwriteConnect"]')
    ];
    modalActionButtons.forEach(btn => {
        if (btn) {
            btn.disabled = disableModalInputs;
            if (disableModalInputs) btn.classList.add('opacity-30', 'pointer-events-none', 'grayscale');
            else btn.classList.remove('opacity-30', 'pointer-events-none', 'grayscale');
        }
    });
}

// A background upgrade is never part of URL selection and never owns the audio
// element. Only a validated selector hit can arm it, and only moving playback
// can submit it. The NAS queue independently enforces one automatic transfer.
let playbackCacheUpgrade = null;
let activeCacheUpgrade = null;
const cacheUpgradeAttempts = new Map();
const CACHE_UPGRADE_TIERS = ['hires', 'flac', '320k', '192k', '128k'];
const cacheUpgradeContext = () => JSON.stringify([
    playbackAccount(), settings.serverCacheLocation || '',
    settings.enableAutoSwitchSource !== false, settings.enableAutoSwitchApiSource !== false,
]);
const cacheUpgradeEnabled = () => Boolean(playbackAccount() && settings.enableServerCache === true &&
    settings.preferServerCache !== false);
const cacheUpgradeContextCurrent = job => cacheUpgradeEnabled() && job.context === cacheUpgradeContext();

function armPlaybackCacheUpgrade(song, result, quality, requestId, explicitQuality) {
    playbackCacheUpgrade = null;
    if (!cacheUpgradeEnabled() || audio.isRemote || !result.verifiedPlaybackCache || !song) return;
    const target = canonicalPlaybackTier(quality);
    const wanted = CACHE_UPGRADE_TIERS.indexOf(target);
    const actual = CACHE_UPGRADE_TIERS.indexOf(canonicalPlaybackTier(result.quality));
    if (wanted < 0 || actual <= wanted) return;
    const { id, source, name, singer, interval, meta = {} } = cleanSongData(song);
    if (!id || !source || target === '128k') return;
    // Send provider identity only, not a media URL, auth query, local path, or
    // user-controlled quality/URL claims from the selected cache result.
    const songInfo = {
        id, source, name, singer, interval, meta: {
            songId: meta.songId, id: meta.id, strMediaMid: meta.strMediaMid,
            hash: meta.hash, copyrightId: meta.copyrightId, albumMid: meta.albumMid,
            albumId: meta.albumId, albumName: meta.albumName,
        }
    };
    const context = cacheUpgradeContext();
    const key = JSON.stringify([context, source, id, target]);
    playbackCacheUpgrade = {
        requestId, context, key, songInfo, quality: target, explicitQuality,
        crossSource: settings.enableAutoSwitchSource !== false, switchApi: settings.enableAutoSwitchApiSource !== false,
        progressed: 0
    };
}

async function cacheUpgradeQueueRequest(suffix, payload) {
    const res = await fetch(`${API_BASE}/cache${suffix}`, {
        method: payload ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', ...getUserAuthHeaders() },
        body: payload && JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Background cache request failed (${res.status})`);
    const response = await res.json();
    if (response?.success === false) throw new Error('Background cache request failed');
    return response.data;
}

function finishPlaybackCacheUpgrade(job, completed = false) {
    if (activeCacheUpgrade !== job) return;
    clearTimeout(job.pollTimer);
    activeCacheUpgrade = null;
    if (completed) window.ServerFileState?.repaintAll();
}

const terminalCacheUpgradeStatuses = ['finished', 'exists', 'error'];
function observeCacheUpgrade(job, task) {
    if (terminalCacheUpgradeStatuses.includes(task.status)) {
        finishPlaybackCacheUpgrade(job, task.status !== 'error');
    } else if (task.status === 'paused' && !job.pausedByPlayer) {
        // Respect a manual pause; this client must not resume it.
        finishPlaybackCacheUpgrade(job);
    }
}

function pollPlaybackCacheUpgrade(job) {
    if (activeCacheUpgrade !== job) return;
    job.pollTimer = setTimeout(async () => {
        if (activeCacheUpgrade !== job) return;
        if (!cacheUpgradeContextCurrent(job) || Date.now() >= job.deadline) {
            finishPlaybackCacheUpgrade(job);
            return;
        }
        if (!job.control) {
            try {
                const tasks = await cacheUpgradeQueueRequest(`/queue?id=${encodeURIComponent(job.id)}`);
                if (activeCacheUpgrade !== job || !cacheUpgradeContextCurrent(job)) return finishPlaybackCacheUpgrade(job);
                if (!job.control && Array.isArray(tasks)) {
                    const task = tasks.find(item => item.id === job.id && item.cacheUpgrade === true);
                    if (!task) return finishPlaybackCacheUpgrade(job);
                    observeCacheUpgrade(job, task);
                }
            } catch (_) { /* A transient status failure does not change playback. */ }
        }
        if (job.pauseRequested && !job.pausedByPlayer && job.pauseAttempts < 2) void pausePlaybackCacheUpgrade(job);
        pollPlaybackCacheUpgrade(job);
    }, 3000);
}

async function startPlaybackCacheUpgrade(candidate) {
    if (activeCacheUpgrade || playbackCacheUpgrade !== candidate || !cacheUpgradeContextCurrent(candidate) ||
        (!candidate.explicitQuality && canonicalPlaybackTier(settings.preferredQuality || 'flac') !== candidate.quality)) return;
    const now = Date.now();
    if ((cacheUpgradeAttempts.get(candidate.key) || 0) > now) return;
    if (cacheUpgradeAttempts.size >= 24) cacheUpgradeAttempts.delete(cacheUpgradeAttempts.keys().next().value);
    cacheUpgradeAttempts.set(candidate.key, now + 60000);
    const job = activeCacheUpgrade = {
        ...candidate, pauseRequested: false, pausedByPlayer: false,
        pauseAttempts: 0, stable: 0, deadline: now + 10 * 60 * 1000
    };
    try {
        const tasks = await cacheUpgradeQueueRequest('/queue', {
            tasks: [{
                cacheUpgrade: true, songInfo: job.songInfo, quality: job.quality,
                enableAutoSwitchSource: job.crossSource, enableAutoSwitchApiSource: job.switchApi,
            }]
        });
        if (activeCacheUpgrade !== job || !cacheUpgradeContextCurrent(job)) return finishPlaybackCacheUpgrade(job);
        const task = Array.isArray(tasks) && tasks.find(item => item.cacheUpgrade === true && /^lx_upgrade_[a-z0-9_-]+$/i.test(item.id));
        if (!task) return finishPlaybackCacheUpgrade(job);
        job.id = task.id;
        observeCacheUpgrade(job, task);
        if (job.pauseRequested) void pausePlaybackCacheUpgrade(job);
        pollPlaybackCacheUpgrade(job);
    } catch (_) {
        finishPlaybackCacheUpgrade(job);
    }
}

async function pausePlaybackCacheUpgrade(job = activeCacheUpgrade) {
    if (!job || activeCacheUpgrade !== job || !cacheUpgradeContextCurrent(job)) return;
    job.pauseRequested = true;
    job.stable = 0;
    if (!job.id || job.control || job.pausedByPlayer || job.pauseAttempts >= 2) return;
    job.control = true;
    job.pauseAttempts++;
    try {
        await cacheUpgradeQueueRequest('/stop', { queueId: job.id });
        job.pausedByPlayer = true;
        job.pauseRequested = false;
    } catch (_) { /* Bounded retry on the next status poll. */ }
    finally { job.control = false; }
}

async function resumePlaybackCacheUpgrade(job) {
    if (activeCacheUpgrade !== job || !job.pausedByPlayer || job.control || job.resumed ||
        !cacheUpgradeContextCurrent(job)) return;
    job.resumed = true;
    job.control = true;
    try {
        await cacheUpgradeQueueRequest('/queue/resume', { id: job.id });
        job.pausedByPlayer = false;
        job.pauseAttempts = 0;
    } catch (_) { /* Do not repeatedly restart the transfer. */ }
    finally {
        job.control = false;
        if (job.pauseRequested) void pausePlaybackCacheUpgrade(job);
    }
}

let cacheUpgradePlayhead = null;
function advancePlaybackCacheUpgrade() {
    const position = audio.currentTime;
    if (!Number.isFinite(position) || audio.isRemote || audio.paused || audio.ended || audio.seeking || audio.readyState < 3) {
        cacheUpgradePlayhead = null;
        return;
    }
    const delta = position - (cacheUpgradePlayhead ?? position);
    cacheUpgradePlayhead = position;
    // A seek or a single event fired on assigning src is not proof of playback.
    if (delta <= 0 || delta > 1.5) return;
    const job = activeCacheUpgrade;
    if (job?.pausedByPlayer && !job.control && (job.stable += delta) >= 3) void resumePlaybackCacheUpgrade(job);
    const candidate = playbackCacheUpgrade;
    if (candidate?.requestId === currentRecoveryState?.thisRequestId && candidate && (candidate.progressed += delta) >= 0.35) {
        void startPlaybackCacheUpgrade(candidate);
    }
}

const watchedCacheSongKeys = new Set();

/**
 * 播放时触发的后台缓存不经过下载管理器，轮询它的进度直到结束，
 * 结束后重拉服务器文件状态并刷新页面上已有的缓存/下载徽标。
 */
async function watchServerCacheTask(songKey) {
    if (!songKey || watchedCacheSongKeys.has(songKey)) return;
    watchedCacheSongKeys.add(songKey);
    const headers = getUserAuthHeaders();
    const deadline = Date.now() + 10 * 60 * 1000;
    try {
        while (Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 3000));
            let status = null;
            try {
                const res = await fetch(`/api/music/cache/progress?ids=${encodeURIComponent(songKey)}`, { headers });
                const data = await res.json();
                status = data?.data?.[songKey]?.status || null;
            } catch (e) { break; }
            // 进度条目被服务端移除即代表已结束（完成或失败）
            if (!status || status === 'finished' || status === 'exists' || status === 'error') break;
        }
    } finally {
        watchedCacheSongKeys.delete(songKey);
    }
    window.ServerFileState?.repaintAll();
}

async function triggerServerCache(song, url, quality) {
    try {
        console.log('[ServerCache] Triggering background download for:', song.name);
        const username = currentListData?.username || '';
        const headers = { 'Content-Type': 'application/json' };
        Object.assign(headers, getUserAuthHeaders());

        // 添加管理员验证 Header (如果已登录)
        const adminPass = localStorage.getItem('lx_admin_password');
        if (adminPass) headers['x-frontend-auth'] = adminPass;

        const coverUrl = typeof getImgUrl === 'function' ? getImgUrl(song) : (song.img || song.meta?.picUrl || '');
        const songInfoForCache = {
            ...song,
            img: song.img || coverUrl,
            meta: {
                ...(song.meta || {}),
                picUrl: song.meta?.picUrl || coverUrl
            }
        };

        await fetch('/api/music/cache/download', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
                songInfo: songInfoForCache,
                url,
                quality,
                namingPattern: window.settings?.serverCacheNamingPattern || 'simple',
                enableOnlyDownloadMode: !!window.settings?.enableOnlyDownloadMode,
                cacheLyric: window.settings?.enableServerLyricCache !== false,
                embedLyric: !!(window.settings?.embedLyricToFile ?? true)
            })
        });
        if (window.ServerFileState) {
            void watchServerCacheTask(`${window.ServerFileState.songKey(songInfoForCache)}_${quality || 'unknown'}`);
        }
        // 移除 403 自动重试逻辑，API 不再报 403
    } catch (e) { console.error('[ServerCache] Trigger failed:', e); }
}

let lastNamingPattern = window.settings?.serverCacheNamingPattern || 'simple';
let serverCacheConfigInitialized = false; // 首次初始化同步完成前不弹命名格式变更弹窗

async function updateServerCacheConfig(location, pattern) {
    const loc = location || window.settings?.serverCacheLocation || 'root';
    const pat = pattern || window.settings?.serverCacheNamingPattern || 'simple';
    const oldPattern = lastNamingPattern;

    const headers = { 'Content-Type': 'application/json' };
    // 携带 Token（或兼容旧密码），让服务端正确识别身份
    Object.assign(headers, getUserAuthHeaders());
    const adminPass = localStorage.getItem('lx_admin_password');
    if (adminPass) headers['x-frontend-auth'] = adminPass;

    try {
        const response = await fetch('/api/music/cache/config', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
                location: loc,
                namingPattern: pat
            })
        });
        if (!response.ok) {
            console.warn('[ServerCache] Config update failed:', response.status);
            // 失败时回滚 UI
            if (typeof syncSettingsUI === 'function') {
                if (location) syncSettingsUI('serverCacheLocation', settings.serverCacheLocation);
                if (pattern) syncSettingsUI('serverCacheNamingPattern', settings.serverCacheNamingPattern);
            }
        } else {
            console.log('[Cache] 服务器配置已同步:', loc, pat);

            // 如果命名模式真的发生了变化（且不是初始化同步）
            // serverCacheConfigInitialized 为 false 时说明是页面首次加载/登录后初始化同步，不应弹窗
            if (pattern && oldPattern && pattern !== oldPattern && serverCacheConfigInitialized) {
                const confirmed = await showSelect('歌曲命名格式变更', `检测到命名方式已更改为 "${pat}"。是否将服务器上已下载的本地歌曲重新命名为新的格式？<br><br><span class="text-xs opacity-70">注：这会同时移动对应的歌词文件，确保播放器能正常识别。</span>`, {
                    confirmText: '现在重命名',
                    cancelText: '保持现状',
                    confirmColor: 'bg-emerald-500'
                });

                if (confirmed) {
                    showLoading('正在重命名服务器文件...');
                    try {
                        const renameRes = await fetch('/api/music/cache/rename', {
                            method: 'POST',
                            headers: headers
                        });
                        const renameData = await renameRes.json();
                        hideLoading();
                        if (renameData.success) {
                            showToast(`重命名完成！成功: ${renameData.successCount}, 跳过: ${renameData.skipCount}, 失败: ${renameData.failCount}`, 'success');
                            // 刷新可能的列表显示
                            if (typeof refreshCacheList === 'function') refreshCacheList();
                        } else {
                            showToast('重命名操作失败: ' + (renameData.message || '未知错误'), 'error');
                        }
                    } catch (e) {
                        hideLoading();
                        showToast('重命名请求异常', 'error');
                        console.error(e);
                    }
                }
            }
            lastNamingPattern = pat; // 更新最后同步的模式
            serverCacheConfigInitialized = true; // 首次同步完成，后续变更才允许弹窗
        }
    } catch (e) {
        console.error('[ServerCache] Config update failed:', e);
    }
}
window.updateServerCacheConfig = updateServerCacheConfig; // Expose global

/**
 * 查看服务端当前真实存储目录 (综合缓存位置与仅下载模式)
 */
async function showServerDirectories() {
    showLoading('正在获取服务器目录信息...');
    try {
        const loc = window.settings?.serverCacheLocation || 'root';
        const onlyDownload = !!window.settings?.enableOnlyDownloadMode;

        const headers = { 'Content-Type': 'application/json' };
        Object.assign(headers, getUserAuthHeaders());

        const url = `/api/music/cache/directories?location=${encodeURIComponent(loc)}&onlyDownload=${onlyDownload ? '1' : '0'}`;
        const res = await fetch(url, { headers });
        const json = await res.json();
        hideLoading();

        if (!json.success || !json.data) {
            showToast('获取服务器目录失败: ' + (json.message || '未知错误'), 'error');
            return;
        }

        const data = json.data;
        const isWindows = data.cacheDirectory.includes('\\');
        const sep = isWindows ? '\\' : '/';
        const isSeparated = !data.isSameDirectory;

        const modal = document.createElement('div');
        modal.className = "fixed inset-0 z-[200] flex items-center justify-center p-4 animate-fade-in";
        modal.innerHTML = `
            <div class="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity duration-300"></div>
            <div class="t-bg-panel rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden transform transition-all animate-slide-up relative z-10 border t-border-main">
                <!-- Header -->
                <div class="px-5 py-4 border-b border-emerald-100/50 dark:border-emerald-900/30 flex justify-between items-center bg-emerald-50/50 dark:bg-emerald-950/20">
                    <div class="flex items-center gap-2">
                        <div class="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-500 flex items-center justify-center">
                            <i class="fas fa-folder-open text-base"></i>
                        </div>
                        <div>
                            <h3 class="text-sm font-bold t-text-main">当前存储目录 (绝对路径)</h3>
                            <p class="text-[11px] t-text-muted">运行环境当前物理存储位置</p>
                        </div>
                    </div>
                    <button id="server-dir-close-x" class="t-text-muted hover:text-emerald-500 transition-colors">
                        <i class="fas fa-times text-lg"></i>
                    </button>
                </div>

                <!-- Body -->
                <div class="p-5 space-y-4 max-h-[75vh] overflow-y-auto custom-scrollbar">
                    <!-- Current Status Badges -->
                    <div class="flex flex-wrap gap-2 text-xs">
                        <span class="px-2.5 py-1 rounded-md font-medium ${data.isWebDAVSynced ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-900' : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-gray-700'} flex items-center gap-1.5">
                            <i class="fas ${data.isWebDAVSynced ? 'fa-cloud' : 'fa-laptop'} text-xs"></i>
                            位置: ${data.rootType}
                        </span>
                        <span class="px-2.5 py-1 rounded-md font-medium ${isSeparated ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 border border-amber-200 dark:border-amber-900' : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900'} flex items-center gap-1.5">
                            <i class="fas ${isSeparated ? 'fa-layer-group' : 'fa-folder'} text-xs"></i>
                            模式: ${isSeparated ? '仅下载已开启 (缓存与下载已分离)' : '仅下载未开启 (缓存与下载合并)'}
                        </span>
                        <span class="px-2.5 py-1 rounded-md font-medium bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400 border border-purple-200 dark:border-purple-900 flex items-center gap-1.5">
                            <i class="fas fa-user text-xs"></i>
                            空间: ${data.username === '_open' ? '公开空间 (_open)' : data.username}
                        </span>
                    </div>

                    <!-- 缓存目录 -->
                    <div class="p-3.5 rounded-xl border t-border-main bg-gray-50/70 dark:bg-gray-800/40 space-y-2">
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-bold t-text-main flex items-center gap-1.5">
                                <i class="fas fa-bolt text-amber-500"></i>
                                歌曲缓存目录
                            </span>
                            <button class="copy-dir-btn text-xs text-emerald-500 hover:underline flex items-center gap-1 cursor-pointer" data-path="${data.cacheDirectory.replace(/"/g, '&quot;')}">
                                <i class="far fa-copy"></i>
                                复制路径
                            </button>
                        </div>
                        <div class="p-2.5 rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 select-all font-mono text-xs break-all text-gray-800 dark:text-gray-200 shadow-sm leading-relaxed">
                            ${data.cacheDirectory}
                        </div>
                        <p class="text-[11px] t-text-muted">播放时在线流式预加载及临时缓存文件存放处，受 LRU 容量自动限制与清理。</p>
                    </div>

                    <!-- 下载目录 -->
                    <div class="p-3.5 rounded-xl border t-border-main bg-gray-50/70 dark:bg-gray-800/40 space-y-2">
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-bold t-text-main flex items-center gap-1.5">
                                <i class="fas fa-arrow-circle-down text-emerald-500"></i>
                                歌曲下载目录
                            </span>
                            <button class="copy-dir-btn text-xs text-emerald-500 hover:underline flex items-center gap-1 cursor-pointer" data-path="${data.downloadDirectory.replace(/"/g, '&quot;')}">
                                <i class="far fa-copy"></i>
                                复制路径
                            </button>
                        </div>
                        <div class="p-2.5 rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 select-all font-mono text-xs break-all text-gray-800 dark:text-gray-200 shadow-sm leading-relaxed">
                            ${data.downloadDirectory}
                        </div>
                        <p class="text-[11px] t-text-muted">
                            ${isSeparated
                ? '开启“仅下载模式”时，歌曲将独立持久保存在此目录，不参与缓存容量淘汰，洗版功能仅针对此目录生效。'
                : '未开启“仅下载模式”时，下载歌曲与缓存歌曲合并存储在同一目录下。'}
                        </p>
                    </div>

                    <!-- 提示说明 -->
                    <div class="text-xs text-gray-500 dark:text-gray-400 p-3 rounded-lg bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200/60 dark:border-amber-900/40 flex items-start gap-2">
                        <i class="fas fa-info-circle text-amber-500 mt-0.5 shrink-0"></i>
                        <div class="space-y-1">
                            <div>• <strong>缓存位置</strong>：选择「DATA_PATH」将文件放在数据目录下；常规备份只包含所选 data/music 内容，始终排除 cache。运行目录及自定义外部曲库需另行备份。</div>
                            <div>• <strong>仅下载模式</strong>：开启后下载路径变更为 <code class="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60 font-mono text-[11px]">music${sep}${data.username}</code>；关闭时统一保存在 <code class="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60 font-mono text-[11px]">cache${sep}${data.username}</code>。</div>
                        </div>
                    </div>
                </div>

                <!-- Footer -->
                <div class="p-4 t-bg-main/50 border-t t-border-main/50 flex justify-end">
                    <button id="server-dir-confirm" class="px-5 py-2 text-sm font-bold text-white bg-emerald-500 hover:bg-emerald-600 rounded-xl shadow-lg transition-all active:scale-95">
                        我知道了
                    </button>
                </div>
            </div>
        `;

        document.body.appendChild(modal);

        const close = () => {
            const content = modal.querySelector('.max-w-lg');
            if (content) {
                content.classList.add('scale-95', 'opacity-0');
            }
            modal.classList.add('opacity-0');
            setTimeout(() => modal.remove(), 200);
        };

        modal.querySelector('#server-dir-close-x').onclick = close;
        modal.querySelector('#server-dir-confirm').onclick = close;
        modal.querySelector('div:first-child').onclick = close;

        modal.querySelectorAll('.copy-dir-btn').forEach(btn => {
            btn.onclick = async () => {
                const pathText = btn.getAttribute('data-path');
                if (!pathText) return;
                try {
                    await navigator.clipboard.writeText(pathText);
                    showToast('已复制绝对路径到剪贴板', 'success');
                } catch (e) {
                    showToast('复制失败，请手动全选复制', 'error');
                }
            };
        });
    } catch (err) {
        hideLoading();
        showToast('请求目录发生异常', 'error');
        console.error(err);
    }
}
window.showServerDirectories = showServerDirectories;


/**
 * playFromView handles user click on a song in the search/list view.
 * It ensures the playback queue is updated to match the viewed list.
 */
function enqueueSong(song, next = false) {
    if (!song) return;
    // Default-list entries have source-prefixed IDs and provider IDs in meta.
    // Normalize both sides exactly as addToDefaultList does.
    const queueSongId = item => {
        if (!item || !(item.meta?.songId || item.songId || item.songmid || item.id != null)) return null;
        return cleanSongData(item).id;
    };
    const targetId = queueSongId(song);
    const matchesSong = item => item === song || (
        targetId != null && queueSongId(item) != null &&
        String(queueSongId(item)) === String(targetId) && item.source === song.source
    );
    const existingIndex = currentPlaylist.findIndex(matchesSong);
    if (existingIndex !== -1) {
        if (!next) {
            showInfo('该歌曲已在播放队列中');
            revealSongInQueue(existingIndex);
            return;
        }
        if (matchesSong(currentPlaylist[currentIndex])) {
            showInfo('该歌曲正在播放');
            revealSongInQueue(currentIndex);
            return;
        }
        // Keep the playing song selected when moving an entry from before it.
        const queuedSong = currentPlaylist[existingIndex];
        for (let i = currentPlaylist.length - 1; i >= 0; i--) {
            if (!matchesSong(currentPlaylist[i])) continue;
            currentPlaylist.splice(i, 1);
            if (i < currentIndex) currentIndex--;
        }
        const insertPosition = Math.max(0, currentIndex + 1);
        currentPlaylist.splice(insertPosition, 0, queuedSong);
        queuedNextSongs = queuedNextSongs.filter(item => item !== queuedSong);
        queuedNextSongs.unshift(queuedSong);
        preSelectedNextIndex = insertPosition;
        if (typeof prefetchNextSong === 'function' && settings?.enablePreloader !== false && currentIndex >= 0) {
            prefetchNextSong(insertPosition);
        }
        renderQueue();
        savePlaybackState();
        showSuccess('已移至下一首播放');
        return;
    }
    if (currentPlaylist.length >= 1000) { showInfo('播放队列最多 1000 首歌曲'); return; }
    const position = next ? Math.max(0, currentIndex + 1) : currentPlaylist.length;
    currentPlaylist.splice(position, 0, song);
    if (next) {
        queuedNextSongs = queuedNextSongs.filter(item => item !== song);
        queuedNextSongs.unshift(song);
        preSelectedNextIndex = position;
        if (typeof prefetchNextSong === 'function' && settings?.enablePreloader !== false && currentIndex >= 0) {
            prefetchNextSong(position);
        }
    }
    renderQueue();
    savePlaybackState();
    showSuccess(next ? '已加入下一首播放' : '已加入播放队列');
}
window.enqueueSong = enqueueSong;

function playFromView(index) {
    if (!viewingPlaylist || !viewingPlaylist[index]) return;
    // Update playlist and scope when user explicitly clicks a song to play
    updatePlaylist(viewingPlaylist, index, currentSearchScope);
}
window.playFromView = playFromView;

function canRetryCachedTransport(error, state, result) {
    if (!state || state.cacheTransportRetried || !state.cacheMediaOwner ||
        state.cacheMediaOwner !== playbackAccount() || state.cacheMediaScope !== cacheUpgradeContext() ||
        (result?.switchedSource && settings.enableAutoSwitchSource === false) || !result?.verifiedPlaybackCache ||
        result.sourceType !== 'server_cache') return false;
    return error?.code === 2 || error?.name === 'NetworkError' || error?.code === 'PLAYBACK_CACHE_STALL';
}

async function retryCachedTransport(error, savedTime, state, result, isCurrent, signal) {
    if (!canRetryCachedTransport(error, state, result)) return false;
    state.cacheTransportRetried = true;
    // A native MEDIA_ERR_NETWORK does not expose HTTP status. Ask the same
    // same-origin file for two bytes, never ask a provider or follow a redirect.
    try {
        const timeout = AbortSignal.timeout(1500);
        const response = await fetch(result.url, {
            headers: { Range: 'bytes=0-1' }, cache: 'no-store', redirect: 'error',
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        const closing = response.body?.cancel();
        closing?.catch(() => { });
        if (!isCurrent() || state.cacheMediaScope !== cacheUpgradeContext()) return true;
        if (response.status === 401 || response.status === 403) {
            throw Object.assign(new Error('登录已失效，请重新登录'), { status: response.status });
        }
        // Definitively absent, invalid, or not audio: use ordinary recovery.
        if ((!response.ok && response.status < 500 && ![408, 429].includes(response.status)) ||
            (response.ok && !/^audio\//i.test(response.headers.get('content-type') || ''))) return false;
    } catch (probeError) {
        if (probeError?.status === 401 || probeError?.status === 403) throw probeError;
        // A transport failure is inconclusive, not proof that the file vanished.
    }
    if (!isCurrent() || state.cacheMediaScope !== cacheUpgradeContext()) return true;
    const song = state.currentSong || state.originalSong;
    if (!song) return false;
    if (savedTime > 0) window._resumeInfo = { time: savedTime, song };
    void playSong(song, state.currentIndex, result.quality, false, 'cache_transport', false, { ...result, isPrefetch: false });
    return true;
}

async function runRecoveryFlow(error, savedResumeTime, state = currentRecoveryState, failedResult = null) {
    if (!state) return;

    if (state !== currentRecoveryState) {
        console.log('[Recovery] Aborted because user played another song.');
        return;
    }

    const requestId = state.thisRequestId;
    const recoveryEpoch = state.recoveryEpoch;
    const isCurrent = () => state === currentRecoveryState &&
        state.thisRequestId === requestId && state.recoveryEpoch === recoveryEpoch;
    const effectiveResumeTime = typeof savedResumeTime === 'number' ? savedResumeTime : (state.savedResumeTime || 0);
    state.savedResumeTime = effectiveResumeTime;

    // A lost login session affects every track. Repair it before excluding providers.
    try {
        if (failedResult && state.cacheMediaOwner &&
            await retryCachedTransport(error, effectiveResumeTime, state, failedResult, isCurrent)) return;
        if (error?.status === 401 || error?.status === 403) {
            throw Object.assign(new Error('登录已失效，请重新登录'), { status: 401 });
        }
        if (await restorePlaybackSession(!state.authRecoveryAttempted)) {
            if (!isCurrent()) return;
            state.authRecoveryAttempted = true;
            window._resumeInfo = { time: effectiveResumeTime, song: state.currentSong };
            playSong(state.currentSong, state.currentIndex, state.currentQuality, false, true);
            return;
        }
    } catch (authError) {
        if (!isCurrent()) return;
        setPlayerStatus('请重新登录');
        RecoveryToast.error(authError.message || '登录已失效，请重新登录');
        updatePlayButton(false);
        return;
    }
    if (!isCurrent()) return;

    // A completed local copy may have appeared since initial playback. Do not
    // retry the same faulty file or hold up recovery with repeated local queries.
    if (failedResult?.sourceType === 'server_cache') {
        const key = getPlaybackCacheFileKey(failedResult.url, failedResult.folder);
        if (key) {
            if ((state.failedCacheFiles?.size || 0) < 8) (state.failedCacheFiles ||= new Set()).add(key);
            if (typeof completedPlaybackHints !== 'undefined') {
                for (const [context, hint] of completedPlaybackHints) {
                    if (hint.fileKey === key) completedPlaybackHints.delete(context);
                }
            }
        }
    }
    // 本地/自定义目录歌曲仅存在于本站，不走外部换源、缓存替换与自动跳歌，失败时按当前请求作用域原地重试。
    const isLocalOnlySong = !!(state.currentSong && (
        state.currentSong.source === 'custom' ||
        state.currentSong._isCustomDir ||
        state.currentSong.folder === 'custom' ||
        state.currentSong.url?.startsWith('/api/music/custom/file') ||
        state.currentSong.source === 'local' ||
        (state.currentSong.isLocal && !['wy', 'tx', 'kw', 'kg', 'mg', 'bd'].includes(state.currentSong.source))
    ));
    const wanted = state.cacheTargetQuality || state.originalQuality || state.currentQuality;
    const original = state.originalSong || state.currentSong;
    if (!isLocalOnlySong && original && wanted && settings.preferServerCache !== false &&
        state.cacheCheckedRequestId !== requestId && (!state.failedCacheFiles || state.failedCacheFiles.size < 8)) {
        state.cacheCheckedRequestId = requestId;
        let cached;
        try {
            cached = await resolvePlaybackCache(original, wanted, {
                isCurrent, exactQuality: state.explicitQuality || settings.enableAutoDegradeQuality === false,
                excludedFiles: state.failedCacheFiles,
            });
        } catch (cacheError) {
            if (!isCurrent() || cacheError?.name === 'AbortError') return;
            if (cacheError?.status === 401 || cacheError?.status === 403) {
                setPlayerStatus('请重新登录');
                showError('登录已失效，请重新登录');
                RecoveryToast.error(cacheError.message);
                updatePlayButton(false);
                return;
            }
            console.warn('[Recovery] Local selection failed:', cacheError.message || cacheError);
        }
        if (!isCurrent()) return;
        if (cached) {
            const localSong = cached.songInfo || original;
            if (effectiveResumeTime > 0) window._resumeInfo = { time: effectiveResumeTime, song: localSong };
            state.currentSong = localSong;
            playSong(localSong, state.currentIndex, cached.quality, false, true, false, cached);
            return;
        }
    }

    // 无源是账号配置问题，换音质、换歌曲均无法修复；保留已完成的本地/缓存尝试。
    if (error?.errorCode === 'NO_AVAILABLE_SOURCE') {
        if (window._autoSkipTimer) clearTimeout(window._autoSkipTimer);
        window._autoSkipTimer = null;
        shouldAutoRecoverPlayback = false;
        setPlayerStatus('暂无可用音源，请在设置中添加或启用');
        RecoveryToast.error(error.message);
        updatePlayButton(false);
        return;
    }

    // 本地/自定义目录歌曲仅存在于本站，不走外部换源与自动跳歌，失败时按当前请求作用域原地重试。
    if (isLocalOnlySong) {
        const retryCount = state.customRetryCount || 0;
        if (retryCount < 2) {
            state.customRetryCount = retryCount + 1;
            console.warn(`[Player] 本地/自定义目录源播放失败，原地重试 ${state.customRetryCount}/2（不换源不切歌）`);
            setPlayerStatus(`本地音频重试中 (${state.customRetryCount}/2)`, null, true);
            if (effectiveResumeTime > 0) window._resumeInfo = { time: effectiveResumeTime, song: state.currentSong };
            await new Promise(resolve => setTimeout(resolve, 800));
            if (!isCurrent()) return;
            playSong(state.currentSong, state.currentIndex, state.currentQuality, false, true);
            return;
        }
        shouldAutoRecoverPlayback = false;
        if (window._autoSkipTimer) {
            clearTimeout(window._autoSkipTimer);
            window._autoSkipTimer = null;
        }
        setPlayerStatus('本地音频播放失败');
        RecoveryToast.error('本地/自定义目录音频加载失败，请检查文件或网络后重试');
        updatePlayButton(false);
        return;
    }

    if (error?.errorCode === 'PLATFORM_SOURCE_UNAVAILABLE') {
        state.samePlatformExhausted = true;
    }

    // A failed local/OpenList file or cached URL has not tested a fresh URL
    // for this track. Refresh it once before changing provider or quality,
    // even if the user disabled switching between custom source scripts.
    const refreshCachedTrack = !state.cachedMediaRetried && !!state.currentSong &&
        error?.errorCode !== 'PLATFORM_SOURCE_UNAVAILABLE' &&
        ['server_cache', 'cache', 'openlist'].includes(failedResult?.sourceType);
    const currentPlatform = state.currentSong?.source || state.originalSong?.source;

    // 1. 记录当前失败的音源脚本
    if (!state.triedApiSourcesByPlatform) {
        state.triedApiSourcesByPlatform = {};
    }
    if (!state.triedApiSourcesByPlatform[currentPlatform]) {
        state.triedApiSourcesByPlatform[currentPlatform] = [];
    }
    if (!refreshCachedTrack && state.currentApiSourceName && !state.triedApiSourcesByPlatform[currentPlatform].includes(state.currentApiSourceName)) {
        state.triedApiSourcesByPlatform[currentPlatform].push(state.currentApiSourceName);
    }

    // 把第一个失败的源（无论是自定义源还是平台名）加到尝试轨迹里
    const firstFailedName = state.currentApiSourceName || currentPlatform;
    if (firstFailedName) {
        RecoveryToast.show(state.currentSong, '播放失败，启动智能换源...', {
            triedPlatform: firstFailedName,
            quality: state.currentQuality,
            status: 'failed'
        });
    }

    // 标记上一尝试失败 (兜底)
    if (state.currentSong) {
        RecoveryToast.markStepFailed(state.currentSong.source, state.currentQuality);
    }

    // 2. 优先尝试当前平台下的其它备选自定义源 (需开启「自动切换自定义源」设置)
    if (refreshCachedTrack || (settings.enableAutoSwitchApiSource !== false && !state.samePlatformExhausted)) {
        if (refreshCachedTrack) state.cachedMediaRetried = true;
        const wantedQuality = refreshCachedTrack
            ? (state.explicitQuality ? state.originalQuality : state.mediaRequestedQuality) || state.currentQuality
            : state.currentQuality;
        const triedSources = refreshCachedTrack ? [] : state.triedApiSourcesByPlatform[currentPlatform];
        if (refreshCachedTrack && failedResult.sourceType === 'cache') {
            try { localStorage.removeItem(`lx_url_${cleanSongData(state.currentSong).id}_${wantedQuality}`); } catch (_) { }
        }
        const platformName = typeof getSourceName === 'function' ? getSourceName(currentPlatform) : currentPlatform.toUpperCase();
        const failedName = state.currentApiSourceName || '当前自定义源';

        console.log(`[Recovery] [${platformName}] 音源 [${failedName}] 播放失败，尝试同平台其他备选源... 已排除:`, triedSources);
        // 这里不再传入 details 参数，避免将 QQ 作为多余的一项强行加入轨迹
        RecoveryToast.show(state.currentSong, refreshCachedTrack
            ? `[${platformName}] 正在重新获取当前歌曲的播放链接...`
            : `[${platformName}] ${failedName} 链接失效，正在尝试同平台其他备选源...`);

        try {
            const nextResult = await fetchSongUrl(
                state.currentSong,
                wantedQuality,
                true, // force a fresh URL; bypass stale link and OpenList caches
                false, // isSilent
                {
                    excludeApiSources: triedSources, isCurrent, skipPlaybackCache: true,
                    exactQuality: state.explicitQuality || settings.enableAutoDegradeQuality === false,
                    requestReadThrough: !audio.isRemote
                }
            );

            if (!isCurrent()) {
                console.log('[Recovery] Aborted because user played another song during fetchSongUrl.');
                return;
            }

            if (nextResult && nextResult.url && !nextResult.errorMsg) {
                console.log(`[Recovery] ✓ 命中同平台备选源 [${nextResult.sourceName}]，准备重新缓冲播放`);
                state.currentApiSourceName = nextResult.sourceName || '';
                state.currentApiSourceId = nextResult.sourceId || '';
                state.currentHasMoreSources = !!nextResult.hasMoreSources;

                RecoveryToast.show(state.currentSong, `已切换至备选源 [${nextResult.sourceName || '备选源'}]，重新缓冲播放...`, {
                    triedPlatform: currentPlatform,
                    quality: nextResult.quality || wantedQuality,
                    status: 'trying'
                });

                if (effectiveResumeTime > 0) {
                    window._resumeInfo = {
                        time: effectiveResumeTime,
                        song: state.currentSong
                    };
                }

                playSong(state.currentSong, state.currentIndex, nextResult.quality || wantedQuality, false, true, false, nextResult);
                return;
            }
            if (refreshCachedTrack) state.samePlatformExhausted = true;
        } catch (candidateErr) {
            if (!isCurrent() || candidateErr?.name === 'AbortError') return;
            if (candidateErr?.errorCode === 'NO_AVAILABLE_SOURCE') {
                if (window._autoSkipTimer) clearTimeout(window._autoSkipTimer);
                window._autoSkipTimer = null;
                shouldAutoRecoverPlayback = false;
                setPlayerStatus('暂无可用音源，请在设置中添加或启用');
                RecoveryToast.error(candidateErr.message);
                updatePlayButton(false);
                return;
            }
            if (candidateErr?.status === 401 || candidateErr?.status === 403) {
                setPlayerStatus('请重新登录');
                RecoveryToast.error(candidateErr.message);
                updatePlayButton(false);
                return;
            }
            console.warn(`[Recovery] [${platformName}] 所有备选自定义源均已尝试完毕:`, candidateErr.message || candidateErr);
            state.samePlatformExhausted = true;
        }
    }

    const { steps, currentStepIndex } = state;
    if (currentStepIndex >= steps.length) {
        // All recovery steps exhausted
        setPlayerStatus('播放失败');
        RecoveryToast.error(`所有备选源均无法播放: ${error.message || '未知错误'}`);
        updatePlayButton(false);
        return;
    }

    const currentStep = steps[currentStepIndex];
    console.log(`[Recovery] Executing recovery step: ${currentStep} (${currentStepIndex + 1}/${steps.length})`);

    if (currentStep === 'degrade') {
        if (error?.errorCode === 'PLATFORM_SOURCE_UNAVAILABLE') {
            state.currentStepIndex++;
            await runRecoveryFlow(error, effectiveResumeTime, state);
            return;
        }
        const nextQuality = window.QualityManager.getNextLowerQuality(state.currentQuality, state.currentSong);
        if (nextQuality && !state.triedQualities.includes(nextQuality)) {
            state.currentQuality = nextQuality;
            state.triedQualities.push(nextQuality);
            state.samePlatformExhausted = false; // 新音质重新允许探测可用源

            const fromName = window.QualityManager.getQualityDisplayName(state.triedQualities[state.triedQualities.length - 2]);
            const toName = window.QualityManager.getQualityDisplayName(nextQuality);
            RecoveryToast.show(state.currentSong, `音质从 ${fromName} 降级至 ${toName} 播放...`, {
                triedPlatform: state.currentSong.source,
                quality: nextQuality,
                status: 'trying'
            });

            if (effectiveResumeTime > 0) {
                window._resumeInfo = {
                    time: effectiveResumeTime,
                    song: state.currentSong
                };
            }

            // Re-invoke playSong with isRetry = true so we don't reset recovery state
            playSong(state.currentSong, state.currentIndex, nextQuality, false, true);
        } else {
            // Quality degradation failed/exhausted, move to next recovery step
            state.currentStepIndex++;
            await runRecoveryFlow(error, effectiveResumeTime, state);
        }
    } else if (currentStep === 'switch_platform') {
        RecoveryToast.show(state.originalSong, '原平台所有音源均无法播放，正在全网搜索备选源...');
        const matches = await findOtherSourceMatches(state.originalSong, false, { excludePlatforms: state.triedPlatforms });

        if (!isCurrent()) {
            console.log('[Recovery] Aborted because user played another song during findOtherSourceMatches.');
            return;
        }

        let matchedSong = matches.find(song => !state.triedPlatforms.includes(song.source));
        if (matchedSong) {
            // Retry only this member, not the entire group (which could select a failed alternate again).
            matchedSong = { ...matchedSong };
            delete matchedSong._alternates;
            state.currentSong = matchedSong;
            state.triedPlatforms.push(matchedSong.source);
            if (!state.triedApiSourcesByPlatform[matchedSong.source]) {
                state.triedApiSourcesByPlatform[matchedSong.source] = [];
            }
            state.currentApiSourceName = '';
            state.samePlatformExhausted = false; // 新平台重置源耗尽状态
            const bestNextQuality = state.explicitQuality ? state.originalQuality : window.QualityManager.getBestQuality(matchedSong, settings.preferredQuality || 'flac');
            state.currentQuality = bestNextQuality;
            state.triedQualities = [bestNextQuality];

            const platformName = getSourceName(matchedSong.source);
            const qualityName = window.QualityManager.getQualityDisplayName(bestNextQuality);
            RecoveryToast.show(matchedSong, `找到备选源，尝试从 [${platformName}] (${qualityName}) 播放...`, {
                triedPlatform: matchedSong.source,
                quality: bestNextQuality,
                status: 'trying'
            });

            if (effectiveResumeTime > 0) {
                window._resumeInfo = {
                    time: effectiveResumeTime,
                    song: matchedSong
                };
            }

            // Keep this recovery step active so another platform can be tried if needed.
            playSong(matchedSong, state.currentIndex, bestNextQuality, false, true);
        } else {
            // No untried source remains, move to the next recovery strategy.
            state.currentStepIndex++;
            await runRecoveryFlow(error, effectiveResumeTime, state);
        }
    } else if (currentStep === 'skip_next') {
        const isPlatformNotSupported = error && error.message && (
            error.message.includes('未找到支持') ||
            error.message.includes('not supported')
        );
        RecoveryToast.error(`无法播放${isPlatformNotSupported ? '（不支持该平台）' : ''}，即将自动跳过`);
        setPlayerStatus('播放失败，即将跳过', null, true);
        if (window._autoSkipTimer) clearTimeout(window._autoSkipTimer);
        window._autoSkipTimer = setTimeout(() => playNext(), isPlatformNotSupported ? 2000 : 3000);
    }
}

async function playSong(song, index, forceQuality = null, noPlay = false, isRetry = false, shouldAddToDefault = null, preparedResult = null) {
    // 1. Debounce / Lock: If already loading this song, ignore click
    // [Fix] Allow retry to bypass this check; avoid false match when song.id is undefined
    const thisRequestSongId = song.id ?? song._localFilename ?? song.url ?? null;
    if (thisRequestSongId != null && currentLoadingSongId === thisRequestSongId && !isRetry) {
        console.log(`[Player] Already loading ${song.name}, ignoring request.`);
        return;
    }

    // 2. New Song Request: Update target
    // Clear any pending auto-skip timer
    if (window._autoSkipTimer) {
        clearTimeout(window._autoSkipTimer);
        window._autoSkipTimer = null;
    }

    if (!isRetry) {
        if (!noPlay) {
            window.DiscoverManager?.onQueueTrackPlay?.(song, index, currentPlaylist);
        }
        lastKnownPlaybackTime = 0;
        isServerReconnecting = false;
        if (serverReconnectTimer) {
            clearTimeout(serverReconnectTimer);
            serverReconnectTimer = null;
        }
    }

    playbackCacheUpgrade = null;
    cacheUpgradePlayhead = null;
    if (playbackStallDetectionTimer) {
        clearTimeout(playbackStallDetectionTimer);
        playbackStallDetectionTimer = null;
    }
    if (currentPlaybackAbortController) {
        try { currentPlaybackAbortController.abort(); } catch (_) { }
        currentPlaybackAbortController = null;
    }
    const playbackAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    currentPlaybackAbortController = playbackAbortController;
    const thisRequestId = ++loadingRequestCounter;
    prefetchManager.stop();
    currentLoadingSongId = thisRequestSongId;
    currentLoadingRequestId = thisRequestId;
    shouldAutoRecoverPlayback = false;
    playbackRecoveryTriggeredForRequestId = 0;

    if (currentPlaybackErrorHandler) {
        audio.removeEventListener('error', currentPlaybackErrorHandler);
        currentPlaybackErrorHandler = null;
    }

    if (!isRetry) {
        const order = (settings.playbackErrorPriority || 'platform,quality,next').split(',');
        const steps = [];
        for (const key of order) {
            if (key === 'quality' && !forceQuality && settings.enableAutoDegradeQuality !== false) {
                steps.push('degrade');
            } else if (key === 'platform' && settings.enableAutoSwitchSource !== false) {
                steps.push('switch_platform');
            } else if (key === 'next' && settings.enableAutoSkipOnError !== false) {
                steps.push('skip_next');
            }
        }

        const startQuality = forceQuality || window.QualityManager.getBestQuality(song, settings.preferredQuality || 'flac');

        currentRecoveryState = {
            originalSong: song,
            currentIndex: index,
            currentSong: song,
            originalQuality: startQuality,
            currentQuality: startQuality,
            explicitQuality: !!forceQuality,
            cacheTargetQuality: forceQuality || settings.preferredQuality || startQuality,
            triedQualities: [startQuality],
            triedPlatforms: [],
            triedApiSourcesByPlatform: { [song.source]: [] },
            currentApiSourceName: '',
            samePlatformExhausted: false,
            steps: steps,
            currentStepIndex: 0,
            thisRequestId: thisRequestId
        };
    } else {
        if (currentRecoveryState) {
            currentRecoveryState.thisRequestId = thisRequestId;
        }
    }

    currentIndex = index;
    // [Random Prefetch Fix] 一旦开始正式播放一首歌曲，清除之前的预选索引，以便下一轮重新生成
    preSelectedNextIndex = null;
    recordSongPlayed(song);

    currentPlayingSong = song;
    window.currentPlayingSong = song; // expose for lyric-card.js
    // The advertised quality is not necessarily the quality that will be played.
    // Clear the previous song's quality until URL resolution confirms the actual one.
    updatePlayerInfo(song, null);
    updateMediaSessionMetadata(song);

    // [Lyric State Reset] 清空旧歌曲的歌词文本与归属，防止异步竞争将旧歌词写入新歌缓存
    currentRawLrc = '';
    currentRawTlrc = '';
    currentRawRlrc = '';
    currentRawKlrc = '';
    lastLyricSongId = null;

    // 异步触发歌词抓取，初步尝试（此时音质可能尚未最终确定，但在 playSong 后续逻辑中会再次同步）
    fetchLyric(song);

    // Refresh queue UI if drawer is open to update active indicator
    const queueDrawer = document.getElementById('queue-drawer');
    if (queueDrawer && !queueDrawer.classList.contains('translate-x-full')) {
        renderQueue();
    }

    // [Fix] 切换歌曲前强制重置手动滚动状态
    isUserScrolling = false;
    if (scrollLockTimeout) {
        clearTimeout(scrollLockTimeout);
        scrollLockTimeout = null;
    }
    const indicator = document.getElementById('lyric-scroll-indicator');
    if (indicator) {
        indicator.classList.add('hidden');
        indicator.style.display = 'none';
    }

    // Show persistent loading toast
    if (!isRetry) {
        RecoveryToast.dismiss();
        showInfo(`正在加载: ${song.name}...`);
    } else if (isRetry === true) {
        if (!RecoveryToast.isActive()) {
            showInfo(`链接过期或失效，正在为您重新在线解析: ${song.name}...`);
        }
    }

    // 处理切换提示的显示与隐藏
    const hint = document.getElementById('toggle-hint');
    if (hint) {
        // 重置为可见：清理内联样式，恢复 CSS 类定义的默认状态 (opacity-80, max-h-8, mt-2)
        hint.style.opacity = '';
        hint.style.maxHeight = '';
        hint.style.marginTop = '';
        hint.classList.remove('opacity-0');

        if (hintTimeout) clearTimeout(hintTimeout);
        hintTimeout = setTimeout(() => {
            // 强制使用内联样式隐藏并收起占位
            hint.style.opacity = '0';
            hint.style.maxHeight = '0px';
            hint.style.marginTop = '0px';
        }, 5000);
    }

    // 显示加载状态
    setPlayerStatus('正在准备播放', null, true);

    let targetQuality = forceQuality;
    let urlResult = preparedResult;
    let prefetchedResult = null;
    let prefetchQuality = null;

    // 提前检查预读缓存，以便淡出逻辑使用
    if (!targetQuality && !isRetry) {
        prefetchQuality = window.QualityManager.getBestQuality(song, settings.preferredQuality || 'flac');
        urlResult = prefetchManager.get(song, prefetchQuality);
        prefetchedResult = urlResult;
        if (urlResult) {
            urlResult.isPrefetch = true;

            // [Optimize] 既然主播放器即将接管该 URL，立即清空缓冲器 src 以停止其后台加载
            // stop() 已在本次播放请求开始时停止预缓冲并作废旧任务。
        }
    }

    // [Crossfade] 如果开启了淡入淡出，则先执行淡出
    if (settings.enableCrossfade && audio && !audio.isRemote && !noPlay && !audio.paused && !audio.ended && audio.src) {
        await fadeVolume(0, 300);
    }

    if (currentLoadingRequestId !== thisRequestId) return;
    if (!noPlay) {
        try { audio.pause(); } catch (e) { }
    }
    // A fresh request must not expose the previous track's position while resolving.
    // Keep _resumeInfo intact: refresh/reconnect resumes are validated by song below.
    if (!isRetry) {
        try { audio.currentTime = 0; } catch (e) { }
        lastKnownPlaybackTime = 0;
        document.getElementById('time-current').innerText = formatTime(0);
        document.getElementById('progress-bar').style.width = '0%';
    }
    updatePlayButton(false);

    let sourceAssigned = false;
    try {
        const exactQuality = currentRecoveryState?.explicitQuality || settings.enableAutoDegradeQuality === false;
        const playbackOptions = {
            isCurrent: () => currentLoadingRequestId === thisRequestId,
            signal: playbackAbortController?.signal,
            exactQuality,
            cacheQuality: currentRecoveryState?.cacheTargetQuality,
            excludedFiles: currentRecoveryState?.failedCacheFiles,
            requestReadThrough: !noPlay && !audio.isRemote,
            foregroundCache: !noPlay && !audio.isRemote && !isRetry,
        };
        if (prefetchedResult) {
            urlResult = await refreshPrefetchedCache(song, prefetchedResult, playbackOptions.cacheQuality, playbackOptions);
            if (currentLoadingRequestId !== thisRequestId) return;
        }

        // 1. 智能音质选择与 URL 解析
        if (!urlResult) {
            if (!targetQuality) {
                targetQuality = window.QualityManager.getBestQuality(song, settings.preferredQuality || 'flac');
            }
            setPlayerStatus('正在获取播放链接', null, true);
            const skipPlaybackCache = !!prefetchedResult || (playbackOptions.excludedFiles?.size || 0) >= 8;
            urlResult = await resolveSongUrl(song, targetQuality, false, isRetry, !noPlay, { ...playbackOptions, skipPlaybackCache });
        }

        // 2. Stale Check
        if (currentLoadingRequestId !== thisRequestId) return;

        if (currentRecoveryState) {
            currentRecoveryState.currentApiSourceName = urlResult.sourceName || '';
            currentRecoveryState.currentApiSourceId = urlResult.sourceId || '';
            currentRecoveryState.currentHasMoreSources = !!urlResult.hasMoreSources;
            if (!(isRetry && preparedResult && ['server_cache', 'cache', 'openlist'].includes(urlResult.sourceType))) {
                currentRecoveryState.mediaRequestedQuality = targetQuality || prefetchQuality || currentRecoveryState.currentQuality;
            }
            currentRecoveryState.currentQuality = urlResult.quality || targetQuality;
            currentRecoveryState.mediaResult = urlResult;
        }

        // [Fix] 移除 dismissAllToasts()，允许成功/失败/尝试信息的 Toast 共存堆叠

        // Display attempts / success message
        const sourceText = getSourceTypeText(urlResult.sourceType, urlResult.folder);
        const sourceName = urlResult.sourceName || '';

        if (urlResult.isPrefetch) {
            let detail = '解析成功';
            if (urlResult.sourceType === 'cache') detail = '命中缓存链接';
            else if (urlResult.sourceType === 'openlist') detail = '命中 OpenList 文件';
            else if (urlResult.sourceType === 'server_cache') detail = urlResult.folder === 'music' ? '命中已下载文件' : urlResult.folder === 'custom' ? '命中自定义目录文件' : '命中服务器缓存';
            else if (sourceName) detail = `${sourceName} 解析成功`;
            showSuccess(`[预读] ${song.name} ${detail}`);
        } else if (urlResult.sourceType !== 'normal') {
            // 非在线解析（如命中本地/服务器缓存），WebSocket 进度不会触发，需手动显示
            if (!RecoveryToast.isActive()) {
                showSuccess(`[${song.name}] 命中${sourceText}`);
            }
        }
        // 在线解析 (sourceType === 'normal') 的成功提示已由 fetchSongUrl 中的进度监听处理，此处不再重复显示

        // [Real-time Progress handles attempts now via WebSocket]

        if (urlResult.errorMsg) {
            showError(urlResult.errorMsg);
        }

        const finalUrl = audio.isRemote && urlResult.relayUrl ? urlResult.relayUrl : urlResult.url;
        currentQuality = urlResult.quality;
        currentSourceType = urlResult.sourceType;
        currentCacheFolder = urlResult.folder || 'cache';
        const playbackSong = (urlResult.switchedSource && urlResult.songInfo) ? urlResult.songInfo : song;
        if (currentRecoveryState?.thisRequestId === thisRequestId && !noPlay) {
            for (const platform of [...(urlResult.triedPlatforms || []), playbackSong.source]) {
                if (platform && !currentRecoveryState.triedPlatforms.includes(platform)) currentRecoveryState.triedPlatforms.push(platform);
            }
        }
        if (playbackSong !== song) {
            currentPlayingSong = playbackSong;
            window.currentPlayingSong = playbackSong;
            if (currentRecoveryState) {
                currentRecoveryState.currentSong = playbackSong;
                if (playbackSong.source && !currentRecoveryState.triedPlatforms.includes(playbackSong.source)) {
                    currentRecoveryState.triedPlatforms.push(playbackSong.source);
                }
            }
            updateMediaSessionMetadata(playbackSong);
            fetchLyric(playbackSong, currentQuality);
        }
        // Always refresh the bottom-player badge, including cache hits that keep the same song object.
        updatePlayerInfo(playbackSong, currentQuality);
        updateMediaSessionMetadata(playbackSong);

        // [Sync] 确定了最终播放音质后，若当前已就绪的歌词确实属于本歌曲，才以正确音质重写服务器端歌词缓存文件名
        // 关键防护：必须校验 lastLyricSongId 匹配当前歌曲，防止切歌时旧歌词异步残留写入新歌缓存文件
        const playbackSongKey = getLyricSongKey(playbackSong);
        if (settings.enableServerLyricCache !== false && currentRawLrc && lastLyricSongId === playbackSongKey) {
            try {
                const _lyricHeaders = { 'Content-Type': 'application/json' };
                Object.assign(_lyricHeaders, getUserAuthHeaders());
                // x-user-token 现在由 getUserAuthHeaders 统一管理
                fetch(`${API_BASE}/cache/lyric`, {
                    method: 'POST',
                    headers: _lyricHeaders,
                    body: JSON.stringify({
                        songInfo: { ...playbackSong, quality: currentQuality },
                        lyricsObj: { lyric: currentRawLrc, tlyric: currentRawTlrc, rlyric: currentRawRlrc, lxlyric: currentRawKlrc }
                    })
                }).catch(e => console.warn('[Lyric] 音质确定后重写服务端缓存失败:', e));
            } catch (e) { }
        }

        // [Removed] 这里的代理逻辑已统一移动至 fetchSongUrl 阶段处理，确保预加载地址一致性

        // A native media event and play() rejection may report the same failure.
        const claimMediaRecovery = () => {
            if (currentRecoveryState?.thisRequestId !== thisRequestId ||
                playbackRecoveryTriggeredForRequestId === thisRequestId) return false;
            playbackRecoveryTriggeredForRequestId = thisRequestId;
            shouldAutoRecoverPlayback = false;
            return true;
        };
        currentPlaybackErrorHandler = async event => {
            if (!shouldAutoRecoverPlayback || !claimMediaRecovery()) return;
            prefetchManager.invalidate(song, prefetchQuality, prefetchedResult);
            currentPlaybackErrorHandler = null;
            const savedTime = Math.max(audio.currentTime || 0, lastKnownPlaybackTime || 0);
            const recoveryEpoch = currentRecoveryState?.recoveryEpoch;
            const mediaError = audio.error || (event?.cacheTransportStall
                ? Object.assign(new Error('音频缓冲超时停滞'), { code: 'PLAYBACK_CACHE_STALL' })
                : new Error('媒体播放失败'));
            if (canRetryCachedTransport(mediaError, currentRecoveryState, urlResult)) {
                void runRecoveryFlow(mediaError, savedTime, currentRecoveryState, urlResult);
                return;
            }
            const isOnline = await checkServerOnline();
            if (currentRecoveryState?.thisRequestId !== thisRequestId || currentRecoveryState.recoveryEpoch !== recoveryEpoch) return;
            if (!isOnline) {
                reconnectServerAndResume(playbackSong, savedTime, currentQuality || targetQuality, index);
                return;
            }
            if (['normal', 'cache'].includes(urlResult.sourceType)) {
                try { localStorage.removeItem(`lx_url_${cleanSongData(playbackSong).id}_${currentQuality || targetQuality}`); } catch (_) { }
            }
            void runRecoveryFlow(mediaError, savedTime, currentRecoveryState, urlResult);
        };
        audio.addEventListener('error', currentPlaybackErrorHandler, { once: true });

        if (currentRecoveryState) {
            currentRecoveryState.cacheMediaOwner = urlResult.verifiedPlaybackCache ? playbackAccount() : '';
            currentRecoveryState.cacheMediaScope = urlResult.verifiedPlaybackCache ? cacheUpgradeContext() : '';
        }
        if (!noPlay) armPlaybackCacheUpgrade(currentRecoveryState?.originalSong || song, urlResult,
            currentRecoveryState?.cacheTargetQuality, thisRequestId, currentRecoveryState?.explicitQuality);
        audio.src = finalUrl;
        sourceAssigned = true;

        if (window._resumeInfo && window._resumeInfo.time > 0) {
            const resumeInfo = window._resumeInfo;
            const currentSongId = cleanSongData(playbackSong)?.id;
            const resumeSongId = cleanSongData(resumeInfo.song)?.id;
            delete window._resumeInfo;

            if (currentSongId && resumeSongId && currentSongId === resumeSongId) {
                const targetResumeTime = resumeInfo.time;
                const resumeRequestId = thisRequestId;
                const onMeta = () => {
                    if (currentRecoveryState?.thisRequestId !== resumeRequestId) return;
                    if (targetResumeTime > 0 && targetResumeTime < (audio.duration || Infinity)) {
                        try {
                            audio.currentTime = targetResumeTime;
                            console.log('[Resume] 已定位恢复至断点时间:', targetResumeTime);
                        } catch (e) { }
                    }
                };
                if (audio.readyState >= 1) {
                    onMeta();
                } else {
                    audio.addEventListener('loadedmetadata', onMeta, { once: true });
                }
            }
        }

        if (noPlay) {
            setPlayerStatus('', false);
            updatePlayButton(false);
            return;
        }

        try {
            if (settings.enableCrossfade && !audio.isRemote) audio.volume = 0;
            else if (!audio.isRemote) audio.volume = typeof currentVolume !== 'undefined' ? currentVolume : 1;

            shouldAutoRecoverPlayback = true;
            await audio.play();
            if (currentLoadingRequestId !== thisRequestId) return;

            if (settings.enableCrossfade && !audio.isRemote) fadeVolume(typeof currentVolume !== 'undefined' ? currentVolume : 1, 1000);

            setPlayerStatus('', !audio.paused);
            updatePlayButton(!audio.paused);

            if (RecoveryToast.isActive()) {
                const targetPlatform = typeof getSourceName === 'function' ? getSourceName(playbackSong.source) : playbackSong.source.toUpperCase();
                const targetQualityName = currentQuality && window.QualityManager ? window.QualityManager.getQualityDisplayName(currentQuality) : (currentQuality || '').toUpperCase();
                RecoveryToast.success(`已成功换至 [${targetPlatform}] ${targetQualityName} 播放`);
            }

            // Save history and handle list logic
            savePlayHistory(playbackSong, currentQuality);
            const finalAdd = shouldAddToDefault !== null ? shouldAddToDefault : (currentPlayingScope === 'network' || currentPlayingScope === 'songlist' || currentPlayingScope === 'leaderboard');
            if (finalAdd) {
                addToDefaultList(playbackSong);
                // 切换逻辑说明：
                // - 搜索结果(network)：updatePlaylist 把队列设为搜索结果，开启设置才把队列切换到 defaultList
                // - 歌单/排行榜(songlist/leaderboard)：updatePlaylist 已把队列设为歌单/排行榜，
                //   开启设置=保持歌单/排行榜队列(do nothing)，关闭设置=退回 defaultList
                const isSongListOrLeaderboard = currentPlayingScope === 'songlist' || currentPlayingScope === 'leaderboard';

                let fallbackTriggered = false;
                if (isSongListOrLeaderboard) {
                    // 歌单/排行榜：关闭"切换歌单"时，才退回 defaultList
                    const shouldFallback = settings.switchPlaylistOnSongListPlay === false;
                    if (shouldFallback && typeof currentListData !== 'undefined' && currentListData.defaultList) {
                        currentPlaylist = currentListData.defaultList;
                        fallbackTriggered = true;
                    }
                } else {
                    // 搜索结果：关闭"切换歌单"时，才退回 defaultList
                    const shouldSearchFallback = settings.switchPlaylistOnSearchPlay === false;
                    if (shouldSearchFallback && typeof currentListData !== 'undefined' && currentListData.defaultList) {
                        currentPlaylist = currentListData.defaultList;
                        fallbackTriggered = true;
                    }
                }

                if (fallbackTriggered) {
                    const targetId = (typeof cleanSongData === 'function') ? cleanSongData(playbackSong).id : (playbackSong.id || playbackSong.songmid);
                    const newIdx = currentPlaylist.findIndex(s => s.id === targetId);
                    currentIndex = newIdx !== -1 ? newIdx : 0;
                    currentPlayingScope = 'local_list';
                    window.currentViewingListId = 'default';
                    if (typeof renderQueue === 'function' && document.getElementById('queue-list')) {
                        renderQueue();
                        if (typeof scrollToCurrentSongInQueue === 'function') {
                            setTimeout(() => scrollToCurrentSongInQueue(false), 100);
                        }
                    }
                }
            }
        } catch (playError) {
            // Only browser autoplay blocking needs a manual click. Decode, network,
            // and unsupported-source failures should continue through auto recovery.
            if (currentLoadingRequestId !== thisRequestId) return;
            const isAbort = playError && (playError.name === 'AbortError' || playError.code === 20);
            if (isAbort) {
                shouldAutoRecoverPlayback = false;
                return;
            }

            const isAutoplayBlocked = playError && playError.name === 'NotAllowedError';
            if (isAutoplayBlocked) {
                shouldAutoRecoverPlayback = false;
                console.warn('[Player] Playback blocked by browser autoplay policy:', playError);
                setPlayerStatus('请点击播放按钮');
            } else if (claimMediaRecovery()) {
                prefetchManager.invalidate(song, prefetchQuality, prefetchedResult);
                console.error('[Player] Playback failed:', playError);
                const savedTime = Math.max(audio.currentTime || 0, lastKnownPlaybackTime || 0);
                await runRecoveryFlow(audio.error || playError, savedTime, currentRecoveryState, urlResult);
            }
        }

        // [Trigger Prefetch] 确保即便 play() 被拦截也尝试发起下一首预读
        if (currentLoadingRequestId === thisRequestId) prefetchNextSong();

    } catch (error) {
        if (currentLoadingRequestId !== thisRequestId || error?.name === 'AbortError') return;
        if (error?.code === 'CACHE_LOOKUP_UNAVAILABLE') {
            setPlayerStatus('服务器缓存暂时无法连接，请重试');
            showError(error.message);
            updatePlayButton(false);
            return;
        }
        console.error('[Player] Error:', error);

        if (currentRecoveryState && currentRecoveryState.thisRequestId === thisRequestId && !noPlay) {
            for (const platform of error.triedPlatforms || []) {
                if (!currentRecoveryState.triedPlatforms.includes(platform)) currentRecoveryState.triedPlatforms.push(platform);
            }
            // Before src is assigned the media element still belongs to the old song.
            const savedTime = sourceAssigned
                ? Math.max(audio.currentTime || 0, lastKnownPlaybackTime || 0)
                : (currentRecoveryState.savedResumeTime || 0);
            await runRecoveryFlow(error, savedTime);
        } else {
            setPlayerStatus('播放失败');
            showError(`播放失败: ${error.message || '未知错误'}`);
            updatePlayButton(false);
        }
    } finally {
        if (currentLoadingRequestId === thisRequestId) {
            currentLoadingRequestId = 0;
            currentLoadingSongId = null;
        }
    }
}

// 设置播放器状态文本
/**
 * 设置播放器状态文本
 * @param {string} status 状态文本
 * @param {boolean|null} isPlaying 播放状态
 * @param {boolean} isLoading 是否显示加载/缓冲动画
 */
function setPlayerStatus(status, isPlaying = null, isLoading = false) {
    const statusEl = document.getElementById('player-status');
    if (!statusEl) return;

    // 如果指定了加载状态，自动应用跳动动画
    if (isLoading && typeof status === 'string') {
        statusEl.innerHTML = `<span class="animate-loading-dots">${status}<span>.</span><span>.</span><span>.</span></span>`;
        return;
    }

    // 处理其他固定文本状态
    if (typeof status === 'string' && (status.includes('请点击') || status.includes('即将跳过'))) {
        // [Fix] 如果音频已经在播放，忽略“请点击”提示，直接落入下方获取实时状态逻辑，避免 UI 冲突
        if (status.includes('请点击') && audio && !audio.paused) {
            // Fall through to show real playStatus
        } else {
            statusEl.innerText = status;
            return;
        }
    }

    // 构建状态文本
    let statusText = '';

    // 确定播放状态
    if (isPlaying === null) {
        // 从 audio 元素获取当前状态
        isPlaying = !audio.paused;
    }

    const playStatus = isPlaying ? '播放中' : '暂停中';


    // 获取音质显示名称
    const qualityName = currentQuality ? window.QualityManager.getQualityDisplayName(currentQuality) : '';

    // 组合状态文本
    if (qualityName) {
        statusText = `${playStatus} (${qualityName})`;
    } else {
        statusText = playStatus;
    }

    // 根据链接来源添加提示
    if (currentSourceType === 'cache') {
        statusText += ' 【缓存链接】';
    } else if (currentSourceType === 'server_cache') {
        statusText += currentCacheFolder === 'music' ? ' 【已下载】' : currentCacheFolder === 'custom' ? ' 【自定义】' : ' 【缓存】';
    } else if (currentSourceType === 'openlist') {
        statusText += ' 【OpenList】';
    }

    statusEl.innerText = statusText;
}


// 保存播放历史
function savePlayHistory(song, quality) {
    try {
        const history = JSON.parse(localStorage.getItem('play_history') || '[]');
        history.unshift({
            ...song,
            quality,
            playedAt: Date.now()
        });
        // 只保留最近 50 条
        localStorage.setItem('play_history', JSON.stringify(history.slice(0, 50)));
    } catch (e) {
        console.error('[Player] 保存播放历史失败:', e);
    }
}

function getConfiguredAddMusicLocationType() {
    return window.CONFIG && window.CONFIG['list.addMusicLocationType'] === 'bottom' ? 'bottom' : 'top';
}

function addMusicByConfiguredLocation(list, music) {
    const addMusicLocationType = getConfiguredAddMusicLocationType();
    if (addMusicLocationType === 'bottom') {
        list.push(music);
    } else {
        list.unshift(music);
    }
    return addMusicLocationType;
}

// 添加到默认列表 (试听列表)
async function addToDefaultList(song) {
    if (!currentListData || !currentListData.defaultList) return;

    try {
        const cleanedData = cleanSongData(song);
        const targetId = cleanedData.id;
        const list = currentListData.defaultList;

        // Check if exists
        const idx = list.findIndex(s => s.id === targetId);

        if (idx !== -1) {
            // Already exists, move to top
            list.splice(idx, 1);
        }

        const addMusicLocationType = addMusicByConfiguredLocation(list, cleanedData);

        // Limit size to avoid bloat (e.g., 200 songs)
        if (list.length > 200) {
            if (addMusicLocationType === 'bottom') {
                list.splice(0, list.length - 200);
            } else {
                list.length = 200;
            }
        }

        // Sync
        await pushDataChange();

        // Refresh sidebar to update count
        renderMyLists(currentListData);
    } catch (e) {
        console.error('[DefaultList] 添加失败:', e);
    }
}

/**
 * 更新当前播放列表并开始播放指定歌曲
 * @param {Array} list 歌曲列表
 * @param {number} startIndex 开始播放的索引 (默认 0)
 * @param {string} scope 搜索范围/来源 (用于播放逻辑识别)
 * @param {boolean} shouldAddToDefault 是否加入默认(试听)列表
 */
function updatePlaylist(list, startIndex = 0, scope = 'local_list', shouldAddToDefault = null) {
    if (!list || list.length === 0) {
        showError('播放列表为空');
        return;
    }

    if (settings.autoFilterDislikedSongs !== false && window.DislikeManager && window.currentViewingListId !== 'dislike_songs') {
        const targetSong = list[startIndex]; // The explicitly played song
        list = list.filter((song, idx) => {
            // Do not filter out the song being clicked/played right now
            if (song === targetSong || idx === startIndex) return true;
            return !window.DislikeManager.isDisliked(song);
        });

        // Update startIndex to reflect new position
        if (targetSong) {
            startIndex = list.indexOf(targetSong);
            if (startIndex === -1) startIndex = 0; // fallback
        }
    }

    // [New] Deduplicate by quality if setting enabled
    if (settings.deduplicatePlaylistByQuality && window.QualityManager) {
        const targetSong = list[startIndex];
        const targetId = targetSong ? (targetSong.songmid || targetSong.id) : null;

        const deduplicated = [];
        const seenIds = new Map(); // id -> index in deduplicated

        list.forEach((song) => {
            const id = song.songmid || song.id;
            if (!id) {
                deduplicated.push(song);
                return;
            }

            const qualityAttr = song.quality || song.type || '128k';

            if (seenIds.has(id)) {
                const existingIdx = seenIds.get(id);
                const existingSong = deduplicated[existingIdx];
                const existingQuality = existingSong.quality || existingSong.type || '128k';

                const p1 = window.QualityManager.QUALITY_PRIORITY.indexOf(existingQuality);
                const p2 = window.QualityManager.QUALITY_PRIORITY.indexOf(qualityAttr);

                // Priority index: smaller means better quality.
                // Lower index is higher quality
                if (p2 !== -1 && (p1 === -1 || p2 < p1)) {
                    deduplicated[existingIdx] = song;
                }
            } else {
                seenIds.set(id, deduplicated.length);
                deduplicated.push(song);
            }
        });

        // Find new startIndex based on targetId (identity matching)
        if (targetId) {
            const newIndex = deduplicated.findIndex(s => (s.songmid || s.id) === targetId);
            if (newIndex !== -1) startIndex = newIndex;
        }

        list = deduplicated;
    }

    // [New] Use a shallow copy to prevent mutations from affecting the source list
    currentPlaylist = [...list];
    queuedNextSongs = [];
    preSelectedNextIndex = null;
    currentPlayingScope = scope;

    // 如果是从网络搜索或歌单来源，确保 playSong 能识别并更新 UI/历史
    playSong(currentPlaylist[startIndex], startIndex, null, false, false, shouldAddToDefault);
    if (playMode === 'random') {
        resetRandomPlayState();
    }

    console.log(`[Queue] 播放列表已更新 (${currentPlaylist.length} 首), 来源: ${scope}, 加入默认列表: ${shouldAddToDefault}`);

    // Refresh queue UI if it's open
    if (!document.getElementById('queue-drawer').classList.contains('translate-x-full')) {
        renderQueue();
    }
}
window.updatePlaylist = updatePlaylist;

window.appendToCurrentPlaylist = function (songs) {
    if (!Array.isArray(songs) || !songs.length) return 0;
    const existingIds = new Set(currentPlaylist.map(s => String(s?.id || `${s?.name}::${s?.singer}`)));
    const added = [];
    for (const s of songs) {
        if (!s?.name) continue;
        const key = String(s.id || `${s.name}::${s.singer}`);
        if (existingIds.has(key)) continue;
        existingIds.add(key);
        added.push(s);
    }
    if (!added.length) return 0;
    currentPlaylist.push(...added);
    const drawer = document.getElementById('queue-drawer');
    if (drawer && !drawer.classList.contains('translate-x-full')) {
        renderQueue();
    }
    return added.length;
};

// 显示错误提示（现代化 Toast）
// 移除旧版 showError，由后文统一的 showToast 驱动
// 占位图片变色

// 全局图片设置助手，处理占位图逻辑
window.setImg = (id, src, fallbackOpts) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (fallbackOpts && fallbackOpts.title) {
        el.dataset.fallbackTitle = fallbackOpts.title;
        if (fallbackOpts.subtitle !== undefined) el.dataset.fallbackSubtitle = fallbackOpts.subtitle || '';
        if (fallbackOpts.badge !== undefined) el.dataset.fallbackBadge = fallbackOpts.badge || '';
        if (fallbackOpts.width) el.dataset.fallbackW = String(fallbackOpts.width);
        if (fallbackOpts.height) el.dataset.fallbackH = String(fallbackOpts.height);
        if (fallbackOpts.compact !== undefined) el.dataset.fallbackCompact = fallbackOpts.compact ? '1' : '';
    }
    const hasCustomFallback = Boolean(window.CoverPlaceholder?.buildSvg && (fallbackOpts?.title || el.dataset.fallbackTitle));
    const isLogoSrc = !src || String(src).includes('logo.svg');

    if (isLogoSrc && hasCustomFallback) {
        el.classList.remove('is-placeholder');
        el.style.backgroundImage = 'none';
        el.src = window.CoverPlaceholder.buildSvg({
            title: fallbackOpts?.title || el.dataset.fallbackTitle,
            subtitle: fallbackOpts?.subtitle ?? el.dataset.fallbackSubtitle ?? '',
            badge: fallbackOpts?.badge ?? el.dataset.fallbackBadge ?? '',
            width: Number(fallbackOpts?.width || el.dataset.fallbackW) || 300,
            height: Number(fallbackOpts?.height || el.dataset.fallbackH) || 300,
            compact: fallbackOpts?.compact ?? (el.dataset.fallbackCompact === '1'),
        });
        el.onerror = null;
        return;
    }

    if (el.src.includes('logo.svg') && src && !isLogoSrc) {
        el.classList.add('is-placeholder');
        const handleLoad = () => {
            el.classList.remove('is-placeholder');
            el.removeEventListener('load', handleLoad);
            el.removeEventListener('error', handleLoad);
        };
        el.addEventListener('load', handleLoad);
        el.addEventListener('error', handleLoad);
    } else if (isLogoSrc) {
        el.classList.add('is-placeholder');
    } else {
        el.classList.remove('is-placeholder');
    }

    if (src) el.src = src;
    el.onerror = () => {
        if (window.CoverPlaceholder?.applyFallback && (fallbackOpts?.title || el.dataset.fallbackTitle)) {
            window.CoverPlaceholder.applyFallback(el, fallbackOpts);
            return;
        }
        el.src = '/music/assets/logo.svg';
        el.classList.add('is-placeholder');
    };
};

function updateDocumentTitle() {
    const song = currentPlayingSong;
    let nextTitle = DEFAULT_DOCUMENT_TITLE;

    if (song) {
        const lyricText = (
            settings?.showTitleLyric &&
            typeof audio !== 'undefined' &&
            !audio.paused &&
            currentLyricIndex >= 0 &&
            Array.isArray(currentLyricLines) &&
            currentLyricLines[currentLyricIndex] &&
            currentLyricLines[currentLyricIndex].text
        ) ? currentLyricLines[currentLyricIndex].text.trim() : '';

        if (lyricText) {
            nextTitle = lyricText;
        } else if (settings?.showTitleSongInfo) {
            const name = (song.name || '').trim();
            const singer = (song.singer || '').trim();
            nextTitle = (name && singer) ? `${name} - ${singer}` : (name || singer || DEFAULT_DOCUMENT_TITLE);
        }
    }

    if (document.title !== nextTitle) {
        document.title = nextTitle;
    }
}

function updatePlayerInfo(song, actualQuality) {
    updateDocumentTitle();
    window.RatingManager?.current(song);
    window.SongMvManager?.syncPlayerButton(song);
    // Bottom Player - 更新标题
    const titleEl = document.getElementById('player-title');
    if (titleEl) {
        titleEl.innerText = song.name;
        titleEl.setAttribute('data-text', song.name);
        titleEl.classList.add('truncate');
        titleEl.classList.remove('overflow-hidden');

        // 点击搜索此歌曲
        titleEl.onclick = (e) => {
            e.stopPropagation();
            performSearch(song.name, song.source);
        };
        titleEl.classList.add('hover:text-emerald-500', 'cursor-pointer', 'transition-colors');
    }

    // Bottom Player - 更新来源标签
    const sourceEl = document.getElementById('player-source');
    if (sourceEl) {
        if (song.source) {
            // Without an explicitly resolved quality, only show the source.
            // This prevents the player's badge from claiming a higher advertised quality.
            const resolvedQuality = actualQuality === undefined
                ? (song === currentPlayingSong ? currentQuality : null)
                : actualQuality;
            const qualityTags = resolvedQuality ? getQualityTags({ quality: resolvedQuality }) : '';
            sourceEl.innerHTML = getSourceTag(song.source) + qualityTags;
            sourceEl.className = 'flex-shrink-0 flex items-center gap-1.5';
            sourceEl.classList.remove('hidden');
        } else {
            sourceEl.innerHTML = '';
            sourceEl.classList.add('hidden');
        }
    }

    // Bottom Player - 更新艺术家
    const artistEl = document.getElementById('player-artist');
    if (artistEl) {
        artistEl.innerText = song.singer;
        artistEl.setAttribute('data-text', song.singer);
        artistEl.classList.add('truncate');
        artistEl.classList.remove('overflow-hidden');

        // 点击跳转到对应平台歌手简介（支持网易云/QQ，其他平台降级为搜索）
        artistEl.onclick = (e) => {
            e.stopPropagation();
            navigateToSongArtist(song.singer, song.source, song);
        };
        artistEl.classList.add('hover:text-emerald-500', 'cursor-pointer', 'transition-colors');
    }

    // 触发滚动检测
    applyMarqueeChecks();
    if (window.adjustMobilePlayerActions) {
        window.adjustMobilePlayerActions();
    }

    const imgUrl = getImgUrl(song);
    const coverFallback = { title: song.name || 'LX Music', subtitle: song.singer || '', badge: song.albumName || song.meta?.albumName || '', width: 320, height: 320 };

    setImg('player-cover', imgUrl, { ...coverFallback, compact: true, width: 120, height: 120 });
    setImg('sidebar-cover', imgUrl, { ...coverFallback, compact: true, width: 120, height: 120 });
    setImg('detail-cover', imgUrl, coverFallback);

    // Sidebar Mini Info
    document.getElementById('sidebar-song-info').classList.remove('hidden');
    const sideSongName = document.getElementById('sidebar-song-name');
    if (sideSongName) {
        sideSongName.innerText = song.name;
        sideSongName.onclick = (e) => {
            e.stopPropagation();
            performSearch(song.name, song.source);
        };
        sideSongName.classList.add('hover:text-emerald-500', 'cursor-pointer', 'transition-colors');
    }
    const sideSinger = document.getElementById('sidebar-singer');
    if (sideSinger) {
        sideSinger.innerText = song.singer;
        sideSinger.onclick = (e) => {
            e.stopPropagation();
            navigateToSongArtist(song.singer, song.source, song);
        };
        sideSinger.classList.add('hover:text-emerald-500', 'cursor-pointer', 'transition-colors');
    }

    // Detail View Info (Lyrics Page)
    const detailTitle = document.getElementById('detail-title');
    const detailContainer = document.getElementById('detail-title-container');

    if (detailTitle && detailContainer) {
        // 直接设置文本，由 CSS 处理双行换行和省略号
        detailTitle.innerText = song.name;
        detailTitle.classList.remove('animate-marquee');
        detailTitle.onclick = (e) => {
            e.stopPropagation();
            if (window.innerWidth < 1025) {
                toggleDetailCover();
            } else {
                performSearch(song.name, song.source);
            }
        };
        detailTitle.classList.add('hover:text-emerald-500', 'cursor-pointer', 'transition-colors');
    }

    const detailArtist = document.getElementById('detail-artist');
    if (detailArtist) {
        detailArtist.innerText = song.singer;
        detailArtist.onclick = async (e) => {
            e.stopPropagation();
            if (window.innerWidth < 1025) {
                toggleDetailCover();
            } else {
                const singers = String(song.singer || '').split(/[、&,，]| \/ /).map(s => s.trim()).filter(Boolean);
                let targetSinger = singers[0] || String(song.singer || '').trim();
                if (singers.length > 1) {
                    const selected = await showOptions('查看歌手', '识别到多个歌手，请选择要查看的对象：', singers.map(escapeHtmlText));
                    if (!selected) return;
                    targetSinger = selected;
                }
                if (typeof isLyricViewOpen !== 'undefined' && isLyricViewOpen) {
                    toggleLyrics();
                }
                navigateToSongArtist(targetSinger, song.source, song, { skipPicker: true });
            }
        };
        detailArtist.classList.add('hover:text-emerald-500', 'cursor-pointer', 'transition-colors');
    }


    // Update Like Button State (Collection Status)
    const btnLike = document.getElementById('player-like-btn');

    let isCollected = false;
    const activeListData = isUserLoggedIn() ? (window.myPersonalListData || currentListData) : currentListData;
    if (activeListData && song) {
        // 使用与添加时一致的标准化 ID 进行检查
        const cleanedSong = cleanSongData(song);
        if (cleanedSong) {
            const targetId = cleanedSong.id;
            if (activeListData.loveList && activeListData.loveList.some(s => s.id === targetId)) isCollected = true;
            if (!isCollected && activeListData.userList && activeListData.userList.some(ul => ul.list.some(s => s.id === targetId))) isCollected = true;
        }
    }

    // Bind click to Open Modal
    btnLike.onclick = (e) => {
        e.stopPropagation();
        openPlaylistAddModal();
    };

    if (isCollected) {
        btnLike.classList.add('text-red-500');
        btnLike.classList.remove('text-gray-300');
    } else {
        btnLike.classList.remove('text-red-500');
        btnLike.classList.add('text-gray-300');
    }
}

async function togglePlay() {
    // 忽略因为长按触发的 click 事件
    if (window.playBtnIsLongPress) {
        window.playBtnIsLongPress = false;
        return;
    }

    if (!currentPlayingSong && currentPlaylist.length) {
        playSongFromQueue(0);
        return;
    }
    if (audio.paused) {
        try {
            // [Crossfade] 如果开启了淡入淡出，先将进度置为 0，播放后再淡入
            if (settings.enableCrossfade && !audio.isRemote) {
                audio.volume = 0;
            }
            if (currentPlaybackErrorHandler) {
                audio.addEventListener('error', currentPlaybackErrorHandler, { once: true });
            }
            playbackRecoveryTriggeredForRequestId = 0;
            shouldAutoRecoverPlayback = true;
            await audio.play();
            updatePlayButton(!audio.paused);

            if (settings.enableCrossfade && !audio.isRemote) {
                fadeVolume(typeof currentVolume !== 'undefined' ? currentVolume : 1, 600);
            }
        } catch (e) {
            console.error("[Player] Play blocked:", e);
            if (e?.name !== 'NotAllowedError' && e?.name !== 'AbortError' && currentPlaybackErrorHandler) {
                await currentPlaybackErrorHandler();
            } else {
                shouldAutoRecoverPlayback = false;
            }
        }
    } else {
        if (currentRecoveryState) currentRecoveryState.recoveryEpoch = (currentRecoveryState.recoveryEpoch || 0) + 1;
        // [Crossfade] 如果开启了淡入淡出，先淡出再暂停
        if (settings.enableCrossfade && !audio.isRemote) {
            await fadeVolume(0, 600);
        }
        shouldAutoRecoverPlayback = false;
        if (playbackStallDetectionTimer) {
            clearTimeout(playbackStallDetectionTimer);
            playbackStallDetectionTimer = null;
        }
        audio.pause();
        if (window._autoSkipTimer) {
            clearTimeout(window._autoSkipTimer);
            window._autoSkipTimer = null;
        }
        updatePlayButton(false);
    }
}

function updatePlayButton(isPlaying) {
    const btn = document.getElementById('btn-play');
    btn.setAttribute('aria-label', isPlaying ? '暂停' : '播放');
    btn.innerHTML = isPlaying ? '<i class="fas fa-pause"></i>' : '<i class="fas fa-play ml-1"></i>';
}

/**
 * 播放下一首。具备自动跳过被预读器标记为“不可解析”的歌曲的能力。
 * @param {Number} depth 递归尝试深度，防止死循环
 */
function playNext() {
    const nextIndex = getNextIndex();
    if (nextIndex !== -1 && currentPlaylist[nextIndex]) {
        const nextSong = currentPlaylist[nextIndex];

        playSong(nextSong, nextIndex);
    } else {
        console.log('[Queue] No next song or reached end of order playlist');
    }
}

function playPrev() {
    if (currentPlaylist.length === 0) return;

    let prevIndex;

    switch (playMode) {
        case 'single':
            // 单曲循环：继续播放当前歌曲
            prevIndex = currentIndex;
            break;

        case 'random':
            // 随机播放：优先从历史播放栈回溯上一首，否则从本轮未播歌曲中随机选择
            if (currentPlaylist.length === 1) {
                prevIndex = 0;
            } else {
                const currentSong = currentIndex >= 0 ? currentPlaylist[currentIndex] : null;
                while (randomPlayHistory.length > 0 && randomPlayHistory[randomPlayHistory.length - 1] === currentSong) {
                    randomPlayHistory.pop();
                }
                prevIndex = -1;
                while (randomPlayHistory.length > 0) {
                    const prevSong = randomPlayHistory.pop();
                    const idx = currentPlaylist.indexOf(prevSong);
                    if (idx !== -1 && idx !== currentIndex) {
                        prevIndex = idx;
                        break;
                    }
                }
                if (prevIndex === -1) {
                    let candidates = [];
                    for (let i = 0; i < currentPlaylist.length; i++) {
                        if (i !== currentIndex && !randomPlayedSongs.has(currentPlaylist[i])) {
                            candidates.push(i);
                        }
                    }
                    if (candidates.length === 0) {
                        for (let i = 0; i < currentPlaylist.length; i++) {
                            if (i !== currentIndex) candidates.push(i);
                        }
                    }
                    prevIndex = candidates[Math.floor(Math.random() * candidates.length)];
                }
            }
            break;

        case 'order':
        case 'list':
        default:
            // 列表循环 & 顺序播放：播放上一首
            prevIndex = currentIndex - 1;
            if (prevIndex < 0) prevIndex = currentPlaylist.length - 1;
            break;
    }

    playSong(currentPlaylist[prevIndex], prevIndex);
}

// 音量淡入淡出辅助函数 (已优化为直通无爆音设置)
let volumeFadeInterval = null;
function fadeVolume(targetVolume, duration = 800) {
    if (volumeFadeInterval) {
        clearInterval(volumeFadeInterval);
        volumeFadeInterval = null;
    }
    if (audio.isRemote) return Promise.resolve();
    const finalVol = typeof targetVolume === 'number' ? targetVolume : (typeof currentVolume !== 'undefined' ? currentVolume : 1);
    audio.volume = Math.max(0, Math.min(1, finalVol));
    return Promise.resolve();
}

// Audio Events
audio.addEventListener('timeupdate', () => {
    if (audio.currentTime > 0) lastKnownPlaybackTime = audio.currentTime;
    if (playbackStallDetectionTimer && audio.currentTime > (audio._lxStallPosition ?? 0) + 0.25) {
        clearTimeout(playbackStallDetectionTimer);
        playbackStallDetectionTimer = null;
    }
    if (isDragging === 'progress') return; // Skip updating UI while user is dragging

    const current = audio.currentTime;
    const duration = audio.duration;

    // [Crossfade] 自然播放接近结束时提前淡出
    if (settings.enableCrossfade && !audio.isRemote && duration > 5 && (duration - current < 1.0)) {
        if (!window._isFadingOut) {
            window._isFadingOut = true;
            fadeVolume(0, 1000);
        }
    } else if (duration - current > 1.5) {
        window._isFadingOut = false;
    }

    document.getElementById('time-current').innerText = formatTime(current);
    document.getElementById('time-total').innerText = formatTime(duration);

    const pct = (current / duration) * 100;
    document.getElementById('progress-bar').style.width = `${pct}%`;

    // [iOS Fix] Throttled Media Session Position update for Dynamic Island / Lock Screen
    // 每秒同步一次进度，防止 iOS 将 Web Audio 桥接流识别为不可拖拽的“直播”
    const now = Date.now();
    if ('mediaSession' in navigator && (!window._lastMedPosUpdate || now - window._lastMedPosUpdate > 1000)) {
        updatePositionState();
        window._lastMedPosUpdate = now;
    }

    // 自动恢复：保存播放进度 (节流)
    if (settings.autoResume && (!window._lastStateSave || now - window._lastStateSave > 5000)) {
        savePlaybackState();
        window._lastStateSave = now;
    }
});

// Screen Wake Lock (NoSleep.js) Wrapper
let noSleepInstance = null;
function toggleNoSleep(enable) {
    if (typeof NoSleep === 'undefined') return;
    if (!noSleepInstance) {
        noSleepInstance = new NoSleep();
    }
    if (enable && settings.keepScreenAwake) {
        if (!noSleepInstance.isEnabled) {
            noSleepInstance.enable().catch(e => console.warn('[NoSleep] 启用失败:', e));
        }
    } else {
        if (noSleepInstance && noSleepInstance.isEnabled) {
            noSleepInstance.disable();
        }
    }
}

// Update Media Session State on Play/Pause
audio.addEventListener('play', () => {
    toggleNoSleep(true);
    // 确保播放时始终保持音调保真与倍速
    audio.preservesPitch = true;
    if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;
    if ('mozPreservesPitch' in audio) audio.mozPreservesPitch = true;
    audio.playbackRate = currentPlaybackRate || 1.0;

    if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'playing';
        updatePositionState(); // 恢复调用，防止播放瞬间系统推断的外插值错误飞越到最后
    }

    // [Fix] 这里的状态更新确保 UI 与实际播放状态同步 (e.g. 键盘媒体键控制)
    setPlayerStatus('', true); // 使用智能状态显示
    updatePlayButton(true);
    updateDocumentTitle();

    // [Notice] 我们不再在这里调用 lyricPlayer.play，而是等待 'playing' 事件
    // 这样可以避免在网络缓冲时歌词就开始跑
    if (lyricPlayer) {
        isUserScrolling = false; // 切回自动滚动模式

        // 隐藏滚动指示器
        const indicator = document.getElementById('lyric-scroll-indicator');
        if (indicator) {
            indicator.classList.add('hidden');
            indicator.style.display = 'none';
        }
    }
});

audio.addEventListener('playing', () => {
    // [Fix] 'playing' 事件表示音频真正开始震动输出，此时同步最准确
    setPlayerStatus('', true); // 恢复正常播放状态
    updateDocumentTitle();
    if ('mediaSession' in navigator) {
        updatePositionState(); // 立即同步
        if (currentPlayingSong) {
            updateMediaSessionMetadata(currentPlayingSong);
        }

        // [iOS & Bluetooth Sync] 针对 iOS 与车载蓝牙连接建立过程，在 500ms 和 1200ms 再次强制刷新元数据和进度
        // 确保车载蓝牙 (AVRCP 1.6+) 在音频通道完全激活后能获取到封面位图及最新播放位置
        setTimeout(() => {
            updatePositionState();
            if (currentPlayingSong && !audio.paused) {
                updateMediaSessionMetadata(currentPlayingSong);
            }
        }, 500);
        setTimeout(updatePositionState, 1200);
    }
    if (lyricPlayer) {
        lyricPlayer.play(audio.currentTime * 1000);
        isUserScrolling = false;
        scrollToActiveLine(true); // 强制对齐
    }
});

audio.addEventListener('pause', () => {
    toggleNoSleep(false);
    if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'paused';
    }

    // [Fix] 这里的状态更新确保 UI 与实际播放状态同步
    setPlayerStatus('', false); // 使用智能状态显示
    updatePlayButton(false);
    updateDocumentTitle();
    handleUnexpectedPlaybackPause();
    shouldAutoRecoverPlayback = false;

    if (lyricPlayer) {
        lyricPlayer.pause();
    }
    if (wordAnimationId) cancelAnimationFrame(wordAnimationId); // 立即停止行动画
    if (settings.autoResume) savePlaybackState();
});

// ========================================
// Auto-Resume State Logic
// ========================================

function savePlaybackState() {
    if (!currentPlayingSong && !currentPlaylist?.length) return null;
    try {
        const state = {
            song: currentPlayingSong,
            index: currentIndex,
            time: audio.currentTime,
            scope: currentPlayingScope,
            listId: window.currentViewingListId,
            // [Fix] 保存整个当前播放队列副本。
            // 限制长度为 300 首以兼顾性能和容量（通常足够临时列表使用）
            playlist: currentPlaylist ? currentPlaylist.slice(0, 300) : null,
            playMode: playMode,
            quality: currentQuality,
            timestamp: Date.now()
        };
        localStorage.setItem('lx_playback_state', JSON.stringify(state));
        return true;
    } catch (e) {
        console.error('[Resume] 无法保存播放状态:', e);
        return false;
    }
}

async function restorePlaybackState() {
    if (audio.isRemote) return;
    const nativeAudioRestore = sessionStorage.getItem('lx_native_audio_restore') === '1';
    sessionStorage.removeItem('lx_native_audio_restore');
    if (!settings.autoResume && !nativeAudioRestore) {
        return;
    }

    try {
        const saved = localStorage.getItem('lx_playback_state');
        if (!saved) {
            return;
        }

        const state = JSON.parse(saved);
        if (!state) return;
        if (!state.song) {
            if (Array.isArray(state.playlist) && state.playlist.length) {
                currentPlaylist = state.playlist.slice(0, 1000);
                currentIndex = -1;
                renderQueue();
            }
            return;
        }

        console.log('[Resume] 正在恢复上次内容:', state.song.name, '队列长度:', state.playlist ? state.playlist.length : 0);

        // 1. 恢复播放模式
        if (state.playMode) {
            playMode = state.playMode;
            updatePlayModeUI();
        }

        // 2. 恢复播放列表 (优先从持久化队列恢复)
        if (state.playlist && state.playlist.length > 0) {
            currentPlaylist = state.playlist;
            currentPlayingScope = state.scope || 'network';
        } else if (['local_list', 'local_all', 'songlist'].includes(state.scope)) {
            // 回退逻辑：如果队列没存，根据作用域恢复
            currentPlayingScope = state.scope;
            window.currentViewingListId = state.listId || 'default';
        }

        currentIndex = state.index >= 0 ? state.index : 0;
        if (playMode === 'random') {
            resetRandomPlayState();
        }
        currentPlayingSong = state.song;
        window.currentPlayingSong = state.song;
        currentQuality = state.quality || null;

        // 3. 更新 UI (静默更新)
        updatePlayerInfo(state.song, currentQuality);
        updateMediaSessionMetadata(state.song);
        renderQueue(); // 提前渲染队列 UI

        // 4. 设置恢复时间点
        const resumeTime = state.time || 0;
        window._resumeInfo = {
            time: resumeTime,
            song: state.song
        };

        // 5. 延迟加载播放源（静默模式）但不强制切换 Tab 破坏默认入口设置
        setTimeout(() => {
            if (audio.isRemote) return;
            if (state.scope === 'network' && currentSearchScope === 'network') {
                const searchView = document.getElementById('view-search');
                if (searchView && !searchView.classList.contains('hidden')) {
                    renderResults(currentPlaylist);
                }
            }

            // 初始化音频源但不立即播放（除非设置了自动播放，当前 playSong handles resumeTime）
            playSong(state.song, currentIndex, null, true);
        }, 800);

    } catch (e) {
        console.error('[Resume] 恢复播放状态失败:', e);
    }
}

// 辅助函数：根据 ID 查找列表内容
function findListById(data, id) {
    if (!data) return null;
    if (id === 'default') return data.defaultList;
    if (id === 'love') return data.loveList;
    const ul = data.userList.find(l => l.id === id);
    return ul ? ul.list : null;
}

// 辅助函数：获取所有歌曲（我的收藏）
function getAllSongs(data) {
    if (!data) return [];
    let all = [...data.defaultList, ...data.loveList];
    data.userList.forEach(l => {
        all = all.concat(l.list);
    });
    // 去重
    const seen = new Set();
    return all.filter(s => {
        const sid = s.id || s.songmid;
        if (seen.has(sid)) return false;
        seen.add(sid);
        return true;
    });
}

function updatePositionState() {
    if ('mediaSession' in navigator && navigator.mediaSession.setPositionState) {
        const duration = audio.duration;
        const currentTime = audio.currentTime;
        // 确保当 duration 有效，避免传入 NaN/Infinity
        if (Number.isFinite(duration) && duration > 0) {
            try {
                const pos = Math.max(0, Math.min(currentTime, duration));
                // 显式同步播放状态，解决 iOS UI 有时出现的按钮与实际状态不同步的问题
                if (audio.paused) {
                    navigator.mediaSession.playbackState = 'paused';
                } else {
                    navigator.mediaSession.playbackState = 'playing';
                }

                navigator.mediaSession.setPositionState({
                    duration: duration,
                    playbackRate: audio.playbackRate || 1,
                    position: pos
                });
            } catch (e) {
                console.warn('[MediaSession] Failed to update position state:', e);
            }
        }
    }
}
window.updatePositionState = updatePositionState; // 暴露给保活模块调用

// 歌曲播放结束时根据播放模式处理
audio.addEventListener('ended', () => {
    shouldAutoRecoverPlayback = false;
    updateDocumentTitle();
    playNext();
});

audio.addEventListener('canplay', () => {
    if ('mediaSession' in navigator) {
        updatePositionState();
    }
});

// Additional events to sync progress
audio.addEventListener('loadedmetadata', () => {
    updatePositionState();
    if (currentPlayingSong) {
        updateMediaSessionMetadata(currentPlayingSong);
    }
});
audio.addEventListener('ratechange', updatePositionState);
audio.addEventListener('seeked', () => {
    updatePositionState();
    setTimeout(updatePositionState, 200); // 针对跳转后的 iOS 二次确认
    if (lyricPlayer) {
        if (!audio.paused) {
            lyricPlayer.play(audio.currentTime * 1000);
        } else {
            // 如果处于暂停状态，只同步位置不启动计时器
            lyricPlayer.pause();
            const time = audio.currentTime * 1000;
            // 找到当前行并高亮
            const lineNum = lyricPlayer._findCurLineNum(time);
            if (lineNum !== undefined && lineNum >= 0) {
                syncLyricByLineNum(lineNum);
            }
        }
    }
});
function handlePlaybackStallOrWait(event) {
    if (event?.type === 'stalled' && !audio.isRemote && audio.readyState >= 3) return;
    setPlayerStatus('缓冲歌曲中', null, true);
    if (lyricPlayer) {
        lyricPlayer.pause();
    }
    if (audio.isRemote && !audio.readyState) return;
    if (audio.paused || audio.ended || isServerReconnecting) return;

    if (!playbackStallDetectionTimer) {
        const stallRequestId = currentRecoveryState?.thisRequestId;
        const stallSongId = cleanSongData(currentPlayingSong)?.id;
        const stallWasRemote = !!audio.isRemote;
        const stallSong = currentPlayingSong || null;
        const activeSourceType = typeof currentSourceType !== 'undefined' ? currentSourceType : '';
        const activeSrc = audio.src || audio.currentSrc || '';
        const stallIsLocalStream = !!(
            (stallSong && (stallSong.isLocal || stallSong.source === 'local' ||
                stallSong.source === 'custom' || stallSong._isCustomDir || stallSong.folder === 'custom')) ||
            activeSourceType === 'server_cache' ||
            activeSourceType === 'openlist' ||
            activeSrc.includes('/api/music/cache/file/') ||
            activeSrc.includes('/api/music/custom/file')
        );
        const stallTimeoutMs = stallIsLocalStream ? 30000 : 4000;
        const playhead = audio.currentTime || 0;
        audio._lxStallPosition = playhead;
        playbackStallDetectionTimer = setTimeout(() => {
            playbackStallDetectionTimer = null;
            if (!!audio.isRemote !== stallWasRemote || (audio.isRemote && !audio.readyState)) return;
            if (audio.paused || audio.ended || isServerReconnecting) return;
            if (currentRecoveryState?.thisRequestId !== stallRequestId || cleanSongData(currentPlayingSong)?.id !== stallSongId) return;
            // Use the same request-level claim as native errors and play rejection.
            // The handler also performs server reachability and reconnect checks.
            if (shouldAutoRecoverPlayback && currentPlaybackErrorHandler && (audio.currentTime || 0) <= playhead + 0.25) {
                void currentPlaybackErrorHandler({ cacheTransportStall: true });
            }
        }, stallTimeoutMs);
    }
}

audio.addEventListener('timeupdate', advancePlaybackCacheUpgrade);
audio.addEventListener('timeupdate', () => {
    // 锁屏或后台标签页下 requestAnimationFrame 会被暂停，通过 timeupdate 兜底同步 SMTC 与标题栏歌词
    if (!document.hidden || audio.paused || !lyricPlayer || !lyricPlayer.lines || !lyricPlayer.lines.length) return;
    if (!settings || (!settings.enableSmtcLyric && !settings.showTitleLyric)) return;
    const curTimeMs = (audio.currentTime || 0) * 1000;
    const lineNum = lyricPlayer._findCurLineNum(curTimeMs);
    if (lineNum !== undefined && lineNum >= 0 && lineNum !== currentLyricIndex) {
        syncLyricByLineNum(lineNum);
    }
});
document.addEventListener('visibilitychange', () => {
    if (!lyricPlayer || audio.paused || !lyricPlayer.lines || !lyricPlayer.lines.length) return;
    // 切换前后台/锁屏解锁时重新同步 LinePlayer，确保定时器在 rAF 与 setTimeout 间切换并对齐当前进度
    lyricPlayer.pause();
    lyricPlayer.play((audio.currentTime || 0) * 1000);
});
audio.addEventListener('seeking', () => { cacheUpgradePlayhead = null; });
for (const event of ['waiting', 'stalled']) {
    audio.addEventListener(event, () => {
        if (audio.isRemote || audio.paused || audio.ended || audio.readyState >= 3) return;
        cacheUpgradePlayhead = null;
        if (playbackCacheUpgrade) playbackCacheUpgrade.progressed = 0;
        void pausePlaybackCacheUpgrade();
    });
}

audio.addEventListener('waiting', handlePlaybackStallOrWait);
audio.addEventListener('stalled', handlePlaybackStallOrWait);

audio.addEventListener('playing', () => {
    if (playbackStallDetectionTimer) {
        clearTimeout(playbackStallDetectionTimer);
        playbackStallDetectionTimer = null;
    }
});

// Initialize Media Session Actions
if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', () => {
        if (audio.paused) return togglePlay();
    });
    navigator.mediaSession.setActionHandler('pause', () => {
        if (!audio.paused) return togglePlay();
    });
    navigator.mediaSession.setActionHandler('previoustrack', () => {
        playPrev();
    });
    navigator.mediaSession.setActionHandler('nexttrack', () => {
        playNext();
    });

    // Support seeking (Bidirectional Progress Control)
    navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (details.seekTime != null) {
            audio.currentTime = details.seekTime;
            updatePositionState();
        }
    });

    /* 
    // 注释掉以下两个 Handler 以确保 iOS 优先显示“上一曲/下一曲”按钮
    // 进度条的拖动由上面的 'seekto' 处理，不依赖这两个按钮
    navigator.mediaSession.setActionHandler('seekbackward', (details) => {
        const skipTime = details.seekOffset || 10;
        audio.currentTime = Math.max(audio.currentTime - skipTime, 0);
        updatePositionState();
    });
 
    navigator.mediaSession.setActionHandler('seekforward', (details) => {
        const skipTime = details.seekOffset || 10;
        audio.currentTime = Math.min(audio.currentTime + skipTime, audio.duration);
        updatePositionState();
    });
    */
}

const mediaSessionArtworkCache = new Map();
let mediaSessionMetadataSongKey = '';
let mediaSessionArtworkRequest = 0;

function resolveMediaSessionArtwork(imgUrl) {
    const fallback = { src: new URL('/music/assets/logo.png', window.location.href).href, sizes: '512x512', type: 'image/png' };
    let sourceUrl;
    let proxyUrl;
    try {
        const url = new URL(imgUrl, window.location.href);
        if (url.protocol === 'http:' || url.protocol === 'https:') {
            sourceUrl = url.href;
            if (url.origin !== window.location.origin) {
                proxyUrl = `/api/music/cover?url=${encodeURIComponent(url.href)}`;
            }
        } else if (url.protocol === 'data:' && /^data:image\/(png|jpeg|webp|gif);/i.test(imgUrl)) {
            sourceUrl = imgUrl;
        } else {
            return Promise.resolve(fallback);
        }
    } catch (_) { return Promise.resolve(fallback); }

    const cached = mediaSessionArtworkCache.get(sourceUrl);
    if (cached && Date.now() < cached.retryAfter) return cached.promise;
    const entry = { promise: null, retryAfter: Infinity };
    entry.promise = new Promise(resolve => {
        let image;
        let timer;
        let usingProxy = false;
        let settled = false;
        const finish = artwork => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            image.onload = image.onerror = null;
            // 失败后保留一分钟，避免每次系统媒体信息刷新都再次请求。
            entry.retryAfter = artwork === fallback ? Date.now() + 60000 : Infinity;
            resolve(artwork);
        };
        const failed = () => {
            clearTimeout(timer);
            image.onload = image.onerror = null;
            if (typeof image.removeAttribute === 'function') image.removeAttribute('src');
            if (proxyUrl && !usingProxy) {
                usingProxy = true;
                load(proxyUrl);
            } else finish(fallback);
        };
        const load = src => {
            image = new Image();
            // 外部图片必须通过 CORS 加载，才能安全导出 canvas。
            if (proxyUrl && !usingProxy) image.crossOrigin = 'anonymous';
            timer = setTimeout(failed, 10000);
            image.onload = () => {
                try {
                    const width = image.naturalWidth;
                    const height = image.naturalHeight;
                    if (!(width > 0 && height > 0)) throw new Error('Empty artwork');
                    const canvas = document.createElement('canvas');
                    canvas.width = canvas.height = 512;
                    const context = canvas.getContext('2d');
                    if (!context) throw new Error('Canvas unavailable');
                    context.fillStyle = '#ffffff';
                    context.fillRect(0, 0, 512, 512);
                    const scale = Math.min(512 / width, 512 / height);
                    const w = width * scale;
                    const h = height * scale;
                    context.drawImage(image, (512 - w) / 2, (512 - h) / 2, w, h);
                    const src = canvas.toDataURL('image/jpeg', 0.85);
                    if (!src.startsWith('data:image/jpeg;')) throw new Error('JPEG conversion unavailable');
                    finish({ src, sizes: '512x512', type: 'image/jpeg' });
                } catch (_) { failed(); }
            };
            image.onerror = failed;
            image.src = src;
        };
        load(sourceUrl);
    });
    mediaSessionArtworkCache.set(sourceUrl, entry);
    if (mediaSessionArtworkCache.size > 32) mediaSessionArtworkCache.delete(mediaSessionArtworkCache.keys().next().value);
    return entry.promise;
}

function updateMediaSessionMetadata(song) {
    if (!('mediaSession' in navigator) || !song) return;

    let imgUrl = getImgUrl(song);

    // 蓝牙 AVRCP 1.6+ 基本图像描述符 (BIP) 协议规范仅支持 JPEG 与 PNG 位图格式。
    // SVG 无法在蓝牙协议中传输，亦无法被移动端系统蓝牙服务转码为位图。
    // 遇到缺省或 SVG 图标时，回退到 512x512 的栅格 PNG 图标以确保车载蓝牙与锁屏正常显示封面。
    if (!imgUrl || imgUrl.endsWith('.svg') || imgUrl.includes('.svg') || imgUrl.includes('logo.svg')) {
        imgUrl = '/music/assets/logo.png';
    }

    // 升级协议至 HTTPS，规避 iOS ATS 与 Android cleartextTraffic 拦截
    if (typeof imgUrl === 'string') {
        if (imgUrl.startsWith('//')) {
            imgUrl = (window.location ? window.location.protocol : 'https:') + imgUrl;
        } else if (imgUrl.startsWith('http://') && window.location && window.location.protocol === 'https:') {
            imgUrl = imgUrl.replace(/^http:\/\//i, 'https://');
        }
    }

    // 确保为完整的绝对路径 URL
    let fullImgUrl;
    try {
        fullImgUrl = new URL(imgUrl, window.location.href).href;
    } catch (e) {
        fullImgUrl = imgUrl;
    }

    // 尺寸描述必须与实际图片一致；加载完成前先使用已知的 512px PNG。
    let artwork = [{ src: new URL('/music/assets/logo.png', window.location.href).href, sizes: '512x512', type: 'image/png' }];
    const songKey = JSON.stringify([song.source, song.songmid || song.songId || song.id || song.filename, song.name, song.singer]);
    const sameSong = mediaSessionMetadataSongKey === songKey;
    mediaSessionMetadataSongKey = songKey;
    const artworkRequest = ++mediaSessionArtworkRequest;

    try {
        const currentMeta = navigator.mediaSession.metadata;
        if (sameSong && currentMeta && currentMeta.artwork && currentMeta.artwork.length) {
            artwork = Array.from(currentMeta.artwork);
        }
        const songTitle = song.name || '';
        const songArtist = song.singer || '';

        // 开启 SMTC 歌词时保留同一歌曲的 title 与 artist，即使歌词恰好等于歌曲名，避免延迟刷新时被冲掉
        let targetTitle = songTitle;
        let targetArtist = songArtist;
        if (sameSong && currentMeta && settings && settings.enableSmtcLyric && currentMeta.title) {
            targetTitle = currentMeta.title;
            targetArtist = currentMeta.artist || songArtist;
        }

        navigator.mediaSession.metadata = new MediaMetadata({
            title: targetTitle,
            artist: targetArtist,
            album: song.albumName || (song.album && song.album.name) || (song.meta && song.meta.albumName) || '',
            artwork: artwork
        });
        resolveMediaSessionArtwork(fullImgUrl).then(image => {
            if (artworkRequest !== mediaSessionArtworkRequest || mediaSessionMetadataSongKey !== songKey) return;
            const latest = navigator.mediaSession.metadata;
            if (!latest) return;
            navigator.mediaSession.metadata = new MediaMetadata({
                title: latest.title, artist: latest.artist, album: latest.album, artwork: [image]
            });
        }).catch(e => console.warn('[MediaSession] Failed to prepare artwork:', e));
        // Reset playback state logic is handled by event listeners, but metadata update often implies new song start
        // updatePositionState() will be called when loadedmetadata fires for new source
    } catch (e) {
        console.warn('[MediaSession] Failed to update metadata:', e);
    }
}


function seek(e) {
    // Prevent seek if audio is not ready or has infinite duration (live stream)
    if (!audio.duration || !Number.isFinite(audio.duration)) return;

    const container = document.getElementById('progress-container');
    const rect = container.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const pct = Math.max(0, Math.min(1, x / rect.width)); // Clamp between 0 and 1
    const time = pct * audio.duration;

    // Ensure time is valid
    if (Number.isFinite(time)) {
        audio.currentTime = time;
    }
}

// ========== 音量控制 ==========
let currentVolume = 0.75; // 默认音量 75%
let isMuted = false;

// 初始化音量
audio.volume = currentVolume;
updateVolumeUI();
let volumeFollowsRemote = false;
audio.addEventListener('volumechange', () => {
    // Ignore ordinary native volume events (including crossfade automation).
    if (audio.isRemote) volumeFollowsRemote = true;
    else if (volumeFollowsRemote) {
        volumeFollowsRemote = false;
        try { localStorage.setItem('lx_volume', audio.volume.toString()); } catch (_) { }
    }
    else return;
    currentVolume = audio.volume;
    isMuted = audio.muted;
    updateVolumeUI();
});

// 设置音量
function setVolume(e) {
    const container = document.getElementById('volume-container');
    const rect = container.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const pct = Math.max(0, Math.min(1, x / rect.width)); // 限制在 0-1 之间

    currentVolume = pct;
    audio.volume = currentVolume;
    isMuted = false;

    updateVolumeUI();

    // 保存到本地存储
    try {
        localStorage.setItem('lx_volume', currentVolume.toString());
    } catch (e) {
        console.error('[Volume] 保存音量失败:', e);
    }
}

// 切换静音
function toggleMute() {
    isMuted = !isMuted;
    audio.muted = isMuted;
    updateVolumeUI();
}

// 更新音量 UI
function updateVolumeUI() {
    const volumeBar = document.getElementById('volume-bar');
    const volumeIcon = document.getElementById('volume-icon');

    if (volumeBar) {
        const displayVolume = isMuted ? 0 : currentVolume;
        volumeBar.style.width = `${displayVolume * 100}%`;
    }

    if (volumeIcon) {
        if (isMuted || currentVolume === 0) {
            volumeIcon.className = 'fas fa-volume-mute w-4';
        } else if (currentVolume < 0.5) {
            volumeIcon.className = 'fas fa-volume-down w-4';
        } else {
            volumeIcon.className = 'fas fa-volume-up w-4';
        }
    }
}

// ========== 播放模式 ==========
let playMode = 'list'; // 'list': 列表循环, 'single': 单曲循环, 'random': 随机播放, 'order': 顺序播放

// 设置播放模式
function setPlayMode(mode) {
    playMode = mode;
    // [Random Prefetch Fix] 切换模式时清空预读预选索引
    preSelectedNextIndex = null;
    if (mode === 'random') {
        resetRandomPlayState();
    }
    updatePlayModeUI();

    // 保存到本地存储
    try {
        localStorage.setItem('lx_play_mode', mode);
    } catch (e) {
        console.error('[PlayMode] 保存播放模式失败:', e);
    }

    // Close menu (Mobile/Click mode)
    const menu = document.getElementById('play-mode-menu');
    if (menu) menu.classList.remove('force-visible');

    // 使用统一的 Toast 系统显示提示
    showSuccess(`播放模式：${getPlayModeName(mode)}`);
}

// 切换播放模式菜单（适配移动端点击）
function togglePlayModeMenu(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('play-mode-menu');
    if (menu) {
        menu.classList.toggle('force-visible');
    }
}

// 切换播放倍速菜单（适配移动端点击）
function togglePlaybackRateMenu(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('playback-rate-menu');
    if (menu) {
        menu.classList.toggle('force-visible');
    }
}

// 设置播放倍速
function setPlaybackRate(rate) {
    if (audio.isRemote && parseFloat(rate) !== 1) {
        showInfo('Chromecast 当前使用正常播放速度');
        return;
    }
    currentPlaybackRate = parseFloat(rate);
    audio.playbackRate = currentPlaybackRate;
    if (lyricPlayer) {
        lyricPlayer.setPlaybackRate(currentPlaybackRate);
        // 强制同步当前音频时间，确保位置严格匹配
        lyricPlayer.play(audio.currentTime * 1000);
        isUserScrolling = false; // 重置手动滚动模式，进入自动跟随
        scrollToActiveLine(true); // 立即对齐并滚动到当前行
    }
    updatePlaybackRateUI();

    // 关闭菜单
    const menu = document.getElementById('playback-rate-menu');
    if (menu) menu.classList.remove('force-visible');

    // 增加提示
    showInfo(`播放速度：${rate}x`);
}

// 更新播放倍速 UI
function updatePlaybackRateUI() {
    const btn = document.getElementById('playback-rate-btn');
    if (btn) {
        btn.innerText = currentPlaybackRate === 1.0 ? '1.0x' : `${currentPlaybackRate}x`;
        btn.classList.toggle('text-emerald-500', currentPlaybackRate !== 1.0);
    }

    const options = document.querySelectorAll('.playback-rate-option');
    options.forEach(opt => {
        const rate = parseFloat(opt.dataset.rate);
        if (rate === currentPlaybackRate) {
            opt.classList.add('active-option', 'font-bold');
        } else {
            opt.classList.remove('active-option', 'font-bold');
        }
    });
}

// 监听全局点击，关闭菜单
document.addEventListener('click', (e) => {
    // 关闭播放模式菜单
    const pmMenu = document.getElementById('play-mode-menu');
    const pmBtn = document.getElementById('play-mode-btn');
    if (pmMenu && pmBtn && !pmMenu.contains(e.target) && !pmBtn.contains(e.target)) {
        pmMenu.classList.remove('force-visible');
    }

    // 关闭倍速菜单
    const prMenu = document.getElementById('playback-rate-menu');
    const prBtn = document.getElementById('playback-rate-btn');
    if (prMenu && prBtn && !prMenu.contains(e.target) && !prBtn.contains(e.target)) {
        prMenu.classList.remove('force-visible');
    }
});

// 更新播放模式 UI
function updatePlayModeUI() {
    const btn = document.getElementById('play-mode-btn');
    const options = document.querySelectorAll('.play-mode-option');

    // 更新按钮图标和颜色
    if (btn) {
        const icons = {
            'list': 'fa-redo',
            'single': 'fa-redo-alt',
            'random': 'fa-random',
            'order': 'fa-play'
        };
        const colors = {
            'list': 'text-emerald-500',
            'single': 'text-blue-500',
            'random': 'text-purple-500',
            'order': 'text-gray-500'
        };

        const icon = btn.querySelector('i');
        if (icon) {
            icon.className = `fas ${icons[playMode]}`;
            btn.className = `${colors[playMode]} hover:opacity-80 transition-colors`;
            btn.title = getPlayModeName(playMode);
        }
    }

    // 高亮当前选中的选项
    options.forEach(opt => {
        if (opt.dataset.mode === playMode) {
            opt.classList.add('active-option', 'font-bold');
        } else {
            opt.classList.remove('active-option', 'font-bold');
        }
    });
}

function getPlayModeName(mode) {
    const names = {
        'list': '列表循环',
        'single': '单曲循环',
        'random': '随机播放',
        'order': '顺序播放'
    };
    return names[mode] || '未知';
}

function formatTime(s) {
    if (!s || isNaN(s)) return '00:00';
    const min = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${min < 10 ? '0' + min : min}:${sec < 10 ? '0' + sec : sec}`;
}


// Load settings from localStorage
function loadSettings() {
    try {
        const saved = localStorage.getItem('lx_settings');
        if (saved) {
            const loaded = JSON.parse(saved);
            settings = normalizeStoredSettings({ ...settings, ...loaded });
            console.log('[Settings] 加载设置成功:', settings);
        }
    } catch (e) {
        console.error('[Settings] 加载设置失败:', e);
    }

    // 同步 UI 状态
    syncSettingsUI();
    setupNetworkListAutoCheck();

    // 从服务端拉取后台任务检测到的网络歌单更新状态
    if (typeof syncServerNetworkListUpdates === 'function') {
        syncServerNetworkListUpdates();
    }
}

// ========== 键盘快捷键逻辑 ==========
let seekTimer = null;
let isLongPress = false;

function handleSeekKey(direction, action) {
    if (action === 'down') {
        if (seekTimer) return; // 已经在处理中

        // 初始步长跳转 (默认 5% 长度)
        let delta = direction === 'forward' ? 10 : -10;
        if (audio.duration && Number.isFinite(audio.duration)) {
            delta = audio.duration * (direction === 'forward' ? 0.05 : -0.05);
        }

        audio.currentTime = Math.max(0, Math.min(audio.duration, audio.currentTime + delta));

        // 设置长按逻辑 (500ms 后进入连续推进模式)
        seekTimer = setTimeout(() => {
            isLongPress = true;
            seekTimer = setInterval(() => {
                const step = direction === 'forward' ? 2 : -2; // 每 100ms 推进 2s = 20s/s
                audio.currentTime = Math.max(0, Math.min(audio.duration, audio.currentTime + step));
            }, 100);
        }, 500);
    } else {
        // 松开按键，重置状态
        if (seekTimer) {
            if (isLongPress) clearInterval(seekTimer);
            else clearTimeout(seekTimer);
            seekTimer = null;
            isLongPress = false;
        }
    }
}

function changeVolume(delta) {
    currentVolume = Math.max(0, Math.min(1, currentVolume + delta));
    audio.volume = currentVolume;
    isMuted = false;
    updateVolumeUI();
    try {
        localStorage.setItem('lx_volume', currentVolume.toString());
    } catch (e) { }
}

// 注册全局键盘监听
document.addEventListener('keydown', (e) => {
    const mvModal = document.getElementById('discover-mv-modal');
    if (mvModal && !mvModal.classList.contains('hidden')) return;
    if (!settings.enableKeyboardShortcuts || e.target.closest?.('[role="dialog"]')) return;

    // 如果焦点在输入框中，忽略快捷键
    const target = e.target;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
        return;
    }

    switch (e.code) {
        case 'Space':
            // Preserve Space activation for focused native and custom controls.
            if (e.defaultPrevented || target.closest?.('button, summary, select, [role="button"], [role="checkbox"], [role="switch"]')) return;
            e.preventDefault();
            togglePlay();
            break;
        case 'ArrowUp':
            e.preventDefault();
            changeVolume(0.05);
            break;
        case 'ArrowDown':
            e.preventDefault();
            changeVolume(-0.05);
            break;
        case 'ArrowLeft':
            e.preventDefault();
            handleSeekKey('backward', 'down');
            break;
        case 'ArrowRight':
            e.preventDefault();
            handleSeekKey('forward', 'down');
            break;
        case 'BracketLeft': // '['
            playPrev();
            break;
        case 'BracketRight': // ']'
            playNext();
            break;
        case 'KeyL':
            toggleLyrics();
            break;
        case 'Digit1':
            if (e.altKey) switchTab('search');
            break;
        case 'Digit2':
            if (e.altKey) switchTab('songlist');
            break;
        case 'Digit3':
            if (e.altKey) switchTab('leaderboard');
            break;
        case 'Digit4':
            if (e.altKey) switchTab('favorites');
            break;
        case 'Digit5':
            if (e.altKey) switchTab('settings');
            break;
        case 'Digit6':
            if (e.altKey) switchTab('about');
            break;
        case 'Digit7':
            if (e.altKey) switchTab('discover');
            break;
        case 'KeyB':
            if (e.altKey) {
                e.preventDefault();
                if (typeof toggleDesktopSidebar === 'function') toggleDesktopSidebar();
            }
            break;
        case 'KeyF':
            updateSetting('showFooterVisualizer', !settings.showFooterVisualizer);
            break;
        case 'KeyG':
            updateSetting('showDetailVisualizer', !settings.showDetailVisualizer);
            break;
        case 'KeyH':
            if (typeof toggleCacheDrawer === 'function') toggleCacheDrawer();
            break;
        case 'KeyJ':
            if (typeof toggleDownloadDrawer === 'function') toggleDownloadDrawer();
            break;
        case 'KeyQ':
            if (typeof toggleQueueDrawer === 'function') toggleQueueDrawer();
            break;
    }
});

document.addEventListener('keyup', (e) => {
    if (!settings.enableKeyboardShortcuts || e.target.closest?.('[role="dialog"]')) return;
    if (e.code === 'ArrowLeft') handleSeekKey('backward', 'up');
    if (e.code === 'ArrowRight') handleSeekKey('forward', 'up');
});

function getRemasterStorageUsername() {
    const username = currentListData?.username || localStorage.getItem('lx_sync_user') || '_open';
    return !username || username === 'default' ? '_open' : username;
}

async function toggleRemasterFeature(enabled) {
    const toggle = document.getElementById('setting-enable-remaster');
    try {
        await updateSetting('enableRemaster', !!enabled);
        if (toggle) toggle.checked = !!window.settings?.enableRemaster;
        window.LocalMusicManager?.syncRemasterVisibility();
    } catch (e) {
        if (toggle) toggle.checked = !!window.settings?.enableRemaster;
        showError(e.message || '更新洗版设置失败');
    }
}

window.getRemasterStorageUsername = getRemasterStorageUsername;
window.toggleRemasterFeature = toggleRemasterFeature;

let subsonicPrefSequence = 0;
async function loadSubsonicAddToDefaultPreference() {
    const seq = ++subsonicPrefSequence;
    const card = document.getElementById('setting-subsonic-add-to-default-card');
    const toggle = document.getElementById('setting-subsonic-add-to-default');
    const status = document.getElementById('subsonic-add-to-default-status');
    if (!card || !toggle) return;

    const permissionEnabled = window.lx_config?.['subsonic.addToDefaultList'] !== false;
    if (!window.lx_config || !permissionEnabled) {
        card.classList.add('hidden');
        toggle.checked = false;
        toggle.disabled = true;
        if (status) status.classList.add('hidden');
        return;
    }

    card.classList.remove('hidden');
    toggle.checked = false;
    toggle.disabled = true;
    const user = localStorage.getItem('lx_sync_user');
    if (!user || !isUserLoggedIn()) {
        if (status) {
            status.textContent = '登录本地账号后可设置';
            status.classList.remove('hidden');
        }
        return;
    }

    if (status) status.classList.add('hidden');
    try {
        if (typeof ensureUserAuthToken === 'function') await ensureUserAuthToken();
        if (seq !== subsonicPrefSequence || localStorage.getItem('lx_sync_user') !== user) return;
        const headers = typeof getUserAuthHeaders === 'function' ? getUserAuthHeaders() : {};
        const res = await fetch('/api/music/subsonic-preferences', { headers });
        const data = await res.json();
        if (seq !== subsonicPrefSequence || localStorage.getItem('lx_sync_user') !== user) return;
        if (!res.ok) throw new Error(data.error || '读取失败');
        if (data.permissionEnabled === false) {
            card.classList.add('hidden');
            return;
        }
        toggle.checked = data.addToDefaultList === true;
        toggle.disabled = false;
    } catch (e) {
        if (seq === subsonicPrefSequence && localStorage.getItem('lx_sync_user') === user && status) {
            status.textContent = '读取失败：' + (e.message || e);
            status.classList.remove('hidden');
        }
    }
}

async function setSubsonicAddToDefaultList(enabled) {
    const seq = ++subsonicPrefSequence;
    const user = localStorage.getItem('lx_sync_user');
    const toggle = document.getElementById('setting-subsonic-add-to-default');
    if (toggle) toggle.disabled = true;
    try {
        if (typeof ensureUserAuthToken === 'function') await ensureUserAuthToken();
        if (seq !== subsonicPrefSequence || localStorage.getItem('lx_sync_user') !== user) return;
        const headers = {
            ...(typeof getUserAuthHeaders === 'function' ? getUserAuthHeaders() : {}),
            'Content-Type': 'application/json',
        };
        const res = await fetch('/api/music/subsonic-preferences', {
            method: 'POST',
            headers,
            body: JSON.stringify({ addToDefaultList: !!enabled }),
        });
        const data = await res.json();
        if (seq !== subsonicPrefSequence || localStorage.getItem('lx_sync_user') !== user) return;
        if (!res.ok) throw new Error(data.error || '保存失败');
        if (toggle) toggle.checked = data.addToDefaultList === true;
        if (typeof showSuccess === 'function') {
            showSuccess(enabled ? '已开启 Subsonic 播放加入默认列表（仅当前账号）' : '已关闭 Subsonic 播放加入默认列表');
        }
    } catch (e) {
        if (seq === subsonicPrefSequence && localStorage.getItem('lx_sync_user') === user) {
            if (toggle) toggle.checked = !enabled;
            if (typeof showError === 'function') showError(e.message || '保存失败');
        }
    } finally {
        if (toggle && seq === subsonicPrefSequence && localStorage.getItem('lx_sync_user') === user) {
            toggle.disabled = false;
        }
    }
}
window.loadSubsonicAddToDefaultPreference = loadSubsonicAddToDefaultPreference;
window.setSubsonicAddToDefaultList = setSubsonicAddToDefaultList;

async function updateSetting(key, value) {
    if (SETTINGS_UI_MAP[key]?.normalize) {
        value = SETTINGS_UI_MAP[key].normalize(value);
    }
    const restrictedKeys = ['enableServerCache', 'enableServerLyricCache', 'serverCacheLocation', 'serverCacheNamingPattern', 'downloadConcurrency', 'enableOnlyDownloadMode', 'enableRemaster', 'preferredQuality', 'enablePublicSources', 'embedLyricToFile', 'preferServerCache'];
    const isPublic = !isUserLoggedIn() || currentListData?.username === '_open' || currentListData?.username === 'default' || window.isViewingPublicFavorites;
    const enablePublicRestriction = window.lx_config?.['user.enablePublicRestriction'];
    const enableLoginCacheRestriction = window.lx_config?.['user.enableLoginCacheRestriction'];
    const isAdmin = !!localStorage.getItem('lx_admin_password');

    // 权限校验：针对不同用户类型的受限设置项校验 (置灰逻辑由 syncSettingsUI 同步)
    const isRestricted = !isAdmin && (
        (isPublic && enablePublicRestriction) ||
        (!isPublic && enableLoginCacheRestriction)
    );

    if (restrictedKeys.includes(key) && isRestricted) {
        showError('权限不足：公开受限模式下修改该设置项受限，请先验证管理员身份。');
        const authorized = await handleAdminAuth('该设置项受限，请输入管理员密码以修改');
        if (!authorized) {
            syncSettingsUI(key, settings[key]); // 还原 UI
            return;
        }
    }

    if (key === 'networkListAutoCheckInterval') {
        const intervalMs = parseNetworkListAutoCheckInterval(value);
        if (intervalMs === null) {
            showError('无效的自动检测间隔，请使用 30m / 6h / 1d 等格式');
            syncSettingsUI(key, settings[key]);
            return;
        }
    }

    settings[key] = value;
    window.settings = settings; // 确保全局引用同步
    try {
        localStorage.setItem('lx_settings', JSON.stringify(settings));
        console.log(`[Settings] ${key} 已更新为:`, value);
    } catch (e) {
        console.error('[Settings] 保存设置失败:', e);
    }
    // 实时同步 UI 并应用效果
    syncSettingsUI(key, value);
    if (key === 'preferLocalLyrics' && currentPlayingSong) { lastLyricSongId = null; void fetchLyric(currentPlayingSong, currentQuality); }
    if (key === 'networkListAutoCheckInterval' || key === 'autoUpdateNetworkList') {
        setupNetworkListAutoCheck();
        if (typeof refreshTaskScheduleStatus === 'function') {
            setTimeout(refreshTaskScheduleStatus, 300);
        }
    }

    // [New] Push to server if enabled
    if (settings.saveAccountSettingsToFile) {
        pushSettingsToServer();
    }

    // Special handlers for visual changes
    if (key.includes('Visualizer') || key.startsWith('visualizer')) {
        if (window.musicVisualizer) {
            // 如果正在播放且开启了开关，尝试强制初始化 (防止第一次点击开关没反应)
            if (typeof audio !== 'undefined' && !audio.paused && (settings.showFooterVisualizer || settings.showDetailVisualizer)) {
                window.musicVisualizer.init();
            }
            window.musicVisualizer.applySettings();
        }

        // 更新透明度数值显示
        if (key === 'visualizerOpacity') {
            const el = document.getElementById('visualizer-opacity-value');
            if (el) el.innerText = value;
        }
    }

    if (key === 'playerBackground') {
        applyPlayerBackground(value);
    }

    if (key === 'playerDynamicEffect') {
        applyPlayerDynamicEffect(value);
    }

    if (key === 'enablePublicSources') {
        if (typeof updateSourceScopeUI === 'function') updateSourceScopeUI();
        if (typeof renderCustomSources === 'function') renderCustomSources();
    }
}
//缓存设置
// 核心设置项映射表: [key]: { id: 'element-id', type: 'checkbox|value|custom', action: (val) => { ... } }
const SETTINGS_UI_MAP = {
    // 逻辑 (Logic)
    defaultEntry: { id: 'setting-default-entry', type: 'value' },
    switchPlaylistOnSearchPlay: { id: 'setting-switch-playlist-search', type: 'checkbox' },
    mergeAggregatedSearch: {
        id: 'setting-merge-aggregated-search',
        type: 'checkbox',
        action: (enabled) => syncMergeSourcePriorityUI(enabled)
    },
    mergeSourcePriority: {
        id: 'setting-merge-source-priority',
        type: 'custom',
        normalize: normalizeMergeSourcePriority,
        action: () => renderMergeSourcePriorityTags()
    },
    switchPlaylistOnSongListPlay: { id: 'setting-switch-playlist-songlist', type: 'checkbox' },
    discoverAutoConvert: { id: 'setting-discover-auto-convert', type: 'checkbox' },
    discoverAppleCountry: { id: 'setting-discover-apple-country', type: 'value' },
    discoverConvertOrder: {
        id: 'setting-discover-convert-order',
        type: 'custom',
        normalize: normalizeDiscoverConvertOrder,
        action: () => renderDiscoverSettingsUI()
    },
    autoFilterDislikedSongs: { id: 'setting-auto-filter-disliked', type: 'checkbox' },
    autoResume: { id: 'setting-auto-resume', type: 'checkbox' },
    autoCompactPlaybar: { id: 'setting-auto-compact-playbar', type: 'checkbox' },
    enableAutoSwitchSource: { id: 'setting-auto-switch-source', type: 'checkbox' },
    enableAutoSwitchApiSource: { id: 'setting-auto-switch-api-source', type: 'checkbox' },
    enableAutoSkipOnError: { id: 'setting-auto-skip-on-error', type: 'checkbox' },
    enableAutoDegradeQuality: { id: 'setting-auto-degrade-quality', type: 'checkbox' },
    playbackErrorPriority: { id: 'setting-playback-error-priority', type: 'value' },
    enablePreloader: {
        id: 'setting-enable-preloader', type: 'checkbox',
        action: (enabled) => { if (!enabled) prefetchManager.clear(); }
    },
    disablePreloadSkip: { id: 'setting-disable-preload-skip', type: 'checkbox', normalize: () => true, readOnly: true },
    deduplicatePlaylistByQuality: { id: 'setting-deduplicate-playlist', type: 'checkbox' },
    enableSmtcLyric: {
        id: 'setting-enable-smtc-lyric',
        type: 'checkbox',
        action: (v) => {
            // 关闭时立即恢复 MediaSession title / artist 为歌曲名 / 歌手名
            if (!v && 'mediaSession' in navigator && navigator.mediaSession.metadata && currentPlayingSong) {
                try {
                    navigator.mediaSession.metadata.title = currentPlayingSong.name;
                    navigator.mediaSession.metadata.artist = currentPlayingSong.singer;
                } catch (e) { /* ignore */ }
            }
        }
    },
    downloadConcurrency: {
        id: 'setting-download-concurrency',
        type: 'value',
        normalize: normalizeDownloadConcurrency,
        action: (v) => {
            if (window.SystemDownloadManager && window.SystemDownloadManager.maxConcurrent !== v) {
                window.SystemDownloadManager.updateMaxConcurrent(v);
            }
        }
    },
    enableRemaster: {
        id: 'setting-enable-remaster',
        type: 'checkbox',
        action: () => window.LocalMusicManager?.syncRemasterVisibility()
    },
    enableKeyboardShortcuts: {
        id: 'setting-enable-shortcuts',
        type: 'checkbox',
        action: (v) => {
            const list = document.getElementById('shortcuts-cheatsheet-container');
            if (list) {
                if (v) {
                    list.classList.remove('opacity-40', 'pointer-events-none');
                } else {
                    list.classList.add('opacity-40', 'pointer-events-none');
                }
            }
            const collapseBtn = document.getElementById('sidebar-collapse-btn');
            const expandBtn = document.getElementById('sidebar-expand-btn');
            if (collapseBtn) collapseBtn.title = v ? '折叠侧边栏 (Alt+B)' : '折叠侧边栏';
            if (expandBtn) expandBtn.title = v ? '展开侧边栏 (Alt+B)' : '展开侧边栏';
        }
    },
    enableCrossfade: { id: 'setting-enable-crossfade', type: 'checkbox', normalize: () => false, readOnly: true },
    keepScreenAwake: {
        id: 'setting-keep-screen-awake',
        type: 'checkbox',
        action: (v) => toggleNoSleep(v && !audio.paused)
    },
    enablePersistentToken: {
        id: 'setting-enable-persistent-token',
        type: 'checkbox',
        action: (v) => {
            const container = document.getElementById('token-list-container');
            if (container) {
                if (v) {
                    container.classList.remove('hidden', 'opacity-50', 'pointer-events-none');
                } else {
                    container.classList.add('hidden', 'opacity-50', 'pointer-events-none');
                }
            }
        }
    },

    // 显示 (Display)
    showSidebarSongInfo: {
        id: 'setting-show-sidebar-info',
        type: 'checkbox',
        action: (v) => {
            const sidebarInfo = document.querySelector('.sidebar-song-info-wrapper');
            if (sidebarInfo) v ? sidebarInfo.classList.add('md:block') : sidebarInfo.classList.remove('md:block');
        }
    },
    showTitleSongInfo: {
        id: 'setting-show-title-song-info',
        type: 'checkbox',
        action: () => updateDocumentTitle()
    },
    showTitleLyric: {
        id: 'setting-show-title-lyric',
        type: 'checkbox',
        action: () => updateDocumentTitle()
    },
    showLyricTranslation: {
        id: 'setting-show-lyric-translation',
        type: 'checkbox',
        action: () => (lyricPlayer && currentRawLrc) && applyLyricUpdate()
    },
    showLyricRoma: {
        id: 'setting-show-lyric-roma',
        type: 'checkbox',
        action: () => (lyricPlayer && currentRawLrc) && applyLyricUpdate()
    },
    swapLyricTransRoma: {
        id: 'setting-swap-lyric-trans-roma',
        type: 'checkbox',
        action: () => (lyricPlayer && currentRawLrc) && applyLyricUpdate()
    },
    enableLyricGlow: {
        id: 'setting-enable-lyric-glow',
        type: 'checkbox',
        action: (v) => {
            // 同时更新歌词详情容器和歌词内容容器，实现实时生效
            const dv = document.getElementById('view-player-detail');
            if (dv) v ? dv.classList.add('enable-lyric-glow') : dv.classList.remove('enable-lyric-glow');
            const lc = document.getElementById('lyric-content');
            if (lc) v ? lc.classList.add('enable-lyric-glow') : lc.classList.remove('enable-lyric-glow');
        }
    },
    playerBackground: {
        id: 'setting-player-background',
        type: 'value',
        action: (v) => applyPlayerBackground(v)
    },
    playerDynamicEffect: {
        id: 'setting-player-dynamic-effect',
        type: 'value',
        action: (v) => applyPlayerDynamicEffect(v)
    },
    lyricFontSize: {
        id: 'lyric-font-size-slider',
        type: 'value',
        action: (v) => {
            const valEl = document.getElementById('lyric-font-size-value');
            if (valEl) valEl.innerText = v;
            document.documentElement.style.setProperty('--lyric-font-size', `${v}rem`);
        }
    },
    lyricFontFamily: {
        id: 'lyric-font-family-select',
        type: 'value',
        action: (v) => document.documentElement.style.setProperty('--lyric-font-family', v || 'inherit')
    },

    // 视觉效果 (Visualizer)
    showFooterVisualizer: { id: 'setting-show-footer-visualizer', type: 'checkbox' },
    iosAdaptiveVisualizer: { id: 'setting-ios-adaptive-visualizer', type: 'checkbox' },
    footerVisualizerStyle: { id: 'setting-footer-visualizer-style', type: 'value' },
    showDetailVisualizer: { id: 'setting-show-detail-visualizer', type: 'checkbox' },
    detailVisualizerStyle: { id: 'setting-detail-visualizer-style', type: 'value' },
    visualizerGlobalStyle: { id: 'setting-visualizer-global-style', type: 'value' },
    vuMeterTheme: { id: 'setting-vu-meter-theme', type: 'value' },
    visualizerOpacity: {
        id: 'setting-visualizer-opacity',
        type: 'value',
        action: (v) => {
            const valEl = document.getElementById('visualizer-opacity-value');
            if (valEl) valEl.innerText = v;
        }
    },

    // 系统 & 网络 (System & Network)
    autoUpdateNetworkList: { id: 'setting-auto-update-list', type: 'checkbox' },
    networkListAutoCheckInterval: {
        id: 'setting-network-list-auto-check-interval',
        type: 'value',
        action: (v) => {
            if (typeof updateIntervalPickerDisplay === 'function') {
                updateIntervalPickerDisplay(v);
            }
        }
    },
    saveAccountSettingsToFile: { id: 'setting-save-settings-to-file', type: 'checkbox' },
    enableLyricCache: { id: 'setting-enable-lyric-cache', type: 'checkbox' },
    enableSongUrlCache: { id: 'setting-enable-url-cache', type: 'checkbox' },
    enableServerCache: { id: 'setting-enable-server-cache', type: 'checkbox' },
    preferLocalLyrics: { id: 'setting-prefer-local-lyrics', type: 'checkbox' },
    enableServerLyricCache: { id: 'setting-enable-server-lyric-cache', type: 'checkbox' },
    embedLyricToFile: { id: 'setting-embed-lyric-to-file', type: 'checkbox' },
    preferServerCache: { id: 'setting-prefer-server-cache', type: 'checkbox' },
    enableOnlyDownloadMode: { id: 'setting-only-download-mode', type: 'checkbox' },
    localDownloadPlaybackMode: {
        id: 'setting-local-download-playback-mode',
        type: 'value',
        normalize: value => ['web', 'potplayer', 'vlc', 'iina'].includes(value) ? value : 'web',
        action: () => {
            if (window.SystemDownloadManager && typeof window.SystemDownloadManager.renderList === 'function') {
                window.SystemDownloadManager.renderList();
            }
        }
    },
    serverCacheLocation: { id: 'setting-server-cache-location', type: 'value' },
    serverCacheNamingPattern: {
        id: 'setting-server-cache-naming',
        type: 'value',
        normalize: value => ['standard', 'simple', 'singer_name_quality_album', 'singer_name', 'name_singer'].includes(value) ? value : 'simple'
    },
    enableProxyPlayback: { id: 'toggle-proxy-playback', type: 'checkbox' },
    enableProxyDownload: { id: 'toggle-proxy-download', type: 'checkbox' },
    enableAutoProxy: { id: 'toggle-auto-proxy', type: 'checkbox' },
    enableCustomProxy: {
        id: 'toggle-custom-proxy',
        type: 'checkbox',
        action: (v) => {
            const row = document.getElementById('custom-proxy-url-row');
            if (row) row.classList.toggle('hidden', !v);
        }
    },
    customProxyUrl: { id: 'custom-proxy-url-input', type: 'value' },
    enablePublicSources: { id: 'toggle-public-sources', type: 'checkbox' },
    preferredQuality: {
        id: 'quality-select',
        type: 'value',
        action: (v, isSingle) => {
            if (isSingle && window.showSuccess && window.QualityManager) {
                window.showSuccess(`默认音质已设置为: ${window.QualityManager.getQualityDisplayName(v)}`);
            }
        }
    },
    hotSearchLimit: {
        id: 'hot-search-limit-input',
        type: 'value',
        action: () => currentSearchScope === 'network' && document.getElementById('search-results-header')?.classList.contains('hidden') && showInitialSearchState()
    },
    itemsPerPage: { id: 'items-per-page-select', type: 'value' },
    enableClientModeSync: { id: 'setting-client-mode-sync', type: 'checkbox' }
};

//缓存设置项
function syncSettingsUI(key = null, value = null) {
    const isPublic = !isUserLoggedIn() || currentListData?.username === '_open' || currentListData?.username === 'default' || window.isViewingPublicFavorites;
    const enablePublicRestriction = window.lx_config?.['user.enablePublicRestriction'];
    const enableLoginCacheRestriction = window.lx_config?.['user.enableLoginCacheRestriction'];
    const isAdmin = !!localStorage.getItem('lx_admin_password');
    const restrictedKeys = ['enableServerCache', 'enableServerLyricCache', 'serverCacheLocation', 'serverCacheNamingPattern', 'downloadConcurrency', 'enableOnlyDownloadMode', 'enableRemaster', 'preferredQuality', 'enablePublicSources', 'embedLyricToFile', 'preferServerCache'];

    const updateItem = (itemKey, itemValue, isSingle) => {
        const config = SETTINGS_UI_MAP[itemKey];
        if (!config) return;

        if (config.normalize) itemValue = config.normalize(itemValue);
        if (settings[itemKey] !== itemValue) {
            settings[itemKey] = itemValue;
            window.settings = settings;
        }
        const el = document.getElementById(config.id);
        if (el) {
            if (config.type === 'checkbox') el.checked = !!itemValue;
            else el.value = itemValue;

            // 禁用受限设置项 (针对公开受限或登录用户受限)
            const isRestricted = !isAdmin && (
                (isPublic && enablePublicRestriction) ||
                (!isPublic && enableLoginCacheRestriction)
            );

            if (restrictedKeys.includes(itemKey) && isRestricted) {
                el.disabled = true;
                const container = el.closest('.flex.items-center.justify-between') || el.closest('.setting-item') || el.parentElement;
                if (container) container.classList.add('opacity-40', 'pointer-events-none');
            } else if (restrictedKeys.includes(itemKey)) {
                el.disabled = false;
                const container = el.closest('.flex.items-center.justify-between') || el.closest('.setting-item') || el.parentElement;
                if (container) container.classList.remove('opacity-40', 'pointer-events-none');
            }
        }

        if (el && config.readOnly) el.disabled = true;
        if (config.action) config.action(itemValue, isSingle);
    };

    // [新增] 更新管理员 UI 状态 (标签、按钮)
    if (typeof updateAdminUI === 'function') updateAdminUI();

    if (key !== null && value !== null) {
        // 单项更新
        updateItem(key, value, true);
    } else {
        // 全局同步
        Object.keys(SETTINGS_UI_MAP).forEach(itemKey => {
            const val = settings[itemKey];
            // 处理默认值逻辑 (如果 settings 中没有，则可能需要 fallback 或跳过)
            if (val !== undefined) {
                updateItem(itemKey, val, false);
            }
        });
    }

    // 更新存储统计与缓存大小
    updateStorageStatsUI();
    updateServerCacheSize();
}

/**
 * 应用播放页背景样式
 * @param {string} mode - 'blur', 'solid', 'dark'
 */
function playerLuminance(rgb) {
    return rgb.map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
}
function playerContrastColor(color, backgrounds) {
    const source = (/^#[0-9a-f]{6}$/i.test(color) ? color : '#10b981').slice(1).match(/.{2}/g).map(v => parseInt(v, 16));
    const bg = backgrounds.map(playerLuminance);
    const target = bg.reduce((a, b) => a + b, 0) / bg.length > 0.4 ? 0 : 255;
    for (let step = 0; step <= 100; step++) {
        const rgb = source.map(v => Math.round(v + (target - v) * step / 100));
        const lum = playerLuminance(rgb);
        if (bg.every(v => (Math.max(lum, v) + 0.05) / (Math.min(lum, v) + 0.05) >= 4.5)) {
            return '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
        }
    }
    return target ? '#ffffff' : '#000000';
}
function isAppThemeLight() {
    const root = document.documentElement;
    if (root.classList.contains('theme-light')) return true;
    const appearance = root.getAttribute('data-appearance');
    if (appearance === 'light') return true;
    if (appearance === 'dark') return false;
    return !root.classList.contains('dark');
}

function applyPlayerBackground(mode) {
    const detailBg = document.getElementById('view-player-detail');
    const bgCover = document.getElementById('detail-bg-cover');
    const bgOverlay = document.getElementById('player-detail-bg-overlay');
    if (!detailBg || !bgCover || !bgOverlay) return;
    if (!['blur', 'solid', 'dark', 'aurora', 'midnight', 'paper'].includes(mode)) mode = 'blur';
    detailBg.dataset.appliedBackground = mode;

    const isLight = isAppThemeLight();
    const root = document.documentElement;
    const rootStyle = getComputedStyle(root);
    const panel = rootStyle.getPropertyValue('--bg-panel').trim() || (isLight ? '#ffffff' : '#1f2937');
    const parse = hex => hex.replace('#', '').match(/.{2}/g).map(v => parseInt(v, 16));

    // 根据明暗主题定制不同背景色谱（黑色背景保持纯黑不变）
    const styles = {
        // 1. 黑色背景：无论明亮还是暗黑，始终保持纯黑
        dark: ['#000000', [[0, 0, 0], [31, 31, 31]]],

        // 2. 封面虚化：明亮模式采用通透纯净白磨砂，暗黑模式采用深邃暗夜磨砂
        blur: isLight
            ? ['rgba(255, 255, 255, 0.74)', [[255, 255, 255], [235, 240, 248]]]
            : ['rgba(12, 18, 28, 0.74)', [[9, 13, 20], [66, 70, 76]]],

        // 3. 极光渐变：明亮模式薄荷晨曦浅色流光，暗黑模式深邃极光流光
        aurora: isLight
            ? ['linear-gradient(135deg, #dcfce7 0%, #e0e7ff 50%, #ccfbf1 100%)', [[220, 252, 231], [224, 231, 255]]]
            : ['linear-gradient(135deg, #123c42 0%, #24264d 50%, #101827 100%)', [[16, 24, 39], [63, 84, 99]]],

        // 4. 午夜渐变：明亮模式晴空蓝灰晨风，暗黑模式午夜深海幽蓝
        midnight: isLight
            ? ['linear-gradient(155deg, #e0f2fe 0%, #e2e8f0 55%, #f1f5f9 100%)', [[224, 242, 254], [226, 232, 240]]]
            : ['linear-gradient(155deg, #253551 0%, #121826 60%, #080c14 100%)', [[8, 12, 20], [64, 78, 102]]],

        // 5. 暖雾纸感：明亮模式温暖素雅羊皮纸，暗黑模式复古暗调古卷
        paper: isLight
            ? ['linear-gradient(135deg, #fdfbf7 0%, #f4ece1 100%)', [[253, 251, 247], [244, 236, 225]]]
            : ['linear-gradient(135deg, #2d2621 0%, #1c1714 100%)', [[45, 38, 33], [28, 23, 20]]],

        // 6. 纯色背景：跟随主题面板色自适应明亮/暗黑
        solid: [panel, [parse(panel.startsWith('#') ? panel : (isLight ? '#ffffff' : '#1f2937'))]]
    };

    const [background, samples] = styles[mode];
    if (mode === 'solid') {
        const base = samples[0];
        samples.push(base.map(v => Math.round(v * 0.88)), base.map(v => Math.round(v * 0.88 + 31)));
    }

    bgCover.style.display = mode === 'blur' ? 'block' : 'none';
    bgCover.style.opacity = isLight ? '0.45' : '0.4';
    bgOverlay.className = 'absolute inset-0';
    bgOverlay.style.background = background;
    bgOverlay.style.backdropFilter = mode === 'blur' ? 'blur(60px)' : 'none';

    // 浅色模式判断：黑色背景绝不走浅色，其余模式在明亮模式下均自适应为浅色
    const isLightBg = mode !== 'dark' && (isLight || playerLuminance(samples[0]) > 0.4);

    // 动态调整底色
    if (mode === 'dark') {
        detailBg.style.backgroundColor = '#000000';
    } else if (isLightBg) {
        detailBg.style.backgroundColor = mode === 'paper' ? '#fdfbf7' : (mode === 'aurora' ? '#f0fdf4' : '#ffffff');
    } else {
        detailBg.style.backgroundColor = mode === 'paper' ? '#1c1714' : '#0c121c';
    }

    detailBg.classList.toggle('detail-light-mode', isLightBg);

    const normal = playerContrastColor(isLightBg ? '#475569' : '#b8c4d4', samples);
    const active = playerContrastColor(rootStyle.getPropertyValue('--c-500').trim(), samples);
    detailBg.style.setProperty('--player-lyric', normal);
    detailBg.style.setProperty('--player-active', active);
    detailBg.style.setProperty('--text-main', isLightBg ? '#0f172a' : '#f8fafc');
    detailBg.style.setProperty('--text-muted', normal);
    detailBg.style.setProperty('--text-dim', normal);

    if (!detailBg._backgroundObserver) {
        detailBg._backgroundObserver = new MutationObserver(() => {
            applyPlayerBackground(detailBg.dataset.appliedBackground);
            if (_playerDynamicFx) _playerDynamicFx.refresh();
        });
        detailBg._backgroundObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme', 'data-appearance', 'class']
        });
    }
}
// ========== 缓存统计与重置逻辑 ==========

// ========== 播放页动态效果 (引擎见 js/ui/dynamic_backgrounds.js) ==========
let _playerDynamicFx = null;
function applyPlayerDynamicEffect(mode) {
    const host = document.getElementById('player-dynamic-scene');
    if (!host || !window.DynamicBackground) return;
    if (!_playerDynamicFx) {
        const detail = document.getElementById('view-player-detail');
        _playerDynamicFx = window.DynamicBackground.create(host, {
            isLight: () => {
                const bg = detail?.dataset.appliedBackground;
                if (bg === 'dark') return false;
                return isAppThemeLight() || bg === 'paper';
            },
            watch: detail
        });
    }
    _playerDynamicFx.setMode(mode);
}
async function calcStorageUsage() {
    try {
        // 1. 优先使用原生 API 获取包含 IndexedDB 的准确占用
        if (navigator.storage && navigator.storage.estimate) {
            const estimate = await navigator.storage.estimate();
            const total = estimate.usage || 0;
            if (total > 0) {
                if (total < 1024) return total + ' B';
                if (total < 1024 * 1024) return (total / 1024).toFixed(2) + ' KB';
                return (total / (1024 * 1024)).toFixed(2) + ' MB';
            }
        }
    } catch (e) {
        console.warn('[Storage] 无法使用 Storage Estimate API:', e);
    }

    // 2. 回退到手动计算 localStorage (兜底)
    let total = 0;
    for (let x in localStorage) {
        if (!localStorage.hasOwnProperty(x)) continue;
        const val = localStorage.getItem(x);
        if (val) total += (x.length + val.length) * 2;
    }
    if (total < 1024) return total + ' B';
    if (total < 1024 * 1024) return (total / 1024).toFixed(2) + ' KB';
    return (total / (1024 * 1024)).toFixed(2) + ' MB';
}

async function updateStorageStatsUI() {
    const el = document.getElementById('storage-usage-info');
    if (el) {
        el.innerText = await calcStorageUsage();
    }
}

async function resetAllSettings() {
    const ok = await showSelect('重置所有设置', '确定要重置吗？这不会删除您的歌单，但会恢复音质、列表显示、主题等设置到默认状态。 (Restore all settings to default?)', { danger: true });
    if (!ok) return;
    try {
        // Reset to default
        settings = { ...DEFAULT_SETTINGS };
        window.settings = settings;
        localStorage.setItem('lx_settings', JSON.stringify(settings));
        localStorage.removeItem('lx_playback_state'); // 同时重置播放进度记忆

        // If sync enabled, push to server
        if (settings.saveAccountSettingsToFile) {
            await pushSettingsToServer();
        }

        showSuccess('设置已重置，正在重新加载页面...');
        setTimeout(() => {
            window.location.reload();
        }, 1500);
    } catch (e) {
        showError('重置失败: ' + e.message);
    }
}

// 清理"未引用歌词"：磁盘上存在但没有被缓存索引登记的 .lrc（历史上音质未定时写出的兜底文件名等）
async function cleanOrphanLyrics() {
    const headers = {};
    Object.assign(headers, getUserAuthHeaders());
    try {
        const res = await fetch('/api/music/cache/lyric/orphans', { headers });
        const scan = await res.json();
        if (!scan.success) throw new Error(scan.message || '扫描失败');
        const orphans = scan.data || [];
        if (orphans.length === 0) {
            showSuccess('没有未引用的歌词文件');
            return;
        }
        const sizeMb = (orphans.reduce((sum, o) => sum + (o.size || 0), 0) / 1024 / 1024).toFixed(2);
        const confirmed = await showSelect('清理未引用歌词',
            `发现 ${orphans.length} 个没有对应音频或未在索引中登记的歌词文件，共 ${sizeMb} MB。删除后相关歌曲下次播放会重新在线获取歌词，确认删除？`,
            { danger: true, confirmText: '删除' });
        if (!confirmed) return;

        const delRes = await fetch('/api/music/cache/lyric/orphans/delete', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ items: orphans.map(o => ({ filename: o.filename, folder: o.folder })) })
        });
        const del = await delRes.json();
        const result = del.data || {};
        const deleted = result.deletedCount || 0;
        const failures = result.failures || [];
        if (deleted > 0) showSuccess(`已清理 ${deleted} 个未引用歌词`);
        if (failures.length > 0) showError(`${failures.length} 个未能删除`);
        if (deleted === 0 && failures.length === 0) showError(del.message || '清理失败');
        refreshCacheList();
    } catch (e) {
        showError('清理未引用歌词失败: ' + e.message);
    }
}

async function clearCache(type) {
    if (!(await showSelect('清除缓存', '确定要清除本地缓存吗？', { danger: true }))) return;

    let clearServerLyric = false;
    if (type === 'lyric') {
        clearServerLyric = await showSelect('清除缓存', '是否同时清除本地缓存文件夹内的歌词LRC文件？', { danger: true });

        if (clearServerLyric) {
            const isLogined = !!localStorage.getItem('lx_user_token');
            const isPublicUser = !window.currentListData || !window.currentListData.username || window.currentListData.username === 'default';
            if (isPublicUser && window.lx_config && window.lx_config['user.enablePublicRestriction'] && !isLogined) {
                const isAdminSession = localStorage.getItem('lx_admin_password');
                const enableServerLyricCache = window.settings && window.settings.enableServerLyricCache === true;
                if (!enableServerLyricCache && !isAdminSession) {
                    if (typeof window.handleAdminAuth === 'function') {
                        const authorized = await window.handleAdminAuth('清除服务器歌词缓存需要管理员身份');
                        if (!authorized) {
                            // 验证失败或取消时，只取消服务端歌词清理，不影响浏览器层面的缓存清理
                            clearServerLyric = false;
                        }
                    } else {
                        showError('清除服务器歌词缓存受限，需要管理员身份');
                        clearServerLyric = false;
                    }
                }
            }
        }
    }

    let count = 0;
    const keysToRemove = [];

    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        // [Fix] 统一使用 lx_lyric_ 和 lx_url_ 前缀进行清理
        if (type === 'lyric' && key.startsWith('lx_lyric_')) {
            keysToRemove.push(key);
        } else if (type === 'url' && key.startsWith('lx_url_')) {
            keysToRemove.push(key);
        }
    }

    keysToRemove.forEach(k => {
        localStorage.removeItem(k);
        count++;
    });

    updateStorageStatsUI();
    const mapFromName = { 'lyric': '歌词', 'url': '链接' };
    showSuccess(`已清除 ${count} 条${mapFromName[type] || ''}本地缓存`);

    if (clearServerLyric) {
        try {
            const username = (window.currentListData && window.currentListData.username) || localStorage.getItem('lx_sync_user') || '';
            const headers = {};
            Object.assign(headers, getUserAuthHeaders());

            const res = await fetch('/api/music/cache/lyric/clear', { method: 'POST', headers });
            const data = await res.json();
            if (data.success) {
                showSuccess(`已同时清除 ${data.data.deletedCount} 个本地LRC文件`);
                // 刷新缓存列表（如果在看列表的话）
                const drawer = document.getElementById('cache-drawer');
                if (drawer && !drawer.classList.contains('translate-x-full')) {
                    refreshCacheList();
                }
                updateServerCacheSize();
            } else {
                throw new Error(data.message || '清除失败');
            }
        } catch (e) {
            showError('清除本地LRC文件失败: ' + e.message);
        }
    }
}

// 更新服务器缓存大小统计
async function updateServerCacheSize() {
    const cacheEl = document.getElementById('server-cache-info');
    const musicEl = document.getElementById('server-music-info');
    if (!cacheEl && !musicEl) return;

    const formatSize = (size) => {
        if (size >= 1024 * 1024 * 1024) return (size / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
        if (size >= 1024 * 1024) return (size / (1024 * 1024)).toFixed(2) + ' MB';
        if (size >= 1024) return (size / 1024).toFixed(2) + ' KB';
        return size + ' B';
    };

    try {
        if (cacheEl) cacheEl.textContent = '计算中...';
        if (musicEl) musicEl.textContent = '计算中...';

        const headers = getUserAuthHeaders();
        const response = await fetch('/api/music/cache/stats', { headers });
        if (!response.ok) throw new Error('获取缓存统计失败');

        const data = await response.json();
        if (data.success && data.data) {
            const stats = data.data;

            if (musicEl && stats.music) {
                musicEl.textContent = `音乐: ${formatSize(stats.music.totalSize)} (${stats.music.fileCount} 首)`;
            }
            if (cacheEl && stats.cache) {
                cacheEl.textContent = `缓存: ${formatSize(stats.cache.totalSize)} (${stats.cache.fileCount} 首)`;
            }
        } else {
            throw new Error(data.message || '获取失败');
        }
    } catch (e) {
        console.warn('[Cache] 更新服务端统计失败:', e);
        if (cacheEl) cacheEl.textContent = '获取失败';
        if (musicEl) musicEl.textContent = '获取失败';
    }
}

// --- 服务器缓存管理 (Server Cache Management) ---
let currentCacheList = [];
let selectedCacheFiles = new Set();
let cacheBatchMode = false;

function getCacheItemKey(item) {
    return `${item.folder}\u0000${item.filename}`;
}

function getSelectedCacheItems() {
    return currentCacheList.filter(item => selectedCacheFiles.has(getCacheItemKey(item)));
}

const SIDE_DRAWER_IDS = ['queue-drawer', 'cache-drawer', 'download-drawer'];

function isAnySideDrawerOpen() {
    return SIDE_DRAWER_IDS.some(id => {
        const el = document.getElementById(id);
        return el && !el.classList.contains('translate-x-full');
    });
}

function updateSideDrawerBackdrop() {
    const backdrop = document.getElementById('side-drawer-backdrop');
    const isAnyOpen = isAnySideDrawerOpen();
    if (backdrop) {
        backdrop.classList.toggle('opacity-0', !isAnyOpen);
        backdrop.classList.toggle('pointer-events-none', !isAnyOpen);
        backdrop.classList.toggle('opacity-100', isAnyOpen);
        backdrop.classList.toggle('pointer-events-auto', isAnyOpen);
        backdrop.style.pointerEvents = isAnyOpen ? 'auto' : 'none';
        backdrop.style.opacity = isAnyOpen ? '1' : '0';
    }
    document.body.style.overflow = isAnyOpen ? 'hidden' : '';
}
window.updateSideDrawerBackdrop = updateSideDrawerBackdrop;

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isAnySideDrawerOpen()) {
        closeSideDrawers();
    }
});

function closeSideDrawers(exceptId = null) {
    const skipId = typeof exceptId === 'string' ? exceptId : null;
    for (const id of SIDE_DRAWER_IDS) {
        if (id === skipId) continue;
        const el = document.getElementById(id);
        if (!el || el.classList.contains('translate-x-full')) continue;
        el.classList.add('translate-x-full');
        if (id === 'queue-drawer') {
            document.getElementById('queue-list')?.replaceChildren();
        } else if (id === 'cache-drawer') {
            exitCacheBatchMode();
        }
    }
    updateSideDrawerBackdrop();
}
window.closeSideDrawers = closeSideDrawers;

function toggleCacheDrawer() {
    const drawer = document.getElementById('cache-drawer');
    if (drawer) {
        const isHidden = drawer.classList.contains('translate-x-full');
        if (isHidden) {
            closeSideDrawers('cache-drawer');
            drawer.classList.remove('translate-x-full');
            updateSideDrawerBackdrop();
            refreshCacheList();
        } else {
            drawer.classList.add('translate-x-full');
            exitCacheBatchMode(); // 关闭时重置状态
            updateSideDrawerBackdrop();
        }
    }
}

async function refreshCacheList() {
    const container = document.getElementById('cache-list-container');
    container.innerHTML = window.SystemDownloadManager.getStatusHtml('fa-spinner', '正在重新扫描文件并刷新列表...', true);

    try {
        const username = (window.currentListData && window.currentListData.username) || localStorage.getItem('lx_sync_user') || '';
        const headers = getUserAuthHeaders();

        // 刷新前先强制触发服务器端的磁盘同步/索引重建
        await fetch('/api/music/cache/sync', { method: 'POST', headers });

        const res = await fetch('/api/music/cache/list', { headers });
        const data = await res.json();

        if (data.success) {
            // 这个抽屉只管缓存目录；已下载的文件在「本地音乐」页管理，避免在这里被误删
            currentCacheList = (data.data || []).filter(item => item.folder !== 'music');
            renderCacheList();
            updateCacheHeaderStats();
        } else {
            throw new Error(data.message || '加载列表失败');
        }
    } catch (e) {
        container.innerHTML = `<div class="p-10 text-center t-text-muted text-sm">${e.message}</div>`;
    }
}

function updateCacheHeaderStats() {
    const countEl = document.getElementById('cache-list-count');
    const sizeEl = document.getElementById('cache-total-size');
    if (countEl) countEl.textContent = `${currentCacheList.length} CACHED FILES`;

    const totalSize = currentCacheList.reduce((acc, curr) => acc + (curr.size || 0), 0);
    if (sizeEl) sizeEl.textContent = (totalSize / (1024 * 1024)).toFixed(2) + ' MB';

    // 更新设置页面的简易统计（如果有）
    updateServerCacheSize();
}

function renderCacheList() {
    const container = document.getElementById('cache-list-container');
    if (currentCacheList.length === 0) {
        container.innerHTML = window.SystemDownloadManager.getStatusHtml('fa-cloud-download-alt', '暂无服务器缓存歌曲');
        return;
    }

    container.innerHTML = currentCacheList.map((item, idx) => {
        const isSelected = selectedCacheFiles.has(getCacheItemKey(item));

        // 样式同步：使用主列表的来源标签生成函数
        const sourceTagHtml = window.getSourceTag ? window.getSourceTag(item.source) : `<span class="song-tag t-badge-red">${item.source.toUpperCase()}</span>`;

        // 样式同步：匹配 getQualityTags 的逻辑
        let qTagHtml = '';
        const q = (item.quality || '').toLowerCase();
        const qName = window.QualityManager?.getQualityDisplayName(q) || q.toUpperCase();

        if (q === 'master') {
            qTagHtml = `<span class="song-tag t-badge-purple border-purple-200 dark:border-purple-500/30 transition-colors">${qName}</span>`;
        } else if (q === 'atmos' || q === 'atmos_plus') {
            qTagHtml = `<span class="song-tag t-badge-cyan border-cyan-200 dark:border-cyan-500/30 transition-colors">${qName}</span>`;
        } else if (q === 'flac24bit' || q === 'hires' || q === 'hr') {
            qTagHtml = `<span class="song-tag t-badge-yellow border-yellow-200 dark:border-yellow-500/30 transition-colors">${qName}</span>`;
        } else if (q === 'flac' || q === 'sq' || q === 'ape') {
            qTagHtml = `<span class="song-tag t-badge-green border-emerald-200 dark:border-emerald-500/30 transition-colors">${qName}</span>`;
        } else if (q === '320k' || q === 'hq') {
            qTagHtml = `<span class="song-tag t-badge-blue border-blue-200 dark:border-blue-500/30 transition-colors">${qName}</span>`;
        } else if (q === '128k' || q === 'mq' || q === 'standard') {
            qTagHtml = `<span class="song-tag t-badge-gray border t-border-main transition-colors">${qName}</span>`;
        } else {
            qTagHtml = `<span class="song-tag t-badge-red border border-red-200 dark:border-red-500/30 transition-colors">${qName}</span>`;
        }

        const username = (window.currentListData && window.currentListData.username) || localStorage.getItem('lx_sync_user') || '';
        // Native image requests use the player session cookie.
        const coverUrl = item.hasCover
            ? `/api/music/cache/cover?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}`
            : '/music/assets/logo.svg';

        return `
            <div class="group flex items-center p-2.5 rounded-2xl hover:t-bg-panel-light transition-all duration-300 gap-3 border border-transparent 
                ${isSelected ? 't-bg-panel-light border-blue-500/30 ring-1 ring-blue-500/10' : ''}" 
                onclick="${cacheBatchMode ? `toggleCacheSelection(${idx})` : ''}">
                
                ${cacheBatchMode ? `
                <div class="flex-shrink-0 w-5 flex items-center justify-center">
                    <div class="w-4 h-4 rounded border-2 transition-all flex items-center justify-center
                        ${isSelected ? 'bg-blue-500 border-blue-500 shadow-sm' : 'border-gray-300 dark:border-gray-600'}">
                        ${isSelected ? '<i class="fas fa-check text-[8px] text-white"></i>' : ''}
                    </div>
                </div>
                ` : ''}

                <div class="relative w-12 h-12 flex-shrink-0 group-hover:scale-105 transition-transform duration-500">
                    <img class="w-full h-full object-cover rounded-xl shadow-md bg-gray-100" 
                         src="${coverUrl}" 
                         onerror="this.src='/music/assets/logo.svg'">
                    <div class="absolute inset-0 bg-black/5 rounded-xl"></div>
                </div>

                <div class="flex-1 min-w-0">
                    <div class="flex items-center gap-2">
                        <span class="text-sm font-black t-text-main truncate tracking-tight">${item.name}</span>
                    </div>
                    <div class="flex items-center flex-wrap gap-1 mt-0.5">
                        ${sourceTagHtml}
                        ${qTagHtml}
                        <span class="text-[10px] font-bold t-text-muted truncate opacity-60">${item.singer}</span>
                        ${item.album ? `<span class="text-[10px] t-text-muted opacity-40 ml-1 truncate">· ${item.album}</span>` : ''}
                    </div>
                    ${item.hasLyric === true ? `
                        <div class="mt-1">
                            <span class="text-[9px] bg-emerald-500 text-white px-1.5 py-0.5 rounded font-black shadow-sm inline-flex items-center" title="歌词已同步">LRC</span>
                        </div>
                    ` : `
                        <div class="mt-1">
                            <button onclick="event.stopPropagation(); retryCacheLyric(this, ${JSON.stringify(item).replace(/"/g, '&quot;')})" 
                                    class="text-[9px] bg-red-400 hover:bg-red-500 text-white px-1.5 py-0.5 rounded font-black shadow-sm inline-flex items-center gap-1 transition-colors" title="歌词缺失，点击尝试补全">
                                <span>LRC+</span>
                                <i class="fas fa-redo-alt text-[7px]"></i>
                            </button>
                        </div>
                    `}
                </div>

                <div class="flex items-center gap-2 opacity-100 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                    ${!cacheBatchMode ? `
                        <button onclick="event.stopPropagation(); playCacheItem(${idx})"
                                class="p-2 text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-500/15 rounded-lg transition-colors" title="播放">
                            <i class="fas fa-play text-xs"></i>
                        </button>
                        <button onclick="event.stopPropagation(); enqueueCacheItem(${idx}, true)"
                                class="p-2 text-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 rounded-lg transition-colors" title="下一首播放">
                            <i class="fas fa-step-forward text-xs"></i>
                        </button>
                        <button onclick="event.stopPropagation(); openCacheItemPlaylist(${idx})"
                                class="p-2 text-emerald-500 hover:bg-emerald-50 rounded-lg transition-colors" title="添加到歌单">
                            <i class="fas fa-plus text-xs"></i>
                        </button>
                        <button onclick="event.stopPropagation(); removeCacheItem(${idx})"
                                class="p-2 t-text-muted hover:text-red-500 transition-colors" title="删除">
                            <i class="fas fa-trash-alt text-xs"></i>
                        </button>
                    ` : ''}
                </div>
            </div>
        `;
    }).join('');
}

function buildCacheSongObject(item) {
    if (!item) return null;
    const username = (window.currentListData && window.currentListData.username) || localStorage.getItem('lx_sync_user') || '';
    const coverUrl = item.hasCover
        ? `/api/music/cache/cover?filename=${encodeURIComponent(item.filename)}&user=${encodeURIComponent(username)}`
        : '/music/assets/logo.svg';
    return {
        ...item,
        songmid: item.songmid || item.songId || item.id,
        albumName: item.albumName || item.album || '',
        img: item.img || coverUrl,
        meta: {
            ...(item.meta || {}),
            picUrl: item.meta?.picUrl || coverUrl
        }
    };
}

function playCacheItem(index) {
    const item = currentCacheList[index];
    const song = buildCacheSongObject(item);
    if (!song) return;

    const songs = currentCacheList.map(buildCacheSongObject).filter(Boolean);
    const targetIndex = Math.max(0, songs.findIndex((_, i) => i === index));
    if (typeof window.updatePlaylist === 'function') {
        window.updatePlaylist(songs, targetIndex, 'cache_manager', false);
    } else if (typeof window.playSong === 'function') {
        window.playSong(song, 0, item.quality || null);
    }
}
window.playCacheItem = playCacheItem;

function openCacheItemPlaylist(index) {
    const song = buildCacheSongObject(currentCacheList[index]);
    if (!song) return;
    openPlaylistAddModalForSongObject(song);
}
window.openCacheItemPlaylist = openCacheItemPlaylist;

function enqueueCacheItem(index, next = true) {
    const song = buildCacheSongObject(currentCacheList[index]);
    if (!song) return;
    enqueueSong(song, next);
}
window.enqueueCacheItem = enqueueCacheItem;

/**
 * 缓存列表专用的歌词重试逻辑
 */
async function retryCacheLyric(btn, item) {
    if (!window.requestServerLyricCache) return;

    // 改变按钮状态
    const originalContent = btn.innerHTML;
    const originalBg = btn.className;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin text-[8px]"></i>';
    btn.disabled = true;

    try {
        // 构造 song 格式以适配 requestServerLyricCache
        const songData = {
            id: item.id,
            songmid: item.id, // 兼容性
            name: item.name,
            singer: item.singer,
            source: item.source,
            albumName: item.album || '',
            folder: item.folder || 'cache'
        };

        const synced = await window.requestServerLyricCache(songData, item.quality, true); // 强制补齐
        if (!synced) throw new Error('No lyric data available');

        showSuccess(`已成功补齐歌词: ${item.name}`);
        // 成功后给予反馈并刷新列表
        btn.innerHTML = 'OK';
        btn.className = btn.className.replace('bg-red-400', 'bg-emerald-500');
        setTimeout(() => refreshCacheList(), 1500);
    } catch (e) {
        btn.innerHTML = originalContent;
        btn.disabled = false;
        console.error('[Cache] Retry lyric failed:', e);
    }
}

/**
 * 缓存管理界面：一键补全所有缺失的歌词
 */
async function downloadAllCacheLyrics() {
    if (!currentCacheList || currentCacheList.length === 0) return;

    const missingItems = currentCacheList.filter(item => !item.hasLyric);
    if (missingItems.length === 0) {
        showInfo('没有缺失歌词的缓存文件');
        return;
    }

    showInfo(`正在尝试补全 ${missingItems.length} 个缓存文件的歌词...`);

    // 我们不需要 UI 上的按钮引用，直接调用逻辑
    for (const item of missingItems) {
        try {
            const songData = {
                id: item.id,
                songmid: item.id,
                name: item.name,
                singer: item.singer,
                source: item.source,
                albumName: item.album || '',
                folder: item.folder || 'cache'
            };
            if (window.requestServerLyricCache) {
                const synced = await window.requestServerLyricCache(songData, item.quality, true); // 强制补全
                if (!synced) throw new Error('No lyric data available');
            }
            // 每首之间稍作停顿
            await new Promise(r => setTimeout(r, 500));
        } catch (e) {
            console.warn('[Cache] Batch lyric sync error:', e);
        }
    }

    showSuccess('补全流程执行完毕');
    refreshCacheList();
}


function toggleCacheBatchMode() {
    cacheBatchMode = true;
    selectedCacheFiles.clear();
    document.getElementById('cache-batch-toolbar').classList.remove('hidden');
    document.getElementById('cache-manage-btn').classList.add('hidden');
    document.getElementById('cache-exit-batch-btn').classList.remove('hidden');
    renderCacheList();
    updateCacheBatchCount();
}

function exitCacheBatchMode() {
    cacheBatchMode = false;
    selectedCacheFiles.clear();
    document.getElementById('cache-batch-toolbar').classList.add('hidden');
    document.getElementById('cache-manage-btn').classList.remove('hidden');
    document.getElementById('cache-exit-batch-btn').classList.add('hidden');
    renderCacheList();
}

function toggleCacheSelection(index) {
    const item = currentCacheList[index];
    if (!item) return;
    const key = getCacheItemKey(item);
    if (selectedCacheFiles.has(key)) {
        selectedCacheFiles.delete(key);
    } else {
        selectedCacheFiles.add(key);
    }
    renderCacheList();
    updateCacheBatchCount();
}

function selectAllCache() {
    currentCacheList.forEach(item => selectedCacheFiles.add(getCacheItemKey(item)));
    renderCacheList();
    updateCacheBatchCount();
}

function deselectAllCache() {
    selectedCacheFiles.clear();
    renderCacheList();
    updateCacheBatchCount();
}

function updateCacheBatchCount() {
    const el = document.getElementById('cache-selected-count');
    if (el) el.textContent = selectedCacheFiles.size;
}

async function removeCacheItem(index) {
    const item = currentCacheList[index];
    if (!item) {
        showError('文件信息已失效，请刷新后重试');
        return;
    }
    const isLogined = !!localStorage.getItem('lx_user_token');
    const isPublicUser = !window.currentListData || !window.currentListData.username || window.currentListData.username === 'default';
    if (isPublicUser && window.lx_config && window.lx_config['user.enablePublicRestriction'] && !isLogined) {
        const isAdminSession = localStorage.getItem('lx_admin_password');
        const enableServerCache = window.settings && window.settings.enableServerCache === true;
        if (!enableServerCache && !isAdminSession) {
            if (typeof window.handleAdminAuth === 'function') {
                const authorized = await window.handleAdminAuth('删除服务器缓存文件需要需要管理员身份');
                if (!authorized) return;
            } else {
                showError('删除服务器缓存文件受限，需要管理员身份');
                return;
            }
        }
    }

    if (!(await showSelect('确定删除', '确认从服务器永久删除此缓存文件吗？', { danger: true }))) return;

    try {
        const username = (window.currentListData && window.currentListData.username) || localStorage.getItem('lx_sync_user') || '';
        const headers = { 'Content-Type': 'application/json' };
        Object.assign(headers, getUserAuthHeaders());

        const res = await fetch('/api/music/cache/remove', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({ items: [{ filename: item.filename, folder: item.folder }] })
        });

        const result = await res.json();
        if (res.ok && result.success) {
            completedPlaybackHints.clear();
            showSuccess('已删除');
            refreshCacheList();
        } else {
            throw new Error(result.message || '删除失败');
        }
    } catch (e) {
        showError(e.message);
    }
}

async function batchDeleteCache() {
    const deleteItems = getSelectedCacheItems();
    if (deleteItems.length === 0) {
        showError('请先选择文件');
        return;
    }

    if ((!window.currentListData || !window.currentListData.username || window.currentListData.username === 'default') && window.lx_config && window.lx_config['user.enablePublicRestriction']) {
        const isAdminSession = localStorage.getItem('lx_admin_password');
        const enableServerCache = window.settings && window.settings.enableServerCache === true;
        if (!enableServerCache && !isAdminSession) {
            if (typeof window.handleAdminAuth === 'function') {
                const authorized = await window.handleAdminAuth('批量删除服务器缓存需要需要管理员身份');
                if (!authorized) return;
            } else {
                showError('批量删除服务器缓存受限，需要管理员身份');
                return;
            }
        }
    }

    if (!(await showSelect('批量删除', `确定要删除这 ${deleteItems.length} 个缓存文件吗？`, { danger: true }))) return;

    try {
        const username = (window.currentListData && window.currentListData.username) || localStorage.getItem('lx_sync_user') || '';
        const headers = { 'Content-Type': 'application/json' };
        Object.assign(headers, getUserAuthHeaders());

        const res = await fetch('/api/music/cache/remove', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
                items: deleteItems.map(item => ({ filename: item.filename, folder: item.folder }))
            })
        });

        const result = await res.json();
        if (result.deletedCount > 0) {
            completedPlaybackHints.clear();
            exitCacheBatchMode();
            await refreshCacheList();
        }
        if (!res.ok || !result.success) throw new Error(result.message || '删除失败');
        showSuccess(`成功删除 ${result.deletedCount} 个文件`);
    } catch (e) {
        showError(e.message);
    }
}

async function clearServerCache() {
    if ((!window.currentListData || !window.currentListData.username || window.currentListData.username === 'default') && window.lx_config && window.lx_config['user.enablePublicRestriction']) {
        const isAdminSession = localStorage.getItem('lx_admin_password');
        const enableServerCache = window.settings && window.settings.enableServerCache === true;
        if (!enableServerCache && !isAdminSession) {
            if (typeof window.handleAdminAuth === 'function') {
                const authorized = await window.handleAdminAuth('完全清理服务器缓存需要需要管理员身份');
                if (!authorized) return;
            } else {
                showError('完全清理服务器缓存受限，需要管理员身份');
                return;
            }
        }
    }

    if (!(await showSelect('完全清理', '确定要清除所有服务器缓存吗？', { danger: true }))) return;

    try {
        const username = (window.currentListData && window.currentListData.username) || localStorage.getItem('lx_sync_user') || '';
        const headers = {};
        Object.assign(headers, getUserAuthHeaders());

        const res = await fetch('/api/music/cache/clear', { method: 'POST', headers });
        if (res.ok) {
            const data = await res.json();
            completedPlaybackHints.clear();
            showSuccess(`清理完成，释放 ${(data.data.freedSize / (1024 * 1024)).toFixed(2)} MB`);
            refreshCacheList();
            if (cacheBatchMode) exitCacheBatchMode();
        }
    } catch (e) { showError(e.message); }
}


// Expose functions to window for HTML access
window.switchTab = switchTab;
window.handleSearchKeyPress = handleSearchKeyPress;
window.doSearch = doSearch;
window.changePage = changePage;
window.toggleCacheDrawer = toggleCacheDrawer;
window.refreshCacheList = refreshCacheList;
window.toggleCacheBatchMode = toggleCacheBatchMode;
window.exitCacheBatchMode = exitCacheBatchMode;
window.selectAllCache = selectAllCache;
window.deselectAllCache = deselectAllCache;
window.batchDeleteCache = batchDeleteCache;
window.toggleCacheSelection = toggleCacheSelection;
window.removeCacheItem = removeCacheItem;
window.clearServerCache = clearServerCache;
window.handleHotSearchClick = handleHotSearchClick;
window.playSong = playSong;
window.getCastSong = () => currentPlayingSong ? { ...currentPlayingSong, quality: currentQuality } : null;
window.resolveSongUrl = resolveSongUrl;
window.resolveDownloadSongUrl = resolveDownloadSongUrl;
window.togglePlay = togglePlay;
window.playNext = playNext;
window.changeProxyPlayback = changeProxyPlayback;
window.changeProxyDownload = changeProxyDownload;
window.changeAutoProxy = changeAutoProxy;
window.changeHotSearchLimit = changeHotSearchLimit;
window.resetAllSettings = resetAllSettings;
window.clearCache = clearCache;
window.updateServerCacheSize = updateServerCacheSize;
window.clearServerCache = clearServerCache;
window.playPrev = playPrev;
window.seek = seek;
window.changeLyricFontSize = changeLyricFontSize;
// 音量控制
window.setVolume = setVolume;
window.toggleMute = toggleMute;
// 播放模式
window.setPlayMode = setPlayMode;
// --- Lyrics & Detail View Logic ---

let currentLyricLines = [];
let isLyricViewOpen = false;
let currentLyricIndex = -1;
let wordAnimationId = null; // 用于逐词歌词动画
let lyricPlayer = null; // LinePlayer instance for parsing and syncing
let isUserScrolling = false; // 用户是否正在手动滚动
let scrollLockTimeout = null; // 滚动锁定计时器
let isProgrammaticScroll = false; // 标记是否为程序自动滚动
const SCROLL_LOCK_DURATION = 5000; // 5秒后解除锁定

let lyricHistoryClosing = false;
let lyricReturnFocus = null;

// Use the same query/source path as footer metadata on every viewport.
// Keep the song identity and playback generation across an asynchronous multi-artist picker.
async function searchLyricsMetadata(kind) {
    const song = currentPlayingSong;
    const requestId = loadingRequestCounter;
    if (!song || !isLyricViewOpen || !['song', 'artist'].includes(kind)) return;
    let query = kind === 'song' ? song.name : song.singer;
    if (kind === 'artist') {
        const singers = String(song.singer || '').split(/[、&,，]| \/ /).map(s => s.trim()).filter(Boolean);
        if (singers.length > 1) {
            query = await showOptions('搜索歌手', '识别到多个歌手，请选择要搜索的对象：', singers.map(escapeHtmlText));
        }
    }
    if (!query || loadingRequestCounter !== requestId || currentPlayingSong !== song || !isLyricViewOpen) return;
    toggleLyrics();
    if (kind === 'artist') {
        navigateToSongArtist(query, song.source, song, { skipPicker: true });
    } else {
        performSearch(query, song.source);
    }
}

function toggleLyrics(fromPopState = false, trigger = null) {
    if (!fromPopState && isLyricViewOpen) {
        if (window.history.state && window.history.state.page === 'player-detail') {
            lyricHistoryClosing = true;
            window.history.back();
        }
    }
    if (!fromPopState && !isLyricViewOpen) {
        window.history.pushState({ ...window.history.state, page: 'player-detail' }, '');
    }

    isLyricViewOpen = !isLyricViewOpen;
    for (const id of ['player-lyrics-cover', 'player-lyrics-button']) {
        document.getElementById(id)?.setAttribute('aria-expanded', String(isLyricViewOpen));
    }
    const view = document.getElementById('view-player-detail');

    if (isLyricViewOpen) {
        view.classList.remove('hidden');
        // Trigger reflow
        void view.offsetWidth;
        view.classList.remove('translate-y-[100%]', 'opacity-0');
        lyricReturnFocus = trigger || document.activeElement;
        document.getElementById('btn-toggle-lyrics')?.focus({ preventScroll: true });

        // 开始歌词按钮淡化倒计时
        startToggleLyricsBtnTimer();

        // Update UI
        if (currentPlayingSong) {
            updateDetailInfo(currentPlayingSong);
            // If no lyrics yet, try fetch
            if (currentLyricLines.length === 0) {
                fetchLyric(currentPlayingSong);
            }
            // 仅在音频正在播放时才启动歌词滚动，防止暂停时打开详情页歌词自走
            if (lyricPlayer && !audio.paused) {
                lyricPlayer.play(audio.currentTime * 1000);
            }
            setTimeout(() => scrollToActiveLine(true), 100);
        }

        // Notify visualizer to switch canvas
        setTimeout(() => {
            if (window.musicVisualizer) window.musicVisualizer.applySettings();
        }, 300);

        // 如果开启了自动精简，且在手机端进入详情页，则自动精简
        if (settings.autoCompactPlaybar !== false && window.innerWidth < 1025) {
            window.setCompactPlaybar(true);
        }
    } else {
        view.classList.add('translate-y-[100%]', 'opacity-0');
        if (toggleLyricsBtnTimeout) clearTimeout(toggleLyricsBtnTimeout);
        setDetailNavButtonsFaint(false);

        setTimeout(() => {
            view.classList.add('hidden');
            // Notify visualizer to switch back to footer
            if (window.musicVisualizer) window.musicVisualizer.applySettings();
        }, 600); // match transition duration

        // 关闭详情页自动展开控制栏
        if (settings.autoCompactPlaybar !== false && window.innerWidth < 1025) {
            window.setCompactPlaybar(false);
        }
        if (lyricReturnFocus?.isConnected) lyricReturnFocus.focus({ preventScroll: true });
        lyricReturnFocus = null;
    }
}

// 监听浏览器返回，用于在移动端通过物理返回键/手势关闭歌词详情页及搜索详情页
window.addEventListener('popstate', (e) => {
    // Closing the player overlay does not navigate the underlying library again.
    if (isLyricViewOpen || lyricHistoryClosing) {
        e.playerDetailHandled = true;
        lyricHistoryClosing = false;
    }
    // 1. 优先处理歌词页
    if (isLyricViewOpen) {
        toggleLyrics(true);
        return;
    }

    // 2. 处理搜索详情 (歌手/专辑)
    const albumHeader = document.getElementById('album-detail-header');
    const isAlbumOpen = Boolean(window.currentAlbumInfo || (albumHeader && !albumHeader.classList.contains('hidden')));
    const artistHeader = document.getElementById('artist-detail-header');
    const backBtn = document.getElementById('search-back-btn');
    const isBackBtnVisible = backBtn && !backBtn.classList.contains('hidden');

    const isArtistOpen = artistHeader && !artistHeader.classList.contains('hidden');
    if (isAlbumOpen || isArtistOpen || isBackBtnVisible) {
        e.searchDetailHandled = true;
        goBackToSearch(true);
    }
});

function updateDetailInfo(song) {
    document.getElementById('detail-title').innerText = song.name;
    document.getElementById('detail-artist').innerText = song.singer;
    const imgUrl = getImgUrl(song);
    const coverFallback = { title: song.name || 'LX Music', subtitle: song.singer || '', badge: song.albumName || song.meta?.albumName || '', width: 320, height: 320 };
    // Use high res image if possible or same URL
    setImg('detail-cover', imgUrl, coverFallback);
    setImg('detail-bg-cover', imgUrl, coverFallback);
}


/**
 * 读取本地未关联歌曲的内嵌歌词（或作为网络获取失败时的兜底）
 * @param {object} song 歌曲对象
 * @param {boolean} [silent=false] 是否静默模式（为 true 时若无内嵌歌词不覆盖 UI 为暂无歌词）
 * @returns {Promise<boolean>} 是否成功获取并应用了内嵌歌词
 */
let lyricRequestVersion = 0;

function getLyricSongKey(song) {
    return `${song?.source || song?.meta?.source || ''}_${song?.songmid || song?.songId || song?.meta?.songmid || song?.meta?.songId || ''}`;
}

async function fetchEmbedLyricForLocalSong(song, silent = false, isCurrent = () => currentPlayingSong === song) {
    const filename = song._localFilename;
    const username = song._localUsername || '';
    const isCustomDir = !!(song._isCustomDir || song.folder === 'custom' || song._localFolder === 'custom');

    // 显示加载状态（若非静默模式）
    if (!silent) {
        const lyricContent = document.getElementById('lyric-content');
        if (lyricContent) lyricContent.innerHTML = '<p class="t-text-muted text-lg animate-pulse">正在加载内嵌歌词...</p>';
        currentLyricLines = [];
    }

    try {
        const headers = {};
        Object.assign(headers, getUserAuthHeaders());

        let apiUrl;
        if (isCustomDir) {
            apiUrl = `/api/music/custom/embedLyric?filename=${encodeURIComponent(filename)}&user=${encodeURIComponent(username)}`;
        } else {
            const folder = song._localFolder || song.folder || 'cache';
            apiUrl = `/api/music/cache/embedLyric?filename=${encodeURIComponent(filename)}&folder=${encodeURIComponent(folder)}`;
            if (song._localLocation === 'root' || song._localLocation === 'data') {
                apiUrl += `&browseLocation=${encodeURIComponent(song._localLocation)}`;
            }
        }

        const res = await fetch(apiUrl, { headers });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        if (!isCurrent()) return false;

        const lrc = data.lrc || '';
        if (!data.success || !lrc || lrc.trim().length < 5) {
            console.log('[Lyric] 内嵌歌词为空，无歌词展示');
            if (!silent) {
                renderLyric([], '暂无内嵌歌词');
            }
            return false;
        }

        console.log(`[Lyric] 成功读取内嵌歌词: ${filename} (长度: ${lrc.length})`);
        currentRawLrc = lrc;
        currentRawTlrc = '';
        currentRawRlrc = '';
        currentRawKlrc = '';

        // 更新歌词 key 防止重复加载
        lastLyricSongId = `_local_embed_${filename}`;

        initLyricPlayer();
        applyLyricUpdate();
        return true;
    } catch (e) {
        if (!isCurrent()) return false;
        console.warn('[Lyric] 读取内嵌歌词失败:', e);
        if (!silent) {
            renderLyric([], '暂无歌词');
        }
        return false;
    }
}

async function fetchLyric(song, quality = null) {
    if (!song) {
        return;
    }
    const requestVersion = ++lyricRequestVersion;
    const isCurrent = () => requestVersion === lyricRequestVersion &&
        getLyricSongKey(currentPlayingSong) === getLyricSongKey(song);

    // 支持两种数据结构:
    // 1. 搜索结果: song.songmid, song.source 在顶层
    // 2. 收藏列表: song.songmid, song.source 可能在 meta 中
    // 3. 不同平台字段名差异: songmid vs songId
    let songmid = song.songmid || (song.meta && song.meta.songmid) || song.songId;
    let source = song.source;

    // 如果顶层没有,尝试从 meta 中获取
    if (!songmid && song.meta) {
        songmid = song.meta.songId;
    }
    if (!source && song.meta) {
        source = song.meta.source;
    }

    if (settings.preferLocalLyrics !== false && song.isLocal && song._localFilename) {
        try {
            const params = new URLSearchParams({ filename: song._localFilename, folder: song._isCustomDir ? 'custom' : (song._localFolder || song.folder || 'cache') });
            if (['root', 'data'].includes(song._localLocation)) params.set('browseLocation', song._localLocation);
            const response = await fetch(`${API_BASE}/cache/lyric?${params}`, { headers: getUserAuthHeaders() });
            if (!isCurrent()) return;
            if (response.ok) {
                const data = (await response.json()).data;
                if (!isCurrent()) return;
                if (data?.lyric || data?.lrc) {
                    currentRawLrc = data.lyric || data.lrc; currentRawTlrc = data.tlyric || ''; currentRawRlrc = data.rlyric || ''; currentRawKlrc = data.klyric || data.lxlyric || '';
                    lastLyricSongId = getLyricSongKey(song); initLyricPlayer(); applyLyricUpdate(); return;
                }
            }
        } catch (error) { if (!isCurrent()) return; console.warn('[Lyric] 本地同名 LRC 读取失败:', error); }
    }

    // 如果还是没有必要的数据，检查是否为本地文件（可尝试读取内嵌歌词）
    if (!songmid || !source) {
        // [新增] 本地未关联歌曲：优先尝试读取音频文件内嵌歌词
        if (song.isLocal && song._localFilename) {
            console.log('[Lyric] 本地未关联歌曲，尝试读取内嵌歌词:', song._localFilename);
            await fetchEmbedLyricForLocalSong(song, false, isCurrent);
        } else {
            console.warn('[Lyric] 歌曲缺少必要的字段 songmid/songId 或 source:', song);
        }
        return;
    }

    // [Optimize] 如果歌曲未变化且已有歌词，跳过完整加载流程逻辑
    const currentLyricKey = getLyricSongKey(song);
    if (lastLyricSongId === currentLyricKey && currentLyricLines.length > 0) {
        console.log(`[Lyric] 歌词已就绪(${currentLyricKey})，同步播放状态`);
        if (lyricPlayer) {
            applyLyricUpdate();
        }
        return;
    }

    document.getElementById('lyric-content').innerHTML = '<p class="t-text-muted text-lg animate-pulse">正在加载歌词...</p>';
    currentLyricLines = [];
    currentLyricIndex = -1;
    updateDocumentTitle();
    currentRawLrc = '';
    currentRawTlrc = '';
    currentRawRlrc = '';
    currentRawKlrc = '';
    lastLyricSongId = null;

    const cacheKey = `lx_lyric_${source}_${songmid}`;
    const headers = { ...getUserAuthHeaders() };
    // ===== 1. 优先读取服务器本地 LRC（独立于保存开关） =====
    if (settings.preferLocalLyrics !== false) {
        try {
            const serverCacheUrl = `${API_BASE}/cache/lyric?source=${source}&songmid=${songmid}&songId=${encodeURIComponent(song.id || '')}&name=${encodeURIComponent(song.name || '')}&singer=${encodeURIComponent(song.singer || '')}`;
            const scRes = await fetch(serverCacheUrl, { headers });
            if (!isCurrent()) return;
            if (scRes.ok) {
                const scData = await scRes.json();
                if (!isCurrent()) return;
                if (scData.success && scData.data) {
                    currentRawLrc = scData.data.lyric || scData.data.lrc || '';
                    currentRawTlrc = scData.data.tlyric || '';
                    currentRawRlrc = scData.data.rlyric || '';
                    currentRawKlrc = scData.data.klyric || scData.data.lxlyric || '';
                    lastLyricSongId = currentLyricKey;

                    console.log(`[Lyric] 使用服务器端缓存歌词: ${source}_${songmid}`);

                    // 同步到浏览器本地缓存
                    if (settings.enableLyricCache !== false && currentRawLrc) {
                        localStorage.setItem(cacheKey, JSON.stringify({
                            lrc: currentRawLrc, tlyric: currentRawTlrc, rlyric: currentRawRlrc, klyric: currentRawKlrc
                        }));
                    }

                    initLyricPlayer();
                    applyLyricUpdate();
                    return;
                }
            }
        } catch (e) {
            if (!isCurrent()) return;
            console.warn('[Lyric] 读取服务器端缓存失败:', e);
        }
    }

    // ===== 2. 尝试读取浏览器歌词缓存 =====
    if (settings.enableLyricCache !== false) {
        try {
            const cached = localStorage.getItem(cacheKey);
            if (cached) {
                const data = JSON.parse(cached);
                currentRawLrc = data.lrc || '';
                currentRawTlrc = data.tlyric || '';
                currentRawRlrc = data.rlyric || '';
                currentRawKlrc = data.klyric || data.lxlyric || '';
                lastLyricSongId = currentLyricKey;

                console.log(`[Lyric] 使用浏览器本地缓存歌词: ${songmid}`);
                initLyricPlayer();
                applyLyricUpdate();
                return; // 命中缓存，直接返回
            }
        } catch (e) {
            console.warn('[Lyric] 读取浏览器本地缓存失败:', e);
            localStorage.removeItem(cacheKey);
        }
    }

    // ===== 3. 从网络抓取最新歌词 =====
    try {
        const meta = song.meta || {};
        const params = new URLSearchParams({
            source,
            songmid,
            name: song.name || song.songname || meta.songName || '',
            singer: song.singer || song.singername || meta.singerName || '',
            hash: song.hash || meta.hash || '',
            interval: song.interval || song.duration || meta.interval || '',
            copyrightId: song.copyrightId || meta.copyrightId || '',
            albumId: song.albumId || meta.albumId || '',
            lrcUrl: song.lrcUrl || meta.lrcUrl || '',
            mrcUrl: song.mrcUrl || meta.mrcUrl || '',
            trcUrl: song.trcUrl || meta.trcUrl || ''
        });

        params.set('preferLocal', settings.preferLocalLyrics !== false ? '1' : '0');
        const url = `${API_BASE}/lyric?${params.toString()}`;
        // [优化] 使用低优先级 fetch 获取歌词，避免阻塞主进程加载和 PWA 安装按钮出现
        const res = await fetch(url, { headers, priority: 'low' });

        if (!res.ok) {
            throw new Error(`Fetch lyric failed: ${res.status}`);
        }

        const data = await res.json();
        const fetchedLrc = data.lyric || data.lrc || '';
        const fetchedTlrc = data.tlyric || '';
        const fetchedRlrc = data.rlyric || '';
        const fetchedKlrc = data.klyric || data.lxlyric || '';

        const isFromLocal = !!data._fromLocalCache;
        console.log(`[Lyric] ${isFromLocal ? '使用服务器本地缓存歌词' : '获取到网络歌词'}:`, { source, songmid });

        // ===== 4. 写入缓存 (浏览器本地 + 服务器端) =====
        if (fetchedLrc) {
            const cacheData = {
                lrc: fetchedLrc,
                tlyric: fetchedTlrc,
                rlyric: fetchedRlrc,
                klyric: fetchedKlrc
            };

            // 写入浏览器本地
            if (settings.enableLyricCache !== false) {
                try {
                    localStorage.setItem(cacheKey, JSON.stringify(cacheData));
                    updateStorageStatsUI();
                } catch (e) {
                    console.warn('[Lyric] 写入本地缓存失败:', e);
                }
            }

            // 写入服务器端 (如果不是已经来自服务器缓存，且启用了服务端缓存)
            if (settings.enableServerLyricCache !== false && !isFromLocal) {
                try {
                    fetch(`${API_BASE}/cache/lyric`, {
                        method: 'POST',
                        headers: {
                            ...headers,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            songInfo: { ...song, quality: (typeof quality !== 'undefined' && quality !== null ? quality : (typeof currentQuality !== 'undefined' ? currentQuality : null)) },
                            lyricsObj: {
                                lyric: fetchedLrc,
                                tlyric: fetchedTlrc,
                                rlyric: fetchedRlrc,
                                lxlyric: fetchedKlrc
                            }
                        })
                    }).catch(e => console.warn('[Lyric] 上传服务端缓存失败:', e));
                } catch (e) { }
            }
        }

        // 校验当前活跃歌曲是否仍匹配，避免切歌过快导致前一首的异步返回污染当前歌曲播放器
        if (!isCurrent()) {
            console.log(`[Lyric] 忽略过期的网络歌词渲染: ${source}_${songmid}`);
            return;
        }

        currentRawLrc = fetchedLrc;
        currentRawTlrc = fetchedTlrc;
        currentRawRlrc = fetchedRlrc;
        currentRawKlrc = fetchedKlrc;
        lastLyricSongId = currentLyricKey;

        if (!currentRawLrc) {
            // [兜底] 若获取到的歌词为空，且该歌曲是本地文件，尝试读取其内嵌歌词兜底
            if (song.isLocal && song._localFilename) {
                console.log('[Lyric] 网络/缓存歌词为空，尝试使用本地内嵌歌词兜底:', song._localFilename);
                const embedSuccess = await fetchEmbedLyricForLocalSong(song, true, isCurrent);
                if (!isCurrent()) return;
                if (embedSuccess) return;
            }
            renderLyric([]);
            return;
        }

        // Initialize LinePlayer
        initLyricPlayer();
        applyLyricUpdate();

    } catch (e) {
        if (!isCurrent()) return;
        console.error(`[Lyric] Failed (${source}_${songmid}):`, e);

        // [兜底] 若网络获取歌词抛错，且该歌曲是本地文件，尝试读取其内嵌歌词兜底
        if (song.isLocal && song._localFilename) {
            console.log('[Lyric] 网络获取歌词异常，尝试使用本地内嵌歌词兜底:', song._localFilename);
            const embedSuccess = await fetchEmbedLyricForLocalSong(song, true, isCurrent);
            if (!isCurrent()) return;
            if (embedSuccess) return;
        }

        renderLyric([], `暂无歌词 (${source}: ${songmid})`);
    }
}

// 辅助函数：根据当前设置应用歌词更新
function applyLyricUpdate() {
    if (!lyricPlayer || !currentRawLrc) return;

    const extendedLyrics = [];
    const showTrans = settings.showLyricTranslation !== false;
    const showRoma = settings.showLyricRoma === true;
    const isSwap = settings.swapLyricTransRoma === true;

    if (showTrans && currentRawTlrc && showRoma && currentRawRlrc) {
        if (isSwap) {
            extendedLyrics.push(currentRawRlrc);
            extendedLyrics.push(currentRawTlrc);
        } else {
            extendedLyrics.push(currentRawTlrc);
            extendedLyrics.push(currentRawRlrc);
        }
    } else if (showTrans && currentRawTlrc) {
        extendedLyrics.push(currentRawTlrc);
    } else if (showRoma && currentRawRlrc) {
        extendedLyrics.push(currentRawRlrc);
    }

    // 优先使用逐字歌词 (klyric/lxlyric)，如果不存在则使用普通歌词
    const mainLyric = currentRawKlrc || currentRawLrc;
    lyricPlayer.setLyric(mainLyric, extendedLyrics);

    // [Fix] 仅在音频真正播放时才启动歌词滚动
    if (!audio.paused) {
        lyricPlayer.play(audio.currentTime * 1000);
    } else {
        lyricPlayer.pause(); // 确保强制同步到暂停状态
    }
}

// 辅助函数：初始化歌词播放器
function initLyricPlayer() {
    if (!window.LinePlayer) {
        console.error('[Lyric] LinePlayer not loaded');
        return;
    }

    if (!lyricPlayer) {
        lyricPlayer = new window.LinePlayer({
            offset: 0,
            rate: currentPlaybackRate || 1,
            onPlay: (lineNum, text, curTime) => {
                syncLyricByLineNum(lineNum);
            },
            onSetLyric: (lines, offset) => {
                currentLyricLines = lines;
                window.currentLyricLines = lines; // expose for lyric-card.js
                renderLyric(lines);
            }
        });
    }
}

// Helper function to calculate lyric offset (Center Line)
function getLyricOffset() {
    const containerBox = document.getElementById('lyric-container');
    if (!containerBox) return 0;

    // 无论桌面还是移动端，显示还是隐藏封面，统一使用固定比例参考线
    // 这样可以保证指示器(indicator)高度在切换模式时保持绝对稳定
    const footer = document.getElementById('player-footer');
    const isFooterHidden = footer && footer.classList.contains('translate-y-[110%]');

    // 使用 0.35 作为黄金分割参考线位置 [lyric-scroll-indicator]
    const ratio = isFooterHidden ? 0.25 : 0.25;
    return containerBox.clientHeight * ratio;
}

// Helper to scroll to active line
function scrollToActiveLine(force = false) {
    if (isUserScrolling && !force) return;

    const containerBox = document.getElementById('lyric-container');
    const lyricContent = document.getElementById('lyric-content');
    if (!containerBox || !lyricContent) return;

    const lines = lyricContent.children;
    if (lines.length === 0) return;

    // Use currentLyricIndex, default to 0 if invalid
    let targetIndex = currentLyricIndex;
    if (targetIndex < 0 || targetIndex >= lines.length) targetIndex = 0;

    const currentLine = lines[targetIndex];
    if (!currentLine) return;

    const lineTop = currentLine.offsetTop;

    // 计算目标参考线位置
    const offsetInContainer = getLyricOffset();

    const targetScroll = lineTop - offsetInContainer;

    // 标记为程序滚动
    isProgrammaticScroll = true;

    // Clear any existing forced cleanup timer
    if (window.programmaticScrollTimer) clearTimeout(window.programmaticScrollTimer);

    containerBox.scrollTo({
        top: targetScroll,
        behavior: 'smooth'
    });

    // 1500ms 后清除标记 (给予平滑滚动足够的时间)
    window.programmaticScrollTimer = setTimeout(() => {
        isProgrammaticScroll = false;
        window.programmaticScrollTimer = null;
    }, 1500);
}

// Sync lyric by line number (called by LinePlayer)
function syncLyricByLineNum(lineNum) {
    // Always update the highlight classes regardless of scroll
    const container = document.getElementById('lyric-content');
    if (!container) return;

    const lines = container.children;

    // Check if index actually changed to update classes
    if (lineNum !== currentLyricIndex) {
        currentLyricIndex = lineNum;
        window.currentLyricIndex = lineNum;   // expose for lyric-card.js
        window.currentLyricLines = currentLyricLines; // expose for lyric-card.js

        // Remove active class from previous line
        const prev = container.querySelector('.active');
        if (prev) prev.classList.remove('active');

        // Add active class to current line
        if (lineNum >= 0 && lineNum < lines.length) {
            lines[lineNum].classList.add('active');
        }

        // SMTC 歌词显示：将当前歌词行写入 MediaSession metadata.title，artist 显示「歌曲名 - 歌手名」
        if ('mediaSession' in navigator && navigator.mediaSession.metadata && settings.enableSmtcLyric) {
            try {
                const lyricText = (lineNum >= 0 && currentLyricLines && currentLyricLines[lineNum])
                    ? currentLyricLines[lineNum].text
                    : '';
                const song = currentPlayingSong;
                const songTitle = song ? song.name : '';
                navigator.mediaSession.metadata.title = lyricText || songTitle;
                // artist 字段保留「歌曲名 - 歌手名」，让用户知道当前播放的歌曲
                if (song) {
                    navigator.mediaSession.metadata.artist = `${song.name} - ${song.singer}`;
                }
            } catch (e) {
                // ignore
            }
        }
        updateDocumentTitle();
    }

    // 仅在正在播放且有逐字歌词时，才启动动画循环
    if (wordAnimationId) cancelAnimationFrame(wordAnimationId);
    if (!audio.paused && lineNum >= 0 && lineNum < lines.length) {
        const lineData = currentLyricLines[lineNum];
        if (lineData && lineData.words && lineData.words.length > 0) {
            startWordProgressUpdate(lineNum, lines[lineNum], lineData);
        }
    }

    // Perform scroll (scrollToActiveLine handles isUserScrolling check)
    scrollToActiveLine();
}

/**
 * 启动逐字动画更新循环 (仅针对有逐字数据的行)
 */
function startWordProgressUpdate(lineIndex, lineEl, lineData) {
    const wordSpans = lineEl.querySelectorAll('.word-item');
    if (!wordSpans.length) return;

    const lineStartTime = lineData.time;

    // 获取该行最后一个字结束的真实时长作为整行时长
    let lineDuration = 5000;
    const lastWord = lineData.words[lineData.words.length - 1];
    if (lastWord) {
        lineDuration = lastWord.startTime + lastWord.duration;
    }
    if (lineDuration <= 0) lineDuration = 5000;

    // 提前计算本行所有字的总演唱时长，用于翻译进度的精准映射
    let totalWordsDuration = 0;
    wordSpans.forEach(span => {
        totalWordsDuration += parseInt(span.dataset.duration) || 0;
    });

    // 提前缓存扩展歌词元素与每字状态，避免在 rAF 循环中重复查询 DOM 或重复写入已结束/未开始节点的样式
    const extGroups = Array.from(lineEl.querySelectorAll('.extended')).map(ext => Array.from(ext.querySelectorAll('.ext-item')));
    const wordMeta = Array.from(wordSpans).map(span => ({
        span,
        start: parseInt(span.dataset.start, 10) || 0,
        duration: parseInt(span.dataset.duration, 10) || 0,
        state: ''
    }));
    const extState = new WeakMap();

    function update() {
        // 如果当前播放行已改变，或音频暂停，停止动画
        if (currentLyricIndex !== lineIndex || audio.paused) {
            return;
        }

        const curTimeMs = audio.currentTime * 1000;
        const relativeTime = curTimeMs - lineStartTime;

        let sungDuration = 0;

        // 2. 更新逐字进度
        for (let i = 0; i < wordMeta.length; i++) {
            const entry = wordMeta[i];
            const { span, start, duration } = entry;

            if (relativeTime >= start + duration) {
                sungDuration += duration;
                if (entry.state !== 'passed') {
                    entry.state = 'passed';
                    span.style.setProperty('--word-progress', '100%');
                    span.classList.add('passed');
                    span.classList.remove('playing');
                }
            } else if (relativeTime >= start) {
                sungDuration += (relativeTime - start);
                const progress = duration > 0 ? Math.min(100, Math.max(0, ((relativeTime - start) / duration) * 100)) : 100;
                span.style.setProperty('--word-progress', `${progress}%`);
                if (entry.state !== 'playing') {
                    entry.state = 'playing';
                    span.classList.add('playing');
                    span.classList.remove('passed');
                }
            } else if (entry.state !== 'pending') {
                entry.state = 'pending';
                span.style.setProperty('--word-progress', '0%');
                span.classList.remove('passed', 'playing');
            }
        }

        // 1. 更新整行进度 (用于带有逐字数据的翻译/罗马音平滑扫过)
        // 通过 实际已唱时长 / 总发声时长，实现翻译和原词进度严丝合缝对齐，消除"晚来早走"现象
        const lineProgress = totalWordsDuration > 0 ? (sungDuration / totalWordsDuration) * 100 : Math.min(100, Math.max(0, (relativeTime / lineDuration) * 100));
        lineEl.style.setProperty('--line-progress', `${lineProgress}%`);

        // 2. 更新扩展歌词逐字类 (翻译/罗马音) - 实现与主词同步的平滑“染色”
        for (let g = 0; g < extGroups.length; g++) {
            const items = extGroups[g];
            const itemCount = items.length;
            if (itemCount > 0) {
                const perItemWeight = 100 / itemCount;
                for (let idx = 0; idx < itemCount; idx++) {
                    const item = items[idx];
                    const itemStart = idx * perItemWeight;
                    const itemEnd = (idx + 1) * perItemWeight;
                    const prevState = extState.get(item);

                    if (lineProgress >= itemEnd) {
                        if (prevState !== 'passed') {
                            extState.set(item, 'passed');
                            item.style.setProperty('--word-progress', '100%');
                            item.classList.add('passed');
                            item.classList.remove('playing');
                        }
                    } else if (lineProgress >= itemStart) {
                        const progress = ((lineProgress - itemStart) / perItemWeight) * 100;
                        item.style.setProperty('--word-progress', `${progress}%`);
                        if (prevState !== 'playing') {
                            extState.set(item, 'playing');
                            item.classList.add('playing');
                            item.classList.remove('passed');
                        }
                    } else if (prevState !== 'pending') {
                        extState.set(item, 'pending');
                        item.style.setProperty('--word-progress', '0%');
                        item.classList.remove('passed', 'playing');
                    }
                }
            }
        }

        wordAnimationId = requestAnimationFrame(update);
    }

    wordAnimationId = requestAnimationFrame(update);
}

// 节流函数
let scrollThrottleTimer = null;

// 用户手动滚动歌词
function handleLyricScroll() {
    // 忽略程序自动滚动
    if (isProgrammaticScroll) {
        return;
    }

    // 标记用户正在滚动
    isUserScrolling = true;

    // 显示指示器
    const indicator = document.getElementById('lyric-scroll-indicator');
    const container = document.getElementById('lyric-container');
    if (indicator && container) {
        // [Fix] 每次显示时动态更新高度，确保与自动滚动对齐点一致
        // indicator 是绝对定位在 lyrics-wrapper 内 (父容器)
        // offset 是相对于 lyric-container 顶部的距离 (子容器)
        // lyric-container 顶部可能有 Title 占据空间，因此需要加上 container.offsetTop
        const offset = getLyricOffset();
        indicator.style.top = `${container.offsetTop + offset}px`;

        indicator.classList.remove('hidden');
        indicator.style.display = 'flex';
    }

    // 清除之前的计时器
    if (scrollLockTimeout) {
        clearTimeout(scrollLockTimeout);
    }

    // 优化：如果有正在等待的帧，直接返回，不重复计算 (Leading throttle behavior)
    if (scrollThrottleTimer) {
        return;
    }

    // 使用 requestAnimationFrame 实时更新（约16ms一次，流畅无延迟）
    scrollThrottleTimer = requestAnimationFrame(() => {
        updateScrollIndicator();
        scrollThrottleTimer = null;
    });

    // 5秒后恢复自动滚动并隐藏指示器
    scrollLockTimeout = setTimeout(() => {
        isUserScrolling = false;
        scrollLockTimeout = null;

        // 隐藏指示器
        if (indicator) {
            indicator.classList.add('hidden');
            indicator.style.display = 'none';
        }

        // 清除滚动目标高亮
        const lyricContent = document.getElementById('lyric-content');
        if (lyricContent) {
            const lines = lyricContent.children;
            for (let i = 0; i < lines.length; i++) {
                lines[i].classList.remove('scroll-target');
            }
        }

        // 恢复后立即同步到当前播放位置
        if (lyricPlayer && !audio.paused) {
            // 确保内部状态同步
            lyricPlayer.play(audio.currentTime * 1000);
        }

        // [Fix] 立即滚动回当前歌词，不等待下一句更新
        scrollToActiveLine(true);

    }, SCROLL_LOCK_DURATION);
}

// 更新滚动指示器（显示当前对准的歌词时间）
function updateScrollIndicator() {
    const container = document.getElementById('lyric-container');
    const indicator = document.getElementById('lyric-scroll-indicator');
    const lyricContent = document.getElementById('lyric-content');

    // 如果不在滚动状态，清除所有高亮并返回
    if (!container || !indicator || !lyricContent || !isUserScrolling) {
        if (lyricContent) {
            const lines = lyricContent.children;
            for (let i = 0; i < lines.length; i++) {
                lines[i].classList.remove('scroll-target');
            }
        }
        return;
    }


    // [Refactor] 虚线位置已在 handleLyricScroll 中动态设置，这里不再需要一次性初始化
    // 且现在完全依赖 getLyricOffset() 保证位置统一

    // 直接获取虚线的实际屏幕位置
    const indicatorRect = indicator.getBoundingClientRect();
    const referenceY = indicatorRect.top + indicatorRect.height / 2;

    const lines = lyricContent.children;
    let overlapIndex = -1;
    let closestIndex = -1;
    let minDist = Infinity;

    // 遍历查找重叠或最近的歌词行
    // 改为纯几何碰撞检测，比 elementFromPoint 更可靠
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const rect = line.getBoundingClientRect();

        // 1. 检查是否重叠 (Green line inside the rect)
        if (referenceY >= rect.top && referenceY <= rect.bottom) {
            overlapIndex = i;
        }

        // 2. 检查距离 (Fallback)
        const center = rect.top + rect.height / 2;
        const dist = Math.abs(center - referenceY);
        if (dist < minDist) {
            minDist = dist;
            closestIndex = i;
        }
    }

    // 优先使用重叠的行，其次使用距离最近的行
    const targetIndex = overlapIndex !== -1 ? overlapIndex : closestIndex;

    let targetTime = 0;
    if (targetIndex !== -1 && lines[targetIndex]) {
        targetTime = parseFloat(lines[targetIndex].dataset.time) / 1000;
    }

    // 高亮对应的歌词行
    for (let i = 0; i < lines.length; i++) {
        if (i === targetIndex) {
            lines[i].classList.add('scroll-target');
        } else {
            lines[i].classList.remove('scroll-target');
        }
    }

    // 更新时间显示
    const timeDisplay = indicator.querySelector('.time-display');
    if (timeDisplay && targetTime > 0) {
        const minutes = Math.floor(targetTime / 60);
        const seconds = Math.floor(targetTime % 60);
        timeDisplay.textContent = `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    }
}

// renderLyric function - generates DOM elements for each lyric line
function renderLyric(lines, emptyMsg = '暂无歌词') {
    const container = document.getElementById('lyric-content');
    container.innerHTML = '';

    if (lines.length === 0) {
        container.innerHTML = `<p class="t-text-muted text-lg font-medium">${emptyMsg}</p>`;
        return;
    }

    // 根据设置决定是否开启荧光效果
    if (settings.enableLyricGlow !== false) {
        container.classList.add('enable-lyric-glow');
    } else {
        container.classList.remove('enable-lyric-glow');
    }

    // Create fragment for better performance
    const frag = document.createDocumentFragment();

    lines.forEach((line, idx) => {
        const div = document.createElement('div');
        div.className = `lyric-line relative py-2 px-1 text-center md:text-left transition-all duration-300`;
        div.dataset.time = line.time;
        div.dataset.index = idx;

        // Click to seek
        div.onclick = () => {
            // line.time 是毫秒，audio.currentTime 需要秒
            audio.currentTime = line.time / 1000;

            // 立即更新 UI 高亮和位置，提供即时反馈
            syncLyricByLineNum(idx);
            scrollToActiveLine(true);

            // 解除滚动锁定
            isUserScrolling = false;
            if (scrollLockTimeout) {
                clearTimeout(scrollLockTimeout);
                scrollLockTimeout = null;
            }

            // 隐藏指示器
            const indicator = document.getElementById('lyric-scroll-indicator');
            if (indicator) {
                indicator.classList.add('hidden');
                indicator.style.display = 'none';
            }

            // [Fix] 清除所有的高亮样式 (scroll-target)
            const allLines = document.querySelectorAll('.lyric-line');
            allLines.forEach(l => l.classList.remove('scroll-target'));


        };

        // Inner content wrapper
        const contentDiv = document.createElement('div');
        contentDiv.className = 'line-content';

        // Main lyric text
        const span = document.createElement('span');
        span.className = 'font-lrc text-gray-500 transition-all block w-fit mx-auto md:ml-0';

        if (line.words && line.words.length > 0) {
            div.classList.add('has-words');
            line.words.forEach(word => {
                const wordSpan = document.createElement('span');
                wordSpan.className = 'word-item';
                wordSpan.textContent = word.text;
                wordSpan.dataset.start = word.startTime;
                wordSpan.dataset.duration = word.duration;
                span.appendChild(wordSpan);
            });
        } else {
            span.textContent = line.text;
            span.classList.add('plain-lyric');
        }

        contentDiv.appendChild(span);

        // Extended Lyrics (Translation, Romanization, etc.)
        if (line.extendedLyrics && line.extendedLyrics.length > 0) {
            line.extendedLyrics.forEach(extText => {
                if (!extText) return;
                const extSpan = document.createElement('span');
                extSpan.className = 'extended t-text-muted block w-fit mx-auto md:ml-0';

                // 逐字/逐字符拆分：中日韩按字符，其他按空格
                const hasCJK = /[\u4e00-\u9fa5]|[\u3040-\u309f]|[\u30a0-\u30ff]/.test(extText);
                const segments = hasCJK ? extText.split('') : extText.split(/(\s+)/).filter(s => s.length > 0);

                segments.forEach(seg => {
                    const s = document.createElement('span');
                    s.className = 'ext-item';
                    s.textContent = seg;
                    extSpan.appendChild(s);
                });

                contentDiv.appendChild(extSpan);
            });
        }

        div.appendChild(contentDiv);
        frag.appendChild(div);
    });

    container.appendChild(frag);

    // [Fix] Ensure we are in auto-scroll mode and centered on load
    isUserScrolling = false;

    // If audio is already playing, sync the player immediately to highlight the right line
    if (lyricPlayer && !audio.paused) {
        lyricPlayer.play(audio.currentTime * 1000);
    }

    // Force a scroll update after a short delay to ensure layout is ready
    setTimeout(() => {
        scrollToActiveLine(true);
    }, 100);
}


// syncLyric removed - LinePlayer handles all syncing via syncLyricByLineNum callback
// Audio timeupdate listener removed - LinePlayer automatically syncs lyrics

// Hook into PlaySong to clear/fetch lyrics
const originalPlaySong = window.playSong;
// We need to intercept playSong call in some way or just update playSong function?
// Since I can't override const declared in file easily without redefining,
// I will just modify the `playSong` function inside `app.js` using replace, OR
// I can just rely on `updatePlayerInfo` which is called by `playSong`.

// Let's modify `updatePlayerInfo` to also trigger generic 'song changed' event logic?
// No, I'll modify `playSong` via Replace.
// Wait, I can't easily replace the whole `playSong` as it's big.
// I will just Hook into `updatePlayerInfo` as it is called when song starts.
// Actually `updatePlayerInfo` is perfect.

const _originalUpdatePlayerInfo = updatePlayerInfo;
updatePlayerInfo = function (song, actualQuality) {
    _originalUpdatePlayerInfo(song, actualQuality);
    // Detail View update
    updateDetailInfo(song);
    // fetchLyric(song); // [Moved] 移至 playSong 中精确控制时机
};

window.toggleLyrics = toggleLyrics;

// Initial
console.log('App.js loaded successfully');

// Initialize Favorites as hidden (collapsed)
const favList = document.getElementById('favorites-children');
if (favList) {
    favList.style.height = '0px';
    // favList.classList.add('hidden'); // using height transition instead
}

function refreshFavoritesChildrenHeight() {
    const list = document.getElementById('favorites-children');
    if (!list || list.style.height === '0px' || list.style.height === '') return;

    const currentHeight = list.getBoundingClientRect().height;
    list.style.height = 'auto';
    const targetHeight = list.scrollHeight;
    list.style.height = currentHeight + 'px';

    requestAnimationFrame(() => {
        list.style.height = targetHeight + 'px';
    });
}

function toggleFavorites() {
    const list = document.getElementById('favorites-children');
    const arrow = document.getElementById('favorites-arrow');
    if (!list) return;

    // Toggle logic
    if (list.style.height === '0px' || list.style.height === '') {
        list.style.height = 'auto';
        const targetHeight = list.scrollHeight;
        list.style.height = '0px';
        requestAnimationFrame(() => {
            list.style.height = targetHeight + 'px';
        });
        if (arrow) arrow.style.transform = 'rotate(0deg)'; // Arrow down
    } else {
        list.style.height = '0px';
        if (arrow) arrow.style.transform = 'rotate(-90deg)'; // Arrow right
    }
}

// Initial rotate for collapsed state
const favArrow = document.getElementById('favorites-arrow');
if (favArrow) favArrow.style.transform = 'rotate(-90deg)';

// ========== Library 收藏歌手/专辑 ==========

/** 全局 library 数据 */
window.libraryData = { artists: [], albums: [] };
/** 全局 dislike library 数据 */
window.dislikeLibraryData = { artists: [], albums: [] };

/** 批量选中的 library 条目（id 集合） */
window.libraryBatchSelected = new Set();
window.libraryBatchMode = false; // 'artist' | 'album' | false

/** 从后端加载两个 library 文件（自动感知公开收藏状态） */
async function loadLibraryData() {
    try {
        const isPublic = window.isViewingPublicFavorites === true || !isUserLoggedIn();
        let headers = {};
        let artistsUrl = '/api/user/library/artists';
        let albumsUrl = '/api/user/library/albums';

        if (isPublic) {
            // 公开收藏模式：拉 _open 的歌手/专辑库
            const adminPass = localStorage.getItem('lx_admin_password');
            if (adminPass) headers['x-frontend-auth'] = adminPass;
            headers['x-user-name'] = '_open';
            artistsUrl += '?user=_open';
            albumsUrl += '?user=_open';
        } else {
            headers = getUserAuthHeaders();
        }

        const [ar, al, dar, dal] = await Promise.all([
            fetch(artistsUrl, { headers }).then(r => r.ok ? r.json() : []),
            fetch(albumsUrl, { headers }).then(r => r.ok ? r.json() : []),
            fetch(artistsUrl.replace('/library/', '/dislike/library/'), { headers }).then(r => r.ok ? r.json() : []),
            fetch(albumsUrl.replace('/library/', '/dislike/library/'), { headers }).then(r => r.ok ? r.json() : [])
        ]);
        window.libraryData.artists = Array.isArray(ar) ? ar : [];
        window.libraryData.albums = Array.isArray(al) ? al : [];
        window.dislikeLibraryData.artists = Array.isArray(dar) ? dar : [];
        window.dislikeLibraryData.albums = Array.isArray(dal) ? dal : [];

        if (!isPublic && isUserLoggedIn()) {
            window.myPersonalLibraryData = {
                artists: [...window.libraryData.artists],
                albums: [...window.libraryData.albums]
            };
            window.myPersonalDislikeLibraryData = {
                artists: [...window.dislikeLibraryData.artists],
                albums: [...window.dislikeLibraryData.albums]
            };
        }

        // [DislikeSync] Load dislike rules into memory (handles grey-out matching)
        if (window.DislikeManager) {
            await window.DislikeManager.load();
        }

        // 刷新侧边栏数量
        refreshLibrarySidebarCount();
        refreshDislikeSidebarCount();
        if (window.currentViewingListId === '__lib_artists__' && typeof renderLibraryArtists === 'function') {
            renderLibraryArtists(window.libraryData.artists);
        } else if (window.currentViewingListId === '__lib_albums__' && typeof renderLibraryAlbums === 'function') {
            renderLibraryAlbums(window.libraryData.albums);
        } else if (window.currentViewingListId === 'dislike_artists' && typeof renderLibraryArtists === 'function') {
            renderLibraryArtists(window.dislikeLibraryData.artists, true); // pass flag for dislike
        } else if (window.currentViewingListId === 'dislike_albums' && typeof renderLibraryAlbums === 'function') {
            renderLibraryAlbums(window.dislikeLibraryData.albums, true);
        }
    } catch (e) {
        console.warn('[Library] 加载失败:', e);
    }
}
window.loadLibraryData = loadLibraryData;


/** 刷新侧边栏常驻项的数量徽标 */
function refreshLibrarySidebarCount() {
    const artCount = document.getElementById('lib-artist-count');
    const albCount = document.getElementById('lib-album-count');
    if (artCount) artCount.textContent = window.libraryData.artists.length;
    if (albCount) albCount.textContent = window.libraryData.albums.length;
}

/** 刷新不喜欢菜单数量徽标 */
function refreshDislikeSidebarCount() {
    const sCount = document.getElementById('dislike-song-count');
    const aCount = document.getElementById('dislike-artist-count');
    const alCount = document.getElementById('dislike-album-count');
    if (sCount && window.DislikeManager && window.DislikeManager.state.dislikeList) {
        sCount.textContent = window.DislikeManager.state.dislikeList.length;
    }
    if (aCount && window.dislikeLibraryData) {
        aCount.textContent = window.dislikeLibraryData.artists.length;
    }
    if (alCount && window.dislikeLibraryData) {
        alCount.textContent = window.dislikeLibraryData.albums.length;
    }
}

/** 持久化 artists 到后端（自动感知公开收藏状态） */
async function saveLibraryArtists(customList = null) {
    try {
        const isPublic = !isUserLoggedIn() || (!customList && window.isViewingPublicFavorites);
        const listToSave = customList || window.libraryData.artists;
        let headers = { 'Content-Type': 'application/json' };
        let url = '/api/user/library/artists';
        if (isPublic) {
            const adminPass = localStorage.getItem('lx_admin_password');
            if (adminPass) headers['x-frontend-auth'] = adminPass;
            headers['x-user-name'] = '_open';
            url += '?user=_open';
        } else {
            headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        }
        await fetch(url, { method: 'POST', headers, body: JSON.stringify(listToSave) });
        refreshLibrarySidebarCount();
    } catch (e) { console.error('[Library] 保存歌手失败:', e); }
}

/** 持久化 albums 到后端（自动感知公开收藏状态） */
async function saveLibraryAlbums(customList = null) {
    try {
        const isPublic = !isUserLoggedIn() || (!customList && window.isViewingPublicFavorites);
        const listToSave = customList || window.libraryData.albums;
        let headers = { 'Content-Type': 'application/json' };
        let url = '/api/user/library/albums';
        if (isPublic) {
            const adminPass = localStorage.getItem('lx_admin_password');
            if (adminPass) headers['x-frontend-auth'] = adminPass;
            headers['x-user-name'] = '_open';
            url += '?user=_open';
        } else {
            headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        }
        await fetch(url, { method: 'POST', headers, body: JSON.stringify(listToSave) });
        refreshLibrarySidebarCount();
    } catch (e) { console.error('[Library] 保存专辑失败:', e); }
}

/** 持久化 disliked artists 到后端 */
async function saveDislikeLibraryArtists(customList = null) {
    try {
        const isPublic = !isUserLoggedIn() || (!customList && window.isViewingPublicFavorites);
        const listToSave = customList || window.dislikeLibraryData.artists;
        let headers = { 'Content-Type': 'application/json' };
        let url = '/api/user/dislike/library/artists';
        if (isPublic) {
            const adminPass = localStorage.getItem('lx_admin_password');
            if (adminPass) headers['x-frontend-auth'] = adminPass;
            headers['x-user-name'] = '_open';
            url += '?user=_open';
        } else {
            headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        }
        await fetch(url, { method: 'POST', headers, body: JSON.stringify(listToSave) });
        // Refresh dislike rules in DislikeManager so song lists get updated with disabled/disliked state
        if (window.DislikeManager && typeof window.DislikeManager.load === 'function') {
            await window.DislikeManager.load(true);
            if (typeof renderResults === 'function' && Array.isArray(window.viewingPlaylist)) {
                renderResults(window.viewingPlaylist);
            }
            if (typeof window.renderArtistSongsUI === 'function' && window.currentArtistSongsCache) {
                window.renderArtistSongsUI(window.currentArtistSongsCache);
            }
        }
        // Mutual Exclusivity: refresh liked list to sync UI
        setTimeout(() => loadLibraryData(), 500);
    } catch (e) { console.error('[DislikeLibrary] 保存不喜欢的歌手失败:', e); }
}

/** 持久化 disliked albums 到后端 */
async function saveDislikeLibraryAlbums(customList = null) {
    try {
        const isPublic = !isUserLoggedIn() || (!customList && window.isViewingPublicFavorites);
        const listToSave = customList || window.dislikeLibraryData.albums;
        let headers = { 'Content-Type': 'application/json' };
        let url = '/api/user/dislike/library/albums';
        if (isPublic) {
            const adminPass = localStorage.getItem('lx_admin_password');
            if (adminPass) headers['x-frontend-auth'] = adminPass;
            headers['x-user-name'] = '_open';
            url += '?user=_open';
        } else {
            headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        }
        await fetch(url, { method: 'POST', headers, body: JSON.stringify(listToSave) });
        // Refresh dislike rules in DislikeManager so song lists get updated with disabled/disliked state
        if (window.DislikeManager && typeof window.DislikeManager.load === 'function') {
            await window.DislikeManager.load(true);
            if (typeof renderResults === 'function' && Array.isArray(window.viewingPlaylist)) {
                renderResults(window.viewingPlaylist);
            }
            if (typeof window.renderArtistSongsUI === 'function' && window.currentArtistSongsCache) {
                window.renderArtistSongsUI(window.currentArtistSongsCache);
            }
        }
        // Mutual Exclusivity: refresh liked list to sync UI
        setTimeout(() => loadLibraryData(), 500);
    } catch (e) { console.error('[DislikeLibrary] 保存不喜欢的专辑失败:', e); }
}

/** 检查歌手是否已拉黑 */
function isArtistDisliked(id, source) {
    const list = (isUserLoggedIn() && window.isViewingPublicFavorites && window.myPersonalDislikeLibraryData)
        ? window.myPersonalDislikeLibraryData.artists
        : window.dislikeLibraryData.artists;
    return list.some(a => String(a.id) === String(id) && a.source === source);
}
window.isArtistDisliked = isArtistDisliked;

/** 切换歌手拉黑；返回最新拉黑状态 true/false */
async function toggleArtistDislike(id, source, name, picUrl) {
    if (isUserLoggedIn()) {
        const targetList = (window.isViewingPublicFavorites && window.myPersonalDislikeLibraryData)
            ? window.myPersonalDislikeLibraryData.artists
            : window.dislikeLibraryData.artists;

        const idx = targetList.findIndex(a => String(a.id) === String(id) && a.source === source);
        if (idx >= 0) {
            targetList.splice(idx, 1);
            await saveDislikeLibraryArtists(targetList);
            showInfo(`已移除不喜欢歌手「${name}」`);
            return false;
        } else {
            targetList.push({ id, source, name, picUrl: picUrl || '' });
            await saveDislikeLibraryArtists(targetList);
            showSuccess(`已标记不喜欢歌手「${name}」`);
            return true;
        }
    } else {
        if (!(await requireAdminForOpenWrite('修改公开不喜欢歌手'))) return false;
        const list = window.dislikeLibraryData.artists;
        const idx = list.findIndex(a => String(a.id) === String(id) && a.source === source);
        if (idx >= 0) {
            list.splice(idx, 1);
            await saveDislikeLibraryArtists(list);
            showInfo(`已移除公开不喜欢歌手「${name}」`);
            return false;
        } else {
            list.push({ id, source, name, picUrl: picUrl || '' });
            await saveDislikeLibraryArtists(list);
            showSuccess(`已标记公开不喜欢歌手「${name}」`);
            return true;
        }
    }
}
window.toggleArtistDislike = toggleArtistDislike;

/** 检查专辑是否已拉黑 */
function isAlbumDisliked(id, source) {
    const list = (isUserLoggedIn() && window.isViewingPublicFavorites && window.myPersonalDislikeLibraryData)
        ? window.myPersonalDislikeLibraryData.albums
        : window.dislikeLibraryData.albums;
    return list.some(a => String(a.id) === String(id) && a.source === source);
}
window.isAlbumDisliked = isAlbumDisliked;

/** 切换专辑拉黑；返回最新拉黑状态 true/false */
async function toggleAlbumDislike(id, source, name, picUrl, artistName) {
    if (isUserLoggedIn()) {
        const targetList = (window.isViewingPublicFavorites && window.myPersonalDislikeLibraryData)
            ? window.myPersonalDislikeLibraryData.albums
            : window.dislikeLibraryData.albums;

        const idx = targetList.findIndex(a => String(a.id) === String(id) && a.source === source);
        if (idx >= 0) {
            targetList.splice(idx, 1);
            await saveDislikeLibraryAlbums(targetList);
            showInfo(`已移除不喜欢专辑「${name}」`);
            return false;
        } else {
            targetList.push({ id, source, name, picUrl: picUrl || '', artistName: artistName || '' });
            await saveDislikeLibraryAlbums(targetList);
            showSuccess(`已标记不喜欢专辑「${name}」`);
            return true;
        }
    } else {
        if (!(await requireAdminForOpenWrite('修改公开不喜欢专辑'))) return false;
        const list = window.dislikeLibraryData.albums;
        const idx = list.findIndex(a => String(a.id) === String(id) && a.source === source);
        if (idx >= 0) {
            list.splice(idx, 1);
            await saveDislikeLibraryAlbums(list);
            showInfo(`已移除公开不喜欢专辑「${name}」`);
            return false;
        } else {
            list.push({ id, source, name, picUrl: picUrl || '', artistName: artistName || '' });
            await saveDislikeLibraryAlbums(list);
            showSuccess(`已标记公开不喜欢专辑「${name}」`);
            return true;
        }
    }
}
window.toggleAlbumDislike = toggleAlbumDislike;


/** 切换歌手收藏；返回最新收藏状态 true/false */
async function toggleArtistFavorite(id, source, name, picUrl) {
    if (isUserLoggedIn()) {
        const targetList = (window.isViewingPublicFavorites && window.myPersonalLibraryData)
            ? window.myPersonalLibraryData.artists
            : window.libraryData.artists;

        const idx = targetList.findIndex(a => String(a.id) === String(id) && a.source === source);
        if (idx >= 0) {
            targetList.splice(idx, 1);
            await saveLibraryArtists(targetList);
            showInfo(`已取消收藏歌手「${name}」`);
            return false;
        } else {
            targetList.push({ id, source, name, picUrl: picUrl || '' });
            await saveLibraryArtists(targetList);
            showSuccess(`已收藏歌手「${name}」`);
            return true;
        }
    } else {
        if (!(await requireAdminForOpenWrite('修改公开收藏歌手'))) return false;
        const list = window.libraryData.artists;
        const idx = list.findIndex(a => String(a.id) === String(id) && a.source === source);
        if (idx >= 0) {
            list.splice(idx, 1);
            await saveLibraryArtists(list);
            showInfo(`已取消公开收藏歌手「${name}」`);
            return false;
        } else {
            list.push({ id, source, name, picUrl: picUrl || '' });
            await saveLibraryArtists(list);
            showSuccess(`已收藏公开歌手「${name}」`);
            return true;
        }
    }
}
window.toggleArtistFavorite = toggleArtistFavorite;

/** 检查歌手是否已收藏 */
function isArtistFavorited(id, source) {
    const list = (isUserLoggedIn() && window.isViewingPublicFavorites && window.myPersonalLibraryData)
        ? window.myPersonalLibraryData.artists
        : window.libraryData.artists;
    return list.some(a => String(a.id) === String(id) && a.source === source);
}
window.isArtistFavorited = isArtistFavorited;

/** 切换专辑收藏；返回最新收藏状态 true/false */
async function toggleAlbumFavorite(id, source, name, picUrl, artistName) {
    if (isUserLoggedIn()) {
        const targetList = (window.isViewingPublicFavorites && window.myPersonalLibraryData)
            ? window.myPersonalLibraryData.albums
            : window.libraryData.albums;

        const idx = targetList.findIndex(a => String(a.id) === String(id) && a.source === source);
        if (idx >= 0) {
            targetList.splice(idx, 1);
            await saveLibraryAlbums(targetList);
            showInfo(`已取消收藏专辑「${name}」`);
            return false;
        } else {
            targetList.push({
                id,
                source,
                name,
                picUrl: picUrl || '',
                artistName: artistName || '',
                interval: '00:00',
                meta: { albumId: id, picUrl: picUrl || '', albumName: name }
            });
            await saveLibraryAlbums(targetList);
            showSuccess(`已收藏专辑「${name}」`);
            return true;
        }
    } else {
        if (!(await requireAdminForOpenWrite('修改公开收藏专辑'))) return false;
        const list = window.libraryData.albums;
        const idx = list.findIndex(a => String(a.id) === String(id) && a.source === source);
        if (idx >= 0) {
            list.splice(idx, 1);
            await saveLibraryAlbums(list);
            showInfo(`已取消公开收藏专辑「${name}」`);
            return false;
        } else {
            list.push({
                id,
                source,
                name,
                picUrl: picUrl || '',
                artistName: artistName || '',
                interval: '00:00',
                meta: { albumId: id, picUrl: picUrl || '', albumName: name }
            });
            await saveLibraryAlbums(list);
            showSuccess(`已收藏公开专辑「${name}」`);
            return true;
        }
    }
}
window.toggleAlbumFavorite = toggleAlbumFavorite;


/**
 * [新增] 当加载专辑详情后，更新收藏库中该专辑的元数据（如音质列表、时长等）
 */
async function updateAlbumLibraryMeta(id, source, data) {
    if (!window.libraryData || !window.libraryData.albums) return;
    const album = window.libraryData.albums.find(a => String(a.id) === String(id) && a.source === source);
    if (!album) return;

    const info = data.info || {};
    const songList = data.list || [];

    // [核心修改] 将完整的歌曲列表保存到 album.list 字段下
    if (songList.length > 0) {
        album.list = songList;

        // 补充专辑本身的展示元数据和时长
        const first = songList[0];
        album.interval = first.interval || album.interval || '00:00';

        album.meta = album.meta || {};
        album.meta.albumId = id;
        album.meta.picUrl = album.picUrl || info.img || info.pic || first.meta?.picUrl;
        album.meta.albumName = album.name || info.name || first.meta?.albumName;

        // 兼容性字段：取第一首歌的 meta 信息（对应用户示例）
        if (first.meta) {
            album.meta.qualitys = first.meta.qualitys;
            album.meta._qualitys = first.meta._qualitys;
            album.meta.songId = first.meta.songId;
        }
    }

    try {
        await saveLibraryAlbums();
        console.log(`[Library] 已成功丰富专辑「${album.name}」的歌曲列表 (${songList.length} 首)`);
    } catch (e) {
        console.error('[Library] 自动更新专辑元数据失败:', e);
    }
}
window.updateAlbumLibraryMeta = updateAlbumLibraryMeta;

/**
 * [新增] 一键同步所有收藏专辑的歌曲列表
 */
async function syncAllLibraryAlbums() {
    if (!window.libraryData || !window.libraryData.albums.length) return;
    const list = window.libraryData.albums;

    const btn = document.getElementById('sync-all-albums-btn');
    if (!btn) return;

    const originalContent = btn.innerHTML;
    btn.disabled = true;
    btn.classList.add('opacity-50', 'cursor-not-allowed');

    let successCount = 0;
    try {
        for (let i = 0; i < list.length; i++) {
            const album = list[i];
            btn.innerHTML = `<i class="fas fa-spinner fa-spin mr-1"></i> ${i + 1}/${list.length}`;

            try {
                const res = await fetch(`${API_BASE}/albumSongs?id=${album.id}&source=${album.source || 'wy'}`);
                if (res.ok) {
                    const data = await res.json();
                    await updateAlbumLibraryMeta(album.id, album.source || 'wy', data);
                    successCount++;
                }
            } catch (err) {
                console.error(`[Library] 同步专辑「${album.name}」失败:`, err);
            }
            // 避免请求过快
            if (list.length > 3) await new Promise(r => setTimeout(r, 200));
        }
        showSuccess(`同步完成！成功更新 ${successCount} 个专辑的数据。`);
        // 重新渲染当前视图
        if (currentSearchScope === 'lib_albums') {
            renderLibraryAlbums(window.libraryData.albums);
        }
    } catch (err) {
        showError('全量同步过程中发生异常');
    } finally {
        btn.disabled = false;
        btn.classList.remove('opacity-50', 'cursor-not-allowed');
        btn.innerHTML = originalContent;
    }
}
window.syncAllLibraryAlbums = syncAllLibraryAlbums;

/** 检查专辑是否已收藏 */
function isAlbumFavorited(id, source) {
    const list = (isUserLoggedIn() && window.isViewingPublicFavorites && window.myPersonalLibraryData)
        ? window.myPersonalLibraryData.albums
        : window.libraryData.albums;
    return list.some(a => String(a.id) === String(id) && a.source === source);
}
window.isAlbumFavorited = isAlbumFavorited;

/**
 * 渲染收藏歌手列表（带批量操作支持）
 * 直接复用搜索结果容器
 */
function renderLibraryArtists(list, isDislike = false) {
    const container = document.getElementById('search-results');
    const header = document.getElementById('search-results-header');
    const paginationBar = document.getElementById('search-pagination-bar');
    if (header) header.classList.add('hidden');
    if (paginationBar) paginationBar.classList.add('hidden');

    window.libraryBatchMode = false;
    window.libraryBatchSelected.clear();
    window.viewingPlaylist = list;

    if (!list || list.length === 0) {
        container.innerHTML = `
            <div class="dislike-empty-state">
                <i class="fas fa-user-slash text-6xl opacity-20"></i>
                <p>${isDislike ? '还没有不喜欢任何歌手' : '还没有收藏任何歌手'}</p>
                <p class="text-xs">在搜索结果中点击 ${isDislike ? '🚫 不喜欢歌手' : '♥ 收藏歌手'}</p>
            </div>`;
        return;
    }

    container.innerHTML = `
        <div class="p-3 md:p-4 border-b t-border-main t-bg-main flex items-center justify-between">
            <span class="text-sm font-bold t-text-main">${isDislike ? '不喜欢歌手' : '收藏歌手'} <span class="text-emerald-500">${list.length}</span> 位</span>
            <div class="flex items-center gap-2">
                <button onclick="enterLibraryArtistBatch()" class="text-xs px-3 py-1.5 border t-border-main rounded-lg t-text-muted hover:text-emerald-600 hover:border-emerald-400 transition-all flex items-center gap-1">
                    <i class="fas fa-tasks"></i> 批量管理
                </button>
            </div>
        </div>
        <div id="lib-artist-batch-bar" class="hidden bg-emerald-50 dark:bg-emerald-900/20 border-b border-emerald-200 dark:border-emerald-800 p-3 flex items-center justify-between">
            <div class="flex items-center gap-3">
                <span class="text-sm text-emerald-700 dark:text-emerald-300">已选择: <span id="lib-artist-sel-count" class="font-bold">0</span></span>
                <button onclick="libSelectAllArtists()" class="text-xs px-3 py-1 bg-emerald-500 hover:bg-emerald-600 text-white rounded shadow-sm transition-all font-medium">全选</button>
                <button onclick="libDeselectAllArtists()" class="text-xs px-3 py-1 bg-gray-500 hover:bg-gray-600 text-white rounded shadow-sm transition-all font-medium">清空</button>
                <button onclick="exitLibraryArtistBatch()" class="text-xs px-3 py-1 bg-red-500 hover:bg-red-600 text-white rounded shadow-sm transition-all font-medium">退出</button>
            </div>
            <button onclick="libDeleteSelectedArtists()" class="text-xs px-4 py-1.5 bg-red-500 hover:bg-red-600 text-white rounded shadow-sm transition-all font-medium flex items-center gap-1">
                <i class="fas fa-trash"></i> 删除所选
            </button>
        </div>
        <div class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-2 md:gap-4 p-3 md:p-6" id="lib-artist-grid"></div>`;

    const grid = container.querySelector('#lib-artist-grid');
    list.forEach(singer => {
        const div = document.createElement('div');
        div.className = 'group relative flex flex-col items-center p-2.5 md:p-4 rounded-2xl transition-all t-bg-main border t-border-main shadow-sm hover:shadow-lg cursor-pointer hover:border-emerald-500/30 active:scale-[0.98]';
        div.dataset.libArtistId = singer.id;
        div.dataset.libArtistSource = singer.source;
        div.onclick = (e) => {
            if (e.target.closest('.lib-batch-check') || e.target.closest('.lib-fav-btn')) return;
            if (window.libraryBatchMode === 'artist') {
                toggleLibArtistBatchSelect(singer.id);
                return;
            }
            enterArtist(singer.id, singer.source || 'wy');
        };
        div.innerHTML = `
            <div class="relative mb-2 md:mb-3">
                <div class="w-[4.5rem] h-[4.5rem] sm:w-24 sm:h-24 md:w-32 md:h-32 rounded-full overflow-hidden shadow-md ring-2 ring-white/60 dark:ring-white/10">
                    <img src="${singer.picUrl || '/music/assets/logo.svg'}"
                         onerror="this.src='/music/assets/logo.svg'"
                         class="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500">
                </div>
                <div class="lib-batch-check absolute inset-0 bg-black/40 hidden items-center justify-center rounded-full">
                    <i class="fas fa-check-circle text-white text-2xl"></i>
                </div>
                <button class="lib-fav-btn absolute -top-1 -right-1 w-6 h-6 md:w-7 md:h-7 rounded-full bg-red-400/80 hover:bg-red-500 text-white flex items-center justify-center opacity-100 md:opacity-0 group-hover:opacity-100 transition-opacity shadow-md z-10"
                        title="${isDislike ? '取消不喜欢' : '取消收藏'}"
                        onclick="event.stopPropagation(); removeLibraryArtist('${singer.id}', '${singer.source}', ${isDislike})">
                    <i class="fas fa-times text-[10px]"></i>
                </button>
            </div>
            <span class="text-[11px] md:text-sm font-bold t-text-main text-center truncate w-full" title="${singer.name}">${singer.name}</span>
            <div class="mt-1">${getSourceTag ? getSourceTag(singer.source || 'wy') : (singer.source || 'wy').toUpperCase()}</div>`;
        grid.appendChild(div);
    });
}
window.renderLibraryArtists = renderLibraryArtists;

/** 渲染收藏专辑列表（带批量操作支持） */
function renderLibraryAlbums(list, isDislike = false) {
    const container = document.getElementById('search-results');
    const header = document.getElementById('search-results-header');
    const paginationBar = document.getElementById('search-pagination-bar');
    if (header) header.classList.add('hidden');
    if (paginationBar) paginationBar.classList.add('hidden');

    window.libraryBatchMode = false;
    window.libraryBatchSelected.clear();
    window.viewingPlaylist = list;

    if (!list || list.length === 0) {
        container.innerHTML = `
            <div class="dislike-empty-state">
                <i class="fas fa-compact-disc text-6xl opacity-20"></i>
                <p>${isDislike ? '还没有不喜欢任何专辑' : '还没有收藏任何专辑'}</p>
                <p class="text-xs">在搜索结果中点击 ${isDislike ? '🚫 不喜欢专辑' : '♥ 收藏专辑'}</p>
            </div>`;
        return;
    }

    container.innerHTML = `
        <div class="p-3 md:p-4 border-b t-border-main t-bg-main flex items-center justify-between">
            <span class="text-sm font-bold t-text-main">${isDislike ? '不喜欢专辑' : '收藏专辑'} <span class="text-emerald-500">${list.length}</span> 张</span>
            <div class="flex items-center gap-2">
                ${!isDislike ? `
                <button id="sync-all-albums-btn" onclick="syncAllLibraryAlbums()" class="text-xs px-3 py-1.5 border t-border-main rounded-lg t-text-muted hover:text-blue-500 hover:border-blue-400 transition-all flex items-center gap-1">
                    <i class="fas fa-sync-alt"></i> 同步所有
                </button>` : ''}
                <button onclick="enterLibraryAlbumBatch()" class="text-xs px-3 py-1.5 border t-border-main rounded-lg t-text-muted hover:text-emerald-600 hover:border-emerald-400 transition-all flex items-center gap-1">
                    <i class="fas fa-tasks"></i> 批量管理
                </button>
            </div>
        </div>
        <div id="lib-album-batch-bar" class="hidden bg-emerald-50 dark:bg-emerald-900/20 border-b border-emerald-200 dark:border-emerald-800 p-3 flex items-center justify-between">
            <div class="flex items-center gap-3">
                <span class="text-sm text-emerald-700 dark:text-emerald-300">已选择: <span id="lib-album-sel-count" class="font-bold">0</span></span>
                <button onclick="libSelectAllAlbums()" class="text-xs px-3 py-1 bg-emerald-500 hover:bg-emerald-600 text-white rounded shadow-sm transition-all font-medium">全选</button>
                <button onclick="libDeselectAllAlbums()" class="text-xs px-3 py-1 bg-gray-500 hover:bg-gray-600 text-white rounded shadow-sm transition-all font-medium">清空</button>
                <button onclick="exitLibraryAlbumBatch()" class="text-xs px-3 py-1 bg-red-500 hover:bg-red-600 text-white rounded shadow-sm transition-all font-medium">退出</button>
            </div>
            <button onclick="libDeleteSelectedAlbums()" class="text-xs px-4 py-1.5 bg-red-500 hover:bg-red-600 text-white rounded shadow-sm transition-all font-medium flex items-center gap-1">
                <i class="fas fa-trash"></i> 删除所选
            </button>
        </div>
        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 p-3 md:gap-6 md:p-6" id="lib-album-grid"></div>`;

    const grid = container.querySelector('#lib-album-grid');
    list.forEach(item => {
        const div = document.createElement('div');
        div.className = 'group relative flex flex-col p-2 md:p-3 rounded-2xl transition-all t-bg-main border t-border-main shadow-sm hover:shadow-lg cursor-pointer hover:border-emerald-500/30 active:scale-[0.98]';
        div.dataset.libAlbumId = item.id;
        div.dataset.libAlbumSource = item.source;
        div.onclick = (e) => {
            if (e.target.closest('.lib-batch-check') || e.target.closest('.lib-fav-btn') || e.target.closest('.lib-album-download-btn')) return;
            if (window.libraryBatchMode === 'album') {
                toggleLibAlbumBatchSelect(item.id);
                return;
            }
            enterAlbum(item.id, item.source || 'wy', item);
        };
        div.innerHTML = `
            <div class="aspect-square rounded-xl overflow-hidden shadow-md mb-2 md:mb-3 relative">
                <img src="${item.picUrl || '/music/assets/logo.svg'}"
                     onerror="this.src='/music/assets/logo.svg'"
                     class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500">
                <div class="lib-batch-check absolute inset-0 bg-black/40 hidden items-center justify-center rounded-xl">
                    <i class="fas fa-check-circle text-white text-3xl"></i>
                </div>
                ${!isDislike ? `
                <div class="absolute top-1 right-1 md:top-1.5 md:right-1.5 flex gap-1 md:gap-1.5">
                    <button type="button" class="lib-album-download-btn w-7 h-7 md:w-8 md:h-8 rounded-full bg-black/45 hover:bg-emerald-500 text-white flex items-center justify-center opacity-100 sm:opacity-0 group-hover:opacity-100 transition-all shadow-sm disabled:opacity-60 disabled:cursor-wait" title="下载本专辑全部歌曲">
                        <i class="fas fa-download text-xs"></i>
                    </button>
                    <button type="button" class="lib-fav-btn w-7 h-7 md:w-8 md:h-8 rounded-full bg-red-400/80 hover:bg-red-500 text-white flex items-center justify-center opacity-100 sm:opacity-0 group-hover:opacity-100 transition-all shadow-sm" title="取消收藏"
                            onclick="event.stopPropagation(); removeLibraryAlbum('${item.id}', '${item.source}')">
                        <i class="fas fa-times text-xs"></i>
                    </button>
                </div>` : `
                <div class="absolute top-1 right-1 md:top-1.5 md:right-1.5 flex gap-1 md:gap-1.5">
                    <button type="button" class="lib-fav-btn w-7 h-7 md:w-8 md:h-8 rounded-full bg-red-400/80 hover:bg-red-500 text-white flex items-center justify-center opacity-100 sm:opacity-0 group-hover:opacity-100 transition-all shadow-sm" title="取消不喜欢"
                            onclick="event.stopPropagation(); removeLibraryAlbum('${item.id}', '${item.source}', true)">
                        <i class="fas fa-times text-xs"></i>
                    </button>
                </div>`}
            </div>
            <span class="text-[13px] md:text-sm font-bold t-text-main line-clamp-2 min-h-[2.5rem] leading-5 mb-1 px-0.5" title="${item.name}">${item.name}</span>
            <div class="flex items-center justify-between gap-1 mt-auto px-0.5">
                <span class="text-[11px] t-text-muted truncate flex-1 min-w-0">
                    ${item.artistName || '未知歌手'}
                    ${item.list && item.list.length ? `<span class="ml-1 text-emerald-500 font-bold">(${item.list.length} 首)</span>` : ''}
                </span>
                <span class="text-[10px] t-text-muted flex-shrink-0">${getSourceTag ? getSourceTag(item.source) : ''}</span>
            </div>`;
        const downloadButton = div.querySelector('.lib-album-download-btn');
        downloadButton?.addEventListener('click', async event => {
            event.stopPropagation();
            await downloadArtistAlbumSongs(item, downloadButton);
        });
        grid.appendChild(div);
    });
}
window.renderLibraryAlbums = renderLibraryAlbums;

/** 点击侧边栏"收藏歌手"，切换到展示视图 */
function handleArtistLibraryClick() {
    if (window.innerWidth < 1025) { const sb = document.getElementById('main-sidebar'); if (sb && !sb.classList.contains('-translate-x-full')) toggleSidebar(); }
    clearSearchDetailView();
    exitListSecondaryModes && exitListSecondaryModes();
    document.querySelectorAll('[id^="view-"]').forEach(el => el.classList.add('hidden'));
    const activeView = document.getElementById('view-search');
    activeView.classList.remove('hidden');
    setTimeout(() => activeView.classList.remove('opacity-0'), 10);

    document.querySelectorAll('[id^="tab-"]').forEach(el => {
        el.classList.remove('active-tab', 'text-emerald-600');
        el.classList.add('t-text-muted');
    });
    const favTab = document.getElementById('tab-favorites');
    if (favTab) { favTab.classList.add('active-tab'); favTab.classList.remove('t-text-muted'); }

    document.querySelectorAll('[data-sidebar-list-id]').forEach(el => { el.classList.remove('active-sub-item'); el.classList.add('t-text-muted'); });
    const subItem = document.querySelector('[data-sidebar-list-id="__lib_artists__"]');
    if (subItem) { subItem.classList.add('active-sub-item'); subItem.classList.remove('t-text-muted'); }

    document.getElementById('page-title').innerText = '收藏歌手';
    document.getElementById('search-input').value = '';
    document.getElementById('search-input').placeholder = '搜索收藏歌手...';
    document.getElementById('search-source').classList.add('hidden');
    document.getElementById('search-type').classList.add('hidden');

    currentSearchScope = 'lib_artists';
    window.refreshSearchStatusVisibility?.();
    window.currentViewingListId = '__lib_artists__';
    renderLibraryArtists(window.libraryData.artists);
}
window.handleArtistLibraryClick = handleArtistLibraryClick;

/** 点击侧边栏"收藏专辑"，切换到展示视图 */
function handleAlbumLibraryClick() {
    if (window.innerWidth < 1025) { const sb = document.getElementById('main-sidebar'); if (sb && !sb.classList.contains('-translate-x-full')) toggleSidebar(); }
    clearSearchDetailView();
    exitListSecondaryModes && exitListSecondaryModes();
    document.querySelectorAll('[id^="view-"]').forEach(el => el.classList.add('hidden'));
    const activeView = document.getElementById('view-search');
    activeView.classList.remove('hidden');
    setTimeout(() => activeView.classList.remove('opacity-0'), 10);

    document.querySelectorAll('[id^="tab-"]').forEach(el => {
        el.classList.remove('active-tab', 'text-emerald-600');
        el.classList.add('t-text-muted');
    });
    const favTab = document.getElementById('tab-favorites');
    if (favTab) { favTab.classList.add('active-tab'); favTab.classList.remove('t-text-muted'); }

    document.querySelectorAll('[data-sidebar-list-id]').forEach(el => { el.classList.remove('active-sub-item'); el.classList.add('t-text-muted'); });
    const subItem = document.querySelector('[data-sidebar-list-id="__lib_albums__"]');
    if (subItem) { subItem.classList.add('active-sub-item'); subItem.classList.remove('t-text-muted'); }

    document.getElementById('page-title').innerText = '收藏专辑';
    document.getElementById('search-input').value = '';
    document.getElementById('search-input').placeholder = '搜索收藏专辑...';
    document.getElementById('search-source').classList.add('hidden');
    document.getElementById('search-type').classList.add('hidden');

    currentSearchScope = 'lib_albums';
    window.refreshSearchStatusVisibility?.();
    window.currentViewingListId = '__lib_albums__';
    renderLibraryAlbums(window.libraryData.albums);
}
window.handleAlbumLibraryClick = handleAlbumLibraryClick;

// ---- 批量操作：歌手 ----

function enterLibraryArtistBatch() {
    window.libraryBatchMode = 'artist';
    window.libraryBatchSelected.clear();
    const bar = document.getElementById('lib-artist-batch-bar');
    if (bar) bar.classList.remove('hidden');
    updateLibArtistBatchCount();
}
function exitLibraryArtistBatch() {
    window.libraryBatchMode = false;
    window.libraryBatchSelected.clear();
    const bar = document.getElementById('lib-artist-batch-bar');
    if (bar) bar.classList.add('hidden');
    // 取消所有选中视觉效果
    document.querySelectorAll('#lib-artist-grid .lib-batch-check').forEach(el => el.classList.remove('flex'));
    document.querySelectorAll('#lib-artist-grid .lib-batch-check').forEach(el => el.classList.add('hidden'));
}
function toggleLibArtistBatchSelect(id) {
    if (window.libraryBatchSelected.has(String(id))) {
        window.libraryBatchSelected.delete(String(id));
    } else {
        window.libraryBatchSelected.add(String(id));
    }
    // 更新视觉状态
    document.querySelectorAll('#lib-artist-grid [data-lib-artist-id]').forEach(card => {
        const check = card.querySelector('.lib-batch-check');
        if (!check) return;
        if (window.libraryBatchSelected.has(card.dataset.libArtistId)) {
            check.classList.remove('hidden'); check.classList.add('flex');
        } else {
            check.classList.add('hidden'); check.classList.remove('flex');
        }
    });
    updateLibArtistBatchCount();
}
function libSelectAllArtists() {
    const isDislike = typeof getCurrentActiveListId === 'function' && getCurrentActiveListId() === 'dislike_artists';
    const list = isDislike ? window.dislikeLibraryData.artists : window.libraryData.artists;
    list.forEach(a => window.libraryBatchSelected.add(String(a.id)));
    document.querySelectorAll('#lib-artist-grid .lib-batch-check').forEach(el => { el.classList.remove('hidden'); el.classList.add('flex'); });
    updateLibArtistBatchCount();
}
function libDeselectAllArtists() {
    window.libraryBatchSelected.clear();
    document.querySelectorAll('#lib-artist-grid .lib-batch-check').forEach(el => { el.classList.add('hidden'); el.classList.remove('flex'); });
    updateLibArtistBatchCount();
}
function updateLibArtistBatchCount() {
    const el = document.getElementById('lib-artist-sel-count');
    if (el) el.textContent = window.libraryBatchSelected.size;
}
async function libDeleteSelectedArtists() {
    if (window.libraryBatchSelected.size === 0) { showInfo('请先选择要删除的歌手'); return; }
    const isDislike = getCurrentActiveListId() === 'dislike_artists';
    if (window.isViewingPublicFavorites || !isUserLoggedIn()) {
        if (!(await requireAdminForOpenWrite(isDislike ? '删除公开不喜欢歌手' : '删除公开收藏歌手'))) return;
    }
    const confirmed = await showSelect(isDislike ? '取消不喜欢歌手' : '删除收藏歌手', `确定${isDislike ? '取消不喜欢' : '删除'}选中的 ${window.libraryBatchSelected.size} 位歌手吗？`, { danger: true });
    if (!confirmed) return;

    if (isDislike) {
        window.dislikeLibraryData.artists = window.dislikeLibraryData.artists.filter(a => !window.libraryBatchSelected.has(String(a.id)));
        // 立即刷新侧边栏数量，不等 loadLibraryData 的 500ms 回调
        if (typeof refreshDislikeSidebarCount === 'function') refreshDislikeSidebarCount();
        await saveDislikeLibraryArtists();
        exitLibraryArtistBatch();
        renderLibraryArtists(window.dislikeLibraryData.artists, true);
        showSuccess('已取消不喜欢所选歌手');
    } else {
        window.libraryData.artists = window.libraryData.artists.filter(a => !window.libraryBatchSelected.has(String(a.id)));
        await saveLibraryArtists();
        exitLibraryArtistBatch();
        renderLibraryArtists(window.libraryData.artists);
        showSuccess('已删除所选歌手');
    }
}
async function removeLibraryArtist(id, source, isDislike = false) {
    if (window.isViewingPublicFavorites || !isUserLoggedIn()) {
        if (!(await requireAdminForOpenWrite(isDislike ? '删除公开不喜欢歌手' : '删除公开收藏歌手'))) return;
    }
    if (isDislike) {
        window.dislikeLibraryData.artists = window.dislikeLibraryData.artists.filter(a => !(String(a.id) === String(id) && a.source === source));
        await saveDislikeLibraryArtists();
        renderLibraryArtists(window.dislikeLibraryData.artists, true);
        showInfo('已取消不喜欢');
    } else {
        window.libraryData.artists = window.libraryData.artists.filter(a => !(String(a.id) === String(id) && a.source === source));
        await saveLibraryArtists();
        renderLibraryArtists(window.libraryData.artists);
        showInfo('已取消收藏');
    }
}
window.enterLibraryArtistBatch = enterLibraryArtistBatch;
window.exitLibraryArtistBatch = exitLibraryArtistBatch;
window.libSelectAllArtists = libSelectAllArtists;
window.libDeselectAllArtists = libDeselectAllArtists;
window.libDeleteSelectedArtists = libDeleteSelectedArtists;
window.removeLibraryArtist = removeLibraryArtist;

// ---- 批量操作：专辑 ----

function enterLibraryAlbumBatch() {
    window.libraryBatchMode = 'album';
    window.libraryBatchSelected.clear();
    const bar = document.getElementById('lib-album-batch-bar');
    if (bar) bar.classList.remove('hidden');
    updateLibAlbumBatchCount();
}
function exitLibraryAlbumBatch() {
    window.libraryBatchMode = false;
    window.libraryBatchSelected.clear();
    const bar = document.getElementById('lib-album-batch-bar');
    if (bar) bar.classList.add('hidden');
    document.querySelectorAll('#lib-album-grid .lib-batch-check').forEach(el => { el.classList.add('hidden'); el.classList.remove('flex'); });
}
function toggleLibAlbumBatchSelect(id) {
    if (window.libraryBatchSelected.has(String(id))) {
        window.libraryBatchSelected.delete(String(id));
    } else {
        window.libraryBatchSelected.add(String(id));
    }
    document.querySelectorAll('#lib-album-grid [data-lib-album-id]').forEach(card => {
        const check = card.querySelector('.lib-batch-check');
        if (!check) return;
        if (window.libraryBatchSelected.has(card.dataset.libAlbumId)) {
            check.classList.remove('hidden'); check.classList.add('flex');
        } else {
            check.classList.add('hidden'); check.classList.remove('flex');
        }
    });
    updateLibAlbumBatchCount();
}
function libSelectAllAlbums() {
    const isDislike = typeof getCurrentActiveListId === 'function' && getCurrentActiveListId() === 'dislike_albums';
    const list = isDislike ? window.dislikeLibraryData.albums : window.libraryData.albums;
    list.forEach(a => window.libraryBatchSelected.add(String(a.id)));
    document.querySelectorAll('#lib-album-grid .lib-batch-check').forEach(el => { el.classList.remove('hidden'); el.classList.add('flex'); });
    updateLibAlbumBatchCount();
}
function libDeselectAllAlbums() {
    window.libraryBatchSelected.clear();
    document.querySelectorAll('#lib-album-grid .lib-batch-check').forEach(el => { el.classList.add('hidden'); el.classList.remove('flex'); });
    updateLibAlbumBatchCount();
}
function updateLibAlbumBatchCount() {
    const el = document.getElementById('lib-album-sel-count');
    if (el) el.textContent = window.libraryBatchSelected.size;
}
async function libDeleteSelectedAlbums() {
    if (window.libraryBatchSelected.size === 0) { showInfo('请先选择要删除的专辑'); return; }
    const isDislike = getCurrentActiveListId() === 'dislike_albums';
    if (window.isViewingPublicFavorites || !isUserLoggedIn()) {
        if (!(await requireAdminForOpenWrite(isDislike ? '删除公开不喜欢专辑' : '删除公开收藏专辑'))) return;
    }
    const confirmed = await showSelect(isDislike ? '取消不喜欢专辑' : '删除收藏专辑', `确定${isDislike ? '取消不喜欢' : '删除'}选中的 ${window.libraryBatchSelected.size} 张专辑吗？`, { danger: true });
    if (!confirmed) return;

    if (isDislike) {
        window.dislikeLibraryData.albums = window.dislikeLibraryData.albums.filter(a => !window.libraryBatchSelected.has(String(a.id)));
        // 立即刷新侧边栏数量，不等 loadLibraryData 的 500ms 回调
        if (typeof refreshDislikeSidebarCount === 'function') refreshDislikeSidebarCount();
        await saveDislikeLibraryAlbums();
        exitLibraryAlbumBatch();
        renderLibraryAlbums(window.dislikeLibraryData.albums, true);
        showSuccess('已取消不喜欢所选专辑');
    } else {
        window.libraryData.albums = window.libraryData.albums.filter(a => !window.libraryBatchSelected.has(String(a.id)));
        await saveLibraryAlbums();
        exitLibraryAlbumBatch();
        renderLibraryAlbums(window.libraryData.albums);
        showSuccess('已删除所选专辑');
    }
}
async function removeLibraryAlbum(id, source, isDislike = false) {
    if (window.isViewingPublicFavorites || !isUserLoggedIn()) {
        if (!(await requireAdminForOpenWrite(isDislike ? '删除公开不喜欢专辑' : '删除公开收藏专辑'))) return;
    }
    if (isDislike) {
        window.dislikeLibraryData.albums = window.dislikeLibraryData.albums.filter(a => !(String(a.id) === String(id) && a.source === source));
        await saveDislikeLibraryAlbums();
        renderLibraryAlbums(window.dislikeLibraryData.albums, true);
        showInfo('已取消不喜欢');
    } else {
        window.libraryData.albums = window.libraryData.albums.filter(a => !(String(a.id) === String(id) && a.source === source));
        await saveLibraryAlbums();
        renderLibraryAlbums(window.libraryData.albums);
        showInfo('已取消收藏');
    }
}

window.enterLibraryAlbumBatch = enterLibraryAlbumBatch;
window.exitLibraryAlbumBatch = exitLibraryAlbumBatch;
window.libSelectAllAlbums = libSelectAllAlbums;
window.libDeselectAllAlbums = libDeselectAllAlbums;
window.libDeleteSelectedAlbums = libDeleteSelectedAlbums;
window.removeLibraryAlbum = removeLibraryAlbum;


// Link SyncManager from user_sync.js
// Link SyncManager from user_sync.js
const syncManager = window.SyncManager;
let currentListData = null;
let syncModeResolve = null;

function switchSyncMode(mode) {
    const btnLocal = document.getElementById('btn-mode-local');
    const btnRemote = document.getElementById('btn-mode-remote');
    const formLocal = document.getElementById('sync-form-local');
    const formRemote = document.getElementById('sync-form-remote');

    if (mode === 'local') {
        btnLocal.className = "px-4 py-2 rounded-lg text-sm font-medium bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 ring-2 ring-emerald-500 transition-all";
        btnRemote.className = "px-4 py-2 rounded-lg text-sm font-medium bg-gray-100 dark:bg-gray-800 t-text-muted hover:bg-gray-200 dark:hover:bg-gray-700 transition-all";
        formLocal.classList.remove('hidden');
        formRemote.classList.add('hidden');
    } else {
        btnLocal.className = "px-4 py-2 rounded-lg text-sm font-medium bg-gray-100 dark:bg-gray-800 t-text-muted hover:bg-gray-200 dark:hover:bg-gray-700 transition-all";
        btnRemote.className = "px-4 py-2 rounded-lg text-sm font-medium bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-400 ring-2 ring-blue-500 transition-all";
        formLocal.classList.add('hidden');
        formRemote.classList.remove('hidden');
        // Reset Remote Flow
        handleRemoteBack();
    }
}

//同步设置
async function pushSettingsToServer(force = false) {
    if (!force && !settings.saveAccountSettingsToFile) return;
    // Only local sync mode supports this for now
    if (localStorage.getItem('lx_sync_mode') !== 'local' && !window.lx_config?.['user.enablePublicRestriction'] && !force) return;

    const user = localStorage.getItem('lx_sync_user');
    const isPublicMode = !user && window.lx_config?.['user.enablePublicRestriction'];
    if (!user && !isPublicMode && !force) return;

    try {
        const headers = { 'Content-Type': 'application/json' };
        if (isPublicMode) {
            // 公开受限用户：不需账号认证，但需要管理员密码
            headers['x-user-name'] = 'default';
            const adminPass = localStorage.getItem('lx_admin_password');
            if (adminPass) headers['x-frontend-auth'] = adminPass;
        } else {
            // 已登录用户：使用 Token（或兼容旧密码）
            Object.assign(headers, getUserAuthHeaders());
            const adminPass = localStorage.getItem('lx_admin_password');
            if (adminPass) headers['x-frontend-auth'] = adminPass;
        }

        const res = await fetch('/api/user/settings', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(settings)
        });
        if (res.ok) {
            console.log('[Settings] 已成功同步到服务器');
        }

        // 同时同步音质配置
        if (window.soundEffects && typeof window.soundEffects.pushToServer === 'function') {
            window.soundEffects.pushToServer();
        }
    } catch (e) {
        console.error('[Settings] 同步到服务器失败:', e);
        if (force) throw e;
    }
}

async function manualSaveSettings(btn) {
    const originalText = btn.innerHTML;
    try {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> 正在处理...';

        // 1. Sync to localStorage
        localStorage.setItem('lx_settings', JSON.stringify(settings));

        // 2. Force push to server (settings.json)
        await pushSettingsToServer(true);

        btn.innerHTML = '<i class="fas fa-check mr-2"></i> 保存成功 (已同步到服务器)';
        btn.classList.add('bg-emerald-50', 'dark:bg-emerald-500/10', 'text-emerald-600', 'dark:text-emerald-400', 'border-emerald-200');
        btn.classList.remove('bg-blue-50', 'dark:bg-blue-500/10', 'text-blue-600', 'dark:text-blue-400', 'border-blue-100');

        setTimeout(() => {
            btn.innerHTML = originalText;
            btn.classList.remove('bg-emerald-50', 'dark:bg-emerald-500/10', 'text-emerald-600', 'dark:text-emerald-400', 'border-emerald-200');
            btn.classList.add('bg-blue-50', 'dark:bg-blue-500/10', 'text-blue-600', 'dark:text-blue-400', 'border-blue-100');
            btn.disabled = false;
        }, 2000);
        showSuccess('配置已成功保存并同步至服务器');
    } catch (e) {
        console.error('[Settings] 手动保存失败:', e);
        btn.innerHTML = '<i class="fas fa-times mr-2"></i> 保存失败';
        btn.classList.add('text-red-500', 'border-red-200');
        setTimeout(() => {
            btn.innerHTML = originalText;
            btn.classList.remove('text-red-500', 'border-red-200');
            btn.disabled = false;
        }, 2000);
        showError('同步失败，请检查网络或登录状态');
    }
}

async function fetchSettingsFromServer() {
    if (!settings.saveAccountSettingsToFile) return;

    const user = localStorage.getItem('lx_sync_user');
    const isPublicMode = !user && window.lx_config?.['user.enablePublicRestriction'];
    if (!user && !isPublicMode) return;

    try {
        console.log('[Settings] 正在从服务器尝试加载设置...');
        const headers = {};
        if (isPublicMode) {
            headers['x-user-name'] = 'default';
            const adminPass = localStorage.getItem('lx_admin_password');
            if (adminPass) headers['x-frontend-auth'] = adminPass;
        } else {
            Object.assign(headers, getUserAuthHeaders());
            const adminPass = localStorage.getItem('lx_admin_password');
            if (adminPass) headers['x-frontend-auth'] = adminPass;
        }

        const res = await fetch('/api/user/settings', {
            headers: headers
        });

        if (res.ok) {
            const serverSettings = await res.json();
            console.log('[Settings] 从服务器加载设置成功:', serverSettings);
            // Merge settings
            settings = normalizeStoredSettings({ ...settings, ...serverSettings });
            // Save to local
            localStorage.setItem('lx_settings', JSON.stringify(settings));
            // Update UI
            syncSettingsUI();
            setupNetworkListAutoCheck();
            if (typeof showSuccess === 'function') {
                showSuccess('已从服务器恢复设置');
            }

            // 同时加载音效设置
            if (window.soundEffects && typeof window.soundEffects.fetchFromServer === 'function') {
                window.soundEffects.fetchFromServer();
            }
        } else {
            console.log('[Settings] 服务器无设置文件或加载失败');
        }
    } catch (e) {
        console.error('[Settings] 从服务器加载设置失败:', e);
    }
}


function setSyncStatusHTML(html) {
    for (const id of ['sync-status', 'sync-modal-status']) {
        const element = document.getElementById(id);
        if (element) element.innerHTML = html;
    }
}

function updateSyncStatus(html, showLogout = true) {
    const settingsOption = document.getElementById('sync-settings-file-option');

    let fullHtml = html;
    // Show logout button if requested AND we have active data or connection
    const hasActiveLogin = currentListData || (syncManager && syncManager.client && syncManager.client.isConnected);
    if (showLogout && hasActiveLogin) {
        fullHtml += ` <button onclick="handleSyncLogout()" class="ml-2 text-red-500 hover:text-red-600 text-[10px] md:text-xs font-bold px-2 py-0.5 rounded border border-red-200 hover:bg-red-300/10 transition-all inline-flex items-center gap-1" title="退出登录"><i class="fas fa-sign-out-alt"></i><span class="hidden sm:inline">退出登录</span></button>`;

        // Add "Sync from Remote" button if in LOCAL mode
        if (localStorage.getItem('lx_sync_mode') === 'local') {
            const username = localStorage.getItem('lx_sync_user') || '该用户';
            fullHtml += ` <button onclick="showRemoteOverwriteModal('${username}')" class="ml-2 text-emerald-500 hover:text-emerald-600 text-[10px] md:text-xs font-bold px-2 py-0.5 rounded border border-emerald-200 hover:bg-emerald-300/10 transition-all inline-flex items-center gap-1" title="连接远程服务器"><i class="fas fa-satellite-dish"></i><span class="hidden sm:inline">连接远程服务器</span></button>`;
        }
    }
    setSyncStatusHTML(fullHtml);
    // [新增] 状态变化后刷新登录界面禁用状态
    if (typeof updateAdminUI === 'function') updateAdminUI();
}

async function handleSyncLogout(skipConfirm = false) {
    if (!skipConfirm) {
        const confirmed = typeof showSelect === 'function'
            ? await showSelect('退出同步账号', '确定要退出当前账号并清除同步凭证？', { danger: true })
            : confirm('确定要退出当前账号并清除同步凭证？');
        if (!confirmed) return;
    }

    try {
        // 1. 服务端注销 Token 及 Web 会话
        try {
            await fetch('/api/music/auth/logout', { method: 'POST' });
        } catch (e) { }
        if (userToken) {
            try {
                await fetch('/api/user/logout', {
                    method: 'POST',
                    headers: { 'x-user-token': userToken }
                });
            } catch (e) { console.warn('[Auth] Token 注销失败:', e); }
            userToken = null;
        }

        // 2. 关闭 WebSocket 同步连接
        if (syncManager && syncManager.client && typeof syncManager.client.close === 'function') {
            syncManager.client.close();
        }

        // 3. 停止音频播放及歌词，清空内存播放状态
        if (typeof audio !== 'undefined' && audio) {
            try {
                shouldAutoRecoverPlayback = false;
                audio.pause();
                audio.currentTime = 0;
                audio.src = '';
            } catch (e) { }
        }
        if (typeof lyricPlayer !== 'undefined' && lyricPlayer && typeof lyricPlayer.stop === 'function') {
            try { lyricPlayer.stop(); } catch (e) { }
        }

        window.currentSong = null;
        if (typeof currentSong !== 'undefined') currentSong = null;
        window.playlist = [];
        if (typeof playlist !== 'undefined') playlist = [];
        if (typeof playHistory !== 'undefined') playHistory = [];

        // 4. 重置内存歌单数据
        currentListData = null;
        window.currentListData = null;
        window.myPersonalListData = null;
        window.publicListData = null;
        window.isViewingPublicFavorites = false;

        // 5. 清理 IndexedDB 数据
        if (window.ListStore && typeof window.ListStore.remove === 'function') {
            await window.ListStore.remove().catch(e => console.warn('[IDBStore] 清除失败:', e));
        }

        // 6. 清理 CacheStorage 物理缓存 (如 Service Worker / Audio Cache)
        if ('caches' in window) {
            try {
                const keys = await caches.keys();
                await Promise.all(keys.map(key => caches.delete(key)));
            } catch (e) {
                console.warn('[Cache] 物理缓存删除失败:', e);
            }
        }

        // 7. 彻底清空 localStorage & sessionStorage
        const agreementAccepted = localStorage.getItem('lx_agreement_accepted');
        localStorage.clear();
        window.dispatchEvent(new Event('ratingaccountchange'));
        sessionStorage.clear();
        if (agreementAccepted) {
            localStorage.setItem('lx_agreement_accepted', agreementAccepted);
        }

        // Clear forms if they exist in DOM
        const localUser = document.getElementById('sync-local-user');
        const localPass = document.getElementById('sync-local-pass');
        const remoteUrl = document.getElementById('sync-remote-url');
        const remoteCode = document.getElementById('sync-remote-code');
        if (localUser) localUser.value = '';
        if (localPass) localPass.value = '';
        if (remoteUrl) remoteUrl.value = '';
        if (remoteCode) remoteCode.value = '';

        if (typeof showSuccess === 'function') {
            showSuccess('已安全退出登录并清除所有缓存，正在刷新页面...');
        }

        // 8. 自动刷新网页
        setTimeout(() => {
            window.location.reload();
        }, 300);

    } catch (err) {
        console.error('[Logout] 清除缓存或退出过程出错:', err);
        window.location.reload();
    }
}

async function handleLocalLogin() {
    const userInput = document.getElementById('sync-local-user');
    const passInput = document.getElementById('sync-local-pass');
    const user = (userInput && userInput.value.trim()) || localStorage.getItem('lx_sync_user') || '';
    const pass = (passInput && passInput.value) || localStorage.getItem('lx_sync_pass') || '';
    const currentToken = (typeof userToken !== 'undefined' && userToken) || localStorage.getItem('lx_user_token');

    if (!user || (!pass && !currentToken)) {
        showError('请输入用户名和密码');
        return;
    }

    if (userInput && !userInput.value) userInput.value = user;
    setSyncStatusHTML('<i class="fas fa-spinner fa-spin text-emerald-500"></i> 正在登录...');

    try {
        syncManager.initLocal(user, pass);
        const success = await syncManager.client.login();

        if (success) {
            setSyncStatusHTML('<i class="fas fa-check-circle text-emerald-500"></i> 登录成功，正在同步...');

            // Bind the native-media cookie before list artwork or audio uses this account.
            let tokenReady = false;
            if (currentToken) {
                const tokenRes = await fetch('/api/music/auth/verify', {
                    headers: { 'x-user-token': currentToken }, cache: 'no-store'
                });
                const tokenData = tokenRes.ok ? await tokenRes.json() : null;
                if (tokenData?.valid && tokenData.user === user) {
                    userToken = currentToken;
                    tokenReady = true;
                }
            }
            if (!tokenReady && pass) {
                try {
                    const tokenRes = await fetch('/api/music/auth', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ username: user, password: pass, mode: 'user' })
                    });
                    if (tokenRes.ok) {
                        const tokenData = await tokenRes.json();
                        if (tokenData.token) {
                            userToken = tokenData.token;
                            localStorage.setItem('lx_user_token', userToken);
                            tokenReady = true;
                            console.log('[Auth] 新用户 Token 已获取并保存');
                        }
                    }
                } catch (e) {
                    console.warn('[Auth] Token 获取失败，回退到旧式认证方式:', e);
                }
            }
            if (!tokenReady) throw new Error('登录已失效，请重新登录');
            localStorage.setItem('lx_sync_user', user);
            window.dispatchEvent(new Event('ratingaccountchange'));

            // [新增] 显示并加载 Token 管理面板
            const tokenSection = document.getElementById('token-management-section');
            if (tokenSection) {
                tokenSection.classList.remove('hidden');
                loadTokenConfig();
            }

            // [新增] 显示并加载汽水用户画像管理面板
            const qishuiSection = document.getElementById('qishui-profile-section');
            if (qishuiSection) {
                qishuiSection.classList.remove('hidden');
                loadQishuiProfile();
            }

            // Fetch List
            const listData = await syncManager.sync();
            currentListData = listData;
            if (currentListData) currentListData.username = user; // Attach username
            window.myPersonalListData = currentListData; // [个人数据缓存]
            renderMyLists(listData);

            // [Library] 登录后加载收藏歌手/专辑
            loadLibraryData();

            // [Cache] Save list data immediately for offline availability / quick load
            await window.ListStore.set(listData).catch(e => console.error('[IDBStore] 保存失败:', e));

            updateSyncStatus(`<i class="fas fa-check-circle text-emerald-500"></i> 已同步 (用户: ${user})`);
            // Save credentials to localStorage (Simple version)
            localStorage.setItem('lx_sync_mode', 'local'); // [Fix] Save mode
            localStorage.setItem('lx_sync_user', user);
            window.dispatchEvent(new Event('ratingaccountchange'));
            if (pass) {
                localStorage.setItem('lx_sync_pass', pass);
            }
            if (passInput) passInput.value = '';

            // [新增] 成功登录后立即更新顶部栏 UI
            if (typeof updateUserUI === 'function') updateUserUI();

            // [New] Fetch settings from server if enabled
            if (settings.saveAccountSettingsToFile) {
                fetchSettingsFromServer();
            }

            // [新增] 客户端模式：登录本地服务器后自动触发远程同步
            if (settings.enableClientModeSync && settings.remoteSyncUrl && settings.remoteSyncCode) {
                console.info('[Sync] Client mode auto-triggering remote sync after local login...');
                setTimeout(() => {
                    handleRemoteOverwriteConnect(true);
                }, 1000);
            }
        } else {
            setSyncStatusHTML('<i class="fas fa-times-circle text-red-500"></i> 登录失败: 用户名或密码错误/凭证已失效');
        }
    } catch (e) {
        setSyncStatusHTML(`<i class="fas fa-exclamation-circle text-red-500"></i> 错误: ${e.message}`);
    }
}

function showSyncModeModal() {
    const modal = document.getElementById('sync-auth-modal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.getElementById('sync-connect-form').classList.add('hidden');
    document.getElementById('sync-mode-selection').classList.remove('hidden');
}
window.showSyncModeModal = showSyncModeModal;


function closeSyncModal() {
    const modal = document.getElementById('sync-auth-modal');
    modal.classList.add('hidden');
    modal.classList.remove('flex');
    // Reset views
    document.getElementById('sync-connect-form').classList.remove('hidden');
    document.getElementById('sync-mode-selection').classList.add('hidden');

    if (syncModeResolve) {
        syncModeResolve('cancel');
        syncModeResolve = null;
    }
}

function selectSyncMode(mode) {
    const fullOverwrite = document.getElementById('sync-full-overwrite').checked;
    if (fullOverwrite && mode.startsWith('overwrite')) {
        mode += '_full';
    }

    const translatedMode = mode;

    if (syncModeResolve) {
        syncModeResolve(translatedMode);
        syncModeResolve = null;
    }
    closeSyncModal();
}

function cancelSyncMode() {
    if (syncModeResolve) {
        syncModeResolve('cancel');
        syncModeResolve = null;
    }
    closeSyncModal();
}

function handleRemoteStep1() {
    const url = document.getElementById('sync-remote-url').value.trim();
    if (!url) {
        showError('请输入链接地址');
        return;
    }
    // Basic validation
    if (!url.match(/^(ws|http)s?:\/\//)) {
        showError('链接格式错误，应以 http://, https://, ws:// 或 wss:// 开头');
        return;
    }

    document.getElementById('sync-remote-step1').classList.add('hidden');
    document.getElementById('sync-remote-step2').classList.remove('hidden');
}

function handleRemoteBack() {
    document.getElementById('sync-remote-step1').classList.remove('hidden');
    document.getElementById('sync-remote-step2').classList.add('hidden');
    document.getElementById('sync-remote-code').value = ''; // Optional clear
}

function handleRemoteConnect(form = 'settings') {
    const url = document.getElementById(form === 'modal' ? 'sync-url' : 'sync-remote-url')?.value || '';
    const code = document.getElementById(form === 'modal' ? 'sync-code' : 'sync-remote-code')?.value || '';

    if (!code) {
        showError('请输入连接码');
        return;
    }

    setSyncStatusHTML('<i class="fas fa-spinner fa-spin text-blue-500"></i> 正在连接远程服务器...');

    try {
        let authInfo = null;
        if (localStorage.getItem('lx_sync_url') === url && localStorage.getItem('lx_sync_code') === code) {
            try {
                const savedStr = localStorage.getItem('lx_ws_auth');
                if (savedStr) authInfo = JSON.parse(savedStr);
            } catch (e) { }
        }

        syncManager.initRemote(url, code, {
            getData: async () => {
                // Try to load from cache first
                const cachedData = await window.ListStore.get().catch(() => null);
                if (cachedData) {
                    console.log('[Cache] 从缓存加载列表数据');
                    return cachedData;
                }
                return currentListData || { defaultList: [], loveList: [], userList: [] };
            },
            setData: async (data) => {
                console.log('[Sync] 远程数据已同步:', data);
                // Save to cache
                await window.ListStore.set(data).catch(e => console.error('[IDBStore] 保存失败:', e));
                // Update global
                const oldUsername = currentListData ? currentListData.username : null;
                currentListData = data;
                if (oldUsername) currentListData.username = oldUsername; // Preserve username

                // Render UI
                renderMyLists(data);
                updateSyncStatus('<i class="fas fa-check-circle text-blue-500"></i> 数据已同步');
            },
            getSyncMode: async () => {
                return new Promise((resolve) => {
                    syncModeResolve = resolve;
                    showSyncModeModal();
                });
            }
        }, authInfo);

        // Setup Callbacks
        syncManager.client.onLogin = async (success, msg) => {
            if (success) {
                updateSyncStatus('<i class="fas fa-check-circle text-green-500"></i> 已连接 (等待同步...)');
                // Remove manual sync() call. Let the server drive the sync via RPC.

                // Save connection info and authInfo to localStorage
                localStorage.setItem('lx_sync_mode', 'remote');
                localStorage.setItem('lx_sync_url', url);
                localStorage.setItem('lx_sync_code', code);

                // Save authInfo for reconnection
                if (syncManager.client.authInfo) {
                    localStorage.setItem('lx_ws_auth', JSON.stringify(syncManager.client.authInfo));
                    console.log('[Cache] WS认证信息已保存');
                }
            } else {
                setSyncStatusHTML(`<i class="fas fa-times-circle text-red-500"></i> 连接失败: ${msg || '未知错误'}`);
            }
        };

        syncManager.client.connect();

    } catch (e) {
        setSyncStatusHTML(`<i class="fas fa-exclamation-circle text-red-500"></i> 错误: ${e.message}`);
    }
}

// --- Remote Overwrite Modal Logic ---

let currentRemoteOverwriteClient = null;

function switchRemoteModalStep(stepId) {
    const steps = ['remote-overwrite-step1', 'remote-overwrite-mode-selection', 'remote-overwrite-step2', 'remote-overwrite-result'];
    steps.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            if (id === stepId) el.classList.remove('hidden');
            else el.classList.add('hidden');
        }
    });
}

function showRemoteOverwriteModal(username) {
    const modal = document.getElementById('modal-remote-overwrite');
    const content = document.getElementById('modal-remote-overwrite-content');
    if (!modal) return;

    // Reset state and cleanup previous client if any
    if (currentRemoteOverwriteClient) {
        currentRemoteOverwriteClient.close();
        currentRemoteOverwriteClient = null;
    }

    switchRemoteModalStep('remote-overwrite-step1');
    document.getElementById('remote-overwrite-status').innerHTML = '';
    remoteSyncModeResolve = null;
    lastSelectedRemoteSyncMode = null;

    // Pre-fill from settings
    const urlInput = document.getElementById('remote-overwrite-url');
    const codeInput = document.getElementById('remote-overwrite-code');
    if (urlInput && settings.remoteSyncUrl) urlInput.value = settings.remoteSyncUrl;
    else if (urlInput) {
        const savedUrl = localStorage.getItem('lx_sync_url');
        if (savedUrl) urlInput.value = savedUrl;
    }
    if (codeInput && settings.remoteSyncCode) codeInput.value = settings.remoteSyncCode;

    modal.classList.remove('hidden');
    modal.classList.add('flex');
    setTimeout(() => {
        content.classList.remove('scale-95', 'opacity-0');
    }, 10);
}

function closeRemoteOverwriteModal(refresh = false) {
    const modal = document.getElementById('modal-remote-overwrite');
    const content = document.getElementById('modal-remote-overwrite-content');
    if (!modal) return;

    if (currentRemoteOverwriteClient) {
        currentRemoteOverwriteClient.close();
        currentRemoteOverwriteClient = null;
    }

    content.classList.add('scale-95', 'opacity-0');
    setTimeout(() => {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }, 300);
}

let remoteSyncModeResolve = null;
let lastSelectedRemoteSyncMode = null;

function selectRemoteOverwriteMode(mode) {
    if (remoteSyncModeResolve) {
        lastSelectedRemoteSyncMode = mode;
        // 保存上次选择的同步模式到设置中，以便客户端模式自动使用
        if (settings.lastRemoteSyncMode !== mode) {
            updateSetting('lastRemoteSyncMode', mode);
        }
        remoteSyncModeResolve(mode);
        remoteSyncModeResolve = null;
    }
}

async function handleRemoteOverwriteConnect(silent = false) {
    let url = settings.remoteSyncUrl || '';
    let code = settings.remoteSyncCode || '';

    // If not silent or inputs are accessible, try to get from DOM
    const urlInput = document.getElementById('remote-overwrite-url');
    const codeInput = document.getElementById('remote-overwrite-code');
    if (urlInput && urlInput.value.trim()) url = urlInput.value.trim();
    if (codeInput && codeInput.value.trim()) code = codeInput.value.trim();

    const statusEl = document.getElementById('remote-overwrite-status');

    if (!url || !code) {
        if (!silent && statusEl) statusEl.innerText = '请输入完整的连接信息';
        return;
    }

    if (!silent && statusEl) {
        statusEl.innerHTML = '<i class="fas fa-spinner fa-spin text-emerald-500"></i> 正在建立安全连接...';
    }

    if (currentRemoteOverwriteClient) currentRemoteOverwriteClient.close();
    currentRemoteOverwriteClient = new RemoteClient(url, code);
    const tempRemoteClient = currentRemoteOverwriteClient;

    tempRemoteClient.listHandlers = {
        getData: async () => {
            return currentListData || { defaultList: [], loveList: [], userList: [] };
        },
        setData: async (data) => {
            console.log('[RemoteOverwrite] 收到远程数据，准备覆盖本地...');
            try {
                // 1. Update UI and global memory (Preserve username)
                const oldUsername = currentListData ? currentListData.username : localStorage.getItem('lx_sync_user');
                currentListData = data;
                if (oldUsername) currentListData.username = oldUsername;

                await window.ListStore.set(data).catch(e => console.error('[IDBStore] 保存失败:', e));
                renderMyLists(data);

                // 2. Push to local server (important!)
                if (syncManager && syncManager.mode === 'local') {
                    await syncManager.push(data);
                    console.log('[RemoteOverwrite] 已推送到本地服务器');
                }
            } catch (err) {
                console.error('[RemoteOverwrite] 覆盖应用失败:', err);
            }
        },
        getSyncMode: async () => {
            console.log('[RemoteOverwrite] Server requested sync mode');
            // 如果开启了客户端模式且有上次选择的模式，则自动选择
            if (settings.enableClientModeSync && settings.lastRemoteSyncMode) {
                console.log('[RemoteOverwrite] Client mode: auto-selecting mode:', settings.lastRemoteSyncMode);
                lastSelectedRemoteSyncMode = settings.lastRemoteSyncMode;
                return settings.lastRemoteSyncMode;
            }

            return new Promise((resolve) => {
                remoteSyncModeResolve = resolve;
                // If silent and no mode saved, we might have to show the modal anyway
                switchRemoteModalStep('remote-overwrite-mode-selection');
                if (silent) {
                    // Force show modal if it's hidden during silent sync but needs interaction
                    const modal = document.getElementById('modal-remote-overwrite');
                    if (modal && modal.classList.contains('hidden')) {
                        showRemoteOverwriteModal();
                    }
                }
            });
        }
    };

    tempRemoteClient.onLogin = (success, msg) => {
        if (success) {
            // Save address and code to settings and sync to server
            settings.remoteSyncUrl = url;
            settings.remoteSyncCode = code;
            localStorage.setItem('lx_settings', JSON.stringify(settings));
            if (settings.saveAccountSettingsToFile) {
                pushSettingsToServer();
            }
            if (!silent && statusEl) {
                statusEl.innerHTML = '<i class="fas fa-check-circle text-emerald-500"></i> 已连通，等待同步指令...';
            }
        } else {
            if (!silent && statusEl) {
                statusEl.classList.remove('t-text-muted');
                statusEl.classList.add('text-red-500');
                statusEl.innerText = '连接失败: ' + (msg || '未知错误');
            } else if (silent) {
                console.warn('[Sync] Silent connect failed:', msg);
            }
        }
    };

    tempRemoteClient.onSync = (status) => {
        if (status === 'finished') {
            if (!silent) {
                switchRemoteModalStep('remote-overwrite-result');
            } else {
                console.info('[Sync] Silent sync finished.');
                if (window.showInfo) showInfo('远程同步成功');
            }
            tempRemoteClient.close();
            currentRemoteOverwriteClient = null;

            // Updated result text logic below...
            const titleEl = document.getElementById('remote-overwrite-result-title');
            const textEl = document.getElementById('remote-overwrite-result-text');
            const username = localStorage.getItem('lx_sync_user') || '该用户';

            if (lastSelectedRemoteSyncMode === 'overwrite_local_remote_full') {
                if (titleEl) titleEl.innerText = '推送同步成功！';
                if (textEl) textEl.innerText = '当前本地账户歌单已成功覆盖至远程服务器。';
            } else if (lastSelectedRemoteSyncMode === 'merge_local_remote') {
                if (titleEl) titleEl.innerText = '合并同步成功！';
                if (textEl) textEl.innerText = '当前本地账户歌单已成功合并至远程服务器。';
            } else if (lastSelectedRemoteSyncMode === 'overwrite_remote_local_full') {
                if (titleEl) titleEl.innerText = '拉取覆盖成功！';
                if (textEl) textEl.innerText = '远程服务器歌单已成功覆盖至当前本地账户。';
            } else if (lastSelectedRemoteSyncMode === 'merge_remote_local') {
                if (titleEl) titleEl.innerText = '拉取合并成功！';
                if (textEl) textEl.innerText = '远程服务器歌单已成功合并至当前本地账户。';
            } else {
                if (titleEl) titleEl.innerText = '连接成功';
                if (textEl) textEl.innerText = '远程服务器已连接，当前数据内容与本地完全一致。';
            }

            // Update the status on the main settings page too
            updateSyncStatus(`<i class="fas fa-check-circle text-emerald-500"></i> 远程同步任务已完成 (${username})`);
        } else if (status === 'started' || status === 'syncing') {
            if (!silent) {
                switchRemoteModalStep('remote-overwrite-step2');
            }
        }
    };

    try {
        await tempRemoteClient.connect();
    } catch (err) {
        if (!silent && statusEl) statusEl.innerText = '初始化失败: ' + err.message;
        else console.error('[Sync] Silent connect failed:', err);
    }
}

async function handleRemoveList(listId, event) {
    event.stopPropagation();
    if (!(await showSelect('删除歌单', '确定要删除歌单吗？', { danger: true }))) return;

    // 公开歌单需要管理员权限
    if (!(await requireAdminForOpenWrite('删除公开歌单'))) return;

    if (currentListData) {
        const index = currentListData.userList.findIndex(l => l.id === listId);
        if (index >= 0) {
            currentListData.userList.splice(index, 1);
            try {
                await pushDataChange();
                renderMyLists(currentListData);
            } catch (e) {
                showError('删除同步失败');
            }
        }
    }
}

function buildPlaylistExport(listId, exportedAt = new Date().toISOString()) {
    if (!currentListData) return null;

    let playlist;
    if (listId === 'default') {
        playlist = { id: 'default', name: '默认列表', source: 'lxserver', list: currentListData.defaultList || [] };
    } else if (listId === 'love') {
        playlist = { id: 'love', name: '我的喜爱', source: 'lxserver', list: currentListData.loveList || [] };
    } else {
        playlist = currentListData.userList?.find(item => item.id === listId);
    }
    if (!playlist) return null;

    const safeName = String(playlist.name || '未命名歌单')
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
        .replace(/[. ]+$/g, '') || '未命名歌单';
    const payload = {
        type: 'lxserver-playlist',
        version: 1,
        exportedAt,
        playlist: { ...playlist, list: Array.isArray(playlist.list) ? playlist.list : [] }
    };
    return {
        fileName: `${safeName}.json`,
        json: JSON.stringify(payload, null, 2)
    };
}

function exportPlaylistToLocal(listId, event) {
    if (event) event.stopPropagation();
    const exported = buildPlaylistExport(listId);
    if (!exported) {
        showError('未找到要导出的歌单');
        return;
    }

    const url = URL.createObjectURL(new Blob([exported.json], { type: 'application/json;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = exported.fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    showSuccess(`歌单已导出: ${exported.fileName}`);
}

function getFavoriteSidebarOrder() {
    return Array.isArray(settings.favoriteSidebarOrder) ? settings.favoriteSidebarOrder : [];
}

function getOrderedFavoriteSidebarItems(items) {
    const order = getFavoriteSidebarOrder();
    if (!order.length) return items;

    const itemMap = new Map(items.map(item => [item.id, item]));
    const orderedItems = [];
    order.forEach(id => {
        const item = itemMap.get(id);
        if (!item) return;
        orderedItems.push(item);
        itemMap.delete(id);
    });
    return [...orderedItems, ...itemMap.values()];
}

function persistFavoriteSidebarOrder(ids) {
    settings.favoriteSidebarOrder = ids;
    window.settings = settings;
    try {
        localStorage.setItem('lx_settings', JSON.stringify(settings));
    } catch (e) {
        console.error('[Settings] 保存收藏侧边栏排序失败:', e);
    }
    if (settings.saveAccountSettingsToFile) {
        pushSettingsToServer();
    }
}

async function persistUserListOrderFromSidebar(ids) {
    if (!currentListData || !Array.isArray(currentListData.userList)) return;

    const currentUserIds = currentListData.userList.map(list => list.id);
    const userOrder = ids.filter(id => currentUserIds.includes(id));
    if (userOrder.length !== currentUserIds.length) return;
    if (userOrder.every((id, index) => id === currentUserIds[index])) return;

    const listMap = new Map(currentListData.userList.map(list => [list.id, list]));
    currentListData.userList = userOrder.map(id => listMap.get(id)).filter(Boolean);
    try {
        await pushDataChange();
    } catch (e) {
        console.error('[Playlist] 保存歌单排序失败:', e);
        showError('保存歌单排序失败，请稍后重试');
    }
}

function initFavoriteSidebarSortable(container) {
    if (typeof Sortable === 'undefined' || !container) return;

    try {
        const oldSortable = Sortable.get(container);
        if (oldSortable) oldSortable.destroy();
    } catch (e) {
        console.warn('[Playlist] 重置侧边栏排序失败:', e);
    }

    Sortable.create(container, {
        animation: 150,
        handle: '.favorite-sidebar-drag-handle',
        filter: '.ignore-sort',
        ghostClass: 'opacity-50',
        chosenClass: 'bg-emerald-50',
        onEnd: () => {
            const ids = Array.from(container.querySelectorAll('[data-sidebar-sort-id]'))
                .map(el => el.getAttribute('data-sidebar-sort-id'))
                .filter(Boolean);
            persistFavoriteSidebarOrder(ids);
            persistUserListOrderFromSidebar(ids);
        }
    });
}

// 侧边栏歌单名称跑马灯：悬浮 或 被选中（active-sub-item）且文字溢出时，从右到左匀速滚动
if (!window._sidebarMarqueeBound) {
    window._sidebarMarqueeBound = true;

    // 为一个 item 建立/启动跑马灯结构（幂等，全局暴露供选中时直接调用）
    window._applySidebarMarquee = function (item) {
        if (!item || item.classList.contains('is-marquee-active')) return;
        const wrap = item.querySelector('.playlist-name-wrapper');
        const text = item.querySelector('.playlist-name-text');
        if (!wrap || !text) return;
        if (text.scrollWidth <= wrap.clientWidth) return; // 未溢出则跳过

        let track = wrap.querySelector('.playlist-name-track');
        let copy = wrap.querySelector('.playlist-name-copy');
        if (!track) {
            track = document.createElement('div');
            track.className = 'playlist-name-track flex items-center min-w-0 w-full';
            copy = document.createElement('span');
            copy.className = 'playlist-name-copy select-none flex-shrink-0';
            copy.textContent = text.textContent;
            wrap.replaceChildren(track);
            track.appendChild(text);
            track.appendChild(copy);
        } else if (copy && copy.textContent !== text.textContent) {
            copy.textContent = text.textContent;
        }
        const duration = Math.max(4, Math.min(18, (text.scrollWidth + 32) / 28));
        item.style.setProperty('--sidebar-marquee-duration', `${duration.toFixed(1)}s`);
        item.classList.add('is-marquee-active');
    };

    // 停止 marquee 并还原 DOM 结构（移除 copy span，把 text 移回 wrapper）
    window._resetSidebarMarquee = (item) => {
        item.classList.remove('is-marquee-active');
        const wrap = item.querySelector('.playlist-name-wrapper');
        const track = wrap?.querySelector('.playlist-name-track');
        if (!track) return;
        const text = track.querySelector('.playlist-name-text');
        if (text) {
            // 恢复 text span 原始样式（被 marquee 改写过的 !important 通过 class 控制，移除 is-marquee-active 即可）
            wrap.replaceChildren(text);
        } else {
            wrap.innerHTML = '';
        }
    };

    // 悬浮进入
    document.addEventListener('mouseover', (e) => {
        const item = e.target.closest?.('.playlist-sidebar-item');
        if (!item || (e.relatedTarget && item.contains(e.relatedTarget))) return;
        requestAnimationFrame(() => {
            if (!item.matches(':hover')) return;
            window._applySidebarMarquee(item);
        });
    });

    // 悬浮离开：若仍被选中则保持滚动，否则停止并还原 DOM
    document.addEventListener('mouseout', (e) => {
        const item = e.target.closest?.('.playlist-sidebar-item');
        if (!item || (e.relatedTarget && item.contains(e.relatedTarget))) return;
        if (!item.classList.contains('active-sub-item')) {
            window._resetSidebarMarquee(item);
        }
    });

    // 滚动时浏览器不触发 mouseout，is-marquee-active 会粘住 → 强制清理
    let _sidebarScrollTimer = null;
    const _clearStaleMarquee = () => {
        document.querySelectorAll('.playlist-sidebar-item.is-marquee-active:not(.active-sub-item)').forEach(el => {
            if (!el.matches(':hover')) window._resetSidebarMarquee(el);
        });
    };
    // 暴露为全局方法，供外部（active-sub-item 切换等）调用
    window._clearSidebarStaleMarquee = _clearStaleMarquee;

    // 侧边栏点击任意项时清理：点击切换歌单不触发 mouseout，旧 marquee 的 copy DOM 会残留
    document.addEventListener('click', (e) => {
        if (e.target.closest?.('[data-sidebar-list-id]')) {
            setTimeout(_clearStaleMarquee, 0);
        }
    }, { capture: true });

    const _sidebarScrollTarget = document.getElementById('my-lists-container')?.closest('[class*="overflow"]') ||
        document.getElementById('my-lists-container')?.parentElement;
    if (_sidebarScrollTarget) {
        _sidebarScrollTarget.addEventListener('scroll', () => {
            clearTimeout(_sidebarScrollTimer);
            _clearStaleMarquee();
            _sidebarScrollTimer = setTimeout(_clearStaleMarquee, 150);
        }, { passive: true });
    }
}

function renderMyLists(data) {
    window.currentListData = data || null;
    window.DiscoverManager?.syncUserPlaylistSelect?.();
    const container = document.getElementById('my-lists-container');
    container.innerHTML = '';

    if (!data) {
        container.innerHTML = '<div class="px-6 py-2 text-sm t-text-muted">请先在设置中登录</div>';
        refreshFavoritesChildrenHeight();
        return;
    }

    // Helper to create list item
    const createItem = (listObj, name, icon, count) => {
        const id = typeof listObj === 'string' ? listObj : listObj.id;
        const displayName = String(name || '未命名歌单');
        const safeName = escapeHtmlText(displayName);
        const div = document.createElement('div');
        div.className = "playlist-sidebar-item text-sm t-text-muted hover:t-bg-main cursor-pointer flex items-center group select-none";
        div.setAttribute('data-sidebar-list-id', id);
        div.setAttribute('data-sidebar-sort-id', id);
        div.onclick = () => handleListClick(id);

        // Buttons logic (for collected external playlists)
        const showExternalOps = listObj && listObj.sourceListId && listObj.source;
        let extOpsHtml = '';
        const updateBadge = showExternalOps && window.networkListUpdateMap && window.networkListUpdateMap.has(id)
            ? `<span class="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-rose-500 text-white text-[9px] font-bold flex-shrink-0" title="歌单有更新">!</span>`
            : '';
        if (showExternalOps) {
            extOpsHtml = `
                <button type="button" class="action-btn refresh-btn flex-shrink-0" 
                   title="更新歌单内容" 
                   onclick="event.stopPropagation(); handleRefreshList('${id}', event)">
                    <i class="fas fa-sync-alt text-[10px]"></i>
                </button>
                <button type="button" class="action-btn jump-btn flex-shrink-0" 
                   title="打开原始歌单" 
                   onclick="event.stopPropagation(); handleJumpToOriginalList('${id}', event)">
                    <i class="fas fa-external-link-alt text-[10px]"></i>
                </button>
            `;
        }

        div.innerHTML = `
            <span class="favorite-sidebar-drag-handle cursor-grab t-text-muted/50 hover:text-emerald-500 mr-1.5 flex-shrink-0 touch-none flex items-center" title="拖拽排序">
                <i class="fas fa-grip-vertical text-xs"></i>
            </span>
            <i class="fas ${icon} w-5 text-center t-text-muted sidebar-item-icon flex-shrink-0"></i>
            <div class="playlist-name-wrapper ml-1.5 flex-1 min-w-0 overflow-hidden" title="${safeName}">
                <span class="playlist-name-text truncate block w-full select-none">${safeName}</span>
            </div>
            <div class="flex items-center flex-shrink-0 ml-1">
                ${updateBadge}
                <span class="text-xs text-gray-400 group-hover:t-text-muted transition-colors mr-1 sidebar-item-count">${count}</span>
                <div class="sidebar-item-actions items-center gap-[1px]">
                    ${extOpsHtml}
                    <button type="button" class="action-btn flex-shrink-0" title="导出歌单到本地" aria-label="导出歌单到本地" onclick="exportPlaylistToLocal('${id}', event)">
                        <i class="fas fa-download text-[10px]"></i>
                    </button>
                    ${typeof listObj !== 'string' ? `
                    <button type="button" class="action-btn flex-shrink-0" title="重命名歌单" aria-label="重命名歌单" onclick="handleRenameList('${id}', event)">
                        <i class="fas fa-pen text-[10px]"></i>
                    </button>` : ''}
                    ${id !== 'default' && id !== 'love' ? `
                    <button type="button" class="action-btn delete-btn flex-shrink-0" title="删除歌单" aria-label="删除歌单" onclick="handleRemoveList('${id}', event)">
                        <i class="fas fa-trash text-[10px]"></i>
                    </button>` : ''}
                </div>
            </div>
        `;
        return div;
    };

    // ---- 常驻：收藏歌手 / 收藏专辑 ----
    const createLibItem = (id, name, icon, countId, clickFn) => {
        const div = document.createElement('div');
        div.className = "playlist-sidebar-item text-sm t-text-muted hover:t-bg-main cursor-pointer flex items-center group select-none";
        div.setAttribute('data-sidebar-list-id', id);
        div.setAttribute('data-sidebar-sort-id', id);
        div.onclick = clickFn;
        div.innerHTML = `
            <span class="favorite-sidebar-drag-handle cursor-grab t-text-muted/50 hover:text-emerald-500 mr-1.5 flex-shrink-0 touch-none flex items-center" title="拖拽排序">
                <i class="fas fa-grip-vertical text-xs"></i>
            </span>
            <i class="fas ${icon} w-5 text-center t-text-muted sidebar-item-icon flex-shrink-0"></i>
            <div class="playlist-name-wrapper ml-1.5 flex-1 min-w-0 overflow-hidden" title="${name}">
                <span class="playlist-name-text truncate block w-full select-none">${name}</span>
            </div>
            <span id="${countId}" class="text-xs text-gray-400 group-hover:t-text-muted mr-1 flex-shrink-0 transition-colors">0</span>
        `;
        return div;
    };
    const sidebarItems = [];

    // [新增] 当开启了 enablePublicFavorites 且已登录账号时，在侧边栏第一行添加“公开收藏”
    const enablePublicFavorites = !!window.lx_config?.['user.enablePublicFavorites'];
    const isUserLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : false;

    if (enablePublicFavorites && isUserLoggedIn) {
        const isPublicActive = window.isViewingPublicFavorites === true;
        const publicFavItem = document.createElement('div');
        publicFavItem.className = `playlist-sidebar-item text-sm cursor-pointer flex items-center group select-none ${isPublicActive ? 'text-emerald-500 font-bold bg-emerald-500/10' : 't-text-muted hover:t-bg-main'}`;
        publicFavItem.setAttribute('data-sidebar-list-id', '__public_favorites__');
        publicFavItem.setAttribute('data-sidebar-sort-id', '__public_favorites__');
        publicFavItem.onclick = () => handleTogglePublicFavorites();
        publicFavItem.innerHTML = `
            <span class="favorite-sidebar-drag-handle cursor-grab t-text-muted/50 hover:text-emerald-500 mr-1.5 flex-shrink-0 touch-none flex items-center" title="拖拽排序">
                <i class="fas fa-grip-vertical text-xs"></i>
            </span>
            <i class="fas fa-globe w-5 text-center ${isPublicActive ? 'text-emerald-500' : 't-text-muted'} sidebar-item-icon flex-shrink-0"></i>
            <div class="playlist-name-wrapper ml-1.5 flex-1 min-w-0 overflow-hidden" title="公开收藏">
                <span class="playlist-name-text truncate block w-full select-none">公开收藏</span>
            </div>
            <span class="text-[10px] px-1.5 py-0.5 rounded-full ${isPublicActive ? 'bg-emerald-500 text-white font-bold' : 'bg-gray-200 dark:bg-gray-700 text-gray-500'} flex-shrink-0">${isPublicActive ? '已开启' : '切换'}</span>
        `;
        sidebarItems.push({ id: '__public_favorites__', type: 'system', el: publicFavItem });
    }

    sidebarItems.push(
        { id: '__lib_artists__', type: 'lib', el: createLibItem('__lib_artists__', '收藏歌手', 'fa-user', 'lib-artist-count', handleArtistLibraryClick) },
        { id: '__lib_albums__', type: 'lib', el: createLibItem('__lib_albums__', '收藏专辑', 'fa-compact-disc', 'lib-album-count', handleAlbumLibraryClick) }
    );

    if (data.defaultList) {
        sidebarItems.push({ id: 'default', type: 'system', el: createItem('default', '默认列表', 'fa-list', data.defaultList.length) });
    }
    if (data.loveList) {
        // 内层 ♥ 喜爱列表，命名为「我的喜爱」以与外层「我的收藏」折叠面板区分
        sidebarItems.push({ id: 'love', type: 'system', el: createItem('love', '我的喜爱', 'fa-heart', data.loveList.length) });
    }
    if (data.userList) {
        data.userList.forEach(l => {
            const listLen = l.list ? l.list.length : 0;
            sidebarItems.push({ id: l.id, type: 'user', el: createItem(l, l.name, 'fa-music', listLen) });
        });
    }

    getOrderedFavoriteSidebarItems(sidebarItems).forEach(item => container.appendChild(item.el));

    // Removed old dislike injection
    refreshLibrarySidebarCount();
    initFavoriteSidebarSortable(container);
    refreshFavoritesChildrenHeight();

    // Only an explicitly requested favorites entry may navigate when data arrives.
    // Playback restoration must not override a later user search.
    if (window._pendingDefaultFavoriteEntry) {
        delete window._pendingDefaultFavoriteEntry;
        const targetListId = (Array.isArray(data.loveList) && data.loveList.length > 0)
            ? 'love'
            : (Array.isArray(data.defaultList) ? 'default' : 'love');
        handleListClick(targetListId);
    }
}

function handleListClick(listId, skipAutoUpdate = false, preservePage = false) {
    delete window._pendingDefaultFavoriteEntry;
    if (!skipAutoUpdate) window.PlayerNavigation?.record({ tab: 'search', listId });
    window.SearchRequests?.cancel();
    exitListSecondaryModes();

    if (!currentListData) return;

    clearSearchDetailView();

    if (!skipAutoUpdate) {
        // Selections belong to the previously rendered list. Keeping them here makes
        // the toolbar count include invisible songs after opening another favorite list.
        window.selectedItems?.clear();
        window.selectedSongObjects?.clear();
        if (typeof updateBatchToolbar === 'function') updateBatchToolbar();
    }

    // Mobile: Close sidebar when a list is selected
    if (window.innerWidth < 1025) {
        const sidebar = document.getElementById('main-sidebar');
        // If sidebar is open (class removed), close it
        if (sidebar && !sidebar.classList.contains('-translate-x-full')) {
            toggleSidebar();
        }
    }

    // Set current viewing list ID for batch operations
    window.currentViewingListId = listId;
    currentSearchScope = 'local_list';
    window.refreshSearchStatusVisibility?.();

    let list = [];
    let title = '';

    if (listId === 'default') {
        list = currentListData.defaultList;
        title = '默认列表';
    } else if (listId === 'love') {
        list = currentListData.loveList;
        title = '我的喜爱';
    } else if (listId === 'dislike_songs') {
        list = window.DislikeManager?.state.dislikeList || [];
        title = '不喜欢歌曲';
    } else {
        const uList = currentListData.userList.find(l => l.id === listId);
        if (uList) {
            list = uList.list;
            title = uList.name;
        }
    }

    // Switch to Search View (as List View)
    // Manually handle tab switch to avoid 'network' reset
    document.querySelectorAll('[id^="view-"]').forEach(el => el.classList.add('hidden'));
    const activeView = document.getElementById('view-search');
    activeView.classList.remove('hidden');

    // [New] 为歌单搜索视图重新初始化 ListSearch
    initGlobalListSearch();

    setTimeout(() => {
        activeView.classList.remove('opacity-0');
        activeView.classList.add('opacity-100');
    }, 10);

    // UI Updates
    document.getElementById('page-title').innerText = title;
    document.getElementById('search-input').value = '';
    document.getElementById('search-input').placeholder = `在 ${title} 中搜索...`;

    // Set Scope
    currentSearchScope = 'local_list';
    window.refreshSearchStatusVisibility?.();
    document.getElementById('search-source').classList.add('hidden'); // Hide selector
    document.getElementById('search-type').classList.add('hidden');

    // Reset all tabs to muted, then highlight Favorites as the parent
    document.querySelectorAll('[id^="tab-"]').forEach(el => {
        el.classList.remove('active-tab', 'text-emerald-600');
        el.classList.add('t-text-muted');
    });

    if (listId === 'dislike_songs') {
        const favTab = document.getElementById('tab-favorites');
        if (favTab) {
            favTab.classList.add('active-tab');
            favTab.classList.remove('t-text-muted');
        }
    } else {
        const favTab = document.getElementById('tab-favorites');
        if (favTab) {
            favTab.classList.add('active-tab');
            favTab.classList.remove('t-text-muted');
        }
    }

    // Highlight Child List
    document.querySelectorAll('[data-sidebar-list-id]').forEach(el => {
        el.classList.remove('active-sub-item');
        el.classList.add('t-text-muted');
        // 还原 marquee DOM（移除 copy span 和 track 包裹层）
        window._resetSidebarMarquee?.(el);
    });

    const subItem = document.querySelector(`[data-sidebar-list-id="${listId}"]`);
    if (subItem) {
        subItem.classList.add('active-sub-item');
        subItem.classList.remove('t-text-muted');
        // 选中后等一帧让布局稳定，再检测是否溢出并启动跑马灯
        requestAnimationFrame(() => window._applySidebarMarquee?.(subItem));
    }

    // Render
    if (!preservePage) {
        currentPage = 1;
        window.currentPage = 1;
    }
    renderResults(list);

    // 用户已查看该歌单：清除该歌单的红点提示（本地 + 服务端记录）
    const hadServerUpdate = window.networkListUpdateMap && window.networkListUpdateMap.has(listId);
    if (hadServerUpdate) {
        window.networkListUpdateMap.delete(listId);
        // 通知服务端移除红点
        fetch(`${API_BASE}/tasks/user-data?task=network_list_autocheck`, {
            method: 'POST',
            headers: getUserAuthHeaders(),
            body: JSON.stringify({ listId })
        }).catch(e => console.warn('[Scheduler] 清除红点标记失败:', e));

        // 刷新左侧栏红点显示
        const targetBadge = subItem?.querySelector('span.bg-rose-500');
        if (targetBadge) {
            targetBadge.remove();
        }
    }

    // [New] Auto Update Logic: If it's a network playlist (has sourceListId) and setting is ON, refresh background
    // 注意：如果服务端已自动更新过（hadServerUpdate），数据已是最新，不再触发客户端拉取
    // 客户端 handleRefreshList 只拉第 1 页，若本地是多页全量则会覆盖为截断数据，导致下次误判"有更新"
    const uList = currentListData.userList ? currentListData.userList.find(l => l.id === listId) : null;
    if (!skipAutoUpdate && settings.autoUpdateNetworkList && !hadServerUpdate && uList && uList.sourceListId && uList.source) {
        console.log('[AutoUpdate] Triggering background refresh for list:', listId);
        handleRefreshList(listId, null, true); // true means silent/no-confirm
    }


}

/**
 * handleRefreshList: 刷新网络歌单
 * - 手动模式 (silent=false): 拉取全部页，有变化才覆盖，显示 toast
 * - 静默自动模式 (silent=true): 拉取全部页，先与本地比较，有变化才覆盖（避免无意义 snapshot）
 */
async function handleRefreshList(listId, event, silent = false) {
    if (event) event.stopPropagation();
    if (!currentListData) return;

    const list = currentListData.userList.find(l => l.id === listId);
    if (!list || !list.sourceListId || !list.source) {
        if (!silent && window.showToast) window.showToast('info', '该歌单不支持在线刷新');
        return;
    }

    if (!silent) {
        const safeListName = escapeHtmlText(list.name || list.id || list.sourceListId || '');
        const confirmed = await showSelect('更新歌单', `是否更新当前歌单 "${safeListName}"？\n(确认后将重新从服务器拉取歌单并覆盖当前内容)`, {
            confirmText: '确定更新',
            confirmColor: 'bg-emerald-500'
        });
        if (!confirmed) return;
        if (window.showToast) window.showToast('info', '正在同步最新歌单内容...');
    }

    try {
        const formatItem = (s) => {
            const item = formatSongToLxMusicStandard(s);
            if (!item.source) item.source = list.source;
            return item;
        };

        // 拉取第 1 页
        const res = await fetch(`${API_BASE}/songList/detail?source=${encodeURIComponent(list.source)}&id=${encodeURIComponent(list.sourceListId)}&page=1`);
        const data = await res.json();
        if (!data || !data.list) throw new Error('数据拉取失败');

        let newList = data.list.map(formatItem);

        // 拉取全部剩余页（修复原来只拉第 1 页导致覆盖截断的问题）
        const total = data.total ?? data.list.length;
        const pageSize = data.list.length || 1;
        const totalPages = Math.ceil(total / pageSize);
        for (let page = 2; page <= totalPages; page++) {
            try {
                const pageRes = await fetch(`${API_BASE}/songList/detail?source=${encodeURIComponent(list.source)}&id=${encodeURIComponent(list.sourceListId)}&page=${page}`);
                const pageData = await pageRes.json();
                if (pageData && Array.isArray(pageData.list) && pageData.list.length > 0) {
                    newList = newList.concat(pageData.list.map(formatItem));
                } else {
                    break;
                }
            } catch { break; }
        }

        // 比较本地与远端是否一致（顺序无关）
        const normalizeIds = (arr) => arr.map(s => String(s.id || s.songmid || '').trim()).sort().join('|');
        const localList = Array.isArray(list.list) ? list.list : [];
        const hasChanges = normalizeIds(localList) !== normalizeIds(newList);

        if (!hasChanges) {
            if (!silent && window.showToast) window.showToast('info', '歌单内容已是最新，无需同步');
            return;
        }

        // 有变化：更新列表模型
        list.list = newList;
        if (data.info) {
            if (data.info.name) list.name = data.info.name;
            if (data.info.img || data.info.pic) list.Album = data.info.img || data.info.pic;
        }

        // 手动刷新等同于已查看，清除红点
        if (window.networkListUpdateMap) {
            window.networkListUpdateMap.delete(listId);
        }

        await pushDataChange();
        renderMyLists(currentListData);

        if (currentSearchScope === 'local_list' && window.currentViewingListId === listId) {
            handleListClick(listId, true); // skipAutoUpdate=true 避免递归
        }

        if (!silent && window.showToast) window.showToast('success', '歌单内容已同步至最新状态');
    } catch (e) {
        console.error('[Refresh] Failed:', e);
        if (!silent && window.showToast) window.showToast('error', '歌单同步失败: ' + e.message);
    }
}

function handleFavoritesClick() {

    exitListSecondaryModes();

    // Highlight Header
    document.querySelectorAll('[id^="tab-"]').forEach(el => {
        el.classList.remove('active-tab', 'text-emerald-600');
        el.classList.add('t-text-muted');
    });
    const favTab = document.getElementById('tab-favorites');
    if (favTab) {
        favTab.classList.add('active-tab');
        favTab.classList.remove('t-text-muted');
    }

    toggleFavorites();
}

function handleDislikeFolderClick() {
    exitListSecondaryModes();
    const children = document.getElementById('dislike-children');
    const arrow = document.getElementById('dislike-arrow');

    // Highlight Header
    document.querySelectorAll('[id^="tab-"]').forEach(el => {
        el.classList.remove('active-tab', 'text-emerald-600');
        el.classList.add('t-text-muted');
    });
    const favTab = document.getElementById('tab-favorites');
    if (favTab) {
        favTab.classList.add('active-tab');
        favTab.classList.remove('t-text-muted');
    }

    if (children.classList.contains('hidden') || children.style.height === '0px') {
        children.classList.remove('hidden');
        children.style.height = 'auto';
        const targetHeight = children.scrollHeight;
        children.style.height = '0px';
        requestAnimationFrame(() => {
            children.style.height = targetHeight + 'px';
            setTimeout(refreshFavoritesChildrenHeight, 300);
        });
        arrow.classList.add('rotate-90');
        // Auto select dislike songs when opening
        handleDislikeSongsClick();
    } else {
        children.style.height = '0px';
        setTimeout(() => {
            children.classList.add('hidden');
            refreshFavoritesChildrenHeight();
        }, 300);
        arrow.classList.remove('rotate-90');
    }
}

function handleDislikeSongsClick() {
    handleListClick('dislike_songs');
}

function handleDislikeArtistsClick() {
    clearSearchDetailView();
    exitListSecondaryModes();
    window.currentViewingListId = 'dislike_artists';
    const pageTitle = document.getElementById('page-title'); if (pageTitle) pageTitle.textContent = '不喜欢歌手';
    currentSearchScope = 'local_list';
    window.refreshSearchStatusVisibility?.();

    // Highlight Header
    document.querySelectorAll('[id^="tab-"]').forEach(el => {
        el.classList.remove('active-tab', 'text-emerald-600');
        el.classList.add('t-text-muted');
    });
    const favTab = document.getElementById('tab-favorites');
    if (favTab) {
        favTab.classList.add('active-tab');
        favTab.classList.remove('t-text-muted');
    }

    document.querySelectorAll('[data-sidebar-list-id]').forEach(el => {
        el.classList.remove('active-sub-item', 'is-marquee-active');
        el.classList.add('t-text-muted');
    });
    const item = document.querySelector(`[data-sidebar-list-id="dislike_artists"]`);
    if (item) {
        item.classList.add('active-sub-item');
        item.classList.remove('t-text-muted');
        requestAnimationFrame(() => window._applySidebarMarquee?.(item));
    }

    if (window.innerWidth < 1025) {
        const sidebar = document.getElementById('main-sidebar');
        if (sidebar && !sidebar.classList.contains('-translate-x-full')) {
            toggleSidebar();
        }
    }

    if (typeof renderLibraryArtists === 'function') {
        renderLibraryArtists(window.dislikeLibraryData.artists, true); // pass flag for dislike
    }
}

function handleDislikeAlbumsClick() {
    clearSearchDetailView();
    exitListSecondaryModes();
    window.currentViewingListId = 'dislike_albums';
    const pageTitle = document.getElementById('page-title'); if (pageTitle) pageTitle.textContent = '不喜欢专辑';
    currentSearchScope = 'local_list';
    window.refreshSearchStatusVisibility?.();

    // Highlight Header
    document.querySelectorAll('[id^="tab-"]').forEach(el => {
        el.classList.remove('active-tab', 'text-emerald-600');
        el.classList.add('t-text-muted');
    });
    const favTab = document.getElementById('tab-favorites');
    if (favTab) {
        favTab.classList.add('active-tab');
        favTab.classList.remove('t-text-muted');
    }

    document.querySelectorAll('[data-sidebar-list-id]').forEach(el => {
        el.classList.remove('active-sub-item', 'is-marquee-active');
        el.classList.add('t-text-muted');
    });
    const item = document.querySelector(`[data-sidebar-list-id="dislike_albums"]`);
    if (item) {
        item.classList.add('active-sub-item');
        item.classList.remove('t-text-muted');
        requestAnimationFrame(() => window._applySidebarMarquee?.(item));
    }

    if (window.innerWidth < 1025) {
        const sidebar = document.getElementById('main-sidebar');
        if (sidebar && !sidebar.classList.contains('-translate-x-full')) {
            toggleSidebar();
        }
    }

    if (typeof renderLibraryAlbums === 'function') {
        renderLibraryAlbums(window.dislikeLibraryData.albums, true);
    }
}

async function handleCreateList() {
    const name = await showInput("新建歌单", "请输入新歌单的名称：", {
        placeholder: "歌单名称"
    });

    if (name && currentListData) {
        const activeListData = (window.isViewingPublicFavorites && window.myPersonalListData) ? window.myPersonalListData : currentListData;

        // 公开列表新建歌单需要管理员权限
        if (activeListData.username === '_open') {
            if (!(await requireAdminForOpenWrite('公开列表中新建歌单'))) return;
        }
        const newList = {
            id: 'webplayer_' + Date.now(),
            name: name,
            source: 'webplayer',
            list: []
        };
        activeListData.userList.push(newList);
        // Sync
        try {
            await pushDataChange(activeListData);
            renderMyLists(currentListData);
            // Re-render the add modal grid if it is open (or just to keep it fresh)
            if (typeof renderPlaylistAddGrid === 'function') {
                renderPlaylistAddGrid();
            }
            showSuccess('歌单创建成功');
        } catch (e) {
            console.error('Create list failed:', e);
            showError('创建失败，请重试');
        }
    }
}

async function handleRenameList(listId, event) {
    if (event) event.stopPropagation();
    if (!currentListData?.userList) return;

    const list = currentListData.userList.find(item => item.id === listId);
    if (!list) {
        showError('未找到要重命名的歌单');
        return;
    }

    const input = await showInput('重命名歌单', '请输入新的歌单名称：', {
        placeholder: '歌单名称',
        defaultValue: list.name || ''
    });
    if (input === null || input === undefined) return;

    const nextName = String(input).trim();
    if (!nextName) {
        showError('歌单名称不能为空');
        return;
    }
    if (nextName === list.name) return;

    if (!(await requireAdminForOpenWrite('重命名公开歌单'))) return;

    list.name = nextName;
    try {
        await pushDataChange();
        renderMyLists(currentListData);

        if (typeof renderPlaylistAddGrid === 'function' && !document.getElementById('playlist-add-modal')?.classList.contains('hidden')) {
            renderPlaylistAddGrid();
        }
        if (window.currentSearchScope === 'local_list' && window.currentViewingListId === listId) {
            handleListClick(listId, true);
        }
        showSuccess('歌单名称已更新');
    } catch (e) {
        console.error('Rename list failed:', e);
        showError('重命名失败，请重试');
    }
}

function formatSongToLxMusicStandard(item) {
    if (!item) return item;
    const s = JSON.parse(JSON.stringify(item));

    // 获取封面地址 (兼容各种 SDK 原始字段和 meta 字段)
    const picUrl = s.img || s.pic || s.picUrl ||
        (s.meta && (s.meta.picUrl || s.meta.img || s.meta.pic)) ||
        (s.album && (s.album.picUrl || s.album.img)) ||
        (s.al && s.al.picUrl) || null;

    // 如果已经包含合法的 meta 且有 songId/hash，且 ID 符合规范，可能是已格式化的
    if (s.meta && (s.meta.songId || s.meta.hash) && s.id && (String(s.id).includes('_') || s.source === 'mg')) {
        // 确保 picUrl 存在
        if (!s.meta.picUrl && picUrl) s.meta.picUrl = picUrl;
        return s;
    }

    const source = s.source || (s.meta && s.meta.source) || '';
    let songmid = String(s.songmid || (s.meta && s.meta.songmid) || s.id || '');
    if (source && songmid.startsWith(`${source}_`)) {
        songmid = songmid.slice(source.length + 1);
    }

    // 1. 提取核心元数据
    const albumName = s.albumName ||
        (s.album && s.album.name) ||
        (s.al && s.al.name) ||
        (s.meta && s.meta.albumName) || '';

    const albumId = s.albumId ||
        (s.album && s.album.id) ||
        (s.al && s.al.id) ||
        (s.meta && s.meta.albumId) || null;

    // 2. 构造干净的 meta 对象（只保留标准字段）
    let meta = {
        songId: String(songmid),
        songmid: String(songmid),
        albumName: albumName,
        picUrl: picUrl,
        qualitys: s.qualitys || s.types || (s.meta && (s.meta.qualitys || s.meta.types)) || [],
        _qualitys: s._qualitys || s._types || (s.meta && (s.meta._qualitys || s.meta._types)) || {}
    };

    if (albumId) meta.albumId = String(albumId);

    // 3. 构造标准 root 对象
    const rootItem = {
        name: s.name || '',
        singer: s.singer || '',
        source: source,
        interval: s.interval || s.time || '',
        meta: meta
    };

    // 4. 针对各平台源的特殊 ID 处理
    switch (source) {
        case 'tx':
            if (s.strMediaMid || (s.meta && s.meta.strMediaMid))
                meta.strMediaMid = s.strMediaMid || s.meta.strMediaMid;
            if (s.albumMid || (s.meta && s.meta.albumMid))
                meta.albumMid = s.albumMid || s.meta.albumMid;
            if (s.songId || (s.meta && s.meta.songId))
                meta.songId = String(s.songId || s.meta.songId);
            rootItem.id = `tx_${songmid}`;
            break;
        case 'wy':
            rootItem.id = `wy_${songmid}`;
            break;
        case 'kg':
            let hash = s.hash || (s.meta && s.meta.hash) || '';
            if (!hash && String(songmid).includes('_')) {
                hash = String(songmid).split('_')[1];
            } else if (!hash && String(songmid).length === 32) {
                hash = songmid;
            }

            let kgSongId = s.songId || (s.meta && s.meta.songId) || (String(songmid).includes('_') ? String(songmid).split('_')[0] : songmid);
            if (kgSongId === hash) kgSongId = '';

            meta.songId = String(kgSongId || '');
            meta.hash = hash;

            if (kgSongId && hash) {
                rootItem.id = `${kgSongId}_${hash}`;
            } else if (hash) {
                rootItem.id = hash;
            } else {
                rootItem.id = `kg_${kgSongId}`;
            }
            break;
        case 'mg':
            if (s.copyrightId || (s.meta && s.meta.copyrightId))
                meta.copyrightId = s.copyrightId || s.meta.copyrightId;
            if (s.lrcUrl || (s.meta && s.meta.lrcUrl))
                meta.lrcUrl = s.lrcUrl || s.meta.lrcUrl;
            if (s.mrcUrl || (s.meta && s.meta.mrcUrl))
                meta.mrcUrl = s.mrcUrl || s.meta.mrcUrl;
            if (s.trcUrl || (s.meta && s.meta.trcUrl))
                meta.trcUrl = s.trcUrl || s.meta.trcUrl;
            rootItem.id = String(songmid);
            break;
        case 'kw':
            rootItem.id = `kw_${songmid}`;
            break;
        default:
            rootItem.id = songmid;
            break;
    }

    return rootItem;
}

function collectCurrentSongList() {
    const activeListData = isUserLoggedIn() ? (window.myPersonalListData || currentListData) : currentListData;
    if (!activeListData || typeof window.SongListManager === 'undefined') return;
    const detail = window.SongListManager.getCurrentDetail();
    if (!detail || !detail.id || !detail.list || detail.list.length === 0) {
        if (window.showToast) window.showToast('error', '歌单数据不完整或为空');
        return;
    }

    if (!isUserLoggedIn() && activeListData.username === '_open') {
        requireAdminForOpenWrite('收藏歌单到公开列表').then(ok => {
            if (ok) _executeCollectSongList(activeListData, detail);
        });
        return;
    }

    _executeCollectSongList(activeListData, detail);
}

function _executeCollectSongList(activeListData, detail) {
    const existingIndex = activeListData.userList.findIndex(l => (String(l.sourceListId) === String(detail.id) || String(l.id) === String(detail.id)) && l.source === detail.source);
    if (existingIndex >= 0) {
        activeListData.userList.splice(existingIndex, 1);
        pushDataChange(activeListData).then(() => {
            renderMyLists(currentListData);
            if (window.updateSongListFavButtons) window.updateSongListFavButtons(false);
            if (window.showToast) window.showToast('info', '已取消收藏歌单');
        }).catch(err => {
            console.error('取消收藏失败:', err);
            if (window.showToast) window.showToast('error', '取消收藏失败');
        });
        return;
    }

    const randomHex = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
    const newId = `${detail.source}_${randomHex()}${randomHex()}${randomHex()}${randomHex()}`;

    const listWithSource = detail.list.map(s => {
        const item = formatSongToLxMusicStandard(s);
        if (!item.source) item.source = detail.source;
        return item;
    });

    const newList = {
        id: newId,
        name: detail.info.name || '未命名歌单',
        source: detail.source,
        sourceListId: String(detail.id),
        Album: detail.info.img || detail.info.pic || null,
        locationUpdateTime: null,
        list: listWithSource
    };

    activeListData.userList.push(newList);

    pushDataChange(activeListData).then(() => {
        renderMyLists(currentListData);
        if (window.updateSongListFavButtons) window.updateSongListFavButtons(true);
        if (window.showToast) window.showToast('success', '歌单收藏成功！');
    }).catch(err => {
        console.error('收藏失败:', err);
        if (window.showToast) window.showToast('error', '收藏失败，请重试');
    });
}

async function toggleLove() {
    const activeListData = isUserLoggedIn() ? (window.myPersonalListData || currentListData) : currentListData;
    if (!activeListData || currentIndex < 0) return;

    if (!isUserLoggedIn() && activeListData.username === '_open') {
        if (!(await requireAdminForOpenWrite('收藏歌曲到公开列表'))) return;
    }

    const song = currentPlaylist[currentIndex];
    const formattedSong = formatSongToLxMusicStandard(song);
    let targetId = formattedSong.id || song.id;

    const index = activeListData.loveList.findIndex(s => s.id === targetId || s.id === song.id);
    if (index >= 0) {
        activeListData.loveList.splice(index, 1);
    } else {
        addMusicByConfiguredLocation(activeListData.loveList, formattedSong);
    }

    updatePlayerInfo(song);
    await pushDataChange(activeListData);
    if (typeof window.reportQishuiFeedback === 'function') {
        void window.reportQishuiFeedback(song, index >= 0 ? 'unlike' : 'like');
    }
}


async function handleJumpToOriginalList(listId, event) {
    if (event) event.stopPropagation();
    if (!currentListData) return;

    const list = currentListData.userList.find(l => l.id === listId);
    if (!list || !list.sourceListId || !list.source) {
        if (window.showToast) window.showToast('info', '该歌单不支持跳转到原始页');
        return;
    }

    // 1. Switch Tab to songlist
    switchTab('songlist');

    // 2. Adjust SongListManager source select if available
    const sourceSelect = document.getElementById('songlist-source');
    if (sourceSelect) {
        sourceSelect.value = list.source;
    }

    // 3. Open Detail view via SongListManager
    if (window.SongListManager && window.SongListManager.openDetail) {
        window.SongListManager.openDetail(list.sourceListId, list.source);
    }
}


// Auto-restore on page load
document.addEventListener('DOMContentLoaded', async () => {
    // 本地设置已在前面的 UI 初始化入口加载。

    // Checkbox State
    const pubToggle = document.getElementById('toggle-public-sources');
    if (pubToggle) {
        pubToggle.checked = settings.enablePublicSources !== false;
    }

    // Update UI to match settings
    const selectEl = document.getElementById('items-per-page-select');
    if (selectEl && settings.itemsPerPage) {
        selectEl.value = settings.itemsPerPage.toString();
    }

    // [新增] 恢复音量设置
    try {
        const savedVolume = localStorage.getItem('lx_volume');
        if (savedVolume) {
            currentVolume = parseFloat(savedVolume);
            audio.volume = currentVolume;
            updateVolumeUI();
            console.log('[Volume] 已恢复音量设置:', currentVolume);
        }
    } catch (e) {
        console.error('[Volume] 恢复音量设置失败:', e);
    }

    // [新增] 恢复播放模式设置
    try {
        const savedMode = localStorage.getItem('lx_play_mode');
        if (savedMode && ['list', 'single', 'random', 'order'].includes(savedMode)) {
            playMode = savedMode;
            updatePlayModeUI();
            console.log('[PlayMode] 已恢复播放模式:', playMode);
        } else {
            // 默认模式
            updatePlayModeUI();
        }
    } catch (e) {
        console.error('[PlayMode] 恢复播放模式失败:', e);
    }

    // 1. Restore cached list data (from IndexedDB) for logged in user only
    try {
        const cachedList = await window.ListStore.get();
        if (cachedList && isUserLoggedIn()) {
            currentListData = cachedList;
            const savedUser = localStorage.getItem('lx_sync_user');
            if (savedUser && currentListData) {
                currentListData.username = savedUser;
            }
            window.myPersonalListData = currentListData;
            renderMyLists(currentListData);
            console.log('[Cache] 已恢复缓存的个人列表数据');
        }
    } catch (e) {
        console.error('[Cache] 恢复列表数据失败:', e);
    }

    // [New] Switch to the user's default entry tab on load
    const defaultTab = settings.defaultEntry || 'favorites';
    switchTab(defaultTab);

    // 2. Auto-reconnect or auto-login
    let syncMode = localStorage.getItem('lx_sync_mode');
    const savedUser = localStorage.getItem('lx_sync_user');
    const savedPass = localStorage.getItem('lx_sync_pass');
    const savedToken = localStorage.getItem('lx_user_token');

    // 如果通过 Web 登录页已记录账号/Token 但尚未显式保存 lx_sync_mode，则默认启用 local 模式并自动建连
    if (!syncMode && savedUser && (savedPass || savedToken)) {
        syncMode = 'local';
        localStorage.setItem('lx_sync_mode', 'local');
    }

    if (syncMode === 'local') {
        // Local mode: auto-login
        const user = savedUser;
        const pass = savedPass;
        if (user && (pass || savedToken)) {
            const userInput = document.getElementById('sync-local-user');
            const passInput = document.getElementById('sync-local-pass');
            if (userInput) userInput.value = user;
            if (passInput && pass) passInput.value = pass;
            console.log('[Cache] 自动登录本地账号与同步服务:', user);
            handleLocalLogin();
        }
    } else if (syncMode === 'remote') {
        // Remote mode: auto-reconnect
        const url = localStorage.getItem('lx_sync_url');
        const code = localStorage.getItem('lx_sync_code');
        const authStr = localStorage.getItem('lx_ws_auth');

        if (url && code) {
            document.getElementById('sync-remote-url').value = url;
            document.getElementById('sync-remote-code').value = code;

            // Check if we have saved authInfo
            if (authStr) {
                try {
                    const authInfo = JSON.parse(authStr);
                    console.log('[Cache] 使用缓存的认证信息自动重连...');

                    // Pre-populate authInfo in client
                    syncManager.initRemote(url, code, {
                        getData: async () => {
                            const cachedData = await window.ListStore.get().catch(() => null);
                            return cachedData || { defaultList: [], loveList: [], userList: [] };
                        },
                        setData: async (data) => {
                            await window.ListStore.set(data).catch(e => console.error('[IDBStore] 保存失败:', e));
                            const oldUsername = currentListData ? currentListData.username : null;
                            currentListData = data;
                            if (oldUsername) currentListData.username = oldUsername; // Preserve username

                            renderMyLists(data);
                            setSyncStatusHTML('<i class="fas fa-check-circle text-blue-500"></i> 数据已同步');
                        },
                        getSyncMode: async () => {
                            return new Promise((resolve) => {
                                syncModeResolve = resolve;
                                showSyncModeModal();
                            });
                        }
                    });

                    syncManager.client.authInfo = authInfo; // Reuse saved auth
                    syncManager.client.onLogin = (success) => {
                        if (success) {
                            console.log('[Cache] 自动重连成功');
                            updateSyncStatus('<i class="fas fa-check-circle text-green-500"></i> 已自动重连');
                        } else {
                            console.log('[Cache] 自动重连失败,需要手动重新配对');
                            localStorage.removeItem('lx_ws_auth'); // Clear invalid auth
                        }
                    };
                    syncManager.client.connect();
                } catch (e) {
                    console.error('[Cache] 自动重连失败:', e);
                }
            } else {
                console.log('[Cache] 无缓存认证信息,请手动连接');
            }
        }
    }
});

window.switchSyncMode = switchSyncMode;
window.handleLocalLogin = handleLocalLogin;
window.handleSyncLogout = handleSyncLogout;
window.resetAllSettings = resetAllSettings;

// Helper to Push Changes to Remote
async function pushDataChange(customListData) {
    const listToSave = customListData || currentListData;
    if (!listToSave) return;

    // 1. 优先同步保存到客户端 IndexedDB 本地缓存
    await window.ListStore.set(listToSave).catch(e => console.error('[IDBStore] 保存失败:', e));

    const isUserLoggedIn = !!userToken && localStorage.getItem('lx_sync_mode') === 'local';
    const isPublicList = listToSave.username === '_open' || listToSave.username === 'default';

    // 2. 如果是公开/未登录用户且开启了公开收藏开关
    if (isPublicList && window.lx_config?.['user.enablePublicFavorites']) {
        const isAdmin = !!localStorage.getItem('lx_admin_password');
        if (isAdmin) {
            try {
                const res = await fetch('/api/user/list?user=_open', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...getUserAuthHeaders()
                    },
                    body: JSON.stringify(listToSave)
                });
                if (!res.ok) {
                    const errorText = await res.text();
                    console.error('[PublicList] 推送保存公共歌单失败:', errorText);
                    showError('保存公共歌单失败: ' + errorText);
                    return;
                }
                console.log('[PublicList] 公共歌单成功保存至服务器');
            } catch (e) {
                console.error('[PublicList] 推送公共歌单网络异常:', e);
            }
        }
        return;
    }

    // 3. 登录普通用户的 SyncManager 推送逻辑
    try {
        if (window.SyncManager && window.SyncManager.client) {
            await window.SyncManager.push(listToSave);
            console.log('Data Pushed to Remote');
        } else {
            // 本地无同步模式：调用 REST API 推送给当前用户
            const headers = getUserAuthHeaders();
            if (headers['x-user-name'] === '_open') {
                const syncUser = localStorage.getItem('lx_sync_user');
                if (syncUser) headers['x-user-name'] = syncUser;
                else delete headers['x-user-name'];
            }
            const res = await fetch('/api/user/list', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...headers
                },
                body: JSON.stringify(listToSave)
            });
            if (!res.ok) throw new Error(await res.text());
        }
    } catch (e) {
        console.error('Push Failed', e);
    }
}

async function refreshUserListData() {
    if (!window.SyncManager) return;
    try {
        const listData = await window.SyncManager.sync();
        currentListData = listData;
        window.currentListData = listData;
        if (listData && listData.username !== '_open') {
            window.myPersonalListData = listData;
        }
        if (typeof renderMyLists === 'function') {
            renderMyLists(listData);
        }

        // [New] If currently viewing a local list, refresh its contents in main view
        if (window.currentSearchScope === 'local_list' && window.currentViewingListId) {
            console.log('[Sync] Auto-refreshing current list view:', window.currentViewingListId);
            handleListClick(window.currentViewingListId, true, true);
        }

        // Save to cache
        await window.ListStore.set(listData).catch(e => console.error('[IDBStore] 保存失败:', e));
        console.log('[Sync] List Data Refreshed');
        return listData;
    } catch (e) {
        console.error('[Sync] Failed to refresh list data:', e);
        return null;
    }
}

window.refreshUserListData = refreshUserListData;
window.handleRemoteConnect = handleRemoteConnect;
window.handleCreateList = handleCreateList;
window.handleRenameList = handleRenameList;
window.handleRefreshList = handleRefreshList;
window.handleRemoveList = handleRemoveList;
window.exportPlaylistToLocal = exportPlaylistToLocal;
window.toggleFavorites = toggleFavorites;
window.handleFavoritesClick = handleFavoritesClick;
window.handleRemoteStep1 = handleRemoteStep1;
window.handleRemoteBack = handleRemoteBack;


// ========================================
// Custom Source Management (自定义源管理)
// ========================================

let customSourceMode = 'file'; // 'file' or 'url'

// 切换上传方式
function switchCustomSourceMode(mode) {
    customSourceMode = mode;

    // 更新按钮样式
    document.getElementById('btn-source-file').className = mode === 'file'
        ? 'px-4 py-2 text-sm font-medium bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 rounded-lg'
        : 'px-4 py-2 text-sm font-medium bg-gray-100 dark:bg-gray-800 t-text-muted rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700';

    document.getElementById('btn-source-url').className = mode === 'url'
        ? 'px-4 py-2 text-sm font-medium bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 rounded-lg'
        : 'px-4 py-2 text-sm font-medium bg-gray-100 dark:bg-gray-800 t-text-muted rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700';

    // 切换显示
    document.getElementById('custom-source-file').classList.toggle('hidden', mode !== 'file');
    document.getElementById('custom-source-url').classList.toggle('hidden', mode !== 'url');
}

// 处理本地文件上传
async function handleFileUpload(input) {
    const file = input.files[0];
    if (!file) return;

    // 验证文件类型
    if (!file.name.endsWith('.js')) {
        showError('请选择 .js 文件');
        return;
    }

    // 更新文件名显示
    // document.getElementById('file-name-display').textContent = file.name;

    try {
        // 读取文件内容
        const content = await file.text();

        // 先验证脚本
        showInfo('正在验证脚本...');
        const adminPass = localStorage.getItem('lx_admin_password');
        const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        if (adminPass) headers['x-frontend-auth'] = adminPass;

        let validationRes = await fetch('/api/custom-source/validate', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
                script: content,
                username: currentListData?.username || 'default'
            })
        });

        if (validationRes.status === 403) {
            const errData = await validationRes.json();
            showError(errData.error || '权限限制：请先登录管理员。');
            const authorized = await handleAdminAuth('上传自定义源需要管理员权限');
            if (authorized) return handleFileUpload(input);
            input.value = '';
            return;
        }

        const validation = await validationRes.json();

        if (validation.disabledVM) {
            showError(validation.message || '已禁用VM。该脚本需要原生 VM 模式运行，但服务器后台已禁用 VM 模式。');
            input.value = '';
            return;
        }

        if (!validation.valid && !validation.requireUnsafe) {
            showError(`脚本无效: ${validation.error}`);
            input.value = '';
            // document.getElementById('file-name-display').textContent = '点击选择 .js 文件';
            return;
        }

        // 验证通过，上传
        showInfo(`验证通过，正在上传 "${validation.metadata.name || file.name}"...`);
        let result = await uploadCustomSource(file.name, content, 'file');

        if (result.disabledVM) {
            showError(result.message || '已禁用VM');
            input.value = '';
            return;
        }

        // 如果需要不安全模式确认
        if (result.requireUnsafe) {
            const confirmed = await showSelect('安全风险确认', result.message || '该脚本需要原生 VM 模式运行，可能存在安全风险，是否继续？', { danger: true, confirmText: '允许并上传' });
            if (confirmed) {
                result = await uploadCustomSource(file.name, content, 'file', true);
                if (result.disabledVM) {
                    showError(result.message || '已禁用VM');
                    input.value = '';
                    return;
                }
            } else {
                showInfo('已取消上传');
                input.value = '';
                return;
            }
        }

        showSuccess(`已上传: ${validation.metadata.name || file.name} ${validation.metadata.version ? (/^v/i.test(validation.metadata.version) ? validation.metadata.version : 'v' + validation.metadata.version) : ''}`);

        // 重置输入
        input.value = '';
        // document.getElementById('file-name-display').textContent = '点击选择 .js 文件';

        // 刷新源列表
        loadCustomSources();
    } catch (error) {
        console.error('[CustomSource] 上传失败:', error);
        showError(`上传失败: ${error.message}`);
    }
}

// 处理远程链接导入
async function handleUrlImport() {
    const input = await showInput("导入远程音源", "请输入自定义源脚本的 URL 地址:", {
        placeholder: "https://example.com/script.js",
        confirmText: "开始导入"
    });

    if (input === null) return; // 用户取消

    const url = input.trim();
    if (!url) {
        showError('请输入链接地址');
        return;
    }

    try {
        showInfo('正在获取并验证远程脚本...');

        const username = currentListData?.username || 'default';
        const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        const adminPass = localStorage.getItem('lx_admin_password');
        if (adminPass) headers['x-frontend-auth'] = adminPass;

        const filename = url.split(/[?#]/)[0].split('/').pop() || '';

        // 从服务器代理下载
        const response = await fetch(`/api/custom-source/import`, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
                url,
                filename,
                username: username
            })
        });

        if (response.status === 403) {
            const data = await response.json();
            showError(data.error || '权限限制：请先登录管理员。');
            const authorized = await handleAdminAuth('导入自定义源需要管理员权限');
            if (authorized) return handleUrlImport();
            return;
        }

        let result;
        try {
            result = await response.json();
        } catch {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            throw new Error('服务器返回了无效响应');
        }

        if (result.disabledVM) {
            showError(result.message || '已禁用VM');
            return;
        }

        if (!response.ok || (result.success === false && !result.requireUnsafe)) {
            throw new Error(result.error || `HTTP ${response.status}`);
        }

        // 如果需要不安全模式确认
        if (result.requireUnsafe) {
            const confirmed = await showSelect('安全风险确认', result.message || '该脚本需要原生 VM 模式运行，可能存在安全风险，是否继续？', { danger: true, confirmText: '允许并导入' });
            if (confirmed) {
                const retryHeaders = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
                if (adminPass) retryHeaders['x-frontend-auth'] = adminPass;
                const retryResp = await fetch(`/api/custom-source/import`, {
                    method: 'POST',
                    headers: retryHeaders,
                    body: JSON.stringify({
                        url,
                        filename,
                        username: username,
                        allowUnsafeVM: true,
                    })
                });
                if (retryResp.status === 403) {
                    showError('管理员验证校验失败');
                    return;
                }
                try {
                    result = await retryResp.json();
                } catch {
                    if (!retryResp.ok) throw new Error(`HTTP ${retryResp.status}`);
                    throw new Error('服务器返回了无效响应');
                }
                if (result.disabledVM) {
                    showError(result.message || '已禁用VM');
                    return;
                }
                if (!retryResp.ok || result.success === false) {
                    throw new Error(result.error || `HTTP ${retryResp.status}`);
                }
            } else {
                showInfo('已取消导入');
                return;
            }
        }

        showSuccess(`已导入: ${result.filename}`);

        // 刷新源列表
        loadCustomSources();
    } catch (error) {
        console.error('[CustomSource] 导入失败:', error);
        showError(`导入失败: ${error.message}`);
    }
}

// 自动更新自定义源脚本并校验替换
async function updateCustomSource(sourceId, url, allowUnsafeVM = false) {
    if (!url) {
        showError('自动更新失败，失败原因: 未找到更新地址');
        return;
    }

    try {
        showInfo('正在获取并验证新版脚本...');

        const username = currentListData?.username || 'default';
        const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        const adminPass = localStorage.getItem('lx_admin_password');
        if (adminPass) headers['x-frontend-auth'] = adminPass;

        const response = await fetch('/api/custom-source/update', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
                sourceId,
                url,
                username,
                allowUnsafeVM
            })
        });

        if (response.status === 403) {
            const data = await response.json();
            showError(data.error || '权限限制：请先登录管理员。');
            const authorized = await handleAdminAuth('更新自定义源需要管理员权限');
            if (authorized) return await updateCustomSource(sourceId, url, allowUnsafeVM);
            return;
        }

        const result = await response.json();

        if (result.disabledVM) {
            showError(`自动更新失败，失败原因: ${result.error || result.message || '已禁用VM'}`);
            return;
        }

        // 处理需要原生 VM 模式确认
        if (result.requireUnsafe) {
            const confirmed = await showSelect('安全风险确认', result.message || '该脚本新版本需要原生 VM 模式运行，可能存在安全风险，是否继续？', { danger: true, confirmText: '允许并更新' });
            if (confirmed) {
                return await updateCustomSource(sourceId, url, true);
            } else {
                showInfo('已取消更新');
                return;
            }
        }

        if (!response.ok || !result.success) {
            const errMsg = result.error || `HTTP ${response.status}`;
            showError(`自动更新失败，失败原因: ${errMsg}`);
            return;
        }

        const newVersion = result.metadata?.version ? (/^v/i.test(result.metadata.version) ? result.metadata.version : 'v' + result.metadata.version) : '';
        const sourceName = result.metadata?.name || sourceId;
        showSuccess(`脚本更新成功: ${sourceName} ${newVersion}`.trim());

        // 刷新列表以展示最新脚本状态
        await renderCustomSources();
    } catch (error) {
        console.error('[CustomSource] 更新失败:', error);
        showError(`自动更新失败，失败原因: ${error.message || '网络请求异常'}`);
    }
}

// 上传自定义源到服务器
async function uploadCustomSource(filename, content, type, allowUnsafeVM = false) {
    const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
    const adminPass = localStorage.getItem('lx_admin_password');
    if (adminPass) headers['x-frontend-auth'] = adminPass;

    const response = await fetch('/api/custom-source/upload', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({
            filename,
            content,
            type,
            username: currentListData?.username || 'default', // 使用当前登录用户
            allowUnsafeVM
        })
    });

    if (response.status === 403) {
        const result = await response.json();
        showError(result.error || '权限不足：请先登录管理员。');
        const authorized = await handleAdminAuth('上传自定义源需要管理员权限');
        if (authorized) return uploadCustomSource(filename, content, type, allowUnsafeVM);
        return;
    }

    if (!response.ok) {
        const errorText = await response.text();
        let errMsg = errorText;
        try {
            const errJson = JSON.parse(errorText);
            if (errJson.error) errMsg = errJson.error;
        } catch (e) { }
        throw new Error(errMsg || `HTTP ${response.status}`);
    }

    const result = await response.json();
    if (result.success === false && !result.requireUnsafe && !result.disabledVM) {
        throw new Error(result.error || '上传失败');
    }
    return result;
}

// 加载自定义源列表 (随时可以调用以刷新界面)
async function loadCustomSources() {
    await renderCustomSources();
}

// ========== 自定义源管理逻辑 ==========

// 解析源支持的平台，供聚合搜索合并出来的歌曲挑选平台用；一分钟内复用上次的结果
let supportedPlatformsCache = null;
if (window.SongMerge) {
    window.SongMerge.getSupportedPlatforms = async () => {
        if (supportedPlatformsCache && Date.now() - supportedPlatformsCache.at < 60000) return supportedPlatformsCache.value;
        const list = await fetchCustomSources();
        let value = null;
        if (Array.isArray(list)) {
            value = new Set();
            list.forEach(src => {
                if (src.enabled && src.status === 'success' && Array.isArray(src.supportedSources)) {
                    src.supportedSources.filter(platform => !(src.disabledSources || []).includes(platform)).forEach(platform => value.add(platform));
                }
            });
        }
        supportedPlatformsCache = { at: Date.now(), value };
        return value;
    };
}

async function fetchCustomSources() {
    try {
        const username = currentListData?.username || 'default';
        const headers = getUserAuthHeaders();
        const adminPass = localStorage.getItem('lx_admin_password');
        if (adminPass) headers['x-frontend-auth'] = adminPass;

        const res = await fetch(`/api/custom-source/list?username=${username}`, {
            headers: headers
        });

        if (res.status === 403) {
            // 被后端拒绝访问，说明开启了公开限制且未登录成功
            console.warn('[CustomSource] List access denied (403)');
            return null; // 返回 null 表示由于权限原因被拦截
        }

        if (!res.ok) throw new Error('Failed to fetch sources');
        return await res.json();
    } catch (err) {
        console.error('Fetch sources failed:', err);
        return [];
    }
}


function updateSourceScopeUI() {
    const username = currentListData?.username || 'default';
    const isPublic = username === 'default';
    const showPublic = settings.enablePublicSources !== false; // Default true

    const settingsTag = document.getElementById('settings-source-scope-tag');
    const modalTag = document.getElementById('modal-source-scope-info');

    // Tag Content Logic
    let tagHtml = '';
    if (isPublic) {
        tagHtml = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 dark:bg-blue-500/20 text-blue-500 dark:text-blue-400 whitespace-nowrap inline-block">公开</span>`;
    } else {
        // User logged in
        let userTag = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-50 dark:bg-purple-500/20 text-purple-600 dark:text-purple-400 whitespace-nowrap inline-block">${username}</span>`;
        if (showPublic) {
            userTag += `<span class="ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 dark:bg-blue-500/20 text-blue-500 dark:text-blue-400 whitespace-nowrap inline-block">公开</span>`
        }
        tagHtml = userTag;
    }

    if (settingsTag) settingsTag.innerHTML = tagHtml;

    if (modalTag) {
        modalTag.innerHTML = isPublic
            ? `<div class="flex items-center gap-2 text-xs text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/15 px-3 py-1.5 rounded-lg border border-blue-100 dark:border-blue-500/30 w-fit mb-2"><i class="fas fa-globe"></i> 上传到: 公开</div>`
            : `<div class="flex items-center gap-2 text-xs text-purple-600 dark:text-purple-400 bg-purple-50 dark:bg-purple-500/15 px-3 py-1.5 rounded-lg border border-purple-100 dark:border-purple-500/30 w-fit mb-2"><i class="fas fa-user-circle"></i> 上传到: ${username}</div>`;
    }
}

function togglePublicSourcesSetting() {
    updateSetting('enablePublicSources', !settings.enablePublicSources);
}

async function renderCustomSources() {
    let list = await fetchCustomSources();

    // 判断当前状态：是否由于权限被拦截
    // list === null 表示后端返回了 403
    // 或者前端认为应该拦截：开启了公开限制 && 非登录用户 && 非管理员
    const isAdmin = !!localStorage.getItem('lx_admin_password');
    const isUser = !!userToken;
    const isPublicRestrictionEnabled = !!window.lx_config?.['user.enablePublicRestriction'];
    const isPublicRestrictionActive = isPublicRestrictionEnabled && !isUser && !isAdmin;

    // 如果 list 为 null（后端拦截）或者前端计算出受限，则启用锁定展示
    const shouldShowHidden = (list === null) || isPublicRestrictionActive;

    // Filter based on setting (if list is successfully fetched)
    if (list && settings.enablePublicSources === false) {
        list = list.filter(item => item.owner !== 'open');
    }

    // 缓存当前最新的源列表，供编辑模态框等快速查询
    window._currentCustomSourcesList = list || [];

    updateSourceScopeUI();

    // 控制模态框头部的工具栏显示/隐藏
    const toolbar = document.getElementById('custom-source-toolbar');
    if (toolbar) {
        // 权限判定：如果是公开访问受限模式，且当前非管理员且非登录用户，则隐藏上传/导入工具栏
        const canManageGlobal = isAdmin || isUser || !isPublicRestrictionEnabled;
        toolbar.classList.toggle('hidden', shouldShowHidden || !canManageGlobal);
    }

    // 渲染目标容器 ID 列表：模态框内 & 设置界面内
    const targetIds = ['custom-sources-list', 'settings-custom-sources-list'];

    targetIds.forEach(containerId => {
        const container = document.getElementById(containerId);
        if (!container) return;

        // 如果开启了公开限制且未通过验证，则显示锁定提示
        if (shouldShowHidden) {
            container.innerHTML = `
                <div class="flex flex-col items-center justify-center p-8 t-text-muted">
                    <div class="w-16 h-16 bg-emerald-50 dark:bg-emerald-500/10 rounded-2xl flex items-center justify-center mb-4">
                        <i class="fas fa-lock text-3xl text-emerald-500/50"></i>
                    </div>
                    <p class="text-base font-bold t-text-main mb-2">列表内容已隐藏</p>
                    <p class="text-xs text-center max-w-[240px] leading-relaxed">当前系统已开启公开访问限制，请登录管理员账号后再管理或查看自定义源列表。</p>
                    <button onclick="handleAdminLogin()" class="mt-6 px-6 py-2.5 bg-emerald-500 text-white rounded-xl text-sm font-bold shadow-lg shadow-emerald-500/20 hover:bg-emerald-600 transition-all active:scale-95">前往登录</button>
                </div>
            `;
            return;
        }

        // 空状态
        if (!list || list.length === 0) {
            container.innerHTML = `
                <div class="flex flex-col items-center justify-center p-6 t-text-muted">
                    <i class="fas fa-box-open text-3xl mb-3 opacity-30"></i>
                    <p class="text-sm">暂无自定义源</p>
                    ${containerId === 'custom-sources-list' ?
                    `<button onclick="document.getElementById('script-file').click()" class="mt-3 text-emerald-600 hover:text-emerald-700 text-sm font-medium">即刻上传</button>`
                    : ''}
                </div>
            `;
            return;
        }

        container.innerHTML = '';

        list.forEach((source, index) => {
            const div = document.createElement('div');
            // 设置界面使用稍紧凑的样式，模态框使用标准样式 (这里为了统一先用一样的，微调边距)
            div.className = `t-bg-panel p-3 md:p-4 rounded-xl border t-border-main shadow-sm hover:shadow-md transition-all mb-2.5 md:mb-3 relative group flex items-start source-item`;
            div.dataset.id = source.id;
            div.dataset.enabled = source.enabled;
            div.dataset.index = index;

            // 格式化支持的源 (标识出已禁用的平台)
            let supportedBadges = '';
            const disabledSources = Array.isArray(source.disabledSources) ? source.disabledSources : [];
            if (source.supportedSources && source.supportedSources.length > 0) {
                const sourceMap = {
                    'kg': { name: '酷狗', color: 't-badge-blue' },
                    'kw': { name: '酷我', color: 't-badge-yellow' },
                    'tx': { name: 'QQ', color: 't-badge-green' },
                    'wy': { name: '网易', color: 't-badge-red' },
                    'mg': { name: '咪咕', color: 't-badge-pink' }
                };

                supportedBadges = `<div class="flex flex-wrap gap-1 md:gap-1.5 mt-1.5 md:mt-2">
                ${source.supportedSources.map(s => {
                    const info = sourceMap[s] || { name: s, color: 't-badge-gray' };
                    const isPlatformDisabled = disabledSources.includes(s);
                    if (isPlatformDisabled) {
                        return `<span class="px-1.5 py-0.5 rounded-md text-[9px] md:text-[10px] font-medium transition-colors border border-transparent bg-gray-100 text-gray-400 dark:bg-neutral-800 dark:text-neutral-500 opacity-50 line-through whitespace-nowrap cursor-help" title="${info.name} (在此音源中已关闭)">${info.name}</span>`;
                    }
                    return `<span class="px-1.5 py-0.5 rounded-md text-[9px] md:text-[10px] font-medium transition-colors border border-transparent ${info.color} whitespace-nowrap">${info.name}</span>`;
                }).join('')}
            </div>`;
            } else {
                supportedBadges = `<div class="mt-1.5 md:mt-2 text-[10px] t-text-muted italic">未知支持源</div>`;
            }

            const size = source.size && !isNaN(source.size) ? (source.size / 1024).toFixed(1) + ' KB' : '未知大小';
            let date = '未知日期';
            try {
                if (source.uploadTime) date = new Date(source.uploadTime).toLocaleDateString();
            } catch (e) { }

            /* Status Badge Logic */
            let statusBadge = '';
            let errorMsg = '';
            let updateAlertBanner = '';

            const isBatchContainer = window._sourceBatchMode === containerId;

            if (source.updateAlert && (source.updateAlert.log || source.updateAlert.updateUrl)) {
                const alertLog = source.updateAlert.log || '发现新版本，建议及时更新';
                const alertUrl = source.updateAlert.updateUrl || '';

                let actionButtons = '';
                if (alertUrl) {
                    const encodedUrl = encodeURIComponent(alertUrl);
                    const encodedId = encodeURIComponent(source.id);
                    actionButtons = `
                    <div class="flex items-center gap-1 shrink-0 ml-1">
                        <button type="button"
                                ${isBatchContainer ? 'disabled' : `onclick="event.stopPropagation(); updateCustomSource(decodeURIComponent('${encodedId}'), decodeURIComponent('${encodedUrl}'))"`}
                                class="inline-flex items-center gap-1 text-[9px] md:text-[10px] bg-amber-500 hover:bg-amber-600 active:scale-95 text-white px-2 py-0.5 rounded font-bold shrink-0 whitespace-nowrap shadow-sm transition-all ${isBatchContainer ? 'opacity-50 cursor-not-allowed pointer-events-none' : 'cursor-pointer'}"
                                title="自动下载验证并更新脚本">
                            <i class="fas fa-sync-alt text-[8px]"></i>更新
                        </button>
                        <button type="button"
                                ${isBatchContainer ? 'disabled' : `onclick="event.stopPropagation(); window.open(decodeURIComponent('${encodedUrl}'), '_blank')"`}
                                class="inline-flex items-center gap-1 text-[9px] md:text-[10px] bg-amber-100 hover:bg-amber-200 dark:bg-amber-800/40 dark:hover:bg-amber-800/60 text-amber-800 dark:text-amber-200 active:scale-95 px-2 py-0.5 rounded font-bold shrink-0 whitespace-nowrap border border-amber-300 dark:border-amber-700/60 transition-all ${isBatchContainer ? 'opacity-50 cursor-not-allowed pointer-events-none' : 'cursor-pointer'}"
                                title="前往外部页面/下载地址">
                            前往<i class="fas fa-external-link-alt text-[8px] opacity-70"></i>
                        </button>
                    </div>`;
                }

                updateAlertBanner = `
                <div class="mt-1.5 p-1.5 md:p-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700/40 text-amber-700 dark:text-amber-300 text-[10px] md:text-[11px] flex items-center justify-between gap-1.5">
                    <div class="flex items-center gap-1.5 min-w-0 flex-1">
                        <i class="fas fa-bell text-amber-500 shrink-0"></i>
                        ${createMarqueeHtml(alertLog, "font-medium text-[10px] md:text-[11px]")}
                    </div>
                    ${actionButtons}
                </div>`;
            }

            if (source.enabled) {
                if (source.status === 'success') {
                    statusBadge = `<span class="text-[9px] md:text-[10px] bg-emerald-50 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400 dark:border-emerald-500/30 px-1.5 py-0.5 rounded-full border border-emerald-100 flex items-center gap-1 transition-colors whitespace-nowrap"><i class="fas fa-check-circle"></i>正常</span>`;
                } else if (source.status === 'failed') {
                    statusBadge = `<span class="text-[9px] md:text-[10px] bg-red-50 text-red-600 dark:bg-red-500/20 dark:text-red-400 dark:border-red-500/30 px-1.5 py-0.5 rounded-full border border-red-100 flex items-center gap-1 cursor-help transition-colors whitespace-nowrap" title="${source.error || '加载失败'}"><i class="fas fa-times-circle"></i>失败</span>`;
                    if (!source.updateAlert) {
                        errorMsg = `<div class="text-[9px] md:text-[10px] text-red-500 dark:text-red-400 mt-1 flex items-start gap-1 p-1.5 bg-red-50 dark:bg-red-900/20 rounded transition-colors"><i class="fas fa-info-circle mt-0.5 flex-shrink-0"></i><span class="break-all">${source.error || '未知错误'}</span></div>`;
                    }
                } else {
                    statusBadge = `<span class="text-[9px] md:text-[10px] bg-blue-50 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400 dark:border-blue-500/30 px-1.5 py-0.5 rounded-full border border-blue-100 flex items-center gap-1 transition-colors whitespace-nowrap"><i class="fas fa-circle-notch fa-spin"></i>加载...</span>`;
                }
            }

            const ownerTag = (source.owner && source.owner !== 'open') ?
                `<span class="px-1.5 md:px-2 py-0.5 rounded-md text-[9px] md:text-[10px] font-bold bg-purple-50 text-purple-600 dark:bg-purple-900/30 dark:text-purple-300 whitespace-nowrap">${source.owner}</span>` :
                `<span class="px-1.5 md:px-2 py-0.5 rounded-md text-[9px] md:text-[10px] font-bold bg-blue-50 text-blue-500 whitespace-nowrap">公开</span>`;

            const vmTag = source.allowUnsafeVM ?
                `<span class="px-1.5 md:px-2 py-0.5 rounded-md text-[9px] md:text-[10px] font-bold bg-red-50 text-red-500 border border-red-100 dark:bg-red-500/20 dark:text-red-400 dark:border-red-500/30 whitespace-nowrap">VM</span>` : '';

            // 权限判断：管理员有所有权限；登录用户对公开源只有查看使用（Toggle）权限，无法刷新或删除
            const isPublic = source.owner === 'open';
            const canManageSource = isAdmin || (!isPublic && isUser);

            div.innerHTML = `
            ${isBatchContainer ? `
            <div class="flex items-center self-stretch pr-2 md:pr-4 -ml-1 md:-ml-2 touch-none" onclick="toggleSourceBatchSelect('${source.id}', '${containerId}')">
                <div class="w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all cursor-pointer
                    ${window._sourceBatchSelected?.has(source.id)
                        ? 'bg-blue-500 border-blue-500 text-white'
                        : 'border-gray-300 dark:border-neutral-600 t-bg-panel hover:border-blue-400'}"
                    id="source-batch-check-${containerId}-${source.id}">
                    ${window._sourceBatchSelected?.has(source.id) ? '<i class="fas fa-check text-[10px]"></i>' : ''}
                </div>
            </div>` : `
            <div class="flex items-center self-stretch cursor-grab custom-source-handle t-text-muted hover:text-emerald-500 pr-2 md:pr-4 -ml-1 md:-ml-2 transition-all active:scale-110 touch-none" title="拖拽排序">
                <i class="fas fa-grip-vertical text-base md:text-lg"></i>
            </div>`}
            <div class="flex justify-between items-start flex-1 min-w-0">
                <div class="flex-1 pr-2 md:pr-4 min-w-0">
                    <div class="flex flex-wrap items-center gap-1.5 md:gap-2 mb-1">
                        <i class="fas fa-file-code text-emerald-500 flex-shrink-0 text-xs md:text-sm"></i>
                         ${createMarqueeHtml(source.name, "font-bold t-text-main text-xs md:text-sm")}
                        ${ownerTag}
                        ${vmTag}
                    </div>
                    ${errorMsg}
                    <div class="flex flex-wrap items-center text-[10px] t-text-muted gap-x-2.5 md:gap-x-3 gap-y-1 mt-1 md:mt-1.5">
                        <span class="flex items-center whitespace-nowrap max-w-[110px] sm:max-w-[160px] md:max-w-none truncate" title="${source.author || '未知'}"><i class="fas fa-user mr-1 opacity-70 shrink-0"></i><span class="truncate">${source.author || '未知'}</span></span>
                        <span class="flex items-center whitespace-nowrap"><i class="far fa-hdd mr-1 opacity-70 shrink-0"></i>${size}</span>
                        <span class="t-bg-main t-text-muted px-1.5 py-0.5 rounded-lg shrink-0 transition-colors font-mono pointer-events-none border t-border-main text-[9px] md:text-[10px] whitespace-nowrap">${source.version ? (/^v/i.test(source.version) ? source.version : 'v' + source.version) : '未知'}</span>
                        ${statusBadge}
                    </div>
                    ${updateAlertBanner}
                    ${supportedBadges}
                </div>
                
                <div class="flex flex-col items-end gap-1.5 md:gap-2 shrink-0">
                    <button onclick="${isBatchContainer ? '' : `toggleSource('${source.id}', ${source.enabled})`}" 
                            class="px-2 md:px-3 py-1 rounded-lg text-[11px] md:text-xs font-medium transition-colors whitespace-nowrap w-16 md:w-20 flex justify-center items-center ${source.enabled
                    ? (source.status === 'failed'
                        ? (isBatchContainer ? 'bg-red-100/50 text-red-400 dark:bg-red-500/10 dark:text-red-600 opacity-50 cursor-not-allowed' : 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-400 hover:bg-red-200 dark:hover:bg-red-500/30')
                        : (isBatchContainer ? 'bg-emerald-100/50 text-emerald-500/60 dark:bg-emerald-500/10 dark:text-emerald-600/60 opacity-60 cursor-not-allowed' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400 hover:bg-emerald-200 dark:hover:bg-emerald-500/30'))
                    : (isBatchContainer ? 't-bg-track/50 t-text-muted opacity-40 cursor-not-allowed' : 't-bg-track t-text-muted hover:t-bg-item-hover')} ${isBatchContainer ? 'pointer-events-none select-none' : ''}">
                        ${source.enabled ? '已启用' : '已禁用'}
                    </button>
                    
                    <div class="flex items-center gap-1">
                        ${source.enabled && source.status === 'failed' && canManageSource ? `
                        <button ${isBatchContainer ? 'disabled' : `onclick="reloadSource('${source.id}')"`}
                                class="p-1 md:p-1.5 ${isBatchContainer ? 'text-gray-300 dark:text-neutral-700 cursor-not-allowed' : 'text-blue-500 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-900/40'} rounded-lg transition-colors"
                                title="${isBatchContainer ? '' : '尝试重新加载'}">
                            <i class="fas fa-sync-alt text-xs md:text-sm"></i>
                        </button>` : ''}

                        <button ${isBatchContainer ? 'disabled' : `data-id="${encodeURIComponent(source.id)}" onclick="openEditSourceModal(decodeURIComponent(this.dataset.id))"`}
                                class="p-1 md:p-1.5 ${isBatchContainer ? 'text-gray-300 dark:text-neutral-700 cursor-not-allowed' : 't-text-muted hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-900/40'} rounded-lg transition-colors"
                                title="${isBatchContainer ? '' : '编辑音源平台'}">
                            <i class="fas fa-edit text-xs md:text-sm"></i>
                        </button>
                        
                        ${canManageSource ? `
                        <button ${isBatchContainer ? 'disabled' : `onclick="deleteSource('${source.id}')"`}
                                class="p-1 md:p-1.5 ${isBatchContainer ? 'text-gray-300 dark:text-neutral-700 cursor-not-allowed' : 't-text-muted hover:text-red-500 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/40'} rounded-lg transition-colors"
                                title="${isBatchContainer ? '' : '删除'}">
                            <i class="fas fa-trash-alt text-xs md:text-sm"></i>
                        </button>` : ''}
                    </div>
                </div>
            </div>
        `;
            container.appendChild(div);
        });

        // Add Sortable for both the modal list and the settings panel list
        const isSortableContainer = (containerId === 'custom-sources-list' || containerId === 'settings-custom-sources-list') && typeof Sortable !== 'undefined';
        if (isSortableContainer && window._sourceBatchMode !== containerId) {
            try {
                const oldSortable = Sortable.get(container);
                if (oldSortable) oldSortable.destroy();
            } catch (e) { }

            Sortable.create(container, {
                animation: 200,
                handle: '.custom-source-handle',
                ghostClass: 'sortable-ghost-solid',
                chosenClass: 'sortable-chosen-item',
                dragClass: 'sortable-drag-item',
                forceFallback: true,
                delay: 200,
                delayOnTouchOnly: true,
                onEnd: async function (evt) {
                    // 防止两个容器同时触发 onEnd 导致重复请求
                    if (window._reorderLock) return;
                    window._reorderLock = true;
                    setTimeout(() => { window._reorderLock = false; }, 500);

                    // DOM 已由 SortableJS 更新，直接读取新顺序
                    const items = Array.from(container.querySelectorAll('.source-item'));
                    const finalOrderIds = items.map(el => el.dataset.id);

                    // 同步另一个容器的 DOM 顺序（保持两者一致）
                    const otherId = containerId === 'custom-sources-list' ? 'settings-custom-sources-list' : 'custom-sources-list';
                    const otherContainer = document.getElementById(otherId);
                    if (otherContainer) {
                        finalOrderIds.forEach(id => {
                            const el = otherContainer.querySelector(`.source-item[data-id="${id}"]`);
                            if (el) otherContainer.appendChild(el);
                        });
                    }

                    try {
                        const username = currentListData?.username || 'default';
                        const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
                        const adminPass = localStorage.getItem('lx_admin_password');
                        if (adminPass) headers['x-frontend-auth'] = adminPass;

                        const response = await fetch('/api/custom-source/reorder', {
                            method: 'POST',
                            headers: headers,
                            body: JSON.stringify({ username, sourceIds: finalOrderIds })
                        });

                        if (response.status === 403) {
                            showError('权限限制：保存排序需要管理员身份。');
                            const authorized = await handleAdminAuth('保存排序需要管理员身份');
                            if (authorized) renderCustomSources();
                            else renderCustomSources();
                            return;
                        }
                        if (!response.ok) throw new Error('Reorder failed');
                        // 成功：DOM 已是正确顺序，无需重新拉取
                        showInfo('排序已保存');
                    } catch (error) {
                        console.error('Reorder error:', error);
                        showError('保存排序失败，已还原');
                        renderCustomSources();
                    }
                }
            });
        }
    });

    if (typeof applyMarqueeChecks === 'function') {
        applyMarqueeChecks();
    }
}

// 重新加载源 (强制重新启用)
async function reloadSource(sourceId) {
    try {
        const username = currentListData?.username || 'default';
        const adminPass = localStorage.getItem('lx_admin_password');
        const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        if (adminPass) headers['x-frontend-auth'] = adminPass;

        const response = await fetch('/api/custom-source/toggle', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({ username, sourceId, enabled: true }) // Force enable triggers reload
        });

        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        showInfo('正在重新加载...');
        // Wait a bit for server to process
        setTimeout(() => {
            renderCustomSources();
        }, 1000);

    } catch (error) {
        console.error('Reload failed:', error);
        showError(`重载请求失败: ${error.message}`);
    }
}

// 切换状态
async function toggleSource(sourceId, currentEnabled, allowUnsafeVM = false) {
    try {
        const username = currentListData?.username || 'default';
        const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        const adminPass = localStorage.getItem('lx_admin_password');
        if (adminPass) headers['x-frontend-auth'] = adminPass;

        const response = await fetch('/api/custom-source/toggle', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({ username, sourceId, enabled: !currentEnabled, allowUnsafeVM }) // Send new state
        });

        if (response.status === 403) {
            const data = await response.json();
            showError(data.error || '权限限制：需要管理员身份。');
            const authorized = await handleAdminAuth('修改自定义源状态需要管理员权限');
            if (authorized) return await toggleSource(sourceId, currentEnabled, allowUnsafeVM);
            return;
        }

        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const result = await response.json();

        if (result.disabledVM) {
            showError(result.message || '已禁用VM');
            return;
        }

        // 处理 REQUIRE_UNSAFE_VM
        if (result.requireUnsafe) {
            const confirmed = await showSelect('安全风险确认', result.message || '该脚本需要原生 VM 模式运行，可能存在安全风险，是否继续？', { danger: true, confirmText: '依然启用' });
            if (confirmed) {
                return await toggleSource(sourceId, currentEnabled, true);
            } else {
                return;
            }
        }

        // 刷新列表
        await renderCustomSources();
        showSuccess(currentEnabled ? '已禁用' : '已启用');
    } catch (error) {
        console.error('[CustomSource] 切换状态失败:', error);
        showError(`操作失败: ${error.message}`);
    }
}

// 删除源
async function deleteSource(sourceId) {
    if (!(await showSelect('删除自定义源', '确定要删除这个自定义源吗？', { danger: true }))) return;

    try {
        const username = currentListData?.username || 'default';
        const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        const adminPass = localStorage.getItem('lx_admin_password');
        if (adminPass) headers['x-frontend-auth'] = adminPass;

        const response = await fetch('/api/custom-source/delete', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({ username, sourceId })
        });

        if (response.status === 403) {
            const data = await response.json();
            showError(data.error || '权限限制：需要管理员身份。');
            const authorized = await handleAdminAuth('删除自定义源需要管理员权限');
            if (authorized) return await deleteSource(sourceId);
            return;
        }

        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        showSuccess('已删除');
        await renderCustomSources();
    } catch (error) {
        console.error('[CustomSource] 删除失败:', error);
        showError(`删除失败: ${error.message}`);
    }
}

// ========================================
// Source Batch Mode
// ========================================

// containerId: 'modal' | 'settings'
// maps to actual DOM list IDs
const SOURCE_BATCH_CONTAINER_MAP = {
    modal: 'custom-sources-list',
    settings: 'settings-custom-sources-list'
};

window._sourceBatchMode = null;   // which containerId is in batch mode
window._sourceBatchSelected = new Set();

function enterSourceBatchMode(scope) {
    window._sourceBatchMode = SOURCE_BATCH_CONTAINER_MAP[scope];
    window._sourceBatchSelected = new Set();
    // Show the batch bar and hide entry button
    const bar = document.getElementById(scope === 'modal' ? 'modal-source-batch-bar' : 'settings-source-batch-bar');
    if (bar) bar.classList.remove('hidden');
    const entryBtn = document.getElementById(scope === 'modal' ? 'btn-modal-source-batch' : 'btn-settings-source-batch');
    if (entryBtn) entryBtn.classList.add('hidden');
    // Disable sortable and re-render to show checkboxes
    const container = document.getElementById(window._sourceBatchMode);
    if (container && typeof Sortable !== 'undefined') {
        try { const s = Sortable.get(container); if (s) s.option('disabled', true); } catch (e) { }
    }
    renderCustomSources();
    updateSourceBatchCount(scope);
}

function exitSourceBatchMode(scope) {
    window._sourceBatchMode = null;
    window._sourceBatchSelected = new Set();
    const bar = document.getElementById(scope === 'modal' ? 'modal-source-batch-bar' : 'settings-source-batch-bar');
    if (bar) bar.classList.add('hidden');
    const entryBtn = document.getElementById(scope === 'modal' ? 'btn-modal-source-batch' : 'btn-settings-source-batch');
    if (entryBtn) entryBtn.classList.remove('hidden');
    // Re-enable sortable
    const containerId = SOURCE_BATCH_CONTAINER_MAP[scope];
    const container = document.getElementById(containerId);
    if (container && typeof Sortable !== 'undefined') {
        try { const s = Sortable.get(container); if (s) s.option('disabled', false); } catch (e) { }
    }
    renderCustomSources();
}

function toggleSourceBatchSelect(sourceId, containerId) {
    if (!window._sourceBatchSelected) window._sourceBatchSelected = new Set();
    if (window._sourceBatchSelected.has(sourceId)) {
        window._sourceBatchSelected.delete(sourceId);
    } else {
        window._sourceBatchSelected.add(sourceId);
    }
    // Update checkbox UI in both containers (they share same selected set)
    ['modal', 'settings'].forEach(scope => {
        const cid = SOURCE_BATCH_CONTAINER_MAP[scope];
        const checkEl = document.getElementById(`source-batch-check-${cid}-${sourceId}`);
        if (checkEl) {
            const isChecked = window._sourceBatchSelected.has(sourceId);
            checkEl.className = `w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all cursor-pointer ${isChecked ? 'bg-blue-500 border-blue-500 text-white' : 'border-gray-300 dark:border-neutral-600 t-bg-panel hover:border-blue-400'
                }`;
            checkEl.innerHTML = isChecked ? '<i class="fas fa-check text-[10px]"></i>' : '';
        }
        updateSourceBatchCount(scope);
    });
}

function selectAllSourceBatch(scope) {
    const list = window._currentCustomSourcesList || [];
    const allSelected = list.every(s => window._sourceBatchSelected.has(s.id));
    if (allSelected) {
        window._sourceBatchSelected.clear();
    } else {
        list.forEach(s => window._sourceBatchSelected.add(s.id));
    }
    renderCustomSources();
    updateSourceBatchCount(scope);
}

function updateSourceBatchCount(scope) {
    const countEl = document.getElementById(scope === 'modal' ? 'modal-source-batch-count' : 'settings-source-batch-count');
    if (countEl) countEl.textContent = window._sourceBatchSelected?.size || 0;
}

async function batchSourceEnable(scope, enable) {
    const selected = [...(window._sourceBatchSelected || [])];
    if (!selected.length) { showInfo('请先选择要操作的源'); return; }
    const label = enable ? '启用' : '禁用';
    if (!(await showSelect(`批量${label}`, `确定要${label} ${selected.length} 个源吗？`, {}))) return;

    const username = currentListData?.username || 'default';
    const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
    const adminPass = localStorage.getItem('lx_admin_password');
    if (adminPass) headers['x-frontend-auth'] = adminPass;

    let successCount = 0;
    for (const sourceId of selected) {
        try {
            const response = await fetch('/api/custom-source/toggle', {
                method: 'POST',
                headers,
                body: JSON.stringify({ username, sourceId, enabled: enable })
            });
            if (response.ok) successCount++;
        } catch (e) { console.error('[BatchSource] toggle error', sourceId, e); }
    }
    showSuccess(`已${label} ${successCount} 个源`);
    exitSourceBatchMode(scope);
}

async function batchSourceDelete(scope) {
    const selected = [...(window._sourceBatchSelected || [])];
    if (!selected.length) { showInfo('请先选择要删除的源'); return; }
    if (!(await showSelect('批量删除', `确定要删除 ${selected.length} 个源吗？此操作不可撤销。`, { danger: true }))) return;

    const username = currentListData?.username || 'default';
    const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
    const adminPass = localStorage.getItem('lx_admin_password');
    if (adminPass) headers['x-frontend-auth'] = adminPass;

    // 从缓存列表找到源名称（用于错误提示）
    const sourceList = window._currentCustomSourcesList || [];
    const sourceNameMap = {};
    sourceList.forEach(s => { sourceNameMap[s.id] = s.name || s.id; });

    let successCount = 0;
    const failedNoPermission = []; // 403 权限不足的源名称
    const failedOther = [];        // 其他错误

    for (const sourceId of selected) {
        try {
            const response = await fetch('/api/custom-source/delete', {
                method: 'POST',
                headers,
                body: JSON.stringify({ username, sourceId })
            });
            if (response.ok) {
                successCount++;
            } else if (response.status === 403) {
                failedNoPermission.push(sourceNameMap[sourceId] || sourceId);
            } else {
                failedOther.push(sourceNameMap[sourceId] || sourceId);
            }
        } catch (e) {
            console.error('[BatchSource] delete error', sourceId, e);
            failedOther.push(sourceNameMap[sourceId] || sourceId);
        }
    }

    // 组合提示
    const allFailed = successCount === 0;
    const hasPermFail = failedNoPermission.length > 0;
    const hasOtherFail = failedOther.length > 0;

    if (allFailed && hasPermFail && !hasOtherFail) {
        // 全部是权限问题
        showError(`无权限删除：${failedNoPermission.join('、')}（公开源需要管理员权限）`);
    } else if (allFailed && !hasPermFail && hasOtherFail) {
        showError(`删除失败：${failedOther.join('、')}`);
    } else if (allFailed) {
        // 混合失败
        let msg = '全部删除失败。';
        if (hasPermFail) msg += ` 无权限：${failedNoPermission.join('、')}。`;
        if (hasOtherFail) msg += ` 其他错误：${failedOther.join('、')}。`;
        showError(msg);
    } else if (hasPermFail || hasOtherFail) {
        // 部分成功
        let msg = `已删除 ${successCount} 个源。`;
        if (hasPermFail) msg += ` 无对应权限：${failedNoPermission.join('、')}。`;
        if (hasOtherFail) msg += ` 删除失败：${failedOther.join('、')}。`;
        showError(msg);
    } else {
        showSuccess(`已删除 ${successCount} 个源`);
    }

    exitSourceBatchMode(scope);
}

// 模态框控制
function openCustomSourceModal() {
    const modal = document.getElementById('custom-source-modal');
    const content = document.getElementById('custom-source-modal-content');
    if (modal) modal.classList.remove('hidden');

    // 渲染列表
    renderCustomSources();

    setTimeout(() => {
        if (content) {
            content.classList.remove('scale-95', 'opacity-0');
            content.classList.add('scale-100', 'opacity-100');
        }
    }, 10);
}

function closeCustomSourceModal() {
    const modal = document.getElementById('custom-source-modal');
    const content = document.getElementById('custom-source-modal-content');

    if (content) {
        content.classList.remove('scale-100', 'opacity-100');
        content.classList.add('scale-95', 'opacity-0');
    }

    setTimeout(() => {
        if (modal) modal.classList.add('hidden');
    }, 300);
}

// ========================================
// Edit Custom Source Platforms Modal
// ========================================

window._editingSource = null;

function openEditSourceModal(sourceId) {
    const list = window._currentCustomSourcesList || [];
    let source = list.find(s => s.id === sourceId);
    if (!source) {
        // 尝试解码匹配
        try {
            const decoded = decodeURIComponent(sourceId);
            source = list.find(s => s.id === decoded || decodeURIComponent(s.id) === decoded);
        } catch (e) { }
    }

    if (!source) {
        showError('未找到指定的音源信息');
        return;
    }

    window._editingSource = source;

    const modal = document.getElementById('edit-source-modal');
    const content = document.getElementById('edit-source-modal-content');
    const nameEl = document.getElementById('edit-source-modal-name');
    const versionEl = document.getElementById('edit-source-modal-version');
    const listContainer = document.getElementById('edit-source-platform-list');

    if (!modal || !content || !listContainer) return;

    nameEl.textContent = source.name || source.id;
    nameEl.title = source.name || source.id;
    versionEl.textContent = source.version ? (/^v/i.test(source.version) ? source.version : 'v' + source.version) : 'v1.0';

    const sourceMap = {
        'kg': { name: '酷狗音乐', icon: 'fas fa-dog', color: 'text-blue-500 bg-blue-50 dark:bg-blue-900/30' },
        'kw': { name: '酷我音乐', icon: 'fas fa-music', color: 'text-amber-500 bg-amber-50 dark:bg-amber-900/30' },
        'tx': { name: 'QQ音乐', icon: 'fab fa-qq', color: 'text-emerald-500 bg-emerald-50 dark:bg-emerald-900/30' },
        'wy': { name: '网易云音乐', icon: 'fas fa-cloud', color: 'text-red-500 bg-red-50 dark:bg-red-900/30' },
        'mg': { name: '咪咕音乐', icon: 'fas fa-headphones-alt', color: 'text-pink-500 bg-pink-50 dark:bg-pink-900/30' },
        'local': { name: '本地音乐', icon: 'fas fa-hdd', color: 'text-purple-500 bg-purple-50 dark:bg-purple-900/30' }
    };

    const supportedSources = Array.isArray(source.supportedSources) ? source.supportedSources : [];
    const disabledSources = Array.isArray(source.disabledSources) ? source.disabledSources : [];

    if (supportedSources.length === 0) {
        listContainer.innerHTML = `
            <div class="text-center py-8 t-text-muted text-xs">
                <i class="fas fa-exclamation-circle text-2xl mb-2 opacity-50"></i>
                <p>该脚本未声明支持的平台列表</p>
            </div>
        `;
    } else {
        listContainer.innerHTML = supportedSources.map(platform => {
            const meta = sourceMap[platform] || {
                name: platform.toUpperCase() + ' 平台',
                icon: 'fas fa-compact-disc',
                color: 'text-gray-500 bg-gray-50 dark:bg-neutral-800'
            };
            const isEnabled = !disabledSources.includes(platform);

            return `
                <div class="flex items-center justify-between p-3 rounded-xl border t-border-main t-bg-panel hover:shadow-sm transition-all platform-toggle-item" data-platform="${platform}">
                    <div class="flex items-center gap-3">
                        <div class="w-9 h-9 rounded-xl flex items-center justify-center ${meta.color} flex-shrink-0">
                            <i class="${meta.icon} text-sm"></i>
                        </div>
                        <div>
                            <div class="font-bold text-xs md:text-sm t-text-main flex items-center gap-2">
                                <span>${meta.name}</span>
                                <span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-gray-100 dark:bg-neutral-800 text-gray-500">${platform}</span>
                            </div>
                            <div class="text-[10px] t-text-muted mt-0.5 platform-status-text">
                                ${isEnabled ? '<span class="text-emerald-500 font-medium"><i class="fas fa-check-circle mr-1"></i>允许解析</span>' : '<span class="text-gray-400 font-medium"><i class="fas fa-ban mr-1"></i>已在此源关闭</span>'}
                            </div>
                        </div>
                    </div>
                    <div>
                        <label class="relative inline-flex items-center cursor-pointer select-none">
                            <input type="checkbox" value="${platform}" class="sr-only peer platform-checkbox" ${isEnabled ? 'checked' : ''} onchange="handlePlatformCheckboxChange(this)">
                            <div class="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer dark:bg-neutral-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-emerald-500"></div>
                        </label>
                    </div>
                </div>
            `;
        }).join('');
    }

    modal.classList.remove('hidden');
    setTimeout(() => {
        content.classList.remove('scale-95', 'opacity-0');
        content.classList.add('scale-100', 'opacity-100');
    }, 10);
}

function handlePlatformCheckboxChange(checkbox) {
    const item = checkbox.closest('.platform-toggle-item');
    if (!item) return;
    const statusText = item.querySelector('.platform-status-text');
    if (statusText) {
        statusText.innerHTML = checkbox.checked
            ? '<span class="text-emerald-500 font-medium"><i class="fas fa-check-circle mr-1"></i>允许解析</span>'
            : '<span class="text-gray-400 font-medium"><i class="fas fa-ban mr-1"></i>已在此源关闭</span>';
    }
}

function toggleAllEditPlatforms(enableAll) {
    const checkboxes = document.querySelectorAll('#edit-source-platform-list .platform-checkbox');
    checkboxes.forEach(cb => {
        cb.checked = enableAll;
        handlePlatformCheckboxChange(cb);
    });
}

function closeEditSourceModal() {
    const modal = document.getElementById('edit-source-modal');
    const content = document.getElementById('edit-source-modal-content');
    if (content) {
        content.classList.remove('scale-100', 'opacity-100');
        content.classList.add('scale-95', 'opacity-0');
    }
    setTimeout(() => {
        if (modal) modal.classList.add('hidden');
        window._editingSource = null;
    }, 250);
}

async function saveEditSourcePlatforms() {
    if (!window._editingSource) return;

    const source = window._editingSource;
    const saveBtn = document.getElementById('edit-source-save-btn');
    const originalHtml = saveBtn ? saveBtn.innerHTML : '';

    try {
        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i><span>保存中...</span>';
        }

        const checkboxes = Array.from(document.querySelectorAll('#edit-source-platform-list .platform-checkbox'));
        // 收集被关闭的平台
        const disabledSources = checkboxes.filter(cb => !cb.checked).map(cb => cb.value);

        const username = currentListData?.username || 'default';
        const headers = { 'Content-Type': 'application/json', ...getUserAuthHeaders() };
        const adminPass = localStorage.getItem('lx_admin_password');
        if (adminPass) headers['x-frontend-auth'] = adminPass;

        const response = await fetch('/api/custom-source/update-platforms', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
                username,
                id: source.id,
                disabledSources
            })
        });

        if (response.status === 403) {
            const errData = await response.json();
            showError(errData.error || '权限不足：修改平台配置需要管理员身份');
            const authorized = await handleAdminAuth('修改自定义源平台配置需要管理员身份');
            if (authorized) {
                return await saveEditSourcePlatforms();
            }
            return;
        }

        if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            throw new Error(errData.error || `HTTP ${response.status}`);
        }

        // 更新本地对象
        source.disabledSources = disabledSources;
        showSuccess('已更新平台配置');
        closeEditSourceModal();

        // 重新渲染音源列表以更新徽章
        await renderCustomSources();
    } catch (error) {
        console.error('[CustomSource] 保存平台配置失败:', error);
        showError(`保存失败: ${error.message}`);
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.innerHTML = originalHtml;
        }
    }
}

// 绑定模态框背景点击关闭
const editSourceModalEl = document.getElementById('edit-source-modal');
if (editSourceModalEl) {
    editSourceModalEl.addEventListener('click', (e) => {
        if (e.target === e.currentTarget) {
            closeEditSourceModal();
        }
    });
}

window.openEditSourceModal = openEditSourceModal;
window.closeEditSourceModal = closeEditSourceModal;
window.toggleAllEditPlatforms = toggleAllEditPlatforms;
window.saveEditSourcePlatforms = saveEditSourcePlatforms;
window.handlePlatformCheckboxChange = handlePlatformCheckboxChange;


// ========================================
// Playlist Add Modal (Collections)
// ========================================


// Helper to render the grid (can be called from anywhere)
function renderPlaylistAddGrid() {
    const isBatch = !!window.batchCollectSongs;
    const songs = isBatch ? window.batchCollectSongs : [window.playlistAddTargetSong || currentPlayingSong];
    const firstSong = songs[0];
    if (!firstSong) return;

    const listContainer = document.getElementById('playlist-add-list');
    if (!listContainer) return;

    // Single song mode: calculate inclusion status
    let targetId = null;
    if (!isBatch) {
        const cleanedSong = cleanSongData(firstSong);
        targetId = cleanedSong.id;
    }

    listContainer.innerHTML = '';

    // Helper to create grid item
    const createGridItem = (listId, listName, count, isIncluded) => {
        const btn = document.createElement('button');
        // Base styles
        let className = "relative h-14 rounded-lg text-sm font-bold transition-all duration-200 flex items-center justify-center gap-1 shadow-sm overflow-hidden ";

        // Active/Inactive styles (Highlight only in single-song mode)
        if (!isBatch && isIncluded) {
            className += "bg-red-500 text-white shadow-md scale-[1.02] ring-2 ring-red-200 dark:ring-red-500/40";
        } else {
            className += "bg-emerald-50 dark:bg-emerald-500/15 text-emerald-500 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 hover:shadow";
        }

        btn.className = className;
        btn.onclick = () => handleTogglePlaylist(listId, btn); // Use handler wrapper

        btn.innerHTML = `
            <span class="truncate max-w-[80%]">${listName}</span>
            ${(!isBatch && isIncluded) ? '<i class="fas fa-check text-xs ml-1 opacity-80"></i>' : ''}
        `;
        return btn;
    };

    const activeListData = isUserLoggedIn() ? (window.myPersonalListData || currentListData) : currentListData;

    // 1. My Love
    const defaultList = activeListData.defaultList || [];
    listContainer.appendChild(createGridItem('default', '默认列表', defaultList.length, !isBatch && targetId && defaultList.some(s => s.id === targetId)));
    const loveList = activeListData.loveList || [];
    const isLoved = !isBatch && targetId && loveList.some(s => s.id === targetId);
    listContainer.appendChild(createGridItem('love', '我的喜爱', loveList.length, isLoved));

    // 2. User Lists
    if (activeListData.userList) {
        activeListData.userList.forEach(list => {
            const isIncluded = !isBatch && targetId && list.list.some(s => s.id === targetId);
            listContainer.appendChild(createGridItem(list.id, list.name, list.list.length, isIncluded));
        });
    }

    // 3. Create New List Dash Box
    const createNewBtn = document.createElement('button');
    createNewBtn.className = "h-14 rounded-lg text-xs font-bold border-2 border-dashed border-gray-300 dark:border-gray-600 text-gray-500 hover:text-emerald-500 hover:border-emerald-400 transition-all flex items-center justify-center gap-2 t-bg-main/20 hover:t-bg-main/50 shadow-sm";
    createNewBtn.innerHTML = `
        <i class="fas fa-plus"></i> 新建歌单
    `;
    createNewBtn.onclick = () => {
        handleCreateList();
    };
    listContainer.appendChild(createNewBtn);
}

function hasPlaylistData(data) {
    return !!data && Array.isArray(data.loveList) && Array.isArray(data.userList) &&
        data.userList.every(list => list && Array.isArray(list.list));
}

async function ensurePlaylistDataAvailable() {
    const getActiveData = () => isUserLoggedIn()
        ? (window.myPersonalListData || currentListData)
        : currentListData;

    let activeListData = getActiveData();
    if (hasPlaylistData(activeListData)) return activeListData;

    if (window.SyncManager?.client && typeof refreshUserListData === 'function') {
        await refreshUserListData();
        activeListData = getActiveData();
    }
    return hasPlaylistData(activeListData) ? activeListData : null;
}

async function openPlaylistAddModal(batchSongs = null) {
    const activeListData = await ensurePlaylistDataAvailable();
    if (!activeListData) {
        showError('未找到可用歌单，请先登录或创建歌单');
        return;
    }

    // 本地歌曲必须先关联真实平台 ID，避免把文件名回退 ID 同步到其他客户端。
    const isUnboundLocalSong = (song) => {
        if (!song?.isLocal && !song?._localLibraryItem) return false;
        return !window.LocalMusicManager?.isPlaylistCollectable(song);
    };

    if (Array.isArray(batchSongs)) {
        const collectableSongs = batchSongs.filter(song => !isUnboundLocalSong(song));
        const unavailableCount = batchSongs.length - collectableSongs.length;
        if (collectableSongs.length === 0) {
            showError('歌曲不在曲库中，无法收藏到歌单。请先使用“手动关联”绑定平台歌曲 ID。');
            window.batchCollectSongs = null;
            window.playlistAddTargetSong = null;
            return;
        }
        if (unavailableCount > 0) {
            showInfo(`已跳过 ${unavailableCount} 首未绑定平台 ID 的歌曲；歌曲不在曲库中，无法收藏到歌单。`);
        }
        if (collectableSongs.length === 1) {
            window.batchCollectSongs = null;
            window.playlistAddTargetSong = collectableSongs[0];
        } else {
            window.batchCollectSongs = collectableSongs;
            window.playlistAddTargetSong = null;
        }
    } else {
        window.batchCollectSongs = null;
        window.playlistAddTargetSong = null;
        if (isUnboundLocalSong(currentPlayingSong)) {
            showError('歌曲不在曲库中，无法收藏到歌单。请先使用“手动关联”绑定平台歌曲 ID。');
            return;
        }
    }

    const isBatch = !!window.batchCollectSongs;
    const song = isBatch ? window.batchCollectSongs[0] : (window.playlistAddTargetSong || currentPlayingSong);

    if (!song) {
        showError(isBatch ? '无可收藏的歌曲' : '当前没有正在播放的歌曲');
        return;
    }

    const modal = document.getElementById('playlist-add-modal');
    const content = document.getElementById('playlist-add-modal-content');
    const nameLabel = document.getElementById('playlist-add-song-name');

    if (!modal) return;

    // Set Info
    nameLabel.innerText = isBatch ? `已选择 ${window.batchCollectSongs.length} 首歌曲` : song.name;

    // Render List Items
    renderPlaylistAddGrid();

    // Show Modal
    modal.style.zIndex = '10005';
    modal.classList.remove('hidden');
    setTimeout(() => {
        content.classList.remove('scale-95', 'opacity-0');
        content.classList.add('scale-100', 'opacity-100');
    }, 10);
}

function openPlaylistAddModalForSong(index) {
    const song = window.viewingPlaylist?.[index];
    if (!song) {
        showError('未找到要添加的歌曲');
        return;
    }
    openPlaylistAddModal([song]);
}

function openPlaylistAddModalForSongObject(song) {
    if (!song) {
        showError('未找到要添加的歌曲');
        return;
    }
    return openPlaylistAddModal([song]);
}

window.openPlaylistAddModalForSong = openPlaylistAddModalForSong;
window.openPlaylistAddModalForSongObject = openPlaylistAddModalForSongObject;

function closePlaylistAddModal() {
    const modal = document.getElementById('playlist-add-modal');
    const content = document.getElementById('playlist-add-modal-content');

    if (content) {
        content.classList.remove('scale-100', 'opacity-100');
        content.classList.add('scale-95', 'opacity-0');
    }

    setTimeout(() => {
        if (modal) modal.classList.add('hidden');
        window.batchCollectSongs = null;
        window.playlistAddTargetSong = null;
        // Update Player Info to refresh heart icon state
        if (currentPlayingSong) {
            updatePlayerInfo(currentPlayingSong);
        }
    }, 300);
}

// 绑定模态框背景点击
const playlistAddModal = document.getElementById('playlist-add-modal');
if (playlistAddModal) {
    playlistAddModal.addEventListener('click', (e) => {
        if (e.target === e.currentTarget) {
            closePlaylistAddModal();
        }
    });
}


// Helper: Clean song data to match LX.Music.MusicInfoOnline interface
function cleanSongData(song) {
    if (!song) return null;

    // Ensure meta exists, defaulting to empty object if missing
    const sourceMeta = song.meta || {};

    // 1. Resolve Song ID (songId or songmid or id)
    // Different sources/APIs place the ID in different spots
    let songId = sourceMeta.songId || song.songId || song.songmid || song.id;

    // [Fix] 针对 QQ 音乐 (tx)，强制使用 songmid 作为主 ID，避免使用数字 ID
    if (song.source === 'tx' && (song.songmid || sourceMeta.songmid)) {
        songId = song.songmid || sourceMeta.songmid;
    }

    // 2. Resolve Album Name
    let albumName = sourceMeta.albumName || song.albumName || song.album?.name || '';

    // 3. Resolve Pic URL
    let picUrl = sourceMeta.picUrl || song.picUrl || song.img || song.album?.cover;

    // Common Meta
    const meta = {
        songId: songId,
        albumName: albumName,
        picUrl: picUrl,
        qualitys: sourceMeta.qualitys || song.qualitys || song.types,
        _qualitys: sourceMeta._qualitys || song._qualitys || song._types,
        albumId: sourceMeta.albumId || song.albumId
    };

    // Source Reference: src/types/music.d.ts
    // 补全特定源的字段
    if (song.source === 'kg') {
        meta.hash = sourceMeta.hash || song.hash;
    } else if (song.source === 'tx') {
        meta.strMediaMid = sourceMeta.strMediaMid || song.strMediaMid || song.mediaMid;
        meta.id = sourceMeta.id || song.songId || song.id; // tx often uses numerical ID here
        meta.albumMid = sourceMeta.albumMid || song.albumMid;
    } else if (song.source === 'mg') {
        meta.copyrightId = sourceMeta.copyrightId || song.copyrightId || songId; // fallback
        meta.lrcUrl = sourceMeta.lrcUrl || song.lrcUrl;
        meta.mrcUrl = sourceMeta.mrcUrl || song.mrcUrl;
        meta.trcUrl = sourceMeta.trcUrl || song.trcUrl;
    }

    // Common Base
    // 确保 ID 格式为 source_songId (如 kw_123456)
    // 如果 song.id 已经是 source_id 格式则保留，否则拼接
    const fullId = (song.source && songId && !String(songId).startsWith(song.source + '_'))
        ? `${song.source}_${songId}`
        : (song.id || `${song.source || 'temp'}_${songId}`);

    const cleanSong = {
        id: fullId, // Standardized ID
        name: song.name,
        singer: song.singer,
        source: song.source,
        interval: song.interval,
        meta: meta
    };

    if (song.isLocal) cleanSong.isLocal = song.isLocal;
    if (song.url) cleanSong.url = song.url;
    if (song.folder) cleanSong.folder = song.folder;
    if (song.filename) cleanSong.filename = song.filename;
    for (const key of ['_localFilename', '_localFolder', '_localLocation', '_localUsername', '_isCustomDir']) if (song[key] !== undefined) cleanSong[key] = song[key];

    // Remove undefined keys
    const removeUndefined = (obj) => {
        Object.keys(obj).forEach(key => {
            if (obj[key] === undefined) delete obj[key];
            else if (typeof obj[key] === 'object' && obj[key] !== null) removeUndefined(obj[key]);
        });
        return obj;
    };

    return removeUndefined(cleanSong);
}


// Modified handler for Grid Buttons
async function handleTogglePlaylist(listId, btnElement) {
    if (!currentListData) return;
    const activeListData = isUserLoggedIn() ? (window.myPersonalListData || currentListData) : currentListData;

    // 未登录账号且正在对 _open 公开列表进行修改时，需要管理员权限
    if (!isUserLoggedIn() && activeListData.username === '_open') {
        if (!(await requireAdminForOpenWrite('修改公开收藏'))) return;
    }
    const isBatch = !!window.batchCollectSongs;
    const songs = isBatch ? window.batchCollectSongs : [window.playlistAddTargetSong || currentPlayingSong];
    if (songs.length === 0 || !songs[0]) return;

    // --- Batch Mode Logic ---
    if (isBatch) {
        btnElement.innerHTML = '<i class="fas fa-spinner fa-spin"></i> 处理中...';
        btnElement.disabled = true;

        // 1. Find target list in memory (Optimistic Update)
        let targetListArray = null;
        if (listId === 'default') targetListArray = activeListData.defaultList;
        else if (listId === 'love') targetListArray = activeListData.loveList;
        else targetListArray = activeListData.userList.find(l => l.id === listId)?.list;

        if (!targetListArray) {
            showError('未找到目标歌单');
            return;
        }

        // 2. Local State Modification
        const addedSongs = [];
        songs.forEach(s => {
            const cleaned = cleanSongData(s);
            if (!targetListArray.some(existing => existing.id === cleaned.id)) {
                addMusicByConfiguredLocation(targetListArray, cleaned);
                addedSongs.push(cleaned);
            }
        });

        if (addedSongs.length === 0) {
            showInfo('所选歌曲已在歌单中');
            closePlaylistAddModal();
            return;
        }

        // 3. Immediate UI Refresh
        renderMyLists(currentListData);
        if (window.currentSearchScope === 'local_list' && window.currentViewingListId) {
            handleListClick(window.currentViewingListId, true, true);
        }

        // 4. Close Modal Immediately
        closePlaylistAddModal();

        // 5. Background Backend Sync
        try {
            const isRemoteSync = window.SyncManager && window.SyncManager.mode === 'remote' && window.SyncManager.client && window.SyncManager.client.isConnected;

            if (isRemoteSync) {
                // 远程模式：推送更新
                await pushDataChange(activeListData);
                showSuccess(`成功批量同步 ${addedSongs.length} 首歌曲`);
            } else {
                // 本地模式：调用 API 同步后端存储
                const headers = getUserAuthHeaders();
                if (headers['x-user-name'] === '_open') {
                    const syncUser = localStorage.getItem('lx_sync_user');
                    if (syncUser) headers['x-user-name'] = syncUser;
                    else delete headers['x-user-name'];
                }
                const res = await fetch('/api/music/user/list/add', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...headers },
                    body: JSON.stringify({
                        listId: listId,
                        musicInfos: addedSongs
                    })
                });
                if (!res.ok) throw new Error(await res.text());
                showSuccess(`批量收藏 ${addedSongs.length} 首歌曲成功`);
            }

            // Cleanup selection
            if (typeof exitBatchMode === 'function') exitBatchMode();
            else if (typeof deselectAll === 'function') deselectAll();

        } catch (e) {
            console.error('[BatchCollect] Sync failed, reverting or refreshing:', e);
            showError('同步失败: ' + e.message);
            // Full refresh as fallback to ensure consistency
            refreshUserListData();
        } finally {
            window.batchCollectSongs = null;
        }
        return;
    }

    // --- Single Song Mode Logic (Existing) ---
    const song = songs[0];
    let targetListArray;
    if (listId === 'default') {
        targetListArray = activeListData.defaultList;
    } else if (listId === 'love') {
        targetListArray = activeListData.loveList;
    } else {
        const uList = activeListData.userList.find(l => l.id === listId);
        if (uList) targetListArray = uList.list;
    }

    if (!targetListArray) return;

    const cleanedSong = cleanSongData(song); // 获取标准化的歌曲数据
    const targetId = cleanedSong.id;

    // Check against the standardized ID to ensure correct matching
    const isCurrentlyIncluded = targetListArray.some(s => s.id === targetId);
    const willAdd = !isCurrentlyIncluded;

    // Optimistic UI Update
    updateGridItemVisuals(btnElement, willAdd);

    try {
        if (willAdd) {
            addMusicByConfiguredLocation(targetListArray, cleanedSong);
        } else {
            const idx = targetListArray.findIndex(s => s.id === targetId);
            if (idx >= 0) targetListArray.splice(idx, 1);
        }

        await pushDataChange(activeListData);
        renderMyLists(currentListData);
    } catch (e) {
        showError('同步失败: ' + e.message);
        updateGridItemVisuals(btnElement, !willAdd); // Revert UI
    }
}

function updateGridItemVisuals(btn, isIncluded) {
    if (isIncluded) {
        btn.className = "relative h-14 rounded-lg text-sm font-bold transition-all duration-200 flex items-center justify-center gap-1 shadow-sm overflow-hidden bg-red-500 text-white shadow-md scale-[1.02] ring-2 ring-red-200 dark:ring-red-500/40";
        // Update icon if needed, though innerHTML replacement is easiest
        const textSpan = btn.querySelector('span'); // Assuming first span is text
        const text = textSpan ? textSpan.innerText : btn.innerText;
        btn.innerHTML = `
            <span class="truncate max-w-[80%]">${text}</span>
            <i class="fas fa-check text-xs ml-1 opacity-80"></i>
        `;
    } else {
        btn.className = "relative h-14 rounded-lg text-sm font-bold transition-all duration-200 flex items-center justify-center gap-1 shadow-sm overflow-hidden bg-emerald-50 dark:bg-emerald-500/15 text-emerald-500 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 hover:shadow";
        const textSpan = btn.querySelector('span');
        const text = textSpan ? textSpan.innerText : btn.innerText;
        btn.innerHTML = `<span class="truncate max-w-[80%]">${text}</span>`;
    }
}



let currentCommentType = 'hot'; // 'hot' or 'new'
let currentCommentPage = 1;
let isCommentLoading = false;
let currentCommentReplySupported = false;
let commentReplyState = {};
let currentCommentItemsById = new Map();

// 评论数据缓存
let lastCommentSongId = null;
let commentCache = {
    hot: { pages: {}, total: 0, maxPage: 1, replySupported: false },
    new: { pages: {}, total: 0, maxPage: 1, replySupported: false }
};

function clearCommentCache() {
    commentCache.hot = { pages: {}, total: 0, maxPage: 1, replySupported: false };
    commentCache.new = { pages: {}, total: 0, maxPage: 1, replySupported: false };
    commentReplyState = {};
    currentCommentReplySupported = false;
    currentCommentItemsById.clear();
    const hotCount = document.getElementById('hot-comment-count');
    const newCount = document.getElementById('new-comment-count');
    if (hotCount) hotCount.innerText = '';
    if (newCount) newCount.innerText = '';
}

// 解决变量名不一致问题
function getActiveSongInfo() {
    if (typeof currentPlayingSong !== 'undefined' && currentPlayingSong) return currentPlayingSong;
    return null;
}


function toggleCommentModal() {
    const modal = document.getElementById('comment-modal');
    const content = document.getElementById('comment-modal-content');
    if (!modal || !content) return;

    const isHidden = modal.classList.contains('hidden');

    if (isHidden) {
        // 打开
        modal.classList.remove('hidden');
        modal.classList.add('flex');

        // 触发动画
        requestAnimationFrame(() => {
            content.classList.remove('translate-y-10', 'opacity-0');
            content.classList.add('translate-y-0', 'opacity-100');
        });

        // 加载评论
        const song = getActiveSongInfo();
        if (song) {
            const songId = song.songmid || song.hash || song.id;
            if (lastCommentSongId !== songId) {
                console.log('[Comment] Song changed, clearing cache and refreshing');
                lastCommentSongId = songId;
                clearCommentCache();
                refreshComments();
            } else {
                console.log('[Comment] Same song, using cache check');
                fetchComments();
            }
        } else {
            console.warn('[Comment] No song playing, showing empty state');
            document.getElementById('comment-list').innerHTML = '<div class="text-center py-10 t-text-muted font-bold">请先播放歌曲</div>';
            document.getElementById('comment-loader').classList.add('hidden');
        }
    } else {
        // 关闭
        content.classList.remove('translate-y-0', 'opacity-100');
        content.classList.add('translate-y-10', 'opacity-0');

        setTimeout(() => {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }, 300);
    }
}

async function switchCommentType(type) {
    if (currentCommentType === type) return;
    currentCommentType = type;

    // UI Feedback
    const hotBtn = document.getElementById('tab-hot-comments');
    const newBtn = document.getElementById('tab-new-comments');

    if (type === 'hot') {
        hotBtn.classList.add('text-emerald-600');
        hotBtn.classList.remove('t-text-muted');
        hotBtn.querySelector('div').classList.remove('scale-x-0');

        newBtn.classList.remove('text-emerald-600');
        newBtn.classList.add('t-text-muted');
        newBtn.querySelector('div').classList.add('scale-x-0');
    } else {
        newBtn.classList.add('text-emerald-600');
        newBtn.classList.remove('t-text-muted');
        newBtn.querySelector('div').classList.remove('scale-x-0');

        hotBtn.classList.remove('text-emerald-600');
        hotBtn.classList.add('t-text-muted');
        hotBtn.querySelector('div').classList.add('scale-x-0');
    }

    refreshComments(false);
}

async function refreshComments(force = true) {
    if (force) {
        clearCommentCache();
    }
    currentCommentPage = 1;
    await fetchComments();
}

async function changeCommentPage(delta) {
    const newPage = currentCommentPage + delta;
    if (newPage < 1 || isCommentLoading) return;

    currentCommentPage = newPage;
    await fetchComments();

    // 滚动到顶部
    const container = document.getElementById('comment-list-container');
    if (container) container.scrollTo({ top: 0, behavior: 'smooth' });
}

async function fetchComments() {
    const song = getActiveSongInfo();
    if (!song || isCommentLoading) {
        console.log('[Comment] Fetch skipped:', { hasSong: !!song, isLoading: isCommentLoading });
        return;
    }

    const loader = document.getElementById('comment-loader');
    const list = document.getElementById('comment-list');
    const pageIndicator = document.getElementById('comment-page-indicator');

    // 1. 检查当前类型和页码是否有缓存
    const cache = commentCache[currentCommentType];
    const cachedPage = cache.pages[currentCommentPage];

    if (cachedPage) {
        console.log(`[Comment] Using cached ${currentCommentType} page ${currentCommentPage}`);
        currentCommentReplySupported = Boolean(cache.replySupported);
        if (list) list.innerHTML = ''; // 确保清空上一页内容
        renderComments(cachedPage);
        updateCommentCountLabels(cache.total);
        updatePaginationUI(cache.total, cache.maxPage);
        if (loader) loader.classList.add('hidden');
        isCommentLoading = false;
        return;
    }

    // 2. Cache miss: 显示加载状态
    isCommentLoading = true;
    if (loader) loader.classList.remove('hidden');
    if (list) list.innerHTML = '';
    if (pageIndicator) pageIndicator.innerText = `PAGE -- / --`;

    // 更新标题和来源
    document.getElementById('comment-title').innerText = `${song.name} - 评论`;
    document.getElementById('comment-source-info').innerText = `Source: ${song.source.toUpperCase()}`;

    console.log(`[Comment] Fetching ${currentCommentType} for ${song.name} (${song.source}), page ${currentCommentPage}`);

    try {
        const response = await fetch('/api/music/comment', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                songInfo: song,
                type: currentCommentType,
                page: currentCommentPage,
                limit: 20
            })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('[Comment] API Error:', response.status, errorText);
            throw new Error(`API Error: ${response.status}`);
        }

        const data = await response.json();
        console.log('[Comment] Data received:', data);
        if (data.error) throw new Error(data.error);

        // 存入缓存
        commentCache[currentCommentType].pages[currentCommentPage] = data.comments;
        commentCache[currentCommentType].total = data.total;
        commentCache[currentCommentType].maxPage = data.maxPage || Math.ceil((data.total || 0) / 20) || 1;
        commentCache[currentCommentType].replySupported = Boolean(data.replySupported);
        currentCommentReplySupported = Boolean(data.replySupported);

        renderComments(data.comments);
        updateCommentCountLabels(data.total);
        updatePaginationUI(data.total, data.maxPage);

    } catch (e) {
        console.error('Fetch comments failed:', e);
        if (list) list.innerHTML = `<div class="text-center py-10 text-red-400 font-bold">加载失败: ${e.message}</div>`;
    } finally {
        if (loader) loader.classList.add('hidden');
        isCommentLoading = false;
    }
}

function updatePaginationUI(total, maxPage) {
    const totalPages = maxPage || Math.ceil((total || 0) / 20) || 1;
    const pageIndicator = document.getElementById('comment-page-indicator');
    if (pageIndicator) pageIndicator.innerText = `PAGE ${currentCommentPage} / ${totalPages}`;

    const prevBtn = document.getElementById('btn-comment-prev');
    const nextBtn = document.getElementById('btn-comment-next');
    if (prevBtn) prevBtn.disabled = currentCommentPage <= 1;
    if (nextBtn) nextBtn.disabled = currentCommentPage >= totalPages;

    // 兼容旧版统计逻辑 (如果有)
    const oldInfo = document.getElementById('comment-pagination-info');
    if (oldInfo) oldInfo.innerText = `Page ${currentCommentPage}`;
}

function updateCommentCountLabels(total) {
    if (total === undefined) return;
    const countLabel = currentCommentType === 'hot' ? 'hot-comment-count' : 'new-comment-count';
    const el = document.getElementById(countLabel);
    if (el) el.innerText = total > 1000 ? (total / 1000).toFixed(1) + 'k' : total;
}

function renderComments(comments) {
    const list = document.getElementById('comment-list');
    if (!list) return;

    if (!comments || comments.length === 0) {
        if (currentCommentPage === 1) {
            list.innerHTML = '<div class="text-center py-20 text-gray-300 font-bold uppercase tracking-widest">暂无评论</div>';
        }
        return;
    }

    comments.forEach(c => {
        if (c && c.id !== undefined) currentCommentItemsById.set(String(c.id), c);
    });

    const html = comments.map(c => createCommentItemHTML(c)).join('');
    if (currentCommentPage === 1) {
        list.innerHTML = html;
    } else {
        list.insertAdjacentHTML('beforeend', html);
    }
}

function getReplyWrapId(commentId) {
    return `comment-reply-wrap-${encodeURIComponent(String(commentId))}`;
}

function buildReplySectionHTML(comment) {
    const key = String(comment.id);
    const encodedKey = encodeURIComponent(key);
    const state = commentReplyState[key];
    const previewReplies = Array.isArray(comment.reply) ? comment.reply : [];
    const replyNum = typeof comment.replyNum === 'number' && comment.replyNum > 0 ? comment.replyNum : null;
    const canFetchFromServer = currentCommentReplySupported && Boolean(comment.replyId || comment.id);
    const hasHiddenPreview = previewReplies.length > 2;
    const canExpand = canFetchFromServer
        ? (replyNum !== null ? (replyNum > previewReplies.length || (replyNum > 0 && previewReplies.length === 0)) : previewReplies.length > 0)
        : hasHiddenPreview;

    if (!state?.expanded && previewReplies.length === 0 && !canExpand) {
        return '';
    }

    let itemsToRender = [];
    let footerHtml = '';

    if (state?.expanded) {
        itemsToRender = state.replies && state.replies.length > 0 ? state.replies : previewReplies;
        const totalLabel = state.total || replyNum || itemsToRender.length;

        if (state.loading && itemsToRender.length === 0) {
            footerHtml = `
                <div class="flex items-center gap-2 text-xs t-text-muted py-1">
                    <i class="fas fa-spinner fa-spin text-emerald-500"></i>
                    <span>正在加载全部回复...</span>
                </div>
            `;
        } else if (state.error) {
            footerHtml = `
                <div class="flex items-center gap-3 text-xs py-1">
                    <span class="text-red-400">加载失败: ${escapeHtmlText(state.error)}</span>
                    <button type="button" onclick="window.toggleCommentReplies('${encodedKey}', true)" class="text-emerald-600 font-bold hover:underline cursor-pointer">重试</button>
                    <button type="button" onclick="window.toggleCommentReplies('${encodedKey}')" class="t-text-muted font-bold hover:underline cursor-pointer">收起</button>
                </div>
            `;
        } else {
            const loadMoreBtn = state.hasMore
                ? `<button type="button" onclick="window.loadMoreCommentReplies('${encodedKey}')" ${state.loading ? 'disabled' : ''} class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold text-emerald-600 hover:bg-emerald-500/10 transition-colors cursor-pointer disabled:opacity-50">
                        ${state.loading ? '<i class="fas fa-spinner fa-spin"></i><span>加载中...</span>' : `<span>展开更多回复 (${itemsToRender.length}${totalLabel ? ` / ${totalLabel}` : ''})</span><i class="fas fa-chevron-down text-[10px]"></i>`}
                   </button>`
                : '';
            const collapseBtn = `
                <button type="button" onclick="window.toggleCommentReplies('${encodedKey}')" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold t-text-muted hover:text-emerald-600 hover:bg-emerald-500/10 transition-colors cursor-pointer">
                    <span>收起回复</span>
                    <i class="fas fa-chevron-up text-[10px]"></i>
                </button>
            `;
            footerHtml = `<div class="flex flex-wrap items-center gap-2 pt-1">${loadMoreBtn}${collapseBtn}</div>`;
        }
    } else {
        itemsToRender = previewReplies.slice(0, 2);
        if (canExpand) {
            const countText = replyNum !== null
                ? `展开 ${replyNum} 条回复`
                : (previewReplies.length > 2 ? `展开全部 ${previewReplies.length} 条回复` : '展开更多回复');
            footerHtml = `
                <div class="pt-0.5">
                    <button type="button" onclick="window.toggleCommentReplies('${encodedKey}')" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold text-emerald-600 hover:bg-emerald-500/10 transition-colors cursor-pointer">
                        <span>${countText}</span>
                        <i class="fas fa-chevron-down text-[10px]"></i>
                    </button>
                </div>
            `;
        }
    }

    const listHtml = itemsToRender.map(r => createCommentItemHTML(r, true)).join('');
    return `
        <div class="mt-3 ml-2 pl-4 border-l-2 t-border-main space-y-3.5">
            ${listHtml}
            ${footerHtml}
        </div>
    `;
}

function updateReplySectionDOM(commentId) {
    const wrap = document.getElementById(getReplyWrapId(commentId));
    const comment = currentCommentItemsById.get(String(commentId));
    if (!wrap || !comment) return;
    wrap.innerHTML = buildReplySectionHTML(comment);
}

async function fetchCommentRepliesPage(comment, page = 1) {
    const song = getActiveSongInfo();
    if (!song) return;
    const key = String(comment.id);
    const state = commentReplyState[key] || {
        expanded: true,
        loading: false,
        replies: [],
        total: comment.replyNum || 0,
        page: 0,
        maxPage: 1,
        hasMore: false,
        nextCursor: null,
        error: null,
    };

    state.expanded = true;
    state.loading = true;
    state.error = null;
    commentReplyState[key] = state;
    updateReplySectionDOM(key);

    try {
        const response = await fetch('/api/music/comment', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                songInfo: song,
                type: 'reply',
                replyId: comment.replyId || comment.id,
                page,
                limit: 20,
                cursor: page > 1 ? state.nextCursor : undefined,
            })
        });
        if (!response.ok) throw new Error(`API Error: ${response.status}`);
        const data = await response.json();
        if (data.error) throw new Error(data.error);

        const incoming = Array.isArray(data.comments) ? data.comments : [];
        if (page === 1) {
            state.replies = incoming;
        } else {
            const seen = new Set(state.replies.map(r => String(r.id)));
            for (const item of incoming) {
                if (!seen.has(String(item.id))) state.replies.push(item);
            }
        }
        state.page = data.page || page;
        state.total = data.total ?? state.total ?? state.replies.length;
        state.maxPage = data.maxPage || Math.ceil((state.total || 0) / 20) || state.page;
        state.nextCursor = data.nextCursor ?? null;
        state.hasMore = state.page < state.maxPage && incoming.length > 0;
        if (state.replies.length === 0 && Array.isArray(comment.reply) && comment.reply.length > 0) {
            state.replies = comment.reply;
            state.hasMore = false;
        }
    } catch (e) {
        console.error('[Comment] Fetch replies failed:', e);
        state.error = e.message || '加载失败';
    } finally {
        state.loading = false;
        updateReplySectionDOM(key);
    }
}

async function toggleCommentReplies(encodedCommentId, forceRetry = false) {
    const key = decodeURIComponent(encodedCommentId);
    const comment = currentCommentItemsById.get(key);
    if (!comment) return;

    const existing = commentReplyState[key];
    if (existing?.expanded && !forceRetry) {
        existing.expanded = false;
        updateReplySectionDOM(key);
        return;
    }

    if (existing?.replies?.length > 0 && !forceRetry) {
        existing.expanded = true;
        updateReplySectionDOM(key);
        return;
    }

    const canFetchFromServer = currentCommentReplySupported && Boolean(comment.replyId || comment.id);
    if (!canFetchFromServer) {
        commentReplyState[key] = {
            expanded: true,
            loading: false,
            replies: Array.isArray(comment.reply) ? comment.reply : [],
            total: comment.reply?.length || 0,
            page: 1,
            maxPage: 1,
            hasMore: false,
            error: null,
        };
        updateReplySectionDOM(key);
        return;
    }

    await fetchCommentRepliesPage(comment, 1);
}

async function loadMoreCommentReplies(encodedCommentId) {
    const key = decodeURIComponent(encodedCommentId);
    const comment = currentCommentItemsById.get(key);
    const state = commentReplyState[key];
    if (!comment || !state || state.loading || !state.hasMore) return;
    await fetchCommentRepliesPage(comment, (state.page || 1) + 1);
}

function createCommentItemHTML(comment, isReply = false) {
    const timeStr = comment.timeStr || (comment.time ? new Date(comment.time).toLocaleString() : '');
    const location = comment.location ? ` • ${comment.location}` : '';

    // 头像处理
    const userName = String(comment.userName || '用户').trim() || '用户';
    const avatarMonogram = [...userName].slice(0, 2).join('');
    const rawAvatar = comment.avatar && !String(comment.avatar).includes('logo.svg') ? comment.avatar : '';
    const avatarClass = 'w-8 h-8 md:w-10 md:h-10 rounded-full shadow-sm hover:scale-110 transition-transform t-bg-main flex-shrink-0 object-cover';
    const avatarHtml = window.CoverPlaceholder?.renderImg
        ? window.CoverPlaceholder.renderImg({
            src: rawAvatar,
            title: avatarMonogram,
            width: 100,
            height: 100,
            compact: true,
            className: avatarClass,
        })
        : `<img src="${escapeHtmlText(rawAvatar || '/music/assets/logo.svg')}" loading="lazy" fetchpriority="low" class="${avatarClass}${!rawAvatar ? ' dynamic-logo is-placeholder p-1.5' : ''}" onerror="if(!this.dataset.tried){this.dataset.tried=1;this.src='/music/assets/logo.svg';this.classList.add('dynamic-logo','is-placeholder','p-1.5','bg-emerald-50');this.style.filter='var(--logo-filter, none)';}">`;

    const replyHtml = !isReply
        ? `<div id="${getReplyWrapId(comment.id)}">${buildReplySectionHTML(comment)}</div>`
        : '';

    return `
        <div class="group flex gap-3 md:gap-4 transition-all animate-fade-in-up">
            ${avatarHtml}
            <div class="flex-1 min-w-0">
                <div class="flex items-center justify-between mb-1">
                    <span class="text-xs md:text-sm font-black t-text-main truncate">${comment.userName}</span>
                    <div class="flex items-center gap-1.5 text-[10px] t-text-muted font-bold">
                        <i class="far fa-thumbs-up"></i>
                        <span>${comment.likedCount || 0}</span>
                    </div>
                </div>
                <p class="text-xs md:text-sm t-text-muted leading-relaxed break-words whitespace-pre-wrap">${comment.text}</p>
                ${comment.images && comment.images.length > 0 ? `
                    <div class="mt-2 flex flex-wrap gap-2">
                        ${comment.images.map(img => `
                            <img src="${img}" 
                                 loading="lazy" fetchpriority="low"
                                 class="max-w-[200px] max-h-[300px] rounded-lg shadow-sm cursor-pointer hover:opacity-90 transition-opacity" 
                                 onclick="window.open('${img}', '_blank')"
                                 onerror="this.style.display='none'">
                        `).join('')}
                    </div>
                ` : ''}
                <div class="mt-2 flex items-center gap-3 text-[10px] t-text-muted font-bold uppercase tracking-tight">
                    <span>${timeStr}${location}</span>
                </div>
                ${replyHtml}
            </div>
        </div>
    `;
}

async function toggleSongInList(listId, isAdd) {
    // Deprecated in favor of handleTogglePlaylist
    console.warn("toggleSongInList is deprecated");
}


// ========================================
// 导出函数到 window (ES Module 需要显式暴露)
// ========================================

// Custom Source functions
window.openCustomSourceModal = openCustomSourceModal;
window.closeCustomSourceModal = closeCustomSourceModal;
window.switchCustomSourceMode = switchCustomSourceMode;
window.handleFileUpload = handleFileUpload;
window.handleUrlImport = handleUrlImport;

// Playlist Modal functions
window.openPlaylistAddModal = openPlaylistAddModal;
window.closePlaylistAddModal = closePlaylistAddModal;
window.toggleSongInList = toggleSongInList;


// 新版函数名
window.toggleSource = toggleSource;
window.deleteSource = deleteSource;
window.reloadSource = reloadSource;
window.updateCustomSource = updateCustomSource;

// Source Batch Mode
window.enterSourceBatchMode = enterSourceBatchMode;
window.exitSourceBatchMode = exitSourceBatchMode;
window.toggleSourceBatchSelect = toggleSourceBatchSelect;
window.selectAllSourceBatch = selectAllSourceBatch;
window.batchSourceEnable = batchSourceEnable;
window.batchSourceDelete = batchSourceDelete;

// 兼容旧版函数名 (Alias)
window.toggleCustomSource = toggleSource;
window.deleteCustomSource = deleteSource;
window.importFromUrl = handleUrlImport;

window.togglePublicSourcesSetting = togglePublicSourcesSetting;

// Core functions
window.switchTab = switchTab;
window.handleSearchKeyPress = handleSearchKeyPress;
window.doSearch = doSearch;
window.changePage = changePage;
window.handleHotSearchClick = handleHotSearchClick;
window.playSong = playSong;
window.togglePlay = togglePlay;
window.handleDownloadClick = handleDownloadClick;
window.playNext = playNext;
window.playPrev = playPrev;
window.seek = seek;
window.changeQualityPreference = changeQualityPreference;

// Volume
window.setVolume = setVolume;
window.toggleMute = toggleMute;
window.setPlayMode = setPlayMode;
window.showSelect = showSelect;

// Lyrics
window.toggleLyrics = toggleLyrics;

// Favorites & Lists
window.toggleFavorites = toggleFavorites;
window.handleFavoritesClick = handleFavoritesClick;
window.handleListClick = handleListClick;
window.handleCreateList = handleCreateList;
window.handleRefreshList = handleRefreshList;
window.handleJumpToOriginalList = handleJumpToOriginalList;
window.handleRemoveList = handleRemoveList;
window.toggleLove = toggleLove;

// Sync functions
window.switchSyncMode = switchSyncMode;
window.handleLocalLogin = handleLocalLogin;
window.handleSyncLogout = handleSyncLogout;
window.resetAllSettings = resetAllSettings;
window.handleRemoteConnect = handleRemoteConnect;
window.handleRemoteStep1 = handleRemoteStep1;
window.handleRemoteBack = handleRemoteBack;
window.selectSyncMode = selectSyncMode;
window.cancelSyncMode = cancelSyncMode;
window.closeSyncModal = closeSyncModal;

// Comment functions
window.toggleCommentModal = toggleCommentModal;
window.toggleCommentReplies = toggleCommentReplies;
window.loadMoreCommentReplies = loadMoreCommentReplies;
window.switchCommentType = switchCommentType;
window.refreshComments = refreshComments;
window.fetchComments = fetchComments;
window.checkServerCache = checkServerCache;


// [Redundant block removed]

// ========================================
// UI Helper Functions (Toast Notifications)
// ========================================

/**
 * 弹出选择/确认对话框 (showSelect)
 * @param {string} title 标题
 * @param {string} message 内容
 * @param {object} options 配置 (confirmText, cancelText, danger)
 * @returns {Promise<boolean>}
 */
// 确认弹窗
/**
 * 弹出输入对话框 (showInput)
 * @param {string} title 标题
 * @param {string} message 提示信息
 * @param {object} options 配置 (placeholder, defaultValue, confirmText, cancelText)
 * @returns {Promise<string | null>}
 */
function showInput(title, message, options = {}) {
    const {
        placeholder = '请输入内容...',
        defaultValue = '',
        confirmText = '确定',
        cancelText = '取消',
        confirmColor = 'bg-emerald-500',
        inputType = 'text'
    } = options;

    return new Promise((resolve) => {
        const modal = document.createElement('div');
        modal.dataset.playerDialog = '';
        modal.className = "fixed inset-0 z-[10010] flex items-center justify-center p-4 animate-fade-in";
        modal.innerHTML = `
            <div class="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity duration-300"></div>
            <div class="t-bg-panel rounded-xl shadow-2xl w-full max-w-sm overflow-hidden transform transition-all animate-slide-up relative z-10 border t-border-main">
                <!-- Header -->
                <div class="px-5 py-4 border-b border-emerald-100/50 dark:border-emerald-900/30 flex justify-between items-center bg-emerald-50/50 dark:bg-emerald-950/20">
                    <h3 class="text-sm font-bold t-text-main">${title}</h3>
                    <button id="modal-close-x" class="t-text-muted hover:text-emerald-500 transition-colors">
                        <i class="fas fa-times text-lg"></i>
                    </button>
                </div>
                <!-- Body -->
                <div class="p-6">
                    <div class="flex items-start gap-4 mb-4">
                        <div class="w-10 h-10 rounded-full bg-emerald-50 dark:bg-emerald-500/10 text-emerald-500 flex items-center justify-center shrink-0">
                            <i class="fas fa-edit text-lg"></i>
                        </div>
                        <div class="flex-1">
                            <p class="text-sm t-text-muted leading-relaxed mb-4">${message}</p>
                            <input type="${inputType}" id="modal-input" 
                                class="w-full px-4 py-2.5 t-bg-main border t-border-main rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-all text-sm"
                                placeholder="${placeholder}" value="${defaultValue}">
                        </div>
                    </div>
                </div>
                <!-- Footer -->
                <div class="p-4 t-bg-main/50 border-t t-border-main/50 flex gap-3 flex-row-reverse">
                    <button id="confirm-ok" class="flex-1 py-2.5 text-sm font-bold text-white ${confirmColor} hover:opacity-90 rounded-xl shadow-lg transition-all active:scale-95">
                        ${confirmText}
                    </button>
                    <button id="confirm-cancel" class="flex-1 py-2.5 text-sm font-bold t-text-muted hover:t-text-main hover:bg-gray-100 dark:hover:bg-gray-700 rounded-xl transition-all">
                        ${cancelText}
                    </button>
                </div>
            </div>
        `;

        document.body.appendChild(modal);

        const input = modal.querySelector('#modal-input');
        input.focus();
        if (defaultValue) input.select();

        const close = (result) => {
            const content = modal.querySelector('.max-w-sm');
            if (content) {
                content.classList.add('scale-95', 'opacity-0');
            }
            modal.classList.add('opacity-0');
            setTimeout(() => {
                modal.remove();
                resolve(result);
            }, 200);
        };

        modal.querySelector('#confirm-ok').onclick = () => close(input.value.trim() || null);
        modal.querySelector('#confirm-cancel').onclick = () => close(null);
        modal.querySelector('#modal-close-x').onclick = () => close(null);
        modal.querySelector('div:first-child').onclick = () => close(null);

        input.onkeydown = (e) => {
            if (e.key === 'Enter') close(input.value.trim() || null);
            if (e.key === 'Escape') close(null);
        };
    });
}


//确认弹窗
function showSelect(title, message, options = {}) {
    const {
        confirmText = '确定',
        cancelText = '取消',
        confirmColor = 'bg-emerald-500',
        danger = false
    } = options;

    const btnColor = danger ? 'bg-red-500 hover:bg-red-600 shadow-red-500/20' : `${confirmColor} hover:opacity-90 shadow-emerald-500/20`;

    return new Promise((resolve) => {
        const modal = document.createElement('div');
        modal.dataset.playerDialog = '';
        modal.className = "fixed inset-0 z-[10010] flex items-center justify-center p-4 animate-fade-in";
        modal.innerHTML = `
            <div class="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity duration-300"></div>
            <div class="t-bg-panel rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden transform transition-all animate-slide-up relative z-10 border t-border-main">
                <!-- Header -->
                <div class="px-5 py-4 border-b border-emerald-100/50 dark:border-emerald-900/30 flex justify-between items-center bg-emerald-50/50 dark:bg-emerald-950/20">
                    <h3 class="text-sm font-bold t-text-main">${title}</h3>
                    <button id="modal-close-x" class="t-text-muted hover:text-emerald-500 transition-colors">
                        <i class="fas fa-times text-lg"></i>
                    </button>
                </div>
                <!-- Body -->
                <div class="p-6">
                    <div class="flex items-start gap-4">
                        <div class="w-10 h-10 rounded-full ${danger ? 'bg-red-50 dark:bg-red-500/10 text-red-500' : 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-500'} flex items-center justify-center shrink-0">
                            <i class="fas ${danger ? 'fa-exclamation-triangle' : 'fa-question-circle'} text-lg"></i>
                        </div>
                        <div class="flex-1">
                            <p class="text-sm t-text-muted leading-relaxed">${message}</p>
                        </div>
                    </div>
                </div>
                <!-- Footer -->
                <div class="p-4 t-bg-main/50 border-t t-border-main/50 flex gap-3 flex-row-reverse">
                    <button id="confirm-ok" class="flex-1 py-2.5 text-sm font-bold text-white ${btnColor} rounded-xl shadow-lg transition-all active:scale-95">
                        ${confirmText}
                    </button>
                    <button id="confirm-cancel" class="flex-1 py-2.5 text-sm font-bold t-text-muted hover:t-text-main hover:bg-gray-100 dark:hover:bg-gray-700 rounded-xl transition-all">
                        ${cancelText}
                    </button>
                </div>
            </div>
        `;

        document.body.appendChild(modal);

        const close = (result) => {
            const content = modal.querySelector('.max-w-sm');
            if (content) {
                content.classList.add('scale-95', 'opacity-0');
            }
            modal.classList.add('opacity-0');
            setTimeout(() => {
                modal.remove();
                resolve(result);
            }, 200);
        };

        modal.querySelector('#confirm-ok').onclick = () => close(true);
        modal.querySelector('#confirm-cancel').onclick = () => close(false);
        modal.querySelector('#modal-close-x').onclick = () => close(false);
        modal.querySelector('div:first-child').onclick = () => close(false);
    });
}

/**
 * 通用多选选择列表
 */
function showOptions(title, message, options = []) {
    return new Promise((resolve) => {
        const modal = document.createElement('div');
        modal.dataset.playerDialog = '';
        modal.className = "fixed inset-0 z-[10010] flex items-center justify-center p-4 animate-fade-in";

        const optionsHtml = options.map((opt, idx) => {
            const entry = typeof opt === 'string' ? { label: opt } : (opt || { label: '' });
            const label = String(entry.label ?? '');
            const disabled = !!entry.disabled;
            const safeLabel = label.replace(/"/g, '&quot;');
            const hint = entry.hint ? ` title="${String(entry.hint).replace(/"/g, '&quot;')}"` : '';
            return `
            <button${hint} data-value="${safeLabel}" data-index="${idx}"${disabled ? ' disabled aria-disabled="true"' : ''} class="w-full text-left px-4 py-3.5 t-text-main ${disabled ? 'opacity-40 cursor-not-allowed' : 'hover:bg-emerald-500 hover:text-white transition-all'} rounded-xl font-bold text-sm flex items-center justify-between group">
                <span>${label}</span>
                <i class="fas fa-chevron-right text-[10px] opacity-0 group-hover:opacity-100 -translate-x-2 group-hover:translate-x-0 transition-all"></i>
            </button>`;
        }).join('');

        modal.innerHTML = `
            <div class="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity duration-300"></div>
            <div class="t-bg-panel rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden transform transition-all animate-slide-up relative z-10 border t-border-main">
                <div class="px-5 py-4 border-b border-emerald-100/50 dark:border-emerald-900/30 flex justify-between items-center bg-emerald-50/50 dark:bg-emerald-950/20">
                    <h3 class="text-sm font-bold t-text-main">${title}</h3>
                    <button id="opt-close-x" class="t-text-muted hover:text-emerald-500 transition-colors">
                        <i class="fas fa-times text-lg"></i>
                    </button>
                </div>
                <div class="p-3">
                    <p class="px-3 py-2 text-xs t-text-muted mb-2 font-medium">${message}</p>
                    <div class="max-h-[60vh] overflow-y-auto custom-scrollbar space-y-1">
                        ${optionsHtml}
                    </div>
                </div>
            </div>
        `;

        const close = (result) => {
            const content = modal.querySelector('.max-w-sm');
            if (content) {
                content.classList.add('scale-95', 'opacity-0');
            }
            modal.classList.add('opacity-0');
            setTimeout(() => {
                modal.remove();
                resolve(result);
            }, 200);
        };

        modal.querySelectorAll('button[data-value]').forEach(btn => {
            if (btn.disabled) return;
            btn.onclick = () => close(btn.getAttribute('data-value'));
        });

        modal.querySelector('#opt-close-x').onclick = () => close(null);
        modal.querySelector('div:first-child').onclick = () => close(null);

        document.body.appendChild(modal);
    });
}
window.showOptions = showOptions;

/**
 * 播放栏下载/缓存按钮点击处理
 */
async function handleDownloadClick(event) {
    if (event) event.stopPropagation();

    if (!currentPlayingSong) {
        showInfo('当前没有正在播放的歌曲');
        return;
    }

    const song = currentPlayingSong;

    const isOnlyDownload = window.settings?.enableOnlyDownloadMode === true;
    const actionLabel = isOnlyDownload ? '下载到服务器' : '缓存到服务器';
    const options = ['浏览器下载', `${actionLabel}${await (window.describeServerStateSuffix?.(song) || '')}`];
    const modeText = isOnlyDownload ? '仅下载模式' : '缓存模式';
    const selected = await showOptions('下载与缓存', `[${modeText}] 选择对 [${song.name}] 的操作：`, options);
    if (!selected) return;

    // 选中操作后的权限拦截校验
    const isPublic = !isUserLoggedIn() || window.currentListData?.username === 'default' || window.currentListData?.username === '_open';
    const enablePublicRestriction = window.lx_config?.['user.enablePublicRestriction'];
    const isAdmin = !!localStorage.getItem('lx_admin_password');

    if (selected === '浏览器下载') {
        const isBrowserDownloadAllowed = window.lx_config?.['user.enablePublicNonAdminBrowserDownload'] !== false;
        if (isPublic && enablePublicRestriction && !isBrowserDownloadAllowed && !isAdmin) {
            showError('权限限制：管理员已关闭非管理员浏览器下载功能，下载歌曲需要验证管理员身份。');
            if (typeof window.handleAdminAuth === 'function') {
                const authorized = await window.handleAdminAuth('管理员已关闭非管理员浏览器下载功能，下载歌曲需要验证管理员身份');
                if (!authorized) return;
            } else {
                return;
            }
        }

        if (typeof downloadSong === 'function') {
            downloadSong(song, null, false, '浏览器下载');
        } else {
            showError('下载功能未就绪');
        }
    } else if (selected && (selected.startsWith('缓存到服务器') || selected.startsWith('下载到服务器'))) {
        const isServerCacheAllowed = window.lx_config?.['user.enablePublicNonAdminServerCache'] !== false;
        if (isPublic && enablePublicRestriction && !isServerCacheAllowed && !isAdmin) {
            showError('权限限制：管理员已关闭非管理员服务器缓存功能，缓存歌曲需要验证管理员身份。');
            if (typeof window.handleAdminAuth === 'function') {
                const authorized = await window.handleAdminAuth('管理员已关闭非管理员服务器缓存功能，缓存歌曲需要验证管理员身份');
                if (!authorized) return;
            } else {
                return;
            }
        }

        if (typeof downloadSong === 'function') {
            downloadSong(song, null, false, actionLabel);
        } else {
            showError('服务器缓存逻辑未就绪');
        }
    }
}

// ========================================
// 换源与降级故障恢复 - 常驻实时试错状态 Toast
// ========================================
const RecoveryToast = {
    el: null,
    hideTimer: null,
    currentSong: null,
    currentStatus: 'loading', // 'loading' | 'success' | 'error'
    triedHistory: [], // 记录本次试错轨迹：[{ platform, platformName, qualityName, status }]

    init() {
        if (!document.getElementById('recovery-toast-keyframes')) {
            const style = document.createElement('style');
            style.id = 'recovery-toast-keyframes';
            style.textContent = `
                @keyframes recoveryProgressFlow {
                    0% { transform: translateX(-100%); }
                    100% { transform: translateX(350%); }
                }
                .animate-recovery-flow {
                    animation: recoveryProgressFlow 1.6s infinite ease-in-out;
                }
            `;
            document.head.appendChild(style);
        }

        let container = document.getElementById('recovery-status-toast');
        if (!container) {
            container = document.createElement('div');
            container.id = 'recovery-status-toast';
            container.className = 'fixed right-4 bottom-24 md:bottom-28 z-[1005] w-80 md:w-96 max-w-[92vw] rounded-2xl shadow-2xl border transition-all duration-300 transform translate-y-4 opacity-0 pointer-events-auto overflow-hidden flex flex-col backdrop-blur-md bg-white/95 dark:bg-gray-900/95 text-gray-800 dark:text-gray-100 border-emerald-500/40 shadow-emerald-500/10 dark:border-emerald-500/40 dark:shadow-black/60';
            document.body.appendChild(container);
        }
        this.el = container;
        return this.el;
    },

    // 清理底层露出的普通播放类 toast
    cleanupConflictingToasts() {
        try {
            document.querySelectorAll('.toast-item').forEach(el => {
                const text = el.textContent || '';
                if (text.includes('解析') || text.includes('加载') || text.includes('命中') || text.includes('播放') || text.includes('降级') || text.includes('备选源') || text.includes('换源')) {
                    el.remove();
                }
            });
        } catch (e) { }
    },

    show(song, message, details = {}) {
        this.init();
        this.cleanupConflictingToasts();
        this.currentStatus = 'loading';

        if (this.hideTimer) {
            clearTimeout(this.hideTimer);
            this.hideTimer = null;
        }

        const songName = song?.name || this.currentSong?.name || '未知歌曲';
        const singerName = song?.singer || this.currentSong?.singer || '';

        if (this.currentSong?.name !== songName) {
            this.currentSong = song;
            this.triedHistory = [];
        }

        if (details.triedPlatform) {
            const platformName = typeof getSourceName === 'function' ? getSourceName(details.triedPlatform) : details.triedPlatform.toUpperCase();
            const qualityName = details.quality && window.QualityManager ? window.QualityManager.getQualityDisplayName(details.quality) : '';
            const key = `${details.triedPlatform}_${details.quality || ''}`;
            const existing = this.triedHistory.find(item => item.key === key);
            if (!existing) {
                this.triedHistory.push({
                    key,
                    platform: details.triedPlatform,
                    platformName,
                    qualityName,
                    status: details.status || 'trying'
                });
            } else if (details.status) {
                existing.status = details.status;
            }
        }

        // 生成试错历史脚印标签 (完全适配明亮/暗黑模式与主题色)
        let historyHtml = '';
        if (this.triedHistory.length > 0) {
            historyHtml = `
                <div class="flex flex-wrap items-center gap-1 mt-1 text-[11px]">
                    <span class="text-gray-400 dark:text-gray-500 text-[10px]">尝试轨迹:</span>
                    ${this.triedHistory.map((item) => {
                if (item.status === 'failed') {
                    return `<span class="px-1.5 py-0.5 rounded bg-red-50 text-red-500 border border-red-200 dark:bg-red-500/20 dark:text-red-300 dark:border-red-500/30 line-through text-[10px]">${item.platformName}</span>`;
                } else if (item.status === 'success') {
                    return `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-600 border border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/30 font-bold text-[10px]">${item.platformName}</span>`;
                }
                return `<span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-500/20 dark:text-blue-300 dark:border-blue-500/30 font-medium animate-pulse text-[10px]">${item.platformName}</span>`;
            }).join('<span class="text-gray-300 dark:text-gray-600 text-[10px]">➔</span>')}
                </div>
            `;
        }

        // 样式：完全使用语义化主题类，自适应 Light / Dark 与当前主题色 (emerald/blue/amber/violet/rose)
        this.el.className = 'fixed right-4 bottom-24 md:bottom-28 z-[1005] w-80 md:w-96 max-w-[92vw] rounded-2xl shadow-2xl border transition-all duration-300 transform translate-y-0 opacity-100 pointer-events-auto overflow-hidden flex flex-col backdrop-blur-md bg-white/95 dark:bg-gray-900/95 text-gray-800 dark:text-gray-100 border-emerald-500/40 shadow-emerald-500/10 dark:border-emerald-500/40 dark:shadow-black/60';

        this.el.innerHTML = `
            <div class="p-3.5 flex flex-col gap-1.5">
                <div class="flex items-center justify-between">
                    <div class="flex items-center gap-2">
                        <div class="w-6 h-6 rounded-full bg-emerald-50 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400 flex items-center justify-center text-xs">
                            <i class="fas fa-sync-alt fa-spin"></i>
                        </div>
                        <span class="text-xs font-bold text-emerald-600 dark:text-emerald-400">正在智能换源播放...</span>
                    </div>
                    <button onclick="RecoveryToast.dismiss()" class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors p-1 rounded-lg">
                        <i class="fas fa-times text-xs"></i>
                    </button>
                </div>
                <div class="text-xs font-semibold text-gray-800 dark:text-gray-100 truncate" title="${songName}">
                    《${songName}》<span class="text-gray-400 dark:text-gray-500 text-[11px] font-normal">${singerName ? ' - ' + singerName : ''}</span>
                </div>
                <div class="text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5 mt-0.5">
                    <span class="w-2 h-2 rounded-full bg-emerald-500 animate-ping shrink-0"></span>
                    <span class="truncate font-medium recovery-message-text">${message}</span>
                </div>
                ${historyHtml}
            </div>
            <div class="h-0.5 w-full bg-emerald-500/10 dark:bg-emerald-500/20 overflow-hidden">
                <div class="h-full bg-emerald-500 w-1/3 animate-recovery-flow"></div>
            </div>
        `;
    },

    updateStatusText(msg) {
        if (!this.el || !this.isActive()) return;
        const textEl = this.el.querySelector('.recovery-message-text');
        if (textEl) {
            textEl.textContent = msg;
        }
    },

    markStepFailed(platform, quality) {
        if (!platform) return;
        const key = `${platform}_${quality || ''}`;
        let item = this.triedHistory.find(i => i.key === key);
        if (!item) {
            item = this.triedHistory.find(i => i.platform === platform);
        }
        if (item) {
            item.status = 'failed';
        }
    },

    success(message) {
        if (!this.el || !document.body.contains(this.el) || this.el.classList.contains('opacity-0')) return;
        this.currentStatus = 'success';
        this.cleanupConflictingToasts();

        if (this.triedHistory.length > 0) {
            this.triedHistory[this.triedHistory.length - 1].status = 'success';
        }

        const songName = this.currentSong?.name || '当前歌曲';

        // 成功状态自适应明暗模式与主题色
        this.el.className = 'fixed right-4 bottom-24 md:bottom-28 z-[1005] w-80 md:w-96 max-w-[92vw] rounded-2xl shadow-2xl border transition-all duration-300 transform translate-y-0 opacity-100 pointer-events-auto overflow-hidden flex flex-col backdrop-blur-md bg-emerald-50/95 dark:bg-emerald-950/90 text-emerald-950 dark:text-emerald-100 border-emerald-400/80 dark:border-emerald-500/60 shadow-emerald-500/20';

        this.el.innerHTML = `
            <div class="p-3.5 flex flex-col gap-1.5">
                <div class="flex items-center justify-between">
                    <div class="flex items-center gap-2">
                        <div class="w-6 h-6 rounded-full bg-emerald-500 text-white flex items-center justify-center text-xs shadow-sm">
                            <i class="fas fa-check"></i>
                        </div>
                        <span class="text-xs font-bold text-emerald-700 dark:text-emerald-300">换源成功</span>
                    </div>
                    <button onclick="RecoveryToast.dismiss()" class="text-emerald-600/70 hover:text-emerald-800 dark:text-emerald-400/70 dark:hover:text-emerald-200 transition-colors p-1 rounded-lg">
                        <i class="fas fa-times text-xs"></i>
                    </button>
                </div>
                <div class="text-xs text-gray-800 dark:text-gray-100 truncate font-semibold">
                    《${songName}》
                </div>
                <div class="text-xs text-emerald-700 dark:text-emerald-300 font-medium flex items-center gap-1.5">
                    <i class="fas fa-play-circle text-emerald-600 dark:text-emerald-400"></i>
                    <span>${message}</span>
                </div>
            </div>
        `;

        if (this.hideTimer) clearTimeout(this.hideTimer);
        this.hideTimer = setTimeout(() => {
            this.dismiss();
        }, 2800);
    },

    error(message) {
        if (!this.el || !document.body.contains(this.el)) return;
        this.currentStatus = 'error';
        this.cleanupConflictingToasts();

        const songName = this.currentSong?.name || '当前歌曲';

        // 失败状态自适应明暗模式
        this.el.className = 'fixed right-4 bottom-24 md:bottom-28 z-[1005] w-80 md:w-96 max-w-[92vw] rounded-2xl shadow-2xl border transition-all duration-300 transform translate-y-0 opacity-100 pointer-events-auto overflow-hidden flex flex-col backdrop-blur-md bg-red-50/95 dark:bg-red-950/95 text-red-900 dark:text-red-100 border-red-300 dark:border-red-500/40 shadow-red-500/10';

        this.el.innerHTML = `
            <div class="p-3.5 flex flex-col gap-1.5">
                <div class="flex items-center justify-between">
                    <div class="flex items-center gap-2">
                        <div class="w-6 h-6 rounded-full bg-red-500 text-white flex items-center justify-center text-xs shadow-sm">
                            <i class="fas fa-times"></i>
                        </div>
                        <span class="text-xs font-bold text-red-600 dark:text-red-400">换源失败</span>
                    </div>
                    <button onclick="RecoveryToast.dismiss()" class="text-red-400 hover:text-red-600 dark:hover:text-white transition-colors p-1 rounded-lg">
                        <i class="fas fa-times text-xs"></i>
                    </button>
                </div>
                <div class="text-xs text-gray-800 dark:text-gray-100 truncate font-semibold">
                    《${songName}》
                </div>
                <div class="text-xs text-red-600 dark:text-red-300 font-medium">
                    ${message}
                </div>
            </div>
        `;

        if (this.hideTimer) clearTimeout(this.hideTimer);
        this.hideTimer = setTimeout(() => {
            this.dismiss();
        }, 3200);
    },

    dismiss() {
        if (!this.el) return;
        if (this.hideTimer) {
            clearTimeout(this.hideTimer);
            this.hideTimer = null;
        }
        this.el.classList.remove('opacity-100', 'translate-y-0');
        this.el.classList.add('opacity-0', 'translate-y-4');
        setTimeout(() => {
            if (this.el && this.el.parentNode) {
                this.el.parentNode.removeChild(this.el);
            }
            this.el = null;
            this.currentSong = null;
            this.triedHistory = [];
            this.currentStatus = 'loading';
        }, 300);
    },

    isActive() {
        return !!(this.el && !this.el.classList.contains('opacity-0'));
    }
};
window.RecoveryToast = RecoveryToast;

// 通用 Toast 显示函数 (支持宽屏、滚动文字、点击重置倒计时、动态堆叠)
function showToast(type, message, duration = 3000) {
    // 如果常驻试错换源 Toast 处于活跃状态，禁止歌曲解析/加载/降级/换源类提示弹出覆盖底层
    if (typeof RecoveryToast !== 'undefined' && RecoveryToast.isActive()) {
        const suppressKeywords = ['解析成功', '解析失败', '正在加载', '正在为您重新', '命中', '降级', '换源', '备选源', '播放失败'];
        if (suppressKeywords.some(kw => typeof message === 'string' && message.includes(kw))) {
            return;
        }
    }

    const config = {
        success: { bg: 'bg-emerald-500', icon: 'fa-check-circle' },
        info: { bg: 'bg-blue-500', icon: 'fa-info-circle' },
        error: { bg: 'bg-red-500', icon: 'fa-exclamation-circle' }
    };
    const conf = config[type] || config.info;

    const toast = document.createElement('div');
    // 添加 toast-item 类用于后续高度计算
    toast.className = `toast-item fixed right-4 ${conf.bg} text-white px-4 py-3 rounded-lg shadow-lg z-[1000] animate-slide-in flex items-center gap-3 w-80 md:w-96 max-w-[90vw] cursor-pointer transition-all duration-300`;

    // 使用通用跑马灯逻辑，自动检测文字是否超出容器宽度
    const contentHtml = createMarqueeHtml(message, 'flex-1 font-medium');

    toast.innerHTML = `
        <i class="fas ${conf.icon} text-xl shrink-0"></i>
        ${contentHtml}
    `;

    // 避让常驻 Toast，如果 RecoveryToast 存在则向上偏移，防止层叠
    const isRecoveryActive = typeof RecoveryToast !== 'undefined' && RecoveryToast.isActive();
    const bottomBase = isRecoveryActive ? 220 : 96;
    const gap = 12;

    toast.style.visibility = 'hidden';
    document.body.appendChild(toast);

    // 触发动态滚动检测
    applyMarqueeChecks();

    const toastHeight = toast.offsetHeight || 60;
    const shiftAmt = toastHeight + gap;

    document.querySelectorAll('.toast-item').forEach(el => {
        if (el === toast) return;
        const oldB = parseFloat(el.style.bottom || bottomBase);
        const newB = oldB + shiftAmt;
        el.style.bottom = `${newB}px`;
        el.dataset.offset = newB;
    });

    toast.style.bottom = `${bottomBase}px`;
    toast.dataset.offset = bottomBase;
    toast.style.visibility = 'visible';

    let hideTimer = null;

    const startTimer = () => {
        if (hideTimer) clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
            toast.classList.add('opacity-0', 'translate-y-4');
            setTimeout(() => {
                const h = toast.offsetHeight + gap;
                toast.remove();
                document.querySelectorAll('.toast-item').forEach(el => {
                    const elB = parseFloat(el.style.bottom || 0);
                    if (elB > parseFloat(toast.dataset.offset)) {
                        const newB = elB - h;
                        el.style.bottom = `${newB}px`;
                        el.dataset.offset = newB;
                    }
                });
            }, 300);
        }, duration);
    };

    startTimer();

    // 点击事件: 重新计时 (用户请求: 点击了那个信息就重新计时隐藏)
    toast.addEventListener('click', () => {
        // 视觉反馈
        toast.classList.add('scale-[1.02]', 'brightness-110');
        setTimeout(() => toast.classList.remove('scale-[1.02]', 'brightness-110'), 150);

        // 重置计时器
        startTimer();
        console.log('[Toast] Timer reset by click');
    });

    // 鼠标悬停暂停计时 (优化体验)
    toast.addEventListener('mouseenter', () => {
        if (hideTimer) clearTimeout(hideTimer);
    });

    toast.addEventListener('mouseleave', () => {
        startTimer();
    });
}

// 封装旧 API
function showSuccess(message) { showToast('success', message, 2000); }
function showInfo(message, duration = 2000) { showToast('info', message, duration); }
function showError(message) { showToast('error', message, 2000); }

/**
 * 全局加载提示 (showLoading)
 */
function showLoading(message = '正在处理...') {
    if (document.getElementById('global-loading-overlay')) return;

    const overlay = document.createElement('div');
    overlay.id = 'global-loading-overlay';
    overlay.className = "fixed inset-0 z-[200] flex items-center justify-center p-4 animate-fade-in";
    overlay.innerHTML = `
        <div class="absolute inset-0 bg-black/40 backdrop-blur-[2px] transition-opacity duration-300"></div>
        <div class="t-bg-panel rounded-2xl shadow-2xl p-8 flex flex-col items-center gap-4 relative z-[210] border t-border-main animate-slide-up">
            <div class="relative w-12 h-12 flex items-center justify-center">
                <div class="w-12 h-12 rounded-full border-4 border-emerald-100 dark:border-emerald-900/40 border-t-emerald-500 dark:border-t-emerald-500 animate-spin"></div>
                <span class="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <i class="fas fa-music text-emerald-500 text-xs"></i>
                </span>
            </div>
            <p class="text-sm font-bold t-text-main animate-pulse">${message}</p>
        </div>
    `;
    document.body.appendChild(overlay);
}

function hideLoading() {
    const overlay = document.getElementById('global-loading-overlay');
    if (overlay) {
        overlay.classList.add('opacity-0');
        const content = overlay.querySelector('.t-bg-panel');
        if (content) content.classList.add('scale-95');
        setTimeout(() => overlay.remove(), 300);
    }
}
window.showLoading = showLoading;
window.hideLoading = hideLoading;

// 清除所有当前显示的 Toast
function dismissAllToasts() {
    const toasts = document.querySelectorAll('.toast-item');
    toasts.forEach(toast => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(10px)';
        setTimeout(() => toast.remove(), 300);
    });
}
window.dismissAllToasts = dismissAllToasts;


// ========================================
// Sleep Timer Logic
// ========================================

let sleepTimerId = null;
let sleepTimerEnd = 0;

function openSleepTimerModal() {
    const modal = document.getElementById('sleep-timer-modal');
    const content = document.getElementById('sleep-timer-modal-content');
    if (!modal || !content) return;

    modal.classList.remove('hidden');
    modal.classList.add('flex');

    // Trigger animation
    requestAnimationFrame(() => {
        content.classList.remove('scale-95', 'opacity-0');
        content.classList.add('scale-100', 'opacity-100');
    });

    updateSleepTimerModalUI();
}

function closeSleepTimerModal() {
    const modal = document.getElementById('sleep-timer-modal');
    const content = document.getElementById('sleep-timer-modal-content');
    if (!modal || !content) return;

    content.classList.add('scale-95', 'opacity-0');
    content.classList.remove('scale-100', 'opacity-100');

    setTimeout(() => {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }, 300);
}

function setSleepTimer(minutes) {
    cancelSleepTimer();
    const durationMs = minutes * 60 * 1000;
    sleepTimerEnd = Date.now() + durationMs;

    startSleepTimerLoop();
    closeSleepTimerModal();
    showSuccess(`已设置 ${minutes} 分钟后停止播放`);
}

function cancelSleepTimer() {
    if (sleepTimerId) {
        clearInterval(sleepTimerId);
        sleepTimerId = null;
    }
    sleepTimerEnd = 0;

    const countdown = document.getElementById('sleep-timer-countdown');
    const triggerIcon = document.querySelector('#sleep-timer-trigger i');
    const activeStatus = document.getElementById('active-timer-status');

    if (countdown) countdown.classList.add('hidden');
    if (activeStatus) activeStatus.classList.add('hidden');
    if (triggerIcon) {
        triggerIcon.classList.replace('fas', 'far');
        triggerIcon.classList.remove('text-emerald-500');
    }
}

function startSleepTimerLoop() {
    const countdown = document.getElementById('sleep-timer-countdown');
    const triggerIcon = document.querySelector('#sleep-timer-trigger i');

    if (countdown) countdown.classList.remove('hidden');
    if (triggerIcon) {
        triggerIcon.classList.replace('far', 'fas');
        triggerIcon.classList.add('text-emerald-500');
    }

    updateSleepTimerDisplay();
    sleepTimerId = setInterval(() => {
        updateSleepTimerDisplay();
    }, 1000);
}

function updateSleepTimerDisplay() {
    const now = Date.now();
    const remain = sleepTimerEnd - now;

    if (remain <= 0) {
        finishSleepTimer();
        return;
    }

    const minutes = Math.floor(remain / 60000);
    const seconds = Math.floor((remain % 60000) / 1000);
    const timeStr = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

    const countdown = document.getElementById('sleep-timer-countdown');
    const statusCountdown = document.getElementById('status-countdown');

    if (countdown) countdown.innerText = timeStr;
    if (statusCountdown) statusCountdown.innerText = timeStr;
}

function finishSleepTimer() {
    cancelSleepTimer();
    // Use audio.pause directly or togglePlay if music is active
    if (audio && !audio.paused) {
        shouldAutoRecoverPlayback = false;
        if (playbackStallDetectionTimer) {
            clearTimeout(playbackStallDetectionTimer);
            playbackStallDetectionTimer = null;
        }
        audio.pause();
        updatePlayButton(false);
        showInfo('睡眠时间到，音乐已停止播放 🌙');
    }
}

function updateSleepTimerModalUI() {
    const activeStatus = document.getElementById('active-timer-status');
    const customInput = document.getElementById('custom-timer-input');

    if (activeStatus) {
        if (sleepTimerEnd > Date.now()) {
            activeStatus.classList.remove('hidden');
        } else {
            activeStatus.classList.add('hidden');
        }
    }
    if (customInput) customInput.classList.add('hidden');
}

function showCustomTimerInput() {
    const input = document.getElementById('custom-timer-input');
    if (input) input.classList.remove('hidden');
}

function applyCustomTimer() {
    const inputEl = document.getElementById('custom-minutes');
    const val = parseInt(inputEl.value);
    if (val > 0) {
        setSleepTimer(val);
        inputEl.value = '';
    } else {
        showError('请输入正确的时间（分钟）');
    }
}

// 监听模态框外部点击关闭
document.addEventListener('mousedown', (e) => {
    const modal = document.getElementById('sleep-timer-modal');
    const content = document.getElementById('sleep-timer-modal-content');
    if (modal && !modal.classList.contains('hidden') && e.target === modal) {
        closeSleepTimerModal();
    }
});

// 监听窗口大小变化
window.addEventListener('resize', () => {
    const indicator = document.getElementById('lyric-scroll-indicator');
    if (indicator) {
        indicator.dataset.positioned = '';
    }
});

// ========== 页面初始化 ==========
document.addEventListener('DOMContentLoaded', () => {
    console.log('[Init] 页面加载完成');

    // 预加载自定义源数据，确保设置界面和模态框打开时有数据
    loadCustomSources();

    // [优化] 此处不再立即调用 showInitialSearchState()，移至下方的 setTimeout 中

    // [Fix] Listen to scroll event for real-time highlighting
    const lyricContainer = document.getElementById('lyric-container');
    if (lyricContainer) {
        // Core user interaction detection
        // 只有当用户真的 "摸" 了或者是 "滑" 了，才认为是用户滚动
        // 纯 scroll 事件会被 scrollTo 触发，所以不能仅依赖 scroll 事件来 *启动* 手动模式
        const setUserInteracting = () => {
            // 强制清除程序滚动标记，因为用户干预了
            isProgrammaticScroll = false;
            if (window.programmaticScrollTimer) {
                clearTimeout(window.programmaticScrollTimer);
                window.programmaticScrollTimer = null;
            }
        };

        lyricContainer.addEventListener('mousedown', setUserInteracting, { passive: true });
        lyricContainer.addEventListener('touchstart', setUserInteracting, { passive: true });
        lyricContainer.addEventListener('touchmove', setUserInteracting, { passive: true });
        lyricContainer.addEventListener('wheel', setUserInteracting, { passive: true });
        lyricContainer.addEventListener('keydown', setUserInteracting, { passive: true }); // Keyboard arrow keys

        // 使用 passive: true 提高滚动性能
        lyricContainer.addEventListener('scroll', handleLyricScroll, { passive: true });
    }

    // 绑定音质选择
    const qualitySelect = document.getElementById('quality-select');
    if (qualitySelect && settings.preferredQuality) {
        qualitySelect.value = settings.preferredQuality;
    }

    // [优化] 延迟执行非关键初始化逻辑（设置恢复、状态重置、自动登录等）
    // 允许浏览器先完成主要的渲染和 load 事件，释放 PWA 安装按钮并显示刷新图标
    setTimeout(() => {
        console.log('[Init] 启动后台初始化任务...');
        restorePlaybackState();

        // [新增] 延迟显示热搜，避免启动请求堆积（仅在当前处于网络搜索视图时触发，防止覆盖默认入口列表）
        if (typeof showInitialSearchState === 'function' && currentSearchScope === 'network') {
            const searchView = document.getElementById('view-search');
            const searchInput = document.getElementById('search-input');
            if (searchView && !searchView.classList.contains('hidden') && (!searchInput || !searchInput.value.trim())) {
                showInitialSearchState();
            }
        }

        // 监听源切换，自动刷新热搜
        const searchSourceSelect = document.getElementById('search-source');
        if (searchSourceSelect) {
            searchSourceSelect.addEventListener('change', () => {
                const searchInput = document.getElementById('search-input');
                // 仅当处于网络搜索模式且搜索框为空（即处于显示热搜状态）时刷新
                if (currentSearchScope === 'network' && (!searchInput || !searchInput.value.trim())) {
                    showInitialSearchState();
                }
            });
        }

        // 自动连接由缓存恢复入口统一负责，避免并发登录和重复拉取账号设置。
    }, 100);

    // [New] 全局精简播放栏控制函数
    window.setCompactPlaybar = function (compact, showToastMsg = false) {
        const infoEl = document.getElementById('player-song-info');
        const collapseBtn = document.getElementById('btn-collapse-panel');
        if (!infoEl) return;

        if (compact) {
            infoEl.style.display = 'none';
            if (collapseBtn) collapseBtn.style.display = 'none';
            if (showToastMsg) showToast('info', '已开启精简播放控制栏', 1500);
        } else {
            infoEl.style.display = '';
            if (collapseBtn) collapseBtn.style.display = '';
            if (showToastMsg) showToast('info', '已恢复完整播放栏控制', 1500);
        }

        // 重新计算并应用底栏自适应布局高度 (解决手机端 Footer 高度重叠)
        if (window.musicVisualizer && window.musicVisualizer.applySettings) {
            setTimeout(() => window.musicVisualizer.applySettings(), 50);
        }
    };

    // [New] 长按播放键隐藏播放栏内容 (精简模式)
    const btnPlay = document.getElementById('btn-play');
    if (btnPlay) {
        let pressTimer;
        const infoEl = document.getElementById('player-song-info');

        const startPress = (e) => {
            if (e.type === 'mousedown' && e.button !== 0) return; // 仅限左键
            window.playBtnIsLongPress = false;
            pressTimer = setTimeout(() => {
                window.playBtnIsLongPress = true;
                if (navigator.vibrate) navigator.vibrate(50);

                if (infoEl) {
                    const isHidden = infoEl.style.display === 'none';
                    window.setCompactPlaybar(!isHidden, true);
                }
            }, 600); // 600ms = 长按
        };

        const cancelPress = () => {
            if (pressTimer) clearTimeout(pressTimer);
        };

        // 事件绑定
        btnPlay.addEventListener('mousedown', startPress);
        btnPlay.addEventListener('touchstart', startPress, { passive: true });
        btnPlay.addEventListener('mouseup', cancelPress);
        btnPlay.addEventListener('touchend', cancelPress);
        btnPlay.addEventListener('mouseleave', cancelPress);
        btnPlay.addEventListener('touchcancel', cancelPress);
    }
});

// ========================================
// Global Overrides
// ========================================

// Override batch_pagination.js helper to access local currentSearchScope
window.getCurrentActiveListId = function () {
    if (currentSearchScope === 'local_list') return window.currentViewingListId;
    if (currentSearchScope === 'local_all') return 'love';
    return null;
};



// ========================================
// Mobile Optimization Logic
// ========================================

// Mobile Sidebar Toggle
let sidebarBackdropTimer = null;

function toggleSidebar() {
    const sidebar = document.getElementById('main-sidebar');
    const backdrop = document.getElementById('mobile-sidebar-backdrop');
    if (!sidebar) return;

    if (sidebarBackdropTimer) {
        clearTimeout(sidebarBackdropTimer);
        sidebarBackdropTimer = null;
    }

    if (sidebar.classList.contains('-translate-x-full')) {
        // Open with smooth slide-in and backdrop fade-in
        if (backdrop) {
            backdrop.classList.remove('hidden');
            void backdrop.offsetWidth;
            backdrop.classList.remove('opacity-0', 'pointer-events-none');
            backdrop.classList.add('opacity-100', 'pointer-events-auto');
        }
        sidebar.classList.remove('-translate-x-full');
        sidebar.classList.add('translate-x-0');
    } else {
        // Close with smooth slide-out and backdrop fade-out
        sidebar.classList.remove('translate-x-0');
        sidebar.classList.add('-translate-x-full');
        if (backdrop) {
            backdrop.classList.remove('opacity-100', 'pointer-events-auto');
            backdrop.classList.add('opacity-0', 'pointer-events-none');
            sidebarBackdropTimer = setTimeout(() => {
                sidebarBackdropTimer = null;
                if (sidebar.classList.contains('-translate-x-full')) {
                    backdrop.classList.add('hidden');
                }
            }, 300);
        }
    }
}

// Auto-adjust layout on resize
window.addEventListener('resize', () => {
    const sidebar = document.getElementById('main-sidebar');
    const backdrop = document.getElementById('mobile-sidebar-backdrop');
    const expandBtn = document.getElementById('sidebar-expand-btn');

    if (sidebar && window.innerWidth >= 1025) {
        // Reset styles for desktop; preserve saved desktop collapse preference
        if (sidebarBackdropTimer) {
            clearTimeout(sidebarBackdropTimer);
            sidebarBackdropTimer = null;
        }
        sidebar.classList.remove('-translate-x-full', 'translate-x-0');
        try { sidebar.classList.toggle('desktop-collapsed', localStorage.getItem('desktop_sidebar_collapsed') === 'true'); } catch (_) { }
        if (backdrop) {
            backdrop.classList.remove('opacity-100', 'pointer-events-auto');
            backdrop.classList.add('hidden', 'opacity-0', 'pointer-events-none');
        }
        if (expandBtn) {
            if (sidebar.classList.contains('desktop-collapsed')) {
                expandBtn.classList.remove('hidden');
                expandBtn.style.opacity = '1';
                expandBtn.style.pointerEvents = 'auto';
            } else {
                expandBtn.classList.add('hidden');
            }
        }
    } else if (sidebar) {
        // Clear the desktop class without overwriting saved preference
        sidebar.classList.remove('desktop-collapsed');
        if (!sidebar.classList.contains('translate-x-0')) {
            sidebar.classList.add('-translate-x-full');
        }
        if (expandBtn) {
            expandBtn.classList.add('hidden');
        }
    }
});

// ========================================
// Desktop Sidebar Collapse / Expand Logic
// ========================================

// Desktop Sidebar Collapse Toggle
function toggleDesktopSidebar(expand) {
    if (window.innerWidth < 1025) return;
    const sidebar = document.getElementById('main-sidebar');
    const expandBtn = document.getElementById('sidebar-expand-btn');
    if (!sidebar) return;

    const shouldCollapse = expand !== undefined ? !expand : !sidebar.classList.contains('desktop-collapsed');

    if (shouldCollapse) {
        sidebar.classList.add('desktop-collapsed');
        if (expandBtn) {
            expandBtn.classList.remove('hidden');
            requestAnimationFrame(() => {
                expandBtn.style.opacity = '1';
                expandBtn.style.pointerEvents = 'auto';
            });
        }
        try {
            localStorage.setItem('desktop_sidebar_collapsed', 'true');
        } catch (e) { }
    } else {
        sidebar.classList.remove('desktop-collapsed');
        if (expandBtn) {
            expandBtn.style.opacity = '0';
            expandBtn.style.pointerEvents = 'none';
            setTimeout(() => {
                if (!sidebar.classList.contains('desktop-collapsed')) {
                    expandBtn.classList.add('hidden');
                }
            }, 250);
        }
        try {
            localStorage.setItem('desktop_sidebar_collapsed', 'false');
        } catch (e) { }
    }
    if (window.CustomDirManager && typeof window.CustomDirManager.syncSidePanel === 'function') {
        window.CustomDirManager.syncSidePanel();
    }
}

// Initialize desktop sidebar collapse state & shortcut
function initDesktopSidebar() {
    try {
        const isCollapsed = localStorage.getItem('desktop_sidebar_collapsed') === 'true';
        if (isCollapsed && window.innerWidth >= 1025) {
            const sidebar = document.getElementById('main-sidebar');
            const expandBtn = document.getElementById('sidebar-expand-btn');
            if (sidebar) sidebar.classList.add('desktop-collapsed');
            if (expandBtn) {
                expandBtn.classList.remove('hidden');
                expandBtn.style.opacity = '1';
                expandBtn.style.pointerEvents = 'auto';
            }
            if (window.CustomDirManager && typeof window.CustomDirManager.syncSidePanel === 'function') {
                window.CustomDirManager.syncSidePanel();
            }
        }
    } catch (e) { }
}

// Auto init desktop sidebar
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDesktopSidebar);
} else {
    initDesktopSidebar();
}

// 切换详情页封面显示（移动端优化）
function toggleDetailCover() {
    const cover = document.getElementById('mobile-player-cover-container');
    const container = document.getElementById('player-detail-container');
    const lyricsWrapper = document.getElementById('lyrics-wrapper');
    const lyricContent = document.getElementById('lyric-content');
    const detailTitle = document.getElementById('detail-title');
    const viewPlayer = document.getElementById('view-player-detail');
    const nowPlayingHeader = document.getElementById('now-playing-header');

    // 获取标题区域父容器
    const titleParent = lyricsWrapper ? lyricsWrapper.querySelector('div:first-child') : null;

    if (!cover || !container) return;

    // 根据 cover 的透明度状态判断当前是否隐藏
    const isHidden = cover.classList.contains('opacity-0');

    if (!isHidden) {
        // --- 隐藏封面 ---
        cover.style.display = 'none'; // 彻底移除渲染占位
        cover.classList.add('opacity-0', 'scale-90', 'border-0');
        if (viewPlayer) viewPlayer.classList.add('cover-collapsed');
        if (nowPlayingHeader && window.innerWidth <= 1024) {
            nowPlayingHeader.classList.add('opacity-0', 'pointer-events-none');
        }

        // 隐藏封面时，不再需要那么大的 pt-8/md:pt-32。
        // 保留 md:pt-10 左右以避开顶部 Now Playing 即可，让歌词有更多纵向空间
        container.classList.remove('pt-8', 'mt-4', 'md:pt-0', 'md:pt-24');
        container.classList.add('pt-4', 'md:pt-10');

        if (lyricsWrapper) {
            lyricsWrapper.classList.remove('md:w-auto', 'md:max-w-[50%]', 'md:w-[500px]', 'lg:w-[600px]', 'flex-shrink-0');
            lyricsWrapper.classList.add('md:w-2/3', 'mx-auto', 'lyrics-centered');
            // 隐藏封面时允许歌词区域更高
            lyricsWrapper.style.maxHeight = '85vh';
        }

        if (lyricContent) {
            lyricContent.classList.remove('md:items-start', 'md:text-left', 'md:pl-6');
            lyricContent.classList.add('items-center', 'text-center');
        }

        if (titleParent) {
            titleParent.classList.remove('md:text-left', 'md:pl-6');
            titleParent.classList.add('text-center');
        }

        if (detailTitle) {
            detailTitle.classList.remove('md:mx-0');
            detailTitle.classList.add('mx-auto');
        }

        container.classList.add('has-centered-lyrics');

    } else {
        // --- 显示封面 ---
        cover.style.display = 'block'; // 恢复显示
        cover.classList.remove('opacity-0', 'scale-90', 'border-0');
        if (viewPlayer) viewPlayer.classList.remove('cover-collapsed');
        if (nowPlayingHeader) {
            nowPlayingHeader.classList.remove('opacity-0', 'pointer-events-none');
        }

        container.classList.remove('has-centered-lyrics');

        // 恢复当前使用的固定间距
        container.classList.add('gap-4', 'md:gap-20');
        container.classList.remove('pt-8', 'md:pt-32', 'md:pt-10'); // 移除纯歌词专用间距

        // 手机端恢复默认 pt
        if (window.innerWidth < 1025) {
            container.classList.add('pt-8', 'mt-4');
        }


        if (lyricsWrapper) {
            lyricsWrapper.classList.remove('md:w-auto', 'md:max-w-[50%]', 'md:w-2/3', 'mx-auto', 'lyrics-centered');
            // 锁定桌面端宽度，防止长短歌词导致封面抖动
            lyricsWrapper.classList.add('md:w-[500px]', 'lg:w-[600px]', 'flex-shrink-0');
            lyricsWrapper.style.maxHeight = ''; // 恢复默认值
        }

        if (lyricContent) {
            lyricContent.classList.add('items-center', 'md:items-start', 'text-center', 'md:text-left', 'md:pl-6');
        }

        if (titleParent) {
            titleParent.classList.add('text-center', 'md:text-left', 'md:pl-6');
        }

        if (detailTitle) {
            detailTitle.classList.add('md:mx-0');
        }
    }
}

// 启动展开按钮淡化计时器
function startExpandBtnTimer() {
    const expandBtn = document.getElementById('btn-expand-panel');
    if (!expandBtn) return;

    if (expandBtnTimeout) clearTimeout(expandBtnTimeout);
    expandBtn.classList.remove('faint');

    expandBtnTimeout = setTimeout(() => {
        // 只有当播放栏仍处于隐藏状态时才淡化
        const footer = document.getElementById('player-footer');
        if (footer && footer.classList.contains('translate-y-[110%]')) {
            expandBtn.classList.add('faint');
        }
    }, 3000);
}

function getDetailNavActionButtons() {
    return document.querySelectorAll('#btn-toggle-lyrics, .detail-search-action');
}

function setDetailNavButtonsFaint(faint) {
    getDetailNavActionButtons().forEach(btn => {
        btn.classList.toggle('faint', faint);
    });
}

// 启动歌词页顶部导航按钮淡化/隐藏计时器
function startToggleLyricsBtnTimer() {
    const buttons = getDetailNavActionButtons();
    if (!buttons.length) return;

    if (toggleLyricsBtnTimeout) clearTimeout(toggleLyricsBtnTimeout);
    setDetailNavButtonsFaint(false);

    toggleLyricsBtnTimeout = setTimeout(() => {
        // 只有当歌词页面处于显示状态才淡化/隐藏
        const view = document.getElementById('view-player-detail');
        if (view && !view.classList.contains('translate-y-[100%]')) {
            setDetailNavButtonsFaint(true);
        }
    }, 3500);
}

// 页面可见性恢复守护：防止切至后台重开后音调异常与 AudioContext 挂起
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
        if (audio) {
            audio.preservesPitch = true;
            if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;
            if ('mozPreservesPitch' in audio) audio.mozPreservesPitch = true;
            audio.playbackRate = currentPlaybackRate || 1.0;
        }
        if (window._sharedAudioContext && window._sharedAudioContext.state === 'suspended' && audio && !audio.paused) {
            window._sharedAudioContext.resume().catch(() => { });
        }
    }
});

// 移动端手势：在歌词详情页顶部下滑即可顺畅收起/退出歌词视图
document.addEventListener('DOMContentLoaded', () => {
    const detailView = document.getElementById('view-player-detail');
    if (!detailView) return;
    let touchStartY = 0;
    let touchEndY = 0;
    let isSwipeCloseActive = false;

    detailView.addEventListener('touchstart', (e) => {
        isSwipeCloseActive = false;
        if (!isLyricViewOpen || e.touches.length !== 1) return;
        const lyricScrollEl = document.getElementById('lyric-container');
        // 仅在歌词滚动到顶部或触摸顶部导航区域时允许下滑收起
        if (lyricScrollEl && lyricScrollEl.scrollTop > 15 && e.touches[0].clientY > 120) return;
        touchStartY = e.touches[0].clientY;
        touchEndY = touchStartY;
        isSwipeCloseActive = true;
    }, { passive: true });

    detailView.addEventListener('touchmove', (e) => {
        if (!isSwipeCloseActive || !isLyricViewOpen || e.touches.length !== 1) return;
        touchEndY = e.touches[0].clientY;
    }, { passive: true });

    detailView.addEventListener('touchend', () => {
        if (!isSwipeCloseActive || !isLyricViewOpen) {
            isSwipeCloseActive = false;
            return;
        }
        isSwipeCloseActive = false;
        const deltaY = touchEndY - touchStartY;
        if (deltaY > 80) {
            toggleLyrics();
        }
    }, { passive: true });
});

// 切换底部播放栏显示/隐藏 (移动端)
function togglePlayerPanel() {
    const footer = document.getElementById('player-footer');
    const expandBtn = document.getElementById('btn-expand-panel');
    const container = document.getElementById('player-detail-container');

    if (!footer || !expandBtn) return;

    // 检查是否已经隐藏 (通过 transform 判断)
    // 注意: Tailwind 的 translate-y-full 等同于 transform: translateY(100%)
    const isHidden = footer.classList.contains('translate-y-[110%]');

    const views = ['view-search', 'view-discover', 'view-settings', 'view-favorites', 'view-localmusic', 'view-about', 'main-sidebar', 'view-songlist', 'songlist-detail-view', 'view-leaderboard'];
    const playerDetail = document.getElementById('view-player-detail');
    const lyricsWrapper = document.getElementById('lyrics-wrapper');

    if (isHidden) {
        // 显示播放栏
        footer.classList.remove('translate-y-[110%]');
        footer.style.opacity = '1';
        footer.style.pointerEvents = 'auto';

        // 隐藏展开按钮
        expandBtn.classList.remove('translate-y-0', 'scale-100', 'opacity-100');
        expandBtn.classList.add('translate-y-20', 'scale-75', 'opacity-0');

        // 重置状态
        if (expandBtnTimeout) clearTimeout(expandBtnTimeout);
        expandBtn.classList.remove('faint');

        document.body.classList.remove('player-panel-collapsed');
        window.GlobalScrollTop?.syncPlayerClearance();

        // 同步侧边栏底部 Padding (播放栏可见时需要给播放栏留空间)
        const sidebarEl = document.getElementById('main-sidebar');
        if (sidebarEl) {
            sidebarEl.style.paddingBottom = 'calc(7rem + env(safe-area-inset-bottom, 0px))';
        }

        // 歌词页: 增加底部 Padding (避开播放栏)
        if (playerDetail) {
            playerDetail.classList.add('pb-24');
            playerDetail.classList.remove('pb-0');
        }

        // 桌面端: 恢复 md:pt-0 (垂直居中, 无顶部Padding)
        if (container) {
            container.classList.remove('translate-y-12', 'opacity-80', 'scale-95');
            container.classList.remove('md:pt-24', 'md:pt-12');
            container.classList.add('md:pt-0');
        }
    } else {
        // 隐藏播放栏 (向下移出屏幕) 
        footer.classList.add('translate-y-[110%]');
        footer.style.opacity = '0';
        footer.style.pointerEvents = 'none';

        // 停止动画并清除可视化画布，防止在偏移后仍有残留渲染
        if (window.musicVisualizer && window.musicVisualizer.clear) {
            window.musicVisualizer.clear('footer');
        }
        setTimeout(() => {
            expandBtn.classList.remove('translate-y-20', 'scale-75', 'opacity-0');
            expandBtn.classList.add('translate-y-0', 'scale-100', 'opacity-100');
        }, 300);

        // 开启 3s 自动淡化计时器
        startExpandBtnTimer();

        document.body.classList.add('player-panel-collapsed');
        window.GlobalScrollTop?.syncPlayerClearance();

        // 同步侧边栏底部 Padding (播放栏隐藏时只保留安全区域)
        const sidebarEl = document.getElementById('main-sidebar');
        if (sidebarEl) {
            sidebarEl.style.paddingBottom = 'env(safe-area-inset-bottom, 0px)';
        }

        // 歌词页: 移除底部 Padding (利用底部空间)
        if (playerDetail) {
            playerDetail.classList.remove('pb-24');
            playerDetail.classList.add('pb-0');
        }

        // 桌面端: 移除 md:pt-0, 添加 md:pt-24 (避免遮挡顶部 NOW PLAYING)
        // 调整内容容器以填满全屏
        if (container) {
            container.classList.remove('md:pt-0');
            container.classList.add('md:pt-24');
            container.classList.add('translate-y-12', 'opacity-80', 'scale-95');
            // 稍后移除微调，保持丝滑
            setTimeout(() => {
                container.classList.remove('translate-y-12', 'opacity-80', 'scale-95');
            }, 600);
        }
    }

    // [New] 触发可视化模块更新布局 (Padding 处理)
    if (window.musicVisualizer) {
        window.musicVisualizer.applySettings();
    }

    // 重新校准歌词位置 (动画结束后执行)
    setTimeout(() => {
        scrollToActiveLine(true);
    }, 300);
}

// 导出函数
window.togglePlayerPanel = togglePlayerPanel;
window.updateSetting = updateSetting;

// Initialize Sound Effects on first play/click
function initAudioEngine() {
    if (window.soundEffects && !window._audioEngineInited) {
        window.soundEffects.init();
        window._audioEngineInited = true;
        console.log('[AudioEngine] Sound effects initialized via AudioEngine');

        // Ensure Visualizer captures correct source
        if (window.musicVisualizer && window.musicVisualizer.init) {
            window.musicVisualizer.init();
        }

        // iOS: 在用户手势上下文中若开启了后台桥接则同步 anchor audio
        if (window.iOSBackgroundAudio && window.iOSBackgroundAudio.isActive && window.iOSBackgroundAudio.isActive()) {
            window.iOSBackgroundAudio.ensureAnchorPlaying();
        }
    }
}

// Intercept play for audio engine init
const originalTogglePlay = window.togglePlay;
window.togglePlay = function () {
    initAudioEngine();
    if (originalTogglePlay) originalTogglePlay();
};

document.addEventListener('click', initAudioEngine, { once: true });

// Search suggestion requests, IME and keyboard interactions live in their own module.
function hideSearchSuggestions() {
    window.SearchSuggestions?.hide();
}

function handleSearchSubmit(event) {
    window.SearchSuggestions.submit(event);
}

// ===== 持久化 Token 管理逻辑 =====

/**
 * 加载并渲染持久化 Token 配置
 */
async function loadTokenConfig() {
    const section = document.getElementById('token-management-section');
    if (!section) return;

    try {
        const res = await fetch('/api/user/token/config', {
            headers: getUserAuthHeaders()
        });
        if (!res.ok) throw new Error('Failed to load token config');

        const { config } = await res.json();
        const toggle = document.getElementById('setting-enable-persistent-token');
        const container = document.getElementById('token-list-container');

        if (toggle) toggle.checked = config.enabled;

        // [核心改进] 关闭认证时彻底隐藏下方列表
        if (config.enabled) {
            container.classList.remove('hidden', 'opacity-50', 'pointer-events-none');
        } else {
            container.classList.add('hidden');
        }

        // 同步到全局 settings
        settings.enablePersistentToken = config.enabled;

        renderTokenList(config.tokens || []);
    } catch (e) {
        console.error('[Token] Failed to load config:', e);
    }
}

/**
 * 渲染 Token 列表 UI
 */
function renderTokenList(tokens) {
    const list = document.getElementById('token-items');
    if (!list) return;

    if (tokens.length === 0) {
        list.innerHTML = '<div class="text-[10px] t-text-muted text-center py-6 border-2 border-dashed t-border-main rounded-xl italic opacity-60">暂无生成的 API Token</div>';
        return;
    }

    list.innerHTML = tokens.map(t => {
        const masked = `${t.token.slice(0, 6)}...${t.token.slice(-4)}`;
        const isExpired = t.expiresAt && t.expiresAt < Date.now();
        const isDisabled = !!t.disabled;

        return `
        <div class="t-bg-item rounded-3xl p-4 md:p-6 border t-border-main hover:t-border-primary transition-all duration-300 group ${isExpired || isDisabled ? 'opacity-60' : ''}">
            <div class="flex flex-col md:flex-row md:items-start justify-between gap-4">
                <div class="flex-1 min-w-0">
                    <div class="text-sm font-bold t-text-main mb-1.5 truncate flex flex-wrap items-center gap-2">
                        <span>${t.name}</span>
                        <span class="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-500 text-[10px] font-mono border border-emerald-500/20">${masked}</span>
                        ${isExpired ? '<span class="px-2 py-0.5 rounded-full bg-red-500/10 text-red-500 text-[9px] font-bold border border-red-500/20 whitespace-nowrap">已过期</span>' : ''}
                        ${isDisabled ? '<span class="px-2 py-0.5 rounded-full bg-orange-500/10 text-orange-500 text-[9px] font-bold border border-orange-500/20 whitespace-nowrap">已禁用</span>' : ''}
                    </div>
                    <div class="text-[11px] t-text-muted mt-2 flex flex-col sm:flex-row sm:flex-wrap gap-y-1 sm:gap-x-4 items-start sm:items-center opacity-80">
                        <span class="inline-flex items-center gap-1.5"><i class="far fa-calendar-plus opacity-50 text-[10px]"></i> ${new Date(t.createdAt).toLocaleString()}</span>
                        <span class="inline-flex items-center gap-1.5"><i class="far fa-clock opacity-50 text-[10px]"></i> ${t.expiresAt ? new Date(t.expiresAt).toLocaleString() : '永久有效'}</span>
                    </div>
                    ${t.lastUsed ? `<div class="text-[10px] text-emerald-500/90 mt-2 flex items-center gap-1.5 font-medium"><i class="fas fa-history text-[9px]"></i> 最后调用: ${new Date(t.lastUsed).toLocaleString()}</div>` : ''}
                </div>
                
                <div class="flex items-center justify-between md:justify-end gap-3 pt-3 md:pt-0 border-t md:border-0 t-border-main border-dashed">
                    <!-- 状态切换 (使用统一的 Tailwind 样式) -->
                    <div class="flex items-center gap-2">
                        <span class="text-[11px] t-text-muted opacity-70 hidden sm:inline">${isDisabled ? '停用中' : '生效中'}</span>
                        <label class="relative inline-flex items-center cursor-pointer scale-[0.85]">
                            <input type="checkbox" ${!isDisabled ? 'checked' : ''} onchange="handleToggleTokenStatus('${masked}', !this.checked)" class="sr-only peer">
                            <div class="w-11 h-6 bg-gray-200/50 peer-focus:outline-none rounded-full peer dark:bg-gray-700/50 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-emerald-500"></div>
                        </label>
                    </div>
                    
                    <div class="flex items-center gap-1">
                        <button onclick="openTokenLogsModal('${masked}', '${t.name}')" 
                            class="p-2 md:p-2.5 rounded-xl t-bg-track hover:t-bg-primary hover:text-white transition-all group/btn" title="查看日志">
                            <i class="fas fa-list-ul text-[13px] md:text-[14px]"></i>
                        </button>
                        <button onclick="openEditTokenModal('${masked}', '${t.name}', ${t.expiresAt})" 
                            class="p-2 md:p-2.5 rounded-xl t-bg-track hover:t-bg-primary hover:text-white transition-all group/btn" title="编辑信息">
                            <i class="fas fa-pencil-alt text-[13px] md:text-[14px]"></i>
                        </button>
                        <button onclick="copyTokenToClipboard('${t.token}')" 
                            class="p-2 md:p-2.5 rounded-xl t-bg-track hover:bg-blue-500 hover:text-white transition-all group/btn" title="复制 Token">
                            <i class="far fa-copy text-[13px] md:text-[14px]"></i>
                        </button>
                        <button onclick="handleRemoveToken('${t.token}')" 
                            class="p-2 md:p-2.5 rounded-xl t-bg-track hover:bg-red-500 hover:text-white transition-all group/btn" title="删除 Token">
                            <i class="far fa-trash-alt text-[13px] md:text-[14px]"></i>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `
    }).join('');
}

/**
 * 切换单个 Token 的启用/禁用状态
 */
async function handleToggleTokenStatus(tokenMasked, disabled) {
    try {
        const res = await fetch('/api/user/token/toggle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getUserAuthHeaders() },
            body: JSON.stringify({ tokenMasked, disabled })
        });
        if (res.ok) {
            showSuccess(`已${disabled ? '停用' : '启用'}该凭证`);
            loadTokenConfig();
        } else {
            showError('操作失败');
            loadTokenConfig(); // 失败则回刷状态
        }
    } catch (e) {
        showError('请求异常');
        loadTokenConfig();
    }
}

/**
 * 切换 Token 校验功能显隐
 */
async function toggleTokenAuthSetting(enabled, silent = false) {
    try {
        const res = await fetch('/api/user/token/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getUserAuthHeaders() },
            body: JSON.stringify({ enabled })
        });
        if (res.ok) {
            if (!silent) showSuccess(`持久化 Token 已${enabled ? '启用' : '禁用'}`);
            // [核心修复] 使用 updateSetting 联动同步 localStorage 和服务器 settings.json
            await updateSetting('enablePersistentToken', enabled);
            await loadTokenConfig();
        } else {
            throw new Error();
        }
    } catch (e) {
        if (!silent) showError('更新 Token 配置失败');
        // 还原 UI 开关
        const toggle = document.getElementById('setting-enable-persistent-token');
        if (toggle) toggle.checked = !enabled;
    }
}

/**
 * 打开添加 Token 模态框
 */
function openAddTokenModal() {
    const modal = document.getElementById('modal-add-token');
    const content = document.getElementById('modal-add-token-content');
    modal.classList.remove('hidden');
    setTimeout(() => {
        content.classList.remove('scale-95', 'opacity-0');
        content.classList.add('scale-100', 'opacity-100');
    }, 10);

    // 设置为“生成”模式
    document.getElementById('token-modal-title').innerText = '生成持久化 Token';
    document.getElementById('edit-token-masked').value = '';
    document.getElementById('token-modal-submit-btn').innerText = '生成并保存';
    document.getElementById('token-modal-submit-btn').onclick = handleAddToken;

    document.getElementById('add-token-form').classList.remove('hidden');
    document.getElementById('add-token-result').classList.add('hidden');
    document.getElementById('new-token-name').value = '';

    // 初始化有效期 UI
    document.getElementById('new-token-offset-value').value = '';
    document.getElementById('new-token-exact-date').value = '';
    switchTokenExpireMode('offset');
}

/**
 * 切换有效期设置模式
 */
function switchTokenExpireMode(mode) {
    const btnOffset = document.getElementById('btn-expire-offset');
    const btnDate = document.getElementById('btn-expire-date');
    const areaOffset = document.getElementById('expire-offset-area');
    const areaDate = document.getElementById('expire-date-area');

    if (mode === 'offset') {
        btnOffset.classList.add('t-bg-main', 'bg-white', 'dark:bg-white/10', 'shadow-sm');
        btnOffset.classList.remove('t-text-muted');
        btnDate.classList.remove('t-bg-main', 'bg-white', 'dark:bg-white/10', 'shadow-sm');
        btnDate.classList.add('t-text-muted');
        areaOffset.classList.remove('hidden');
        areaDate.classList.add('hidden');
    } else {
        btnDate.classList.add('t-bg-main', 'bg-white', 'dark:bg-white/10', 'shadow-sm');
        btnDate.classList.remove('t-text-muted');
        btnOffset.classList.remove('t-bg-main', 'bg-white', 'dark:bg-white/10', 'shadow-sm');
        btnOffset.classList.add('t-text-muted');
        areaOffset.classList.add('hidden');
        areaDate.classList.remove('hidden');
    }
    // 保存当前模式到全局或临时变量，以便提交时判断
    document.getElementById('modal-add-token').dataset.expireMode = mode;
}

/**
 * 计算选定的过期时间戳
 */
function calculateSelectedExpiresAt() {
    const mode = document.getElementById('modal-add-token').dataset.expireMode;
    if (mode === 'date') {
        const val = document.getElementById('new-token-exact-date').value;
        return val ? new Date(val).getTime() : null;
    } else {
        const val = parseFloat(document.getElementById('new-token-offset-value').value);
        const unit = document.getElementById('new-token-offset-unit').value;
        if (!val || val <= 0) return null;

        const offsetMs = unit === 'h' ? val * 60 * 60 * 1000 : val * 24 * 60 * 60 * 1000;
        return Date.now() + offsetMs;
    }
}

/**
 * 打开编辑 Token 模态框
 */
function openEditTokenModal(tokenMasked, name, expiresAt) {
    const modal = document.getElementById('modal-add-token');
    const content = document.getElementById('modal-add-token-content');
    modal.classList.remove('hidden');
    setTimeout(() => {
        content.classList.remove('scale-95', 'opacity-0');
        content.classList.add('scale-100', 'opacity-100');
    }, 10);

    // 设置为“编辑”模式
    document.getElementById('token-modal-title').innerText = '编辑 Token 信息';
    document.getElementById('edit-token-masked').value = tokenMasked;
    document.getElementById('token-modal-submit-btn').innerText = '保存修改';
    document.getElementById('token-modal-submit-btn').onclick = handleUpdateToken;

    document.getElementById('add-token-form').classList.remove('hidden');
    document.getElementById('add-token-result').classList.add('hidden');
    document.getElementById('new-token-name').value = name || '';

    if (expiresAt) {
        switchTokenExpireMode('date');
        // 将时间戳转为 datetime-local 格式: YYYY-MM-DDTHH:mm
        const date = new Date(expiresAt);
        const yyyy = date.getFullYear();
        const mm = String(date.getMonth() + 1).padStart(2, '0');
        const dd = String(date.getDate()).padStart(2, '0');
        const hh = String(date.getHours()).padStart(2, '0');
        const min = String(date.getMinutes()).padStart(2, '0');
        document.getElementById('new-token-exact-date').value = `${yyyy}-${mm}-${dd}T${hh}:${min}`;
        document.getElementById('new-token-offset-value').value = '';
    } else {
        switchTokenExpireMode('offset');
        document.getElementById('new-token-offset-value').value = '';
        document.getElementById('new-token-exact-date').value = '';
    }
}

/**
 * 处理更新 Token 信息
 */
async function handleUpdateToken() {
    const tokenMasked = document.getElementById('edit-token-masked').value;
    const name = document.getElementById('new-token-name').value.trim();
    const expiresAt = calculateSelectedExpiresAt();

    if (!name) return showError('请填写 Token 名称');

    try {
        const res = await fetch('/api/user/token/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getUserAuthHeaders() },
            body: JSON.stringify({ tokenMasked, name, expiresAt })
        });
        if (res.ok) {
            showSuccess('修改已保存');
            closeAddTokenModal();
            loadTokenConfig();
        } else {
            showError('保存失败');
        }
    } catch (e) {
        showError('请求异常');
    }
}

/**
 * 关闭添加 Token 模态框
 */
function closeAddTokenModal() {
    const modal = document.getElementById('modal-add-token');
    const content = document.getElementById('modal-add-token-content');
    content.classList.add('scale-95', 'opacity-0');
    content.classList.remove('scale-100', 'opacity-100');
    setTimeout(() => modal.classList.add('hidden'), 300);
}

/**
 * 处理添加新 Token
 */
async function handleAddToken() {
    const name = document.getElementById('new-token-name').value.trim();
    const expiresAt = calculateSelectedExpiresAt();

    if (!name) {
        showError('请填写 Token 名称');
        return;
    }

    try {
        const res = await fetch('/api/user/token/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getUserAuthHeaders() },
            body: JSON.stringify({ name, expiresAt })
        });
        const result = await res.json();
        if (result.success) {
            document.getElementById('add-token-form').classList.add('hidden');
            const resultArea = document.getElementById('add-token-result');
            resultArea.classList.remove('hidden');
            document.getElementById('generated-token-value').value = result.token;
            loadTokenConfig();
        } else {
            showError(result.message || '生成失败');
        }
    } catch (e) {
        showError('生成器异常');
    }
}

/**
 * 处理删除 Token
 */
async function handleRemoveToken(token) {
    if (!await showSelect('确定删除', `确定要永久删除此 Token 吗？\n所有使用此凭证的外部工具将立即无法连接。`, { danger: true })) return;
    try {
        const res = await fetch('/api/user/token/remove', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getUserAuthHeaders() },
            body: JSON.stringify({ token: token })
        });
        if (res.ok) {
            showSuccess('Token 已移除');
            loadTokenConfig();
        }
    } catch (e) {
        showError('删除失败');
    }
}

/**
 * 查看 Token 调用日志
 */
let currentViewingTokenMasked = '';

/**
 * 刷新 Token 调用日志记录
 */
async function handleRefreshTokenLogs() {
    if (!currentViewingTokenMasked) return;
    const list = document.getElementById('token-logs-list');
    const refreshBtn = document.getElementById('btn-refresh-token-logs');

    // 增加旋转动画
    if (refreshBtn) {
        const icon = refreshBtn.querySelector('i');
        if (icon) icon.classList.add('animate-spin');
    }

    try {
        const res = await fetch(`/api/user/token/logs?tokenMasked=${encodeURIComponent(currentViewingTokenMasked)}`, {
            headers: getUserAuthHeaders()
        });
        if (!res.ok) throw new Error('Failed to fetch logs');

        const { logs } = await res.json();
        if (!logs || logs.length === 0) {
            list.innerHTML = '<div class="py-12 text-center t-text-muted italic opacity-50">暂无该 Token 的调用日志</div>';
        } else {
            // 解析日志行，美化显示
            list.innerHTML = logs.map(line => {
                // [语义化解析] 提取审计日志核心字段
                const auditMatch = line.match(/used by (.*?) from (.*?) to access (.*?)$/);
                const timeMatch = line.match(/\[([\d-T:\.]+)\]/);
                const timeStr = timeMatch ? timeMatch[1].split('T')[1]?.split('.')[0] || '未知' : '未知';

                // 情况 A: 标准 API 调用流水
                if (auditMatch) {
                    const [, user, ip, url] = auditMatch;
                    return `
                    <div class="p-3.5 rounded-2xl t-bg-track border t-border-main flex flex-col gap-2 transition-all hover:t-border-primary border-transparent">
                        <div class="flex items-center justify-between border-b t-border-main border-dashed pb-2 mb-1 opacity-80">
                            <div class="flex items-center gap-1.5">
                                <i class="fas fa-fingerprint text-[10px] text-emerald-500"></i>
                                <span class="text-[10px] font-bold t-text-main">用户 ${user}</span>
                            </div>
                            <span class="px-2 py-0.5 rounded-lg bg-emerald-500/10 text-emerald-500 font-mono text-[9px]">${timeStr}</span>
                        </div>
                        <div class="space-y-1.5">
                            <div class="flex items-center gap-2 text-[11px] t-text-main">
                                <i class="fas fa-network-wired w-4 opacity-40 text-center"></i>
                                <span class="opacity-50">来源 IP:</span> <span class="font-mono text-emerald-500/80 tracking-tighter">${ip}</span>
                            </div>
                            <div class="flex items-start gap-2 text-[11px] t-text-main">
                                <i class="fas fa-link w-4 opacity-40 text-center mt-0.5"></i>
                                <div class="flex-1">
                                    <span class="opacity-50">请求路径:</span> 
                                    <span class="font-medium break-all text-blue-500/80 ml-1 italic font-mono">${url}</span>
                                </div>
                            </div>
                        </div>
                    </div>`;
                }

                // 情况 B: 系统配置审计 (手动开启/关闭)
                if (line.includes('token auth')) {
                    const isEnabled = line.includes('enabled');
                    return `
                    <div class="p-3 rounded-2xl bg-blue-500/5 border border-blue-500/15 flex items-center justify-between">
                         <div class="flex items-center gap-3">
                             <div class="w-8 h-8 rounded-full bg-blue-500/20 flex items-center justify-center text-blue-500">
                                 <i class="fas ${isEnabled ? 'fa-toggle-on' : 'fa-toggle-off'} text-xs"></i>
                             </div>
                             <div class="text-[11px] t-text-main font-extrabold">全局：${isEnabled ? '启用' : '停用'} API 验证鉴权</div>
                         </div>
                         <span class="text-[9px] t-text-muted opacity-60">${timeStr}</span>
                    </div>`;
                }

                // 情况 C: 原始日志 (兜底显示)
                return `<div class="p-3 t-bg-track rounded-xl t-text-muted text-[10px] opacity-70 italic border t-border-main border-dashed">${line}</div>`;
            }).join('');
        }
    } catch (e) {
        console.error('[TokenLog] Error:', e);
        list.innerHTML = `<div class="py-12 text-center text-red-500 italic opacity-50">拉取日志失败: ${e.message}</div>`;
    } finally {
        if (refreshBtn) {
            setTimeout(() => {
                const icon = refreshBtn.querySelector('i');
                if (icon) icon.classList.remove('animate-spin');
            }, 500);
        }
    }
}

/**
 * 查看 Token 调用日志
 */
async function openTokenLogsModal(tokenMasked, name) {
    currentViewingTokenMasked = tokenMasked;
    const modal = document.getElementById('modal-token-logs');
    const content = document.getElementById('modal-token-logs-content');
    const list = document.getElementById('token-logs-list');
    const nameEl = document.getElementById('log-token-name');

    nameEl.innerText = `Token: ${name} (${tokenMasked})`;
    list.innerHTML = '<div class="py-12 text-center t-text-muted italic opacity-50 animate-pulse">正在从日志服务器拉取记录...</div>';

    modal.classList.remove('hidden');
    setTimeout(() => {
        content.classList.remove('scale-95', 'opacity-0');
        content.classList.add('scale-100', 'opacity-100');
    }, 10);

    handleRefreshTokenLogs();
}

/**
 * 关闭 Token 调用日志模态框
 */
function closeTokenLogsModal() {
    const modal = document.getElementById('modal-token-logs');
    const content = document.getElementById('modal-token-logs-content');
    if (content) {
        content.classList.add('scale-95', 'opacity-0', 'duration-300');
        content.classList.remove('scale-100', 'opacity-100');
    }
    setTimeout(() => {
        if (modal) modal.classList.add('hidden');
    }, 300);
}

/**
 * 复制到剪切板
 */
function copyTokenToClipboard(token) {
    if (!token) return;
    navigator.clipboard.writeText(token).then(() => showSuccess('Token 已复制到剪贴板'));
}

function copyGeneratedToken() {
    const val = document.getElementById('generated-token-value').value;
    if (val) {
        navigator.clipboard.writeText(val).then(() => showSuccess('Token 已成功保存至剪贴板'));
    }
}

// 暴漏到全局
window.toggleTokenAuthSetting = toggleTokenAuthSetting;
window.openAddTokenModal = openAddTokenModal;
window.closeAddTokenModal = closeAddTokenModal;
window.handleAddToken = handleAddToken;
window.handleRemoveToken = handleRemoveToken;
window.openTokenLogsModal = openTokenLogsModal;
window.closeTokenLogsModal = closeTokenLogsModal;
window.handleRefreshTokenLogs = handleRefreshTokenLogs;
window.copyTokenToClipboard = copyTokenToClipboard;
window.copyGeneratedToken = copyGeneratedToken;
window.loadTokenConfig = loadTokenConfig;

// ===== 汽水音乐用户画像、匿名设备与扫码登录管理 =====
let _qishuiProfileCache = { enabled: false, mode: 'anonymous', reportPreference: false };
let _qishuiQrPollTimer = null;
let _qishuiQrKey = null;

function renderQishuiProfileUI(profile) {
    _qishuiProfileCache = profile || { enabled: false, mode: 'anonymous', reportPreference: false };
    const toggle = document.getElementById('setting-enable-qishui-profile');
    const body = document.getElementById('qishui-profile-body');
    const anonBtn = document.getElementById('qishui-mode-anon-btn');
    const accBtn = document.getElementById('qishui-mode-account-btn');
    const anonPanel = document.getElementById('qishui-anon-panel');
    const accPanel = document.getElementById('qishui-account-panel');
    const devEl = document.getElementById('qishui-anon-device-id');
    const unlinked = document.getElementById('qishui-account-unlinked');
    const linked = document.getElementById('qishui-account-linked');
    const avatar = document.getElementById('qishui-account-avatar');
    const nickname = document.getElementById('qishui-account-nickname');
    const vip = document.getElementById('qishui-account-vip');
    const accId = document.getElementById('qishui-account-id');
    const reportToggle = document.getElementById('setting-qishui-report-pref');

    if (toggle) toggle.checked = Boolean(_qishuiProfileCache.enabled);
    if (body) body.classList.toggle('hidden', !_qishuiProfileCache.enabled);

    const isAccount = _qishuiProfileCache.mode === 'account';
    const activeCls = 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border-cyan-500/40';
    const inactiveCls = 't-bg-panel t-text-muted t-border-main hover:border-cyan-500/30';
    if (anonBtn) anonBtn.className = `flex-1 py-1.5 px-3 rounded-xl text-xs font-semibold border transition-all ${!isAccount ? activeCls : inactiveCls}`;
    if (accBtn) accBtn.className = `flex-1 py-1.5 px-3 rounded-xl text-xs font-semibold border transition-all ${isAccount ? activeCls : inactiveCls}`;

    if (anonPanel) anonPanel.classList.toggle('hidden', isAccount);
    if (accPanel) accPanel.classList.toggle('hidden', !isAccount);
    if (devEl) devEl.textContent = _qishuiProfileCache.deviceId || '-';

    const hasAccount = Boolean(_qishuiProfileCache.account?.id);
    if (unlinked) unlinked.classList.toggle('hidden', hasAccount);
    if (linked) linked.classList.toggle('hidden', !hasAccount);
    if (hasAccount) {
        const avatarFallback = document.getElementById('qishui-account-avatar-fallback');
        const nonVip = document.getElementById('qishui-account-nonvip');
        const statusBadge = document.getElementById('qishui-account-status-badge');
        const accDeviceEl = document.getElementById('qishui-account-device-id');
        const expiryEl = document.getElementById('qishui-account-expiry');
        const renewTipEl = document.getElementById('qishui-account-renew-tip');
        if (avatar) {
            if (_qishuiProfileCache.account.avatar && /^https?:\/\//i.test(_qishuiProfileCache.account.avatar)) {
                avatar.src = _qishuiProfileCache.account.avatar;
                avatar.classList.remove('hidden');
                if (avatarFallback) avatarFallback.classList.add('hidden');
            } else {
                avatar.classList.add('hidden');
                if (avatarFallback) avatarFallback.classList.remove('hidden');
            }
        }
        if (nickname) nickname.textContent = _qishuiProfileCache.account.nickname || '汽水用户';
        if (vip) vip.classList.toggle('hidden', !_qishuiProfileCache.account.isVip);
        if (nonVip) nonVip.classList.toggle('hidden', Boolean(_qishuiProfileCache.account.isVip));
        if (accId) accId.textContent = `UID: ${_qishuiProfileCache.account.id}`;
        if (accDeviceEl) accDeviceEl.textContent = _qishuiProfileCache.deviceId || '-';
        if (expiryEl) {
            const exp = Number(_qishuiProfileCache.account.expiresAt || 0);
            expiryEl.textContent = exp > 0 ? new Date(exp).toLocaleString() : '自动续期';
        }
        if (renewTipEl) {
            const exp = Number(_qishuiProfileCache.account.expiresAt || 0);
            if (_qishuiProfileCache.credentialExpired) {
                renewTipEl.textContent = '当前凭证续期失败或已失效，请点击「换绑」重新扫码登录';
            } else if (exp > 0) {
                const renewAt = new Date(exp - 3600_000).toLocaleString();
                renewTipEl.textContent = `${renewAt} （刷新立即续期）`;
            } else {
                renewTipEl.textContent = '到期前 1 小时内请求接口时自动续期（也可点右侧刷新立即续期）';
            }
        }
        if (statusBadge) {
            if (_qishuiProfileCache.credentialExpired) {
                statusBadge.textContent = '凭证已失效';
                statusBadge.className = 'px-1.5 py-0.5 rounded text-[10px] font-medium bg-red-500/15 text-red-500';
            } else {
                statusBadge.textContent = '凭证有效';
                statusBadge.className = 'px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-600 dark:text-emerald-300';
            }
        }
    }

    if (reportToggle) {
        reportToggle.checked = Boolean(_qishuiProfileCache.reportPreference);
        reportToggle.disabled = !hasAccount || !isAccount;
    }

    window.DiscoverManager?.syncQishuiProfileState?.(_qishuiProfileCache);
}

async function loadQishuiProfile(verify = false) {
    try {
        const url = verify ? '/api/music/qishui/profile?verify=1' : '/api/music/qishui/profile';
        const res = await fetch(url, { headers: getUserAuthHeaders() });
        if (!res.ok) return;
        const data = await res.json();
        if (data?.profile) {
            renderQishuiProfileUI(data.profile);
            if (verify) {
                showSuccess(data.profile.credentialExpired ? '汽水凭证已失效，请重新扫码' : '汽水账号状态已刷新');
            }
        }
    } catch (e) {
        console.error('[Qishui] Failed to load profile:', e);
    }
}

async function saveQishuiProfilePatch(patch) {
    try {
        const res = await fetch('/api/music/qishui/profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getUserAuthHeaders() },
            body: JSON.stringify(patch),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) throw new Error(data?.message || '保存失败');
        renderQishuiProfileUI(data.profile);
        return data.profile;
    } catch (e) {
        showError('更新汽水设置失败: ' + (e.message || ''));
        await loadQishuiProfile();
        return null;
    }
}

async function toggleQishuiProfileEnabled(enabled) {
    const profile = await saveQishuiProfilePatch({ enabled: Boolean(enabled) });
    if (profile) {
        showSuccess(profile.enabled ? '已开启汽水用户画像' : '已关闭汽水用户画像并清理本地凭证');
    }
}

async function setQishuiProfileMode(mode) {
    if (mode === _qishuiProfileCache.mode) return;
    if (mode === 'anonymous' && _qishuiProfileCache.mode === 'account' && _qishuiProfileCache.account?.id) {
        openQishuiSwitchModal();
        return;
    }
    if (mode === 'account') {
        if (!_qishuiProfileCache.account?.id) {
            openQishuiQrModal();
            return;
        }
        const profile = await saveQishuiProfilePatch({ enabled: true, mode: 'account' });
        if (profile) showSuccess('已切换回汽水账号（免重新登录）');
        return;
    }
    await saveQishuiProfilePatch({ enabled: true, mode });
}

function openQishuiSwitchModal() {
    const modal = document.getElementById('qishui-switch-mode-modal');
    const nameEl = document.getElementById('qishui-switch-account-name');
    if (nameEl) nameEl.textContent = _qishuiProfileCache.account?.nickname || _qishuiProfileCache.account?.id || '';
    if (modal) {
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }
}

function closeQishuiSwitchModal() {
    const modal = document.getElementById('qishui-switch-mode-modal');
    if (modal) {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }
}

async function confirmQishuiSwitchToAnon(clearCredential) {
    closeQishuiSwitchModal();
    const profile = await saveQishuiProfilePatch({
        enabled: true,
        mode: 'anonymous',
        clearCredential: Boolean(clearCredential),
    });
    if (profile) {
        showSuccess(clearCredential ? '已删除汽水登录凭证并切换为匿名设备' : '已切换为匿名设备（已保留登录凭证）');
    }
}

async function regenerateQishuiDevice() {
    try {
        const res = await fetch('/api/music/qishui/device/regenerate', {
            method: 'POST',
            headers: getUserAuthHeaders(),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) throw new Error(data?.message || '重新生成失败');
        cancelEditQishuiDevice();
        renderQishuiProfileUI(data.profile);
        showSuccess('已生成新的匿名设备 ID');
    } catch (e) {
        showError('重新生成失败: ' + (e.message || ''));
    }
}

function editQishuiDevice() {
    const wrap = document.getElementById('qishui-anon-device-edit-wrap');
    const input = document.getElementById('qishui-anon-device-input');
    if (input) input.value = _qishuiProfileCache.deviceId || '';
    if (wrap) wrap.classList.remove('hidden');
    input?.focus();
}

function cancelEditQishuiDevice() {
    const wrap = document.getElementById('qishui-anon-device-edit-wrap');
    if (wrap) wrap.classList.add('hidden');
}

async function saveCustomQishuiDevice() {
    const input = document.getElementById('qishui-anon-device-input');
    const val = (input?.value || '').trim();
    if (!/^[1-9]\d{18}$/.test(val)) {
        showError('设备 ID 须为 19 位纯数字且首位不为 0');
        return;
    }
    try {
        const res = await fetch('/api/music/qishui/device/custom', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getUserAuthHeaders() },
            body: JSON.stringify({ deviceId: val }),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) throw new Error(data?.message || '保存失败');
        cancelEditQishuiDevice();
        renderQishuiProfileUI(data.profile);
        showSuccess('已保存自定义匿名设备 ID');
    } catch (e) {
        showError('保存失败: ' + (e.message || ''));
    }
}

async function toggleQishuiReportPreference(enabled) {
    const profile = await saveQishuiProfilePatch({ reportPreference: Boolean(enabled) });
    if (profile) {
        showSuccess(profile.reportPreference ? '已开启喜好上报到汽水' : '已关闭喜好上报');
    }
}

function stopQishuiQrPolling() {
    if (_qishuiQrPollTimer) {
        clearInterval(_qishuiQrPollTimer);
        _qishuiQrPollTimer = null;
    }
}

async function openQishuiQrModal() {
    stopQishuiQrPolling();
    const modal = document.getElementById('qishui-qr-modal');
    const img = document.getElementById('qishui-qr-img');
    const loading = document.getElementById('qishui-qr-loading');
    const status = document.getElementById('qishui-qr-status');
    const refreshBtn = document.getElementById('qishui-qr-refresh-btn');
    if (!modal) return;

    modal.classList.remove('hidden');
    modal.classList.add('flex');
    if (img) img.classList.add('hidden');
    if (loading) loading.classList.remove('hidden');
    if (refreshBtn) refreshBtn.classList.add('hidden');
    if (status) status.textContent = '正在获取二维码...';

    try {
        const res = await fetch('/api/music/qishui/auth/qr/start', {
            method: 'POST',
            headers: getUserAuthHeaders(),
        });
        const data = await res.json();
        if (!res.ok || !data?.key || !data?.imageUrl) throw new Error(data?.message || '获取二维码失败');
        _qishuiQrKey = data.key;
        if (img) {
            img.src = data.imageUrl;
            img.classList.remove('hidden');
        }
        if (loading) loading.classList.add('hidden');
        if (status) status.textContent = '请使用汽水音乐或抖音 App 扫码';

        _qishuiQrPollTimer = setInterval(async () => {
            if (!_qishuiQrKey) return;
            try {
                const checkRes = await fetch(`/api/music/qishui/auth/qr/check?key=${encodeURIComponent(_qishuiQrKey)}`, {
                    headers: getUserAuthHeaders(),
                });
                const checkData = await checkRes.json();
                if (!checkRes.ok) throw new Error(checkData?.message || '检查状态失败');
                if (checkData.state === 'scanned') {
                    if (status) status.textContent = '已扫码，请在手机上确认授权';
                } else if (checkData.state === 'confirmed') {
                    stopQishuiQrPolling();
                    _qishuiQrKey = null;
                    if (checkData.profile) renderQishuiProfileUI(checkData.profile);
                    closeQishuiQrModal();
                    showSuccess('汽水账号登录成功');
                } else if (checkData.state === 'expired' || checkData.state === 'refused') {
                    stopQishuiQrPolling();
                    _qishuiQrKey = null;
                    if (status) status.textContent = checkData.state === 'refused' ? '已拒绝授权' : '二维码已过期，请刷新';
                    if (refreshBtn) refreshBtn.classList.remove('hidden');
                }
            } catch (err) {
                console.error('[Qishui] QR poll error:', err);
            }
        }, 2000);
    } catch (e) {
        if (loading) loading.classList.add('hidden');
        if (status) status.textContent = e.message || '获取二维码失败';
        if (refreshBtn) refreshBtn.classList.remove('hidden');
    }
}

function closeQishuiQrModal() {
    stopQishuiQrPolling();
    const key = _qishuiQrKey;
    _qishuiQrKey = null;
    if (key) {
        void fetch('/api/music/qishui/auth/qr/cancel', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getUserAuthHeaders() },
            body: JSON.stringify({ key }),
        }).catch(() => { });
    }
    const modal = document.getElementById('qishui-qr-modal');
    if (modal) {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }
}

async function logoutQishuiAccount() {
    try {
        const res = await fetch('/api/music/qishui/auth/logout', {
            method: 'POST',
            headers: getUserAuthHeaders(),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) throw new Error(data?.message || '退出失败');
        renderQishuiProfileUI(data.profile);
        showSuccess('已退出汽水账号');
    } catch (e) {
        showError('退出汽水账号失败: ' + (e.message || ''));
    }
}

async function reportQishuiFeedback(song, action) {
    if (!song || !_qishuiProfileCache?.enabled || _qishuiProfileCache.mode !== 'account' || !_qishuiProfileCache.reportPreference) return;
    const rawId = song?.meta?.qishuiTrackId || (song?.source === 'qishui' ? String(song.songId || song.id || '').replace(/^qishui_/, '') : '');
    if (!rawId) return;
    try {
        await fetch('/api/music/qishui/feedback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getUserAuthHeaders() },
            body: JSON.stringify({ trackId: rawId, action }),
        });
    } catch (_) { /* silent background feedback */ }
}

window.loadQishuiProfile = loadQishuiProfile;
window.toggleQishuiProfileEnabled = toggleQishuiProfileEnabled;
window.setQishuiProfileMode = setQishuiProfileMode;
window.openQishuiSwitchModal = openQishuiSwitchModal;
window.closeQishuiSwitchModal = closeQishuiSwitchModal;
window.confirmQishuiSwitchToAnon = confirmQishuiSwitchToAnon;
window.regenerateQishuiDevice = regenerateQishuiDevice;
window.editQishuiDevice = editQishuiDevice;
window.cancelEditQishuiDevice = cancelEditQishuiDevice;
window.saveCustomQishuiDevice = saveCustomQishuiDevice;
window.toggleQishuiReportPreference = toggleQishuiReportPreference;
window.openQishuiQrModal = openQishuiQrModal;
window.closeQishuiQrModal = closeQishuiQrModal;
window.logoutQishuiAccount = logoutQishuiAccount;
window.reportQishuiFeedback = reportQishuiFeedback;

// ── 全新自定义下拉框管理模块 ──
// ── 全新自定义下拉框管理模块 (Portal 模式版) ──
window.CustomSelectManager = {
    initAll() {
        document.querySelectorAll('select:not(.cs-hidden)').forEach(select => {
            this.init(select);
        });
    },
    init(select) {
        if (select.classList.contains('cs-hidden')) return;

        // 创建包装器，继承原 select 的布局类（如 flex-1, flex-shrink-0）
        const wrapper = document.createElement('div');
        wrapper.className = 'cs-wrapper';
        // 提取布局类
        const layoutClasses = Array.from(select.classList).filter(c =>
            c.startsWith('flex-') || c.startsWith('md:flex-') ||
            c.startsWith('w-') || c.startsWith('md:w-') ||
            c.startsWith('shrink-') || c.startsWith('md:shrink-')
        );
        if (layoutClasses.length) wrapper.classList.add(...layoutClasses);
        if (select.id) wrapper.id = 'cs-w-' + select.id;

        const trigger = document.createElement('div');
        trigger.className = 'cs-trigger';

        // 精准克隆外观属性以防止大小不一致 (匹配 Tailwind 值)
        if (select.classList.contains('px-4')) { trigger.style.paddingLeft = '1rem'; trigger.style.paddingRight = '1rem'; }
        if (select.classList.contains('py-3')) { trigger.style.paddingTop = '0.75rem'; trigger.style.paddingBottom = '0.75rem'; }
        if (select.classList.contains('py-2')) { trigger.style.paddingTop = '0.5rem'; trigger.style.paddingBottom = '0.5rem'; }
        if (select.classList.contains('rounded-xl')) trigger.style.borderRadius = '0.75rem';
        if (select.classList.contains('text-sm')) trigger.style.fontSize = '0.875rem';
        if (select.classList.contains('font-medium')) trigger.style.fontWeight = '500';

        const text = document.createElement('span');
        text.className = 'cs-trigger-text truncate mr-2';

        const icon = document.createElement('i');
        icon.className = 'fas fa-chevron-down cs-trigger-icon';

        trigger.appendChild(text);
        trigger.appendChild(icon);
        wrapper.appendChild(trigger);

        // 隐藏原始 select
        select.classList.add('cs-hidden');
        select.style.display = 'none';
        select.parentNode.insertBefore(wrapper, select);

        trigger.onclick = (e) => {
            e.stopPropagation();
            const isActive = wrapper.classList.contains('active');
            if (isActive) {
                this.closeAll();
            } else {
                this.closeAll();
                this.open(select, wrapper, trigger);
            }
        };

        // 初始同步 UI
        this.syncUI(select, wrapper);

        // 劫持 value 属性以支持 JS 赋值同步
        try {
            const originalSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
            Object.defineProperty(select, 'value', {
                set: function (val) {
                    originalSetter.call(this, val);
                    window.CustomSelectManager.syncUI(this);
                },
                get: function () {
                    return Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').get.call(this);
                },
                configurable: true
            });
        } catch (e) { console.warn('[CustomSelect] Value hijack failed:', e); }
    },
    open(select, wrapper, trigger) {
        wrapper.classList.add('active');

        // 创建下拉菜单并存入 body
        const dropdown = document.createElement('div');
        dropdown.className = 'cs-dropdown custom-scrollbar portal-active';
        dropdown.id = 'cs-dropdown-' + (select.id || Math.random().toString(36).substr(2, 9));

        const optionsList = document.createElement('ul');
        optionsList.className = 'cs-options';

        Array.from(select.options).forEach(opt => {
            if (opt.disabled) return;
            const li = document.createElement('li');
            li.className = 'cs-option' + (opt.selected ? ' selected' : '');
            const optionLabel = document.createElement('span'); optionLabel.textContent = opt.text;
            const check = document.createElement('i'); check.className = 'fas fa-check'; li.append(optionLabel, check);

            li.onclick = (e) => {
                e.stopPropagation();
                select.value = opt.value;
                select.dispatchEvent(new Event('change'));
                this.syncUI(select, wrapper);
                this.closeAll();
            };
            optionsList.appendChild(li);
        });

        dropdown.appendChild(optionsList);
        const dialogHost = select.closest('dialog[open]');
        (dialogHost || document.body).appendChild(dropdown);
        dropdown._dialogHost = dialogHost;

        // 计算位置
        this.reposition(trigger, dropdown);

        // 监听滚动以保持同步或关闭
        window.addEventListener('scroll', this.handleScrollOrResize, true);
        window.addEventListener('resize', this.handleScrollOrResize);

        requestAnimationFrame(() => {
            dropdown.classList.add('visible');
        });
    },
    reposition(trigger, dropdown) {
        const rect = trigger.getBoundingClientRect();
        dropdown.style.width = rect.width + 'px';
        const host = dropdown._dialogHost;
        const hostRect = host?.getBoundingClientRect();
        dropdown.style.left = (host ? rect.left - hostRect.left + host.scrollLeft - host.clientLeft : rect.left + window.scrollX) + 'px';

        // 检查空间，自动决定向上还是向下展开
        const spaceBelow = (hostRect ? Math.min(window.innerHeight, hostRect.bottom) : window.innerHeight) - rect.bottom;
        const dropdownHeight = dropdown.offsetHeight || 260;

        const offsetTop = host ? -hostRect.top + host.scrollTop - host.clientTop : window.scrollY;
        const spaceAbove = rect.top - (hostRect?.top || 0);
        if (spaceBelow < dropdownHeight && spaceAbove > spaceBelow) {
            dropdown.style.maxHeight = Math.max(80, Math.min(280, spaceAbove - 10)) + 'px';
            dropdown.style.top = (rect.top + offsetTop - Math.min(dropdownHeight, Math.max(80, spaceAbove - 10)) - 6) + 'px';
            dropdown.classList.add('open-up');
        } else {
            dropdown.style.maxHeight = Math.max(80, Math.min(280, spaceBelow - 10)) + 'px';
            dropdown.style.top = (rect.bottom + offsetTop + 4) + 'px';
            dropdown.classList.remove('open-up');
        }
    },
    handleScrollOrResize(e) {
        if (e && e.target && e.target.closest && e.target.closest('.cs-dropdown')) {
            return;
        }
        window.CustomSelectManager.closeAll();
    },
    syncUI(select, wrapper) {
        if (!wrapper) wrapper = select.previousSibling;
        if (!wrapper || !wrapper.classList.contains('cs-wrapper')) return;

        const textEl = wrapper.querySelector('.cs-trigger-text');
        const selectedOpt = select.options[select.selectedIndex];
        if (selectedOpt) {
            textEl.innerText = selectedOpt.text;
            this.updateHighlight(select, wrapper);
        }
    },
    updateHighlight(select, wrapper) {
        const val = select.value;
        let isDefault = false;
        if (select.id && typeof SETTINGS_UI_MAP !== 'undefined' && typeof DEFAULT_SETTINGS !== 'undefined') {
            const key = Object.keys(SETTINGS_UI_MAP).find(k => SETTINGS_UI_MAP[k].id === select.id);
            if (key && DEFAULT_SETTINGS[key] !== undefined) {
                isDefault = (String(val) === String(DEFAULT_SETTINGS[key]));
            }
        }

        if (!select.id || isDefault || ['all', 'none', 'root', 'mtime', 'desc', 'wy', '20', 'song'].includes(val)) {
            wrapper.classList.remove('highlight');
        } else {
            wrapper.classList.add('highlight');
        }
    },
    closeAll() {
        document.querySelectorAll('.cs-wrapper.active').forEach(w => w.classList.remove('active'));
        document.querySelectorAll('.cs-dropdown.portal-active').forEach(d => {
            d.remove();
        });
        window.removeEventListener('scroll', this.handleScrollOrResize, true);
        window.removeEventListener('resize', this.handleScrollOrResize);
    }
};

document.addEventListener('click', (e) => {
    if (!e.target.closest('.cs-wrapper') && !e.target.closest('.cs-dropdown')) {
        window.CustomSelectManager.closeAll();
    }
});

// 初始化
document.addEventListener('DOMContentLoaded', () => {
    window.CustomSelectManager.initAll();
    window.GlobalScrollTop.init();
});

// 全局返回置顶与底部播放栏高度同步管理器
window.GlobalScrollTop = {
    threshold: 280,
    _initialized: false,
    _footerObserver: null,
    getActiveScroller() {
        const playerDetail = document.getElementById('view-player-detail');
        if (playerDetail && !playerDetail.classList.contains('hidden') && playerDetail.classList.contains('opacity-100')) {
            return null;
        }
        const isShown = (el) => el && !el.classList.contains('hidden');
        if (isShown(document.getElementById('view-discover'))) {
            return document.getElementById('discover-scroll-container');
        }
        if (isShown(document.getElementById('view-songlist'))) {
            const detail = document.getElementById('songlist-detail-view');
            if (detail && !detail.classList.contains('hidden') && !detail.classList.contains('translate-x-full')) {
                const isMobilePlaylistScroll = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
                    && window.matchMedia('(max-width: 1024px)').matches;
                return document.getElementById(isMobilePlaylistScroll ? 'sl-detail-scroll' : 'sl-detail-list');
            }
            return document.getElementById('songlist-grid');
        }
        if (isShown(document.getElementById('view-search'))) {
            return document.getElementById('search-results');
        }
        if (isShown(document.getElementById('view-leaderboard'))) {
            return document.getElementById('lb-songs-list');
        }
        if (isShown(document.getElementById('view-localmusic'))) {
            return document.getElementById('lm-list-container');
        }
        if (isShown(document.getElementById('view-settings'))) {
            return document.getElementById('view-settings');
        }
        if (isShown(document.getElementById('view-about'))) {
            return document.getElementById('view-about');
        }
        return null;
    },
    sync() {
        const btn = document.getElementById('global-scroll-top-btn');
        if (!btn) return;
        const scroller = this.getActiveScroller();
        const visible = !!(scroller && scroller.scrollTop >= this.threshold);
        btn.classList.toggle('is-visible', visible);
    },
    scrollToTop() {
        const scroller = this.getActiveScroller();
        if (scroller) {
            scroller.scrollTo({ top: 0, behavior: 'smooth' });
        }
    },
    syncPlayerClearance() {
        const footer = document.getElementById('player-footer');
        if (!footer) return;
        const collapsed = footer.classList.contains('translate-y-[110%]');
        if (collapsed) {
            document.documentElement.style.setProperty('--player-bar-clearance', '0px');
            document.body.classList.add('player-panel-collapsed');
        } else {
            const h = Math.ceil(footer.getBoundingClientRect().height || 96);
            document.documentElement.style.setProperty('--player-bar-clearance', `${h}px`);
            document.body.classList.remove('player-panel-collapsed');
        }
    },
    init() {
        if (this._initialized) return;
        this._initialized = true;
        const scrollerIds = [
            'discover-scroll-container',
            'songlist-grid',
            'sl-detail-scroll',
            'sl-detail-list',
            'search-results',
            'lb-songs-list',
            'lm-list-container',
            'view-settings',
            'view-about'
        ];
        scrollerIds.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener('scroll', () => this.sync(), { passive: true });
            }
        });
        const detailView = document.getElementById('songlist-detail-view');
        if (detailView && typeof MutationObserver !== 'undefined') {
            new MutationObserver(() => this.sync()).observe(detailView, {
                attributes: true,
                attributeFilter: ['class']
            });
        }
        const playerDetail = document.getElementById('view-player-detail');
        if (playerDetail && typeof MutationObserver !== 'undefined') {
            new MutationObserver(() => this.sync()).observe(playerDetail, {
                attributes: true,
                attributeFilter: ['class']
            });
        }
        const footer = document.getElementById('player-footer');
        if (footer && typeof ResizeObserver !== 'undefined') {
            this._footerObserver = new ResizeObserver(() => this.syncPlayerClearance());
            this._footerObserver.observe(footer);
        }
        window.addEventListener('resize', () => this.syncPlayerClearance(), { passive: true });
        this.syncPlayerClearance();
        this.sync();
    }
};