/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ページが console に渡した物（引数）を、直近の分だけ残して手放す。vendored の PARA-PATCH が読み込む。
//
// CDP のセッションが `Runtime.enable` を続けている間、V8 は console に渡された物を、そのセッションの番号付きの参照として
// すべて持ち続ける（件数の上限なし）。大きな物を何度も console に渡すページは、つないでいるだけでメモリが増え続ける。
// 道具が使うセッションは 2 種類ある: puppeteer のページのセッション（{@link paraCodeKeepRecentConsoleArguments}）と、
// スタックの解決に使う DevTools のセッション（{@link paraCodeReleaseSessionConsoleArguments}）。同じ物を別々に持つので、
// 両方で手放さないと減らない。一覧に出す文字は受けたときに作ってあるので、手放しても変わらない。

/** 引数の中身を残す件数（直近の console の呼び出し）。 */
export const PARA_CODE_CONSOLE_MESSAGES_WITH_ARGUMENTS = 200;

const released = new WeakSet();

/** 中身を手放した引数を get_console_message で読もうとしたときに、値の代わりに返す文。 */
export const PARA_CODE_RELEASED_ARGUMENT = `<not kept: only the latest ${PARA_CODE_CONSOLE_MESSAGES_WITH_ARGUMENTS} console messages keep their argument values, and this message is older>`;

/** ページの console の引数を、直近の分だけ残して手放す。文字・数値などの値はハンドルが持っているので、古くても読める。 */
export function paraCodeKeepRecentConsoleArguments(page) {
    const recent = new Queue();
    page.on('console', message => {
        const old = recent.push(message.args().filter(arg => arg.remoteObject().objectId));
        for (const arg of old ?? []) {
            released.add(arg);
            void arg.dispose().catch(() => { });
        }
    });
}

/**
 * 中身を手放した引数なら、値の代わりに返す文。手放していなければ undefined。Error は受けたときの説明（メッセージと
 * スタック）が残っているので、それを返す。
 */
export function paraCodeReleasedArgument(arg) {
    if (!released.has(arg)) {
        return undefined;
    }
    const { subtype, description } = arg.remoteObject();
    return subtype === 'error' && description ? description : PARA_CODE_RELEASED_ARGUMENT;
}

/** DevTools のセッションと、その下に付いた Worker・別プロセスの iframe のセッションの console の引数を、直近の分だけ残して手放す。 */
export function paraCodeReleaseSessionConsoleArguments(session) {
    const recent = new Queue();
    session.on('Runtime.consoleAPICalled', event => {
        const old = recent.push(event.args.flatMap(arg => arg.objectId ? [arg.objectId] : []));
        for (const objectId of old ?? []) {
            // ページを移った後は、番号ごと消えていて失敗する
            session.send('Runtime.releaseObject', { objectId }).catch(() => { });
        }
    });
    session.on('sessionattached', paraCodeReleaseSessionConsoleArguments);
}

/** 直近の {@link PARA_CODE_CONSOLE_MESSAGES_WITH_ARGUMENTS} 件を持ち、あふれた 1 件を返す（配列の先頭を抜く shift を避けた輪）。 */
class Queue {
    #items = [];
    #next = 0;

    push(item) {
        const old = this.#items[this.#next];
        this.#items[this.#next] = item;
        this.#next = (this.#next + 1) % PARA_CODE_CONSOLE_MESSAGES_WITH_ARGUMENTS;
        return old;
    }
}
