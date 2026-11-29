// 聚合搜索：把各平台上的同一位歌手或同一张专辑合并为一条，支持主平台优先级、信息补全与相关度排序。
// 合并后的条目保留主平台条目字段，其余平台条目挂在 _alternates 上，汇总信息通过 summary() 获取。
(function () {
    const fold = text => String(text || '').normalize('NFKC').trim().toLowerCase();
    const compact = text => fold(text).replace(/[\s·・,，.。!！?？:：;；'"‘’“”《》<>【】[\]()（）\-_/\\]/g, '');
    const stripParen = text => fold(text).replace(/[（(\[【].*?[）)\]】]/g, ' ').trim();

    function extractParenTokens(text) {
        const str = fold(text);
        const tokens = [];
        const re = /[（(\[【]([^）)\]】]+)[）)\]】]/g;
        let match;
        while ((match = re.exec(str)) !== null) {
            const inner = compact(match[1]);
            if (inner) tokens.push(inner);
        }
        return tokens;
    }

    function singerKeys(singer) {
        const keys = new Set();
        if (!singer) return keys;
        const add = val => {
            const k = compact(val);
            if (k) keys.add(k);
        };
        add(singer.name);
        add(stripParen(singer.name));
        extractParenTokens(singer.name).forEach(k => keys.add(k));
        if (Array.isArray(singer.alias)) {
            for (const a of singer.alias) {
                add(a);
                add(stripParen(a));
            }
        }
        return keys;
    }

    function sameSinger(a, b) {
        if (!a || !b) return false;
        const left = singerKeys(a);
        const right = singerKeys(b);
        if (!left.size || !right.size) return false;
        for (const k of left) {
            if (right.has(k)) return true;
        }
        return false;
    }

    const VARIOUS_ARTISTS = new Set(['群星', 'variousartists', 'variousartist', 'va']);
    function artistTokens(text) {
        const cleaned = stripParen(text);
        if (!cleaned) return new Set();
        const parts = cleaned
            .split(/[、,，/&／|;；]+| feat\.? | ft\.? /)
            .map(part => {
                const k = compact(part);
                if (!k) return '';
                return VARIOUS_ARTISTS.has(k) ? '__various__' : k;
            })
            .filter(Boolean);
        return new Set(parts);
    }

    function sameAlbum(a, b) {
        if (!a || !b) return false;
        const nameA = compact(a.name);
        const nameB = compact(b.name);
        if (!nameA || nameA !== nameB) return false;
        const left = artistTokens(a.artistName || a.singer || '');
        const right = artistTokens(b.artistName || b.singer || '');
        if (left.size === 0 && right.size === 0) return true;
        if (left.size === 0 || right.size === 0) return false;
        return left.size === right.size && [...left].every(name => right.has(name));
    }

    const sources = entity => (entity ? [entity, ...(entity._alternates || [])] : []);

    const PLACEHOLDER_PICS = [
        '5639395138885805.jpg',
        '109951165647004069.jpg',
    ];
    const isUsablePic = url => Boolean(url && !PLACEHOLDER_PICS.some(p => String(url).includes(p)));

    function countHomonyms(items) {
        const perSourceName = new Map();
        const homonymNames = new Set();
        for (const item of items) {
            if (!item || !item.source) continue;
            for (const key of singerKeys(item)) {
                const sn = `${item.source}:${key}`;
                const next = (perSourceName.get(sn) || 0) + 1;
                perSourceName.set(sn, next);
                if (next >= 2) homonymNames.add(key);
            }
        }
        return homonymNames;
    }

    function compatibleWorkCounts(a, b, strict = false) {
        const albA = Number(a.albumSize || 0) || 0;
        const albB = Number(b.albumSize || 0) || 0;
        const musA = Number(a.musicSize || 0) || 0;
        const musB = Number(b.musicSize || 0) || 0;

        if (albA > 0 && albB > 0) {
            const hi = Math.max(albA, albB);
            const lo = Math.min(albA, albB);
            const limit = strict ? Math.max(lo * 2.5, lo + 4) : Math.max(lo * 4, lo + 10);
            if (hi > limit) return false;
        }
        if (musA > 0 && musB > 0) {
            const hi = Math.max(musA, musB);
            const lo = Math.min(musA, musB);
            const limit = strict ? Math.max(lo * 2.5, lo + 15) : Math.max(lo * 4, lo + 40);
            if (hi > limit) return false;
        }
        // 一方只有大量单曲而另一方专辑/单曲都极少，避免把 200+ 单曲的素人号与 1 专辑 1 单曲的账号硬合
        if (strict) {
            if ((musA >= 30 && albA === 0 && albB > 0 && albB <= 3 && musB <= 5) ||
                (musB >= 30 && albB === 0 && albA > 0 && albA <= 3 && musA <= 5)) {
                return false;
            }
        }
        return true;
    }

    function fingerprintOverlap(fpA, fpB) {
        if (!fpA || !fpB) return null;
        const expand = arr => {
            const set = new Set();
            for (const raw of (arr || [])) {
                const c = compact(raw);
                if (c) set.add(c);
                const s = compact(stripParen(raw));
                if (s) set.add(s);
            }
            return set;
        };
        const songsA = expand(fpA.songs);
        const songsB = expand(fpB.songs);
        const albumsA = expand(fpA.albums);
        const albumsB = expand(fpB.albums);
        const hasDataA = songsA.size > 0 || albumsA.size > 0;
        const hasDataB = songsB.size > 0 || albumsB.size > 0;
        if (!hasDataA || !hasDataB) return null;
        let songHits = 0;
        for (const s of songsA) {
            if (songsB.has(s)) songHits++;
        }
        let albumHits = 0;
        for (const a of albumsA) {
            if (albumsB.has(a)) albumHits++;
        }
        return { songHits, albumHits };
    }

    function singerMatchScore(member, candidate, strict = false, fingerprints = null) {
        if (!sameSinger(member, candidate)) return -1;

        const baseA = compact(stripParen(member.name) || member.name);
        const baseB = compact(stripParen(candidate.name) || candidate.name);
        const exactBaseMatch = Boolean(baseA && baseB && baseA === baseB);

        const keyA = `${member.source}:${member.id}`;
        const keyB = `${candidate.source}:${candidate.id}`;
        const overlap = fingerprints ? fingerprintOverlap(fingerprints[keyA], fingerprints[keyB]) : null;
        if (overlap !== null) {
            if (overlap.songHits === 0 && overlap.albumHits === 0) return -1;
            let score = 100 + overlap.albumHits * 35 + overlap.songHits * 8;
            if (exactBaseMatch) score += 50;
            // 多明星拼凑别名（如 "周杰伦 / 林俊杰 / 权志龙 / 章若楠"）降权，让位给正牌歌手
            if (Array.isArray(candidate.alias) && candidate.alias.length >= 3) score -= 40;
            if (Array.isArray(member.alias) && member.alias.length >= 3) score -= 40;
            const albA = Number(member.albumSize || 0) || 0;
            const albB = Number(candidate.albumSize || 0) || 0;
            if (albA > 0 && albB > 0) {
                score += Math.max(0, 20 - Math.abs(albA - albB));
            }
            return score;
        }

        const albA = Number(member.albumSize || 0) || 0;
        const albB = Number(candidate.albumSize || 0) || 0;
        const isCanonicalVolume = exactBaseMatch && albA >= 10 && albB >= 10 &&
            Math.max(albA, albB) <= Math.min(albA, albB) * 1.6;

        if (!isCanonicalVolume && !compatibleWorkCounts(member, candidate, strict)) return -1;

        const aliasA = new Set([
            ...(Array.isArray(member.alias) ? member.alias : []).map(compact),
            ...extractParenTokens(member.name),
        ].filter(x => x && x !== baseA));
        const aliasB = new Set([
            ...(Array.isArray(candidate.alias) ? candidate.alias : []).map(compact),
            ...extractParenTokens(candidate.name),
        ].filter(x => x && x !== baseB));
        const hasDistinctAliasOverlap = [...aliasA].some(x => aliasB.has(x) || compact(candidate.name) === x) ||
            [...aliasB].some(x => compact(member.name) === x);

        if (strict) {
            // 某平台版权/接口受限未返回作品指纹时：若双方均为本名精确一致且专辑数>=10且量级高度接近的知名歌手（如 41 vs 43~49 专辑），仍允许合并
            if (!isCanonicalVolume) return -1;
            return 45 + Math.max(0, 20 - Math.abs(albA - albB));
        }

        let score = exactBaseMatch ? 30 : 10;
        if (hasDistinctAliasOverlap) score += 20;
        if (!exactBaseMatch && Array.isArray(candidate.alias) && candidate.alias.length >= 3) score -= 30;
        if (albA > 0 && albB > 0) {
            score += Math.max(0, 15 - Math.abs(albA - albB));
        }
        const musA = Number(member.musicSize || 0) || 0;
        const musB = Number(candidate.musicSize || 0) || 0;
        if (musA > 0 && musB > 0) {
            score += Math.max(0, 10 - Math.abs(musA - musB) / 10);
        }
        return score;
    }

    function getHomonymCandidates(items, limit = 80) {
        const list = Array.isArray(items) ? items : [];
        const homonymNames = countHomonyms(list);
        if (!homonymNames.size) return [];
        // 按音源轮询采集，避免某一个平台占满配额导致后续平台没有指纹
        const bySource = new Map();
        const seen = new Set();
        for (const item of list) {
            if (!item || !item.source || !item.id) continue;
            const keys = [...singerKeys(item)];
            if (!keys.some(k => homonymNames.has(k))) continue;
            const uid = `${item.source}:${item.id}`;
            if (seen.has(uid)) continue;
            seen.add(uid);
            if (!bySource.has(item.source)) bySource.set(item.source, []);
            bySource.get(item.source).push({ source: item.source, id: String(item.id) });
        }
        const queues = [...bySource.values()];
        const targets = [];
        let idx = 0;
        while (targets.length < limit) {
            let added = false;
            for (const q of queues) {
                if (idx < q.length) {
                    targets.push(q[idx]);
                    added = true;
                    if (targets.length >= limit) break;
                }
            }
            if (!added) break;
            idx++;
        }
        return targets;
    }

    function mergeInto(list, incoming, options = {}) {
        const type = options.type === 'album' ? 'album' : 'singer';
        const fingerprints = options.fingerprints || null;
        const result = (list || []).slice();
        const preferred = Array.isArray(options.preferredSources) && options.preferredSources.length
            ? options.preferredSources : null;
        const rankOf = source => {
            if (!preferred) return Infinity;
            const idx = preferred.indexOf(source);
            return idx >= 0 ? idx : preferred.length;
        };

        const homonymNames = type === 'singer'
            ? countHomonyms([...result.flatMap(sources), ...(incoming || [])])
            : new Set();

        const byKey = new Map();
        const keysFor = entry => {
            if (type === 'album') {
                const k = compact(entry.name);
                return k ? [k] : [];
            }
            return [...singerKeys(entry)];
        };
        const index = entry => {
            for (const k of keysFor(entry)) {
                if (!byKey.has(k)) byKey.set(k, []);
                byKey.get(k).push(entry);
            }
        };
        const replaceIndexed = (oldEntry, newEntry) => {
            const seenKeys = new Set([...keysFor(oldEntry), ...keysFor(newEntry)]);
            for (const k of seenKeys) {
                const bucket = byKey.get(k);
                if (!bucket) {
                    byKey.set(k, [newEntry]);
                    continue;
                }
                const idx = bucket.indexOf(oldEntry);
                if (idx >= 0) bucket[idx] = newEntry;
                else if (!bucket.includes(newEntry)) bucket.push(newEntry);
            }
        };

        result.forEach(index);

        const orderedIncoming = type === 'singer'
            ? (incoming || []).slice().sort((a, b) => {
                // 优先处理“本名精确且非多明星拼凑别名”的歌手，避免翻唱/电台号先占坑
                const spamA = Array.isArray(a?.alias) && a.alias.length >= 3 ? 1 : 0;
                const spamB = Array.isArray(b?.alias) && b.alias.length >= 3 ? 1 : 0;
                if (spamA !== spamB) return spamA - spamB;
                return rankOf(a?.source) - rankOf(b?.source);
            })
            : (incoming || []);

        for (const item of orderedIncoming) {
            if (!item) continue;
            const keys = keysFor(item);
            const strict = type === 'singer' && keys.some(k => homonymNames.has(k));
            let host = null;
            let bestScore = -1;
            let evictMember = null;

            if (item.source && keys.length) {
                const seenCandidates = new Set();
                for (const k of keys) {
                    const bucket = byKey.get(k) || [];
                    for (const entry of bucket) {
                        if (seenCandidates.has(entry)) continue;
                        seenCandidates.add(entry);
                        const members = sources(entry);
                        if (!entry.source) continue;
                        const existingSameSource = members.find(m => m.source === item.source);
                        if (type === 'album') {
                            if (!existingSameSource && members.every(m => sameAlbum(m, item))) {
                                host = entry;
                                break;
                            }
                        } else {
                            const otherMembers = members.filter(m => m.source !== item.source);
                            if (existingSameSource && !otherMembers.length) continue;
                            const compareAgainst = otherMembers.length ? otherMembers : members;
                            const scores = compareAgainst
                                .map(m => singerMatchScore(m, item, strict, fingerprints))
                                .filter(s => s >= 0);
                            if (!scores.length) continue;
                            // 以主显示/多数一致为准，避免单个异常条目阻断其他平台匹配
                            const avgScore = scores.reduce((a, b) => a + b, 0) / scores.length;
                            if (existingSameSource) {
                                // 如果新候选比组内同平台旧成员显著更匹配（如真周杰伦 vs 拼凑别名号），替换旧成员
                                const oldScores = compareAgainst
                                    .map(m => singerMatchScore(m, existingSameSource, strict, fingerprints))
                                    .filter(s => s >= 0);
                                const oldAvg = oldScores.length ? oldScores.reduce((a, b) => a + b, 0) / oldScores.length : 0;
                                if (avgScore > oldAvg + 10 && avgScore > bestScore && existingSameSource !== entry) {
                                    bestScore = avgScore;
                                    host = entry;
                                    evictMember = existingSameSource;
                                }
                            } else if (avgScore > bestScore) {
                                bestScore = avgScore;
                                host = entry;
                                evictMember = null;
                            }
                        }
                    }
                    if (type === 'album' && host) break;
                }
            }
            if (host) {
                if (evictMember && Array.isArray(host._alternates)) {
                    host._alternates = host._alternates.filter(m => m !== evictMember);
                    const evicted = { ...evictMember };
                    delete evicted._alternates;
                    result.push(evicted);
                    index(evicted);
                }
                const candidate = item._alternates
                    ? (() => { const s = { ...item }; delete s._alternates; return s; })()
                    : { ...item };
                if (preferred && rankOf(item.source) < rankOf(host.source)) {
                    const oldAlternates = host._alternates || [];
                    const demotedHost = { ...host };
                    delete demotedHost._alternates;
                    const mergedAlternates = [demotedHost, ...oldAlternates]
                        .sort((a, b) => rankOf(a.source) - rankOf(b.source));
                    const promoted = { ...candidate, _alternates: mergedAlternates };
                    const resultIdx = result.indexOf(host);
                    if (resultIdx >= 0) result[resultIdx] = promoted;
                    replaceIndexed(host, promoted);
                } else {
                    const nextAlternates = [...(host._alternates || []), candidate];
                    if (preferred) nextAlternates.sort((a, b) => rankOf(a.source) - rankOf(b.source));
                    host._alternates = nextAlternates;
                    // 补充新别名 key，便于后续平台通过别名命中同一个歌手
                    if (type === 'singer') {
                        for (const k of keysFor(candidate)) {
                            if (!byKey.has(k)) byKey.set(k, []);
                            const bucket = byKey.get(k);
                            if (!bucket.includes(host)) bucket.push(host);
                        }
                    }
                }
            } else {
                const cleanItem = { ...item };
                result.push(cleanItem);
                index(cleanItem);
            }
        }
        return result;
    }

    function summary(entity, type = 'singer') {
        const members = sources(entity);
        const primary = members[0] || {};
        const picUrl = members.map(m => m.picUrl).find(isUsablePic) || members.map(m => m.picUrl).find(Boolean) || '';
        if (type === 'album') {
            const artistName = members.map(m => m.artistName || m.singer).find(Boolean) || '';
            const publishTime = members.map(m => m.publishTime).find(Boolean) || '';
            const size = members.reduce((max, m) => Math.max(max, Number(m.size || 0) || 0), 0);
            return {
                name: primary.name || '',
                picUrl,
                artistName,
                publishTime,
                size,
                platformCount: members.length,
                members,
            };
        }
        const aliases = [];
        const seenAlias = new Set();
        for (const m of members) {
            if (!Array.isArray(m.alias)) continue;
            for (const a of m.alias) {
                const trimmed = String(a || '').trim();
                const key = compact(trimmed);
                if (trimmed && key && !seenAlias.has(key)) {
                    seenAlias.add(key);
                    aliases.push(trimmed);
                }
            }
        }
        const albumSize = members.reduce((max, m) => Math.max(max, Number(m.albumSize || 0) || 0), 0);
        const musicSize = members.reduce((max, m) => Math.max(max, Number(m.musicSize || 0) || 0), 0);
        return {
            name: primary.name || '',
            picUrl,
            aliases,
            albumSize,
            musicSize,
            platformCount: members.length,
            members,
        };
    }

    function relevance(entity, keyword, type = 'singer') {
        const kwFold = fold(keyword);
        const kwCompact = compact(keyword);
        if (!kwCompact) return 1;
        const members = sources(entity);
        let best = 1;
        for (const m of members) {
            const nameFold = fold(m.name);
            const nameCompact = compact(m.name);
            const baseCompact = compact(stripParen(m.name));
            if (nameCompact === kwCompact || baseCompact === kwCompact) return 5;
            if (type === 'singer' && Array.isArray(m.alias)) {
                if (m.alias.some(a => compact(a) === kwCompact)) best = Math.max(best, 4.5);
            }
            if (nameFold.startsWith(kwFold) || nameCompact.startsWith(kwCompact)) {
                best = Math.max(best, 4);
            } else if (nameFold.includes(kwFold) || nameCompact.includes(kwCompact)) {
                best = Math.max(best, 3);
            }
            if (type === 'album') {
                const artistFold = fold(m.artistName || m.singer || '');
                if (artistFold && (artistFold === kwFold || artistFold.includes(kwFold))) {
                    best = Math.max(best, 2.5);
                }
            }
            const tokens = kwFold.split(/\s+/).filter(Boolean);
            if (tokens.length > 1) {
                const haystack = `${nameFold} ${fold(m.artistName || m.singer || '')} ${Array.isArray(m.alias) ? m.alias.map(fold).join(' ') : ''}`;
                if (tokens.every(t => haystack.includes(t))) best = Math.max(best, 2.2);
            }
        }
        return best;
    }

    function richness(entity, type = 'singer') {
        const info = summary(entity, type);
        const hasPic = info.picUrl ? 1000 : 0;
        if (type === 'album') {
            return hasPic + Math.min(info.size, 200) * 5 + (info.publishTime ? 50 : 0);
        }
        return hasPic + Math.min(info.albumSize, 500) * 2 + Math.min(info.musicSize, 2000);
    }

    function rank(list, keyword, options = {}) {
        const type = options.type === 'album' ? 'album' : 'singer';
        const preferred = Array.isArray(options.preferredSources) && options.preferredSources.length
            ? options.preferredSources : null;
        const rankOf = source => {
            if (!preferred) return 999;
            const idx = preferred.indexOf(source);
            return idx >= 0 ? idx : preferred.length;
        };
        return (list || [])
            .map((entity, idx) => ({
                entity,
                idx,
                rel: relevance(entity, keyword, type),
                platforms: sources(entity).length,
                rich: richness(entity, type),
                srcRank: rankOf(entity.source),
            }))
            .sort((a, b) =>
                (b.rel - a.rel) ||
                (b.platforms - a.platforms) ||
                (b.rich - a.rich) ||
                (a.srcRank - b.srcRank) ||
                (a.idx - b.idx)
            )
            .map(entry => entry.entity);
    }

    window.EntityMerge = {
        fold,
        compact,
        sameSinger,
        sameAlbum,
        sources,
        getHomonymCandidates,
        mergeInto,
        summary,
        relevance,
        rank,
    };
})();
