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

/** 最後の道具が終わってから切るまでの時間と、スタックを読む道具が 1 回に待つ上限（テストが短くする）。 */
export const paraCodeDebuggerIdle = { idleMs: 10 * 60_000, stackWaitMs: 10_000 };

/** DevTools（`DebuggerModel.asyncStackTracesStateChanged`）と同じ深さ。 */
const ASYNC_STACK_DEPTH = 32;

/** 性能の記録の前に戻すのを待つ上限。答えないページで道具を止め続けない。 */
const ENABLE_TIMEOUT_MS = 60_000;

/** 一度でも切ったページで、知らせの届いていないスクリプトを待つ時間。破棄されたスクリプトはもう届かない。 */
const DROPPED_SCRIPT_WAIT_MS = 100;

/** universe ごとの状態。 */
const entries = new WeakMap();
/** つながっている universe の状態。 */
const connected = new Set();

/** 元の位置に直す準備が、待つ上限までに終わらなかったスタック。 */
const unprepared = new WeakSet();

let runningTools = 0;
/** 今の道具がスタックのために待つ期限。1 つのメッセージの引数・原因・本体で、同じ待ちを重ねない。 */
let stackDeadline;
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

/**
 * 新しい universe を見張る。`createTarget` の前に呼ぶ。`disconnected` はセッションが切れたときに出る
 * イベントの名前、`getTargetId` はこのセッションが見ているページの target の ID を返す。
 */
export function paraCodeManageDebugger(universe, targetManager, DebuggerModel, session, disconnected, getTargetId) {
    const entry = { getTargetId, models: new Set(), wanted: true, settled: true, wasOff: false, queue: Promise.resolve() };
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
                // 切っている間に付いた model。作られたときに自分で有効にするので切る（今の作りでは、ページの 1 つしか付かない）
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

/** 性能の記録の前に呼ぶ。切っていたら戻し、読み込み済みのスクリプトの知らせが届き終わるまで待つ。 */
export async function paraCodeEnsureDebugger(universe) {
    const entry = universe && entries.get(universe);
    if (!entry || (entry.wanted && entry.settled)) {
        return;
    }
    await within(entry.wanted ? entry.queue : setWanted(entry, true), ENABLE_TIMEOUT_MS);
}

/** `ms` までに終わったか。終わらなくても、元の処理は続く。 */
async function within(promise, ms) {
    let timer;
    const done = await Promise.race([promise.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); })]);
    clearTimeout(timer);
    return done;
}

/**
 * スタックを作る。`loadSourceMaps(signal)` はスクリプトごとの待ちの配列を返し、`create()` は今そろっている情報でスタックを作る。
 * 一度も切っていないページと、このセッションが見ていない Worker・別プロセスの iframe のメッセージでは、上流と同じ動きをする。
 */
export async function paraCodeCreateStackTrace(universe, targetId, rawStackTrace, loadSourceMaps, create) {
    const entry = entries.get(universe);
    if (!entry?.wasOff || !hasFrames(rawStackTrace) || (targetId && targetId !== entry.getTargetId())) {
        await Promise.all(loadSourceMaps(AbortSignal.timeout(1_000)));
        return create();
    }
    stackDeadline ??= Date.now() + paraCodeDebuggerIdle.stackWaitMs;
    const prepare = async () => {
        await (entry.wanted ? entry.queue : setWanted(entry, true));
        // 切っている間に破棄されたスクリプトは、戻しても届かない。スタック全体を失う代わりに、その行だけ変換前の位置で出す
        await Promise.allSettled(loadSourceMaps(AbortSignal.timeout(DROPPED_SCRIPT_WAIT_MS)));
    };
    if (await within(prepare(), Math.max(0, stackDeadline - Date.now()))) {
        return create();
    }
    // `create` も戻し終わるまで答えないので、記録にある位置をそのまま使う。戻す処理は続き、次に読むときには終わっている
    const toFrames = stack => stack.callFrames.map(frame => ({ name: frame.functionName, url: frame.url, line: frame.lineNumber, column: frame.columnNumber }));
    const stackTrace = { syncFragment: { frames: toFrames(rawStackTrace) }, asyncFragments: [] };
    for (let parent = rawStackTrace.parent; parent; parent = parent.parent) {
        stackTrace.asyncFragments.push({ description: parent.description, frames: toFrames(parent) });
    }
    unprepared.add(stackTrace);
    return stackTrace;
}

function hasFrames(rawStackTrace) {
    return rawStackTrace.callFrames.length > 0 || (rawStackTrace.parent !== undefined && hasFrames(rawStackTrace.parent));
}

/** 準備が間に合わなかったスタックに添える行。 */
export function paraCodeStackTraceNote(stackTrace) {
    return unprepared.has(stackTrace) ? 'Note: the original source positions are still being prepared; these are positions in the served code. Read this message again to get them.' : '';
}

/** 道具の実行の間は切らない。終わったときに呼ぶ関数を返す。 */
export function paraCodeToolStarted() {
    runningTools++;
    stackDeadline = undefined;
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
