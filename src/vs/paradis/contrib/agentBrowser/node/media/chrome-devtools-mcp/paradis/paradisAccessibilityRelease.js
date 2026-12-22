/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// take_snapshot と wait_for が付けたアクセシビリティの追跡を、使い終わったら外す。vendored の PARA-PATCH が読み込む。
//
// `Accessibility.getFullAXTree` / `queryAXTree` を 1 回送ると、Chromium はその CDP セッションが切れるまでページの
// アクセシビリティツリーを作り続け、描き直しで消えた要素の分も手放さない（4,800 セルの表の描き直し 1 回で約 2.7MB、
// 上限なし。JS ヒープの外なので performance.memory には出ない）。

/** ページごとの、今アクセシビリティツリーを使っている道具の数。 */
const users = new WeakMap();

/** wait_for を打ち切った後に、もう一度外すまでの時間。 */
const LATE_QUERY_MS = 1000;

/** ページと、別プロセスの iframe の CDP セッション（重なりは 1 つにする）。 */
function clientsOf(page) {
    const clients = new Set([page._client()]);
    for (const frame of page.frames()) {
        if (frame.client) {
            clients.add(frame.client);
        }
    }
    return clients;
}

/**
 * 追跡を外す。Chromium 150（Electron 43）の `Accessibility.disable` は、`enable` していないセッションでは何もせずに
 * 戻るので、先に `enable` を送る。答えは待たない（答えないページで道具を止めない。同じセッションの命令は送った順に
 * 処理されるので、次の道具の取得より後になることは無い）。
 */
function release(page) {
    try {
        for (const client of clientsOf(page)) {
            client.send('Accessibility.enable').catch(() => { });
            client.send('Accessibility.disable').catch(() => { });
        }
    }
    catch {
        // ページが閉じた。セッションと一緒に追跡も消えている
    }
}

function releaseIfUnused(page) {
    if (!users.get(page)) {
        release(page);
    }
}

/**
 * `action` の間だけアクセシビリティツリーを使う。同じページで重なったら（時間切れで諦めた take_snapshot が裏で続いて
 * いるときなど）、最後の 1 つが終わってから外し、ほかの取得の途中では外さない。ほかのペインの接続は別のセッションなので、
 * ここで外しても影響しない。
 *
 * @param {{ lateQueries?: boolean, lateQueryMs?: number }} options `lateQueries`: 打ち切った後に、走りかけの問い合わせが
 * 遅れて届きうる（wait_for の `aria/`）。少し後にもう一度外す。
 */
export async function paraCodeWithAccessibilityTree(page, action, options = {}) {
    users.set(page, (users.get(page) ?? 0) + 1);
    try {
        return await action();
    }
    finally {
        users.set(page, users.get(page) - 1);
        releaseIfUnused(page);
        if (options.lateQueries) {
            setTimeout(() => releaseIfUnused(page), options.lateQueryMs ?? LATE_QUERY_MS).unref();
        }
    }
}
