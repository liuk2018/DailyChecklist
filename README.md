# 我的每日清单 · Win11 桌面版

家长在 Win11 上编辑作业、查看进度用的桌面版，完整功能与网页版一致。
数据通过现有的 OpenList WebDAV（后端 OneDrive）与 iPad 版同步。

## 功能

- 8 个大项清单，勾选完成移到「已经完成的」带 ✅
- 子项：第 1 项书本/作业/文具，第 8 项语文/数学/英语科目；父项自动完成，可折叠
- 科目下添加当天作业条目（输入名字，留空自动编号；回车连续添加，Esc 取消）
- 细节条目：书本固定语文书/数学书，文具固定铅笔/橡皮/尺子，可加当天临时条目；
  作业子项自动镜像第 8 项作业（勾选=已装进书包，与完成勾选独立），可手动加
- 今日/本周彩虹圆盘、周一到周日小圆盘、今日之星、今日得分（按 8 大项）
- 自我评语、家长已看、全完成庆祝动画
- 日历历史（过去只读、今天可改）
- 编辑模式：大项/子项增删改，子项可开关「科目·可加作业」「可加细节条目」
  「自动显示作业」，固定细节维护；改动只影响今天和以后
- 设置：WebDAV 同步、测试连接、立即同步、数据导出/导入 JSON

## WebDAV 设置

打开「⚙️ 设置」填写：

| 项 | 示例 | 说明 |
|---|---|---|
| WebDAV 地址 | `http://192.168.1.10:5244/dav` | OpenList 的 WebDAV 地址（Zotero 同步用的那个，去掉后面的目录部分） |
| 账号 | OpenList 账号 | |
| 密码 | OpenList 密码 | 只存在本机，不上传到代码仓库 |
| 远程目录 | `dailylist` | 数据文件放在该目录下，与 zotero 目录互不干扰 |

填完点「测试连接」，再点「立即同步」。首次同步会自动创建远程目录并上传本地数据；
之后启动自动拉取、改动后约 2 秒自动上传，也可以点右上角「⟳ 同步」手动同步。

## 同步原理

- 远程只有一个文件：`{远程目录}/data.json`，Win 和 iPad 共用同一格式
- 上传前先拉取合并再写入，避免覆盖对方刚改的数据
- 合并规则：模板整体按时间戳新者胜；每日记录逐日合并，作业条目/细节条目
  按 id 合并（时间戳新者胜，删除用墓碑标记不复活）；评语、家长确认按各自时间戳
- 家长在 PC 加作业、孩子在 iPad 勾选同一天，合并后两边都不丢
- 断网或同步失败时本地数据完整保留，界面显示失败原因，下次自动重试

## 数据格式（version 1）

```jsonc
{
  "version": 1,
  "template": {
    "updatedAt": 1735689600000,
    "items": [{
      "id": "item-...", "text": "是否带齐书本、作业和文具", "icon": "书",
      "color": "#E65100", "bg": "#FFF3E0", "accent": "#FF8A65", "sort": 0,
      "subs": [{
        "id": "sub-...", "text": "书本", "kind": "check",       // check | subject
        "hasDetails": true, "mirrorHomework": false, "sort": 0,
        "details": [{ "id": "det-...", "text": "语文书", "sort": 0 }]  // 固定细节
      }]
    }]
  },
  "days": {
    "2026-12-21": {
      "updatedAt": 1735689600000,
      "review": "自我评语", "reviewUpdatedAt": 0,
      "parentAt": null, "parentUpdatedAt": 0,
      "items": [ /* 快照：同模板结构，每层带 done 与 updatedAt；
                    sub.entries: [{id,text,done,updatedAt,deleted}]
                    sub.details: [{id,text,done,source:fixed|today|mirror,updatedAt,deleted}] */ ]
    }
  }
}
```

ID 为字符串（时间戳+随机后缀），避免多端冲突。镜像条目 id 为 `mirror:<作业条目id>`。

## 安装（Win11）

从 GitHub 仓库的 Actions 产物或 Release 下载 NSIS 安装包（`.exe`），双击安装。
安装到当前用户目录，不需要管理员权限。

> **SmartScreen 提示**：安装包没有购买代码签名证书，Win11 首次运行会弹出
> 「Windows 已保护你的电脑」。点「更多信息」→「仍要运行」即可，这是自用软件的常态。

## 开发与打包

技术栈：Tauri 2 + 原生 JS 前端（无构建步骤，静态文件在 `src/`）。
Tauri 插件的 JS 绑定 vendored 在 `src/vendor/`（来自官方 npm 包，离线可用）。

```bash
npm install          # 安装 Tauri CLI
npm test             # 合并 + 同步单元测试（Node 直接跑）
npm run tauri dev    # 本地开发运行（需要 Rust 工具链）
npm run tauri build  # 打包（Windows 上产出 NSIS 安装包）
```

前端也可以直接用浏览器打开 `src/index.html` 调试（自动回退到
localStorage + 普通 fetch；WebDAV 同步在浏览器里可能被 CORS 拦截，属正常）。

GitHub Actions（`.github/workflows/build.yml`）：push 到 main 或手动触发时，
在 windows-latest 与 macos-latest 上跑测试并打包，发布到 GitHub Releases。

## 自动更新

应用启动约 4 秒后自动检查新版（失败静默），家长模式「设置 → 应用更新」
也可手动检查。更新源是 GitHub Releases 的 `latest.json`，安装包带签名校验，
下载安装后自动重启，本地数据与设置保留。

发版流程：

1. **递增版本号**：`package.json`、`src-tauri/Cargo.toml`、
   `src-tauri/tauri.conf.json` 三处一致（如 0.2.0 → 0.2.1）。
   不递增版本号，已安装的应用检查不到新版。
2. push 到 main，Actions 用 tauri-action 构建双平台并发布 Release
   （tag `v版本号`，含安装包、updater 产物与 `latest.json`）。
3. 已安装的旧版下次启动即提示更新。

签名密钥：更新包用 minisign 私钥签名，私钥只放在 GitHub 仓库
Secrets 的 `TAURI_SIGNING_PRIVATE_KEY` 里（Settings → Secrets and variables
→ Actions），不要提交进仓库；公钥在 `tauri.conf.json` 的
`plugins.updater.pubkey`。私钥丢失将无法再发布可被旧版接受的更新。

注意：自动更新从**装上带更新功能的那一版（0.2.0）之后**才生效；
更早的版本需要先手动下载新版覆盖安装一次（不用卸载，数据保留）。
