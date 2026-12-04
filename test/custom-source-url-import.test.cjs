const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Extract handleUrlImport from the browser script and run it with stubs.
const source = fs.readFileSync('public/music/app.js', 'utf8');
const start = source.indexOf('async function handleUrlImport()');
const end = source.indexOf('// 自动更新自定义源脚本并校验替换', start);
assert.ok(start > 0 && end > start);

function run(replies, retryOk = true) {
    const bodies = [], errors = [], successes = [];
    const context = vm.createContext({
        console,
        currentListData: { username: 'alice' },
        localStorage: { getItem: () => null },
        getUserAuthHeaders: () => ({}),
        showInput: async () => 'https://example.com/path/src.js?token=1',
        showSelect: async () => true,
        showInfo() {}, loadCustomSources() {},
        showSuccess: message => successes.push(message),
        showError: message => errors.push(message),
        fetch: async (_url, init) => {
            bodies.push(JSON.parse(init.body));
            return { status: bodies.length > 1 && !retryOk ? 500 : 200, ok: bodies.length === 1 || retryOk, json: async () => replies.shift() };
        },
    });
    vm.runInContext(source.slice(start, end) + '\nglobalThis.handleUrlImport = handleUrlImport;', context);
    return { bodies, errors, successes, call: () => context.handleUrlImport() };
}

test('url import retry after the unsafe-VM confirmation still sends the filename', async () => {
    const bodies = [];
    const errors = [];
    const replies = [{ requireUnsafe: true, message: 'unsafe' }, { success: true, filename: 'src.js' }];
    const context = vm.createContext({
        console,
        currentListData: { username: 'alice' },
        localStorage: { getItem: () => null },
        getUserAuthHeaders: () => ({}),
        showInput: async () => 'https://example.com/path/src.js?token=1',
        showSelect: async () => true,
        showInfo() {}, showSuccess() {}, loadCustomSources() {},
        showError: message => errors.push(message),
        fetch: async (_url, init) => {
            bodies.push(JSON.parse(init.body));
            return { status: 200, ok: true, json: async () => replies.shift() };
        },
    });
    vm.runInContext(source.slice(start, end) + '\nglobalThis.handleUrlImport = handleUrlImport;', context);
    await context.handleUrlImport();
    assert.deepEqual(errors, []);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].filename, 'src.js');
    assert.equal(bodies[1].filename, 'src.js');
    assert.equal(bodies[1].allowUnsafeVM, true);
});

test('url import reports a failed retry instead of a success toast', async () => {
    const t = run([{ requireUnsafe: true }, { success: false, error: 'dup' }], false);
    await t.call();
    assert.deepEqual(t.errors, ['导入失败: dup']);
    assert.deepEqual(t.successes, []);
});
