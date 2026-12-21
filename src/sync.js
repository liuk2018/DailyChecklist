// sync.js — WebDAV 同步引擎（传输层可注入，Node 测试时注入普通 fetch）
//
// 远程文件：{webdavUrl}/{remoteDir}/data.json，Basic 认证。
// 流程：
// - pull()：GET 远程 → 与本地合并 → 保存本地。远程 404（首次）→ 直接上传本地。
// - push()：先 GET 拉取合并，再 PUT 合并结果，避免覆盖对方刚写入的数据。
// - 目录不存在时 MKCOL 创建后重试。
// 失败不丢本地数据，状态通过 onStatus 回报，下次操作自动重试。

import { mergeData } from './merge.js';

function basicAuth(user, pass) {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return 'Basic ' + btoa(bin);
}

export function remoteUrls(settings) {
  const base = (settings.webdavUrl ?? '').trim().replace(/\/+$/, '');
  const dir = (settings.remoteDir ?? 'dailylist').trim().replace(/^\/+|\/+$/g, '');
  const dirUrl = dir ? `${base}/${dir}` : base;
  return { base, dirUrl, fileUrl: `${dirUrl}/data.json` };
}

export function createSyncEngine({ fetchFn, getLocal, setLocal, getSettings, onStatus }) {
  let inflight = null;

  const status = (state, message = '') =>
    onStatus?.({ state, message, at: Date.now() });

  function headers(settings, extra = {}) {
    return {
      Authorization: basicAuth(settings.username ?? '', settings.password ?? ''),
      ...extra,
    };
  }

  async function getRemote(settings) {
    const { fileUrl } = remoteUrls(settings);
    const res = await fetchFn(fileUrl, { method: 'GET', headers: headers(settings) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`拉取失败：HTTP ${res.status}`);
    const text = await res.text();
    try {
      const data = JSON.parse(text);
      if (!data || data.version !== 1 || !data.template || !data.days) {
        throw new Error('远程 data.json 格式不对');
      }
      return data;
    } catch (e) {
      if (e.message.includes('格式')) throw e;
      throw new Error('远程 data.json 不是有效 JSON');
    }
  }

  async function putRemote(settings, data) {
    const { dirUrl, fileUrl } = remoteUrls(settings);
    const body = JSON.stringify(data);
    const put = () =>
      fetchFn(fileUrl, {
        method: 'PUT',
        headers: headers(settings, { 'Content-Type': 'application/json' }),
        body,
      });
    let res = await put();
    if (res.status === 409 || res.status === 404) {
      // 父目录不存在：先建目录再重试
      const mk = await fetchFn(dirUrl, { method: 'MKCOL', headers: headers(settings) });
      if (!mk.ok && mk.status !== 405) {
        throw new Error(`创建远程目录失败：HTTP ${mk.status}`);
      }
      res = await put();
    }
    if (!res.ok) throw new Error(`上传失败：HTTP ${res.status}`);
  }

  async function doPull() {
    const settings = getSettings();
    if (!settings.webdavUrl) throw new Error('未配置 WebDAV 地址');
    const remote = await getRemote(settings);
    if (remote === null) {
      // 首次同步：远程还没有文件，上传本地
      await putRemote(settings, getLocal());
      return { action: 'uploaded-first' };
    }
    const merged = mergeData(getLocal(), remote);
    await setLocal(merged);
    return { action: 'merged' };
  }

  async function doPush() {
    const settings = getSettings();
    if (!settings.webdavUrl) throw new Error('未配置 WebDAV 地址');
    const remote = await getRemote(settings);
    const merged = remote ? mergeData(getLocal(), remote) : getLocal();
    await putRemote(settings, merged);
    await setLocal(merged);
    return { action: remote ? 'merged-uploaded' : 'uploaded-first' };
  }

  function run(kind) {
    if (inflight) return inflight;
    status('syncing');
    inflight = (kind === 'pull' ? doPull() : doPush())
      .then((r) => {
        status('ok');
        return r;
      })
      .catch((e) => {
        status('error', e.message ?? String(e));
        throw e;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  return {
    pull: () => run('pull'),
    push: () => run('push'),
    // 测试连接：对远程目录发 PROPFIND（部分服务器不支持则退到 GET 文件）
    async testConnection() {
      const settings = getSettings();
      if (!settings.webdavUrl) throw new Error('未配置 WebDAV 地址');
      const { dirUrl, fileUrl } = remoteUrls(settings);
      let res = await fetchFn(dirUrl, {
        method: 'PROPFIND',
        headers: headers(settings, { Depth: '0' }),
      });
      if (res.status === 404) {
        // 目录还没建：再探一下父路径是否可达（GET 文件 404 也算连通）
        res = await fetchFn(fileUrl, { method: 'GET', headers: headers(settings) });
        if (res.status === 404) return { ok: true, note: '连接正常，远程目录将在首次同步时创建' };
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`认证失败：HTTP ${res.status}，请检查账号密码`);
      }
      if (!res.ok && res.status !== 207) throw new Error(`连接失败：HTTP ${res.status}`);
      return { ok: true, note: '连接正常' };
    },
  };
}
