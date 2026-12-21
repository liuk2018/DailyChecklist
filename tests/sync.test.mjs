import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createSyncEngine } from '../src/sync.js';
import { emptyData, ensureDay } from '../src/model.js';

// ---- Mock WebDAV：GET / PUT / MKCOL / PROPFIND + Basic 认证 ----
const files = new Map(); // path -> string
const dirs = new Set(['/dav']);
let server, baseUrl;

before(async () => {
  server = http.createServer((req, res) => {
    const auth = req.headers.authorization ?? '';
    const expected = 'Basic ' + Buffer.from('user:pass').toString('base64');
    if (auth !== expected) { res.writeHead(401); return res.end('unauthorized'); }
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (req.method === 'MKCOL') {
      if (dirs.has(path)) { res.writeHead(405); return res.end(); }
      dirs.add(path); res.writeHead(201); return res.end();
    }
    if (req.method === 'PROPFIND') {
      res.writeHead(dirs.has(path) ? 207 : 404); return res.end();
    }
    if (req.method === 'GET') {
      if (!files.has(path)) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(files.get(path));
    }
    if (req.method === 'PUT') {
      const parent = path.slice(0, path.lastIndexOf('/'));
      if (!dirs.has(parent)) { res.writeHead(409); return res.end('parent missing'); }
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => { files.set(path, body); res.writeHead(201); res.end(); });
      return;
    }
    res.writeHead(405); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}/dav`;
});
after(() => server.close());

function makeClient(initialData) {
  const state = { data: initialData };
  const settings = {
    webdavUrl: baseUrl, username: 'user', password: 'pass', remoteDir: 'dailylist',
  };
  const engine = createSyncEngine({
    fetchFn: (...args) => fetch(...args),
    getLocal: () => state.data,
    setLocal: async (d) => { state.data = d; },
    getSettings: () => settings,
    onStatus: () => {},
  });
  return { state, engine, settings };
}

const DATE = '2026-12-21';
function freshData() {
  const d = emptyData(1000);
  ensureDay(d, DATE, 1000);
  return d;
}

test('首次同步：远程无文件/无目录 → MKCOL 建目录并上传', async () => {
  files.clear(); dirs.clear(); dirs.add('/dav');
  const pc = makeClient(freshData());
  const r = await pc.engine.pull();
  assert.equal(r.action, 'uploaded-first');
  assert.ok(files.has('/dav/dailylist/data.json'), '远程文件已创建');
});

test('第二台设备拉取合并：拿到 PC 加的作业', async () => {
  const pcData = freshData();
  pcData.days[DATE].items[7].subs[0].entries.push(
    { id: 'e1', text: '背课文', done: false, updatedAt: 2000, deleted: false });
  const pc = makeClient(pcData);
  await pc.engine.push();

  const ipad = makeClient(freshData());
  await ipad.engine.pull();
  const entries = ipad.state.data.days[DATE].items[7].subs[0].entries;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].text, '背课文');
});

test('冲突重拉：上传前先合并对方新数据，不覆盖', async () => {
  const pc = makeClient(freshData());
  await pc.engine.push();

  const ipad = makeClient(freshData());
  await ipad.engine.pull();
  // iPad 勾第 2 项并上传
  const item2 = ipad.state.data.days[DATE].items[1];
  item2.done = true; item2.updatedAt = 5000;
  await ipad.engine.push();

  // PC 在旧数据上加作业后上传：应先拉取合并，保留 iPad 的勾选
  pc.state.data.days[DATE].items[7].subs[1].entries.push(
    { id: 'e-math', text: '口算一页', done: false, updatedAt: 6000, deleted: false });
  await pc.engine.push();

  assert.equal(pc.state.data.days[DATE].items[1].done, true, 'iPad 勾选未被覆盖');
  const remote = JSON.parse(files.get('/dav/dailylist/data.json'));
  assert.equal(remote.days[DATE].items[1].done, true);
  assert.equal(remote.days[DATE].items[7].subs[1].entries.length, 1);
});

test('认证失败：报错且本地数据保留', async () => {
  const client = makeClient(freshData());
  client.settings.password = 'wrong';
  const before = JSON.stringify(client.state.data);
  await assert.rejects(() => client.engine.pull(), /HTTP 401/);
  assert.equal(JSON.stringify(client.state.data), before);
});

test('测试连接', async () => {
  const client = makeClient(freshData());
  const r = await client.engine.testConnection();
  assert.equal(r.ok, true);
});
