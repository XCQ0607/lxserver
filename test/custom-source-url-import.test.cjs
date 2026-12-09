const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Extract handleUrlImport from the browser script and run it with stubs.
const source = fs.readFileSync('public/music/app.js', 'utf8');
const start = source.indexOf('async function handleUrlImport()');
const end = source.indexOf('// 自动更新自定义源脚本并校验替换', start);
assert.ok(start > 0 && end > start);

function run(replies, options = {}) {
    const {
        inputUrl = 'https://example.com/path/src.js?token=1',
        retryStatus = 200,
        retryOk = retryStatus >= 200 && retryStatus < 300,
    } = options;
    const bodies = [], errors = [], successes = [];
    let loadCount = 0;
    const context = vm.createContext({
        console,
        currentListData: { username: 'alice' },
        localStorage: { getItem: () => null },
        getUserAuthHeaders: () => ({}),
        showInput: async () => inputUrl,
        showSelect: async () => true,
        showInfo() {},
        loadCustomSources() { loadCount += 1; },
        showSuccess: message => successes.push(message),
        showError: message => errors.push(message),
        fetch: async (_url, init) => {
            bodies.push(JSON.parse(init.body));
            const isRetry = bodies.length > 1;
            const reply = replies.shift();
            return {
                status: isRetry ? retryStatus : 200,
                ok: isRetry ? retryOk : true,
                json: async () => {
                    if (reply instanceof Error) throw reply;
                    return reply;
                },
            };
        },
    });
    vm.runInContext(source.slice(start, end) + '\nglobalThis.handleUrlImport = handleUrlImport;', context);
    return {
        bodies,
        errors,
        successes,
        get loadCount() { return loadCount; },
        call: () => context.handleUrlImport(),
    };
}

test('url import retry after the unsafe-VM confirmation still sends the filename', async () => {
    const t = run(
        [{ requireUnsafe: true, message: 'unsafe' }, { success: true, filename: 'src.js' }],
        { inputUrl: 'https://example.com/path/src.js?redirect=https://cdn.test/other#v2' }
    );
    await t.call();
    assert.deepEqual(t.errors, []);
    assert.deepEqual(t.successes, ['已导入: src.js']);
    assert.equal(t.loadCount, 1);
    assert.equal(t.bodies.length, 2);
    assert.equal(t.bodies[0].filename, 'src.js');
    assert.equal(t.bodies[1].filename, 'src.js');
    assert.equal(t.bodies[1].allowUnsafeVM, true);
});

test('url import reports a failed retry instead of a success toast', async () => {
    const t = run(
        [{ requireUnsafe: true }, { success: false, error: 'dup' }],
        { retryStatus: 500, retryOk: false }
    );
    await t.call();
    assert.deepEqual(t.errors, ['导入失败: dup']);
    assert.deepEqual(t.successes, []);
    assert.equal(t.loadCount, 0);
});

test('url import reports HTTP status when retry returns non-JSON error body', async () => {
    const t = run(
        [{ requireUnsafe: true }, new SyntaxError('Unexpected token <')],
        { retryStatus: 502, retryOk: false }
    );
    await t.call();
    assert.deepEqual(t.errors, ['导入失败: HTTP 502']);
    assert.deepEqual(t.successes, []);
    assert.equal(t.loadCount, 0);
});
