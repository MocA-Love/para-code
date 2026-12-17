<!-- PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md. -->

# browserExtensions — 内蔵ブラウザへの同梱Chrome拡張

内蔵ブラウザ（browserView）の Electron セッションへ、同梱した Chrome 拡張をロードする機能。
ロード実体は `electron-main/paradisBrowserExtensions.ts`、呼び出し点は
`src/vs/platform/browserView/electron-main/browserSession.ts` の `configure()`（PARA-PATCH 1行）。

## 同梱している拡張（vendored、`electron-main/media/` 配下）

| ディレクトリ | 拡張 | バージョン | 取得元 | ライセンス |
|---|---|---|---|---|
| `media/react-devtools/` | React Developer Tools | 8.0.0 (2026-11-27 取得) | Chrome Web Store `fmkadmapgofadopljbjfkapdkoienihi` の CRX3 を展開（CRX の sha256: `d92e1122a16362cc5510927068a5b1a8d50b43e1f3be25c3117f7c005807b302`、revision `1d34f91dfd`） | MIT (facebook/react) |

## 更新手順

1. CRX を取得: `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=<Chromeバージョン>&acceptformat=crx2,crx3&x=id%3D<拡張ID>%26uc`
2. CRX3 ヘッダ（`Cr24` マジック + 4byte version + 4byte header 長 + header）を除去して ZIP として展開
3. `media/<拡張名>/` を丸ごと差し替え（CRX に入っている `_metadata/` は写さない。理由は `NOTES.md` の「コメントを書けないファイルへの変更一覧」）、この表のバージョンと取得日を更新。`.js` のファイルが増減したら `.eslint-allowed-javascript-files` の一覧も合わせる（合わせないと hygiene が落ちる）
4. manifest の権限・`key`・chrome.* の使い方を前の版と比べ、dev の内蔵ブラウザで Components / Profiler のタブと木が出ることを確かめる。確かめるタブは利用者として開く（エージェントが開いたタブは Ephemeral のセッションなので拡張が入らない）。セッションを作った直後に開いたページにはフックが入らないので、1 回読み込み直してから開発者ツールを開く
4. 展開した中の `_metadata/` フォルダは消してから入れる（`git rm -r`）。Electron は展開済みの拡張機能を `loadExtension` で読み込むたびに `_metadata/` を消すので（`shell/browser/extensions/electron_extension_loader.cc` の `LoadUnpacked`）、アプリの中に残すと起動のたびに macOS の署名の封が破れる。`build/lib/test/paradisBundledBrowserExtensions.test.ts` がこれを検査する

## 制約（Electron の拡張サポートは部分実装）

- 同梱の拡張は展開済みのフォルダとして読み込む。自動更新は無い（更新は上記の手動手順）。利用者が入れる拡張機能（試験的）は Chrome ウェブストアからも入れられる（`NOTES.md` の「内蔵ブラウザの Chrome 拡張機能」）
- browser action（ツールバーアイコン + ポップアップ UI、`chrome.action`・`chrome.browserAction`）と Native Messaging（`runtime.connectNative`・`runtime.sendNativeMessage`）は Electron に無いので Para Code が足している。対応している範囲と残りの制約は `NOTES.md` の「内蔵ブラウザの Chrome 拡張機能」を参照
- devtools_page ベースの拡張（React DevTools 等）が主対象。内蔵ブラウザの「Developer Tools」で
  DevTools を開くと React / Profiler タブが現れる
- persistent なセッション（Global / Workspace スコープ）にのみロードされる。Ephemeral セッションは
  in-memory のため Electron 側の制約でロード不可

## リポジトリ運用上の注意

`media/` 配下はサードパーティのビルド済み成果物なので、hygiene / eslint / stylelint から除外している
（`build/filters.ts`、`.eslint-ignore` の PARA-PATCH）。マーカーコメントも埋め込まない
（`NOTES.md` の「コメントを書けないファイルへの変更一覧」参照）。

## 拡張機能の service worker の起こし直しで main が落ちる件（Electron 43）

Electron 43 では、拡張機能の service worker を起こし直すときに、prefetch が作った予備の renderer が渡されて main が止まる（Chromium の `NOTREACHED`「Unsuitable process reused for site」、Sentry `PARA-CODE-DESKTOP-RF`）。`src/mainImpl.ts` の PARA-PATCH で `PrefetchUseContentRefactor:start_spare_renderer/false` を足して避けている。理由の詳細は `common/paradisExtensionSpareRenderer.ts` の冒頭。Electron 44.0.0 以降は Electron 側が拡張機能へ予備を渡さないので、44 に上げたらこのフラグは外してよい。

Electron を上げたら、下の再現を流し直す。素の Electron（`~/Library/Caches/electron` の zip を展開したもの）で動く。`ITER=15 MODE=race` で、直す前は 1 周目で SIGTRAP（終了コード 133）、`FIX=1` では 15 周とも生き残る。`NOPREFETCH=1` でも生き残る（予備の renderer が無ければ落ちない）。

```sh
# HOME と user-data-dir を分けて起動する。package.json は {"main": "main.js"} だけ
HOME=/tmp/repro/home EXT_PATH=<react-devtools のフォルダ> LOG_FILE=/tmp/repro/log ITER=15 MODE=race [FIX=1] \
  <Electron.app>/Contents/MacOS/Electron <このスクリプトのフォルダ> --user-data-dir=/tmp/repro/ud --use-mock-keychain
```

<details><summary>main.js</summary>

```js
// Repro: MV3 extension SW restart takes a prefetch-warmed spare renderer -> NOTREACHED in GetProcessHostForSiteInstance
const { app, session, BrowserWindow, crashReporter } = require('electron');
crashReporter.start({ uploadToServer: false, submitURL: '' });
const http = require('http');
const fs = require('fs');
const path = require('path');

const EXT = process.env.EXT_PATH;
const LOG = process.env.LOG_FILE;
const ITER = Number(process.env.ITER || 20);
const MODE = process.env.MODE || 'startWorkerForScope'; // or 'navigate'
const log = (...a) => { const line = `${new Date().toISOString()} ${a.join(' ')}\n`; fs.appendFileSync(LOG, line); };

if (process.env.FIX === '1') {
	app.commandLine.appendSwitch('enable-features', 'PrefetchUseContentRefactor:start_spare_renderer/false');
}
log('start fix=', process.env.FIX || '0', 'mode=', MODE, 'electron', process.versions.electron, 'chrome', process.versions.chrome);

const sleep = ms => new Promise(r => setTimeout(r, ms));
let n = 0;
const server = http.createServer((req, res) => {
	res.setHeader('content-type', 'text/html');
	if (req.url.startsWith('/p')) { res.end('<p>target</p>'); return; }
	n++;
	res.end(`<!doctype html><title>root</title><p>root ${n}</p>
${process.env.NOPREFETCH === '1' ? '<script type="x-none">' : '<script type="speculationrules">'}{"prefetch":[{"source":"list","urls":["/p?n=${n}a","/p?n=${n}b"]}]}</script>`);
});

function rendererPids() {
	return app.getAppMetrics().filter(m => m.type === 'Tab' || m.type === 'Renderer' || m.type === 'Unknown').map(m => `${m.pid}:${m.type}${m.serviceName ? '/' + m.serviceName : ''}`);
}

app.whenReady().then(async () => {
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	const origin = `http://127.0.0.1:${server.address().port}`;
	const ses = session.fromPartition('persist:repro');
	ses.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
		const w = ses.serviceWorkers.getWorkerFromVersionID?.(versionId);
		log('sw', versionId, runningStatus, w?.scope ?? '');
	});
	const ext = await ses.extensions.loadExtension(EXT, { allowFileAccess: true });
	log('loaded', ext.id);
	const scope = `chrome-extension://${ext.id}/`;
	const win = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:repro' } });
	await win.loadURL(origin + '/');
	const dbg = win.webContents.debugger;
	dbg.attach('1.3');
	await dbg.sendCommand('ServiceWorker.enable');
	for (let i = 0; i < ITER; i++) {
		log('iter', i, 'renderers before stop', rendererPids().join(','));
		await dbg.sendCommand('ServiceWorker.stopAllWorkers').catch(e => log('stopAll err', e.message));
		await sleep(1500); // let the extension process exit
		await win.loadURL(origin + '/'); // speculation rules prefetch -> WarmupSpare
		await sleep(1500);
		log('iter', i, 'renderers after prefetch', rendererPids().join(','));
		if (MODE === 'race') {
			// start, and stop while it is starting: OnStoppedInternal restarts the worker (the production stack)
			const p1 = ses.serviceWorkers.startWorkerForScope(scope).catch(e => log('start err', e.message));
			await dbg.sendCommand('ServiceWorker.stopAllWorkers').catch(e => log('stopAll err', e.message));
			const p2 = ses.serviceWorkers.startWorkerForScope(scope).catch(e => log('start2 err', e.message));
			await Promise.all([p1, p2]); log('race done');
		} else if (MODE === 'navigate') {
			await win.loadURL(origin + '/p?x=' + i); // tabs.onUpdated wakes the SW
		} else {
			await ses.serviceWorkers.startWorkerForScope(scope).then(() => log('started')).catch(e => log('start err', e.message));
		}
		await sleep(1000);
	}
	log('done-survived', ITER);
	app.quit();
});
```

</details>
