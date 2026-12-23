/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 道具がしばらく使われない間だけ、DevTools のセッションの `Debugger` を切る。vendored の PARA-PATCH が読み込む。
//
// `Debugger.enable` の間、V8 は読み込まれたスクリプトごとに、埋め込みのソースマップを含む情報をセッションのために持ち、
// 同じ情報がこのプロセスにも届いて残る。開発サーバーのページが作り直しで何千ものモジュールを読み直すと、ページのメモリの
// 増え方が約 2 倍になる。`Debugger` が要るのは、スタックを元のファイルの位置に直すときと性能の記録のときだけなので、
// 使われていない間は切り、要る道具が来たら戻す。Runtime・Network・console の記録には触らない。

/** 最後の道具が終わってから切るまでの時間（テストが短くする）。 */
export const paraCodeDebuggerIdle = { idleMs: 10 * 60_000 };

/** DevTools（`DebuggerModel.asyncStackTracesStateChanged`）と同じ深さ。 */
const ASYNC_STACK_DEPTH = 32;

/** 戻すのを待つ上限。答えないページで道具を止め続けない。 */
const ENABLE_TIMEOUT_MS = 60_000;

/** universe ごとの状態。 */
const entries = new WeakMap();
/** つながっている universe の状態。 */
const connected = new Set();

let runningTools = 0;
let isTraceRunning = () => false;
let idleTimer;

function armIdleTimer() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        if (runningTools > 0) {
            return; // 終わったときに数え直す
        }
        if (isTraceRunning()) {
            armIdleTimer();
            return;
        }
        for (const entry of connected) {
            if (entry.wanted) {
                void setWanted(entry, false);
            }
        }
    }, paraCodeDebuggerIdle.idleMs);
    idleTimer.unref();
}

async function enable(model) {
    if (model.debuggerEnabled()) {
        return;
    }
    void model.enableDebugger();
    // 読み込み済みのスクリプトの知らせは `enable` の答えより前に届き、答えは送った順に来る。この答えを待てば届き終わっている
    const skipped = model.agent.invoke_setSkipAllPauses({ skip: true });
    // `enable` と上の命令の間にページの `debugger;` が走ると止まったままになる。止まっていなければ失敗するだけ
    void model.agent.invoke_resume({});
    await skipped;
}

async function disable(model) {
    if (!model.debuggerEnabled()) {
        return;
    }
    await model.disableDebugger();
    await keepAsyncStacks(model);
}

/** 非同期の呼び出し元の記録は `Debugger` と一緒に止まる。切っている間のエラーにも残るように、Runtime の側で続ける。 */
function keepAsyncStacks(model) {
    return model.target().runtimeAgent().invoke_setAsyncCallStackDepth({ maxDepth: ASYNC_STACK_DEPTH });
}

/** 切り替えは順に 1 つずつ行う。待っている間に逆の指示が来たら、古い方は何もしない。 */
function setWanted(entry, wanted) {
    entry.wanted = wanted;
    entry.settled = false;
    if (!wanted) {
        entry.wasOff = true;
    }
    entry.queue = entry.queue.then(async () => {
        if (entry.wanted !== wanted) {
            return;
        }
        await Promise.allSettled([...entry.models].map(model => wanted ? enable(model) : disable(model)));
        entry.settled = entry.wanted === wanted;
    });
    return entry.queue;
}

/** 新しい universe を見張る。`createTarget` の前に呼ぶ。`disconnected` は、セッションが切れたときに出るイベントの名前。 */
export function paraCodeManageDebugger(universe, targetManager, DebuggerModel, session, disconnected) {
    const entry = { models: new Set(), wanted: true, settled: true, wasOff: false, queue: Promise.resolve() };
    entries.set(universe, entry);
    connected.add(entry);
    session.once(disconnected, () => connected.delete(entry));
    session.on('Runtime.executionContextCreated', () => {
        // 別のプロセスのページへ移ると、記録の設定は引き継がれない。最初のスクリプトが走る前に入れ直す
        for (const model of entry.wanted ? [] : entry.models) {
            void keepAsyncStacks(model);
        }
    });
    targetManager.observeModels(DebuggerModel, {
        modelAdded(model) {
            entry.models.add(model);
            if (!entry.wanted) {
                // 切っている間に付いた Worker や別プロセスの iframe。作られたときに自分で有効にするので切る
                void setWanted(entry, false);
            }
        },
        modelRemoved(model) {
            entry.models.delete(model);
        },
    });
    if (runningTools === 0) {
        armIdleTimer(); // 道具の外で開いたページ
    }
}

/** `Debugger` が要る処理の前に呼ぶ。切っていたら戻し、読み込み済みのスクリプトの知らせが届き終わるまで待つ。 */
export async function paraCodeEnsureDebugger(universe) {
    const entry = universe && entries.get(universe);
    if (!entry || (entry.wanted && entry.settled)) {
        return;
    }
    const enabled = entry.wanted ? entry.queue : setWanted(entry, true);
    let timer;
    await Promise.race([enabled, new Promise(resolve => { timer = setTimeout(resolve, ENABLE_TIMEOUT_MS); })]);
    clearTimeout(timer);
}

/** 一度でも切ったか。切っている間に破棄されたスクリプトは、戻しても届かない。 */
export function paraCodeDebuggerWasOff(universe) {
    return entries.get(universe)?.wasOff ?? false;
}

/** 道具の実行の間は切らない。終わったときに呼ぶ関数を返す。 */
export function paraCodeToolStarted() {
    runningTools++;
    clearTimeout(idleTimer);
    return context => {
        runningTools--;
        if (context) {
            isTraceRunning = () => context.isRunningPerformanceTrace();
        }
        if (runningTools === 0) {
            armIdleTimer();
        }
    };
}
