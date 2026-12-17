/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { onUnexpectedError } from '../../../../base/common/errors.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { TerminalExitReason } from '../../../../platform/terminal/common/terminal.js';
import { IDeserializedTerminalEditorInput, ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { paradisTerminalIdentityNonce } from '../../mobileRelay/common/paradisTerminalPersistence.js';
import { paradisReleaseTerminalLayout } from '../../terminalRenderer/browser/paradisTerminalLayoutHold.js';
import { paradisIsTerminalRestoreInputAmbiguous, paradisTerminalRestoreStateKey } from './paradisTerminalEditorRevive.js';
import { paradisIsTerminalSpaceFree } from './paradisSpaceFreeTerminals.js';

/**
 * エディタエリアのターミナルを Paradis ワークスペース切り替えを跨いで生かすためのパーク台帳 (機能1)。
 *
 * working set の入れ替えでターミナルエディタが閉じられると、通常は TerminalEditorInput.dispose()
 * がインスタンス（= PTY プロセス）ごと破棄する。一方 working set には persistentProcessId が
 * シリアライズされて残るため、切り替えで戻った際に既に死んだ pty へ attachToProcess を試みて
 * 「Could not find pty」で壊れたターミナルが復元されてしまう。
 *
 * そこで切り替え時 (ParadisWorkspaceSwitchService.switchToTarget) に、エディタターミナルの
 * インスタンスを input から切り離して殺さずにここへ登録し、working set 復帰時の
 * reviveInput (terminalEditorService.ts の PARA-PATCH) で pty 再接続の代わりに生きている
 * インスタンスをそのまま再利用する。パネルターミナルの park/unpark
 * (terminalGroupService.ts の PARA-PATCH) と対になる仕組み。
 *
 * park 中のインスタンスは、対応するスコープへ戻れば revive で再利用され、スコープが退役
 * (リポジトリ削除 / worktree 削除) すれば paradisRetireParkedTerminalEditorInstances で
 * 実体ごと破棄される。どちらの経路にも乗らない場合のみパネルの park と同様ウィンドウの寿命まで
 * 生存し、ウィンドウを閉じると pty host 側の孤児処理で回収される。
 *
 * 各エントリには park 元スコープの stateKey を併記する。working set の実体 (persistentProcessId を
 * 含むシリアライズ済みエディタ入力) は EditorParts 内部 storage にあり外部から列挙できないため、
 * 退役スコープの park インスタンスを特定するにはこの park 時点のタグに頼る。パネル側 _parkedGroups が
 * repositoryId でグループを束ねているのと対称。
 */
/**
 * キーは persistentProcessId ではなく shell integration nonce。
 *
 * persistentProcessId は「その pty host 世代の中でしか意味を持たない連番」で、`_lastPtyId` は
 * pty host が起動し直すたびに 0 から振り直される (ptyService.ts)。一方 working set は
 * 「そのスコープから離れる時」にしか書き直されないため、訪れていないスペースのスナップショットは
 * 何世代でも古いままになる。この2つを id で突き合わせると、**別スペースの別ターミナルが
 * たまたま同じ番号を持っているだけで取り違える**（実機で pty id 37 が2スペースに重複、
 * 一方は別スペースのエージェント端末だった）。
 *
 * nonce は revive を跨いで不変（`_reviveTerminalProcess` が `processLaunchConfig.options` を
 * そのまま渡し、`_buildProcessDetails` が同じ nonce を返す）ので、世代を跨いでも同一性を保証できる。
 */
const parkedInstances = new Map<string, { readonly instance: ITerminalInstance; readonly stateKey: string; readonly onDisposedListener: IDisposable }>();

const parkedEndedListeners = new Set<(nonce: string, stateKey: string) => void>();

/**
 * パーク中のエディタのターミナルのプロセスが終わったら呼ばれる関数を登録する。
 * 退役・取り出しで破棄したものは呼ばない（その前に台帳から外している）。
 */
export function paradisRegisterParkedTerminalEditorEndedListener(listener: (nonce: string, stateKey: string) => void): IDisposable {
	parkedEndedListeners.add(listener);
	return toDisposable(() => parkedEndedListeners.delete(listener));
}

function notifyParkedTerminalEditorEnded(nonce: string, stateKey: string): void {
	for (const listener of [...parkedEndedListeners]) {
		try {
			listener(nonce, stateKey);
		} catch (error) {
			onUnexpectedError(error);
		}
	}
}

/**
 * インスタンスを shell integration nonce をキーにパークする。
 * PTY ID 未確定・非永続・nonce 不正のインスタンスは登録しない。
 * stateKey は park 元スコープ (= 切り替え元の working set を保存したスコープ) の状態キー。
 */
export function paradisParkTerminalEditorInstance(instance: ITerminalInstance, stateKey: string): boolean {
	const nonce = paradisTerminalIdentityNonce(instance.shellIntegrationNonce);
	if (typeof instance.persistentProcessId !== 'number' || !instance.shouldPersist || nonce === undefined) {
		return false;
	}
	const existing = parkedInstances.get(nonce);
	if (existing) {
		if (existing.instance === instance) {
			// 同じインスタンスの再 park（stateKey が変わり得る）。下で貼り直すので古い方は畳む。
			existing.onDisposedListener.dispose();
			parkedInstances.delete(nonce);
		} else if (!existing.instance.isDisposed) {
			// 同じ nonce に別の生存インスタンスが居る = 同一 PTY への二重アタッチが既に起きている。
			// 黙って上書きすると追い出された側がどの一覧にも属さなくなり、park 台帳からも
			// unparkEditorTerminals からも retireScope からも回収できない不可視リークになる。
			// park を断れば、そのインスタンスは呼び出し元の管理下（エディタ入力）に留まる。
			return false;
		} else {
			existing.onDisposedListener.dispose();
			parkedInstances.delete(nonce);
		}
	}
	// パーク中にプロセスが終了した場合に台帳から漏れないよう掃除する
	const onDisposedListener = instance.onDisposed(() => {
		if (parkedInstances.get(nonce)?.instance === instance) {
			parkedInstances.delete(nonce);
			// 離れている間にシェルが終わった。そのスペースの保存状態にはタブが残っているので、戻ったときに
			// 空のシェルで開き直さないよう知らせる（`paradisWorkspaceSwitchService` の終わった端末の台帳）。
			if (instance.exitReason === TerminalExitReason.Process) {
				notifyParkedTerminalEditorEnded(nonce, stateKey);
			}
		}
		onDisposedListener.dispose();
	});
	parkedInstances.set(nonce, { instance, stateKey, onDisposedListener });
	return true;
}

/**
 * park 中のエディタターミナルを、利用者の操作として閉じる（「終わったらタブを閉じる」など、別のスペースに居るタブを
 * 閉じるとき）。台帳から外し、そのスペースの保存状態に残るタブを戻ったときに空のシェルで開き直さないよう知らせてから
 * 破棄する。park 中でなければ何もせず false を返す（呼び出し元が普通に閉じる）。
 */
export function paradisCloseParkedTerminalEditorInstance(instance: ITerminalInstance): boolean {
	for (const [nonce, entry] of parkedInstances) {
		if (entry.instance !== instance) {
			continue;
		}
		parkedInstances.delete(nonce);
		entry.onDisposedListener.dispose();
		notifyParkedTerminalEditorEnded(nonce, entry.stateKey);
		instance.dispose(TerminalExitReason.User);
		return true;
	}
	return false;
}

/**
 * 退役したスコープ (リポジトリ削除 / worktree 削除) の park 中エディタターミナルを実体ごと破棄する。
 * 破棄対象は「park 時に当該 stateKey でタグ付けされた」インスタンスのみ。park 台帳に居る =
 * どの UI にも接続されていない (revive で取り出されると台帳から消える) ため、現在表示中の
 * インスタンスや他スコープの park を誤って殺すことはない。
 *
 * instance.dispose() が onDisposed を発火して上の掃除リスナーが再入で台帳を触るのを避けるため、
 * 先に台帳から取り除きリスナーを解除してから dispose する。パネル側 retireScope が
 * instance.dispose(TerminalExitReason.User) で PTY ごと停止するのと対称に User 理由で破棄する。
 */
export function paradisRetireParkedTerminalEditorInstances(stateKey: string): void {
	const retiring: ITerminalInstance[] = [];
	for (const [nonce, entry] of [...parkedInstances]) {
		if (entry.stateKey !== stateKey) {
			continue;
		}
		parkedInstances.delete(nonce);
		entry.onDisposedListener.dispose();
		retiring.push(entry.instance);
	}
	for (const instance of retiring) {
		instance.dispose(TerminalExitReason.User);
	}
}

/**
 * 起動時の孤児ターミナル復活が完了したか。
 *
 * 完了前は台帳が空でも「このスコープに端末は無い」と断定できない。pty host に生きている
 * PTY が台帳へ戻ってくるのはこのフラグが立った後なので、それまでに「退避データ無し」と
 * 判定してスコープを捨てると、直後に復活した端末が到達不能な stateKey に取り残される。
 *
 * 立てられるのは復活処理を**一巡し切った**場合だけ。途中で中断したときに立ててはいけない。
 * 台帳が空なのは「端末が無い」からではなく「増やすはずだった処理を止めた」からで、
 * 前者と後者を取り違えると生きた PTY を退役の巻き添えにする。
 *
 * バックエンドに繋がらない等でフラグが立たないままになると、missing の自動退役はその
 * セッション中ずっと見送られる。復活してくる端末も無い状況なので、失うのは表示だけ。
 */
let orphanRevivalComplete = false;

export function paradisIsOrphanTerminalRevivalComplete(): boolean {
	return orphanRevivalComplete;
}

const orphanRevivalCompleteListeners = new Set<() => void>();

/** 孤児ターミナルの復活が一巡したことを記録する。復活対象が無かった場合も呼ぶこと。 */
export function paradisMarkOrphanTerminalRevivalComplete(): void {
	if (orphanRevivalComplete) {
		return;
	}
	orphanRevivalComplete = true;
	for (const listener of [...orphanRevivalCompleteListeners]) {
		try {
			listener();
		} catch (error) {
			onUnexpectedError(error);
		}
	}
}

/**
 * 孤児ターミナルの復活が一巡したときに 1 回呼ぶ（もう済んでいれば呼ばない）。起動直後に見送った
 * missing の自動退役を、ここで見直すために使う。
 */
export function paradisOnDidCompleteOrphanTerminalRevival(listener: () => void): IDisposable {
	orphanRevivalCompleteListeners.add(listener);
	return toDisposable(() => orphanRevivalCompleteListeners.delete(listener));
}

/** テスト用。完走フラグはモジュールの状態なので、テストの間で持ち越さないよう戻す。 */
export function paradisResetOrphanTerminalRevivalForTest(): void {
	orphanRevivalComplete = false;
}

/**
 * エディタターミナルの明示的な持ち主のスペースを引く問い合わせ口。実体はターミナルスコープの
 * contribution が持っていて、切り替えサービスからは DI で循環するため、ここへ関数を預けてもらう。
 * 切り替えの最中に作られて別のスペースへ割り当てられた端末を、切り替え元へ park しないために使う。
 */
let editorOwnerProbe: ((instance: ITerminalInstance) => string | undefined) | undefined;

export function paradisRegisterTerminalEditorOwnerProbe(probe: (instance: ITerminalInstance) => string | undefined): IDisposable {
	editorOwnerProbe = probe;
	return toDisposable(() => {
		if (editorOwnerProbe === probe) {
			editorOwnerProbe = undefined;
		}
	});
}

/** 明示的に割り当てられた持ち主のスペース。推測や同居からの借り物は返さない。 */
export function paradisTerminalEditorOwner(instance: ITerminalInstance): string | undefined {
	return editorOwnerProbe?.(instance);
}

/**
 * 特定のスペースへ開いている途中のエディタターミナル（MCP・スマホからの作成）。
 *
 * 作成からスペースの割り当てまでには PTY の起動とエディタを開く待ちがあり、その間に
 * スペースの切り替えが走ると、切り替えはこの端末を切り替え元の持ち物として扱ってしまう。
 * 開き終わる（`settled`）まで待つ手掛かりと、行き先のスペースをここで知らせる。
 */
const openingInstances = new Map<ITerminalInstance, { readonly stateKey: string; readonly settled: Promise<unknown> }>();

export function paradisMarkTerminalEditorOpeningForScope(instance: ITerminalInstance, stateKey: string, settled: Promise<unknown>): IDisposable {
	const entry = { stateKey, settled };
	openingInstances.set(instance, entry);
	return toDisposable(() => {
		if (openingInstances.get(instance) === entry) {
			openingInstances.delete(instance);
		}
	});
}

export function paradisTerminalEditorOpening(instance: ITerminalInstance): { readonly stateKey: string; readonly settled: Promise<unknown> } | undefined {
	return openingInstances.get(instance);
}

/**
 * エディタターミナルの持ち主のスペース。開いている途中ならその行き先、そうでなければ明示的な所属。
 * どちらも無ければ undefined（所属不明。呼び出し側は今までどおりの扱いにする）。
 *
 * 切り替えの park（`ownerParkScope`）・生きたエディタの預け先（`ParadisEditorScopeService`）・
 * 今のスペースへ出してよいかの判定（`paradisShouldHoldBackTerminalEditorReveal`）が同じ答えを
 * 使うための単一の口。ここを通さずに所属を引くと、場所ごとに持ち主が食い違う。
 */
export function paradisTerminalEditorOwnerScope(instance: ITerminalInstance): string | undefined {
	// どのスペースにも属さないターミナル（Bot の会話のペイン）に持ち主は無い（どのスペースの画面にも出してよい）
	if (paradisIsTerminalSpaceFree(instance.instanceId)) {
		return undefined;
	}
	return paradisTerminalEditorOpening(instance)?.stateKey ?? paradisTerminalEditorOwner(instance);
}

/**
 * 「今のスペースのエディタへ出してよいか」の判定口。実体は切り替えサービスが持つ（今どのスペースを
 * 見せているかを知っているのはそちら）。upstream の `terminalEditorService` から DI を介さずに
 * 引くため、ここへ関数を預けてもらう。
 */
export interface IParadisTerminalEditorRevealGuard {
	/** 今のスペースのエディタへ出さない端末なら true。 */
	shouldHoldBack(instance: ITerminalInstance): boolean;
	/** 出さないと決めた端末の代わりにアクティブにする端末 (今のアクティブなグループで開いているエディタの端末)。無ければ undefined。 */
	replacementFor(heldBack: ITerminalInstance): ITerminalInstance | undefined;
}

let editorRevealGuard: IParadisTerminalEditorRevealGuard | undefined;

export function paradisRegisterTerminalEditorRevealGuard(guard: IParadisTerminalEditorRevealGuard): IDisposable {
	editorRevealGuard = guard;
	return toDisposable(() => {
		if (editorRevealGuard === guard) {
			editorRevealGuard = undefined;
		}
	});
}

/**
 * 別のスペースが持つエディタターミナルを、今のスペースのエディタへ出そうとしているなら true（出さない）。
 *
 * Focus Terminal・選択範囲の実行・拡張機能の `terminal.show()` は、アクティブなターミナルを
 * `terminalEditorService` の `_revealEditor` で今のアクティブなグループに開く。預け先や park に
 * 入って画面から外れた端末もアクティブなまま残るので、そのまま開くと別のスペースの端末が今の
 * スペースのタブになり、次の切り替えで今のスペースの預け先へ紛れ込む。
 * 判定が投げたら出す側へ倒す（ターミナルを出せなくなる方が困る）。
 */
export function paradisShouldHoldBackTerminalEditorReveal(instance: ITerminalInstance): boolean {
	try {
		return editorRevealGuard?.shouldHoldBack(instance) ?? false;
	} catch {
		return false;
	}
}

/**
 * `terminalEditorService` の `_revealEditor` の PARA-PATCH から呼ぶ。開かないと決めたら、その端末が
 * アクティブのままにならないよう外してから true を返す（呼び出し元は開かずに戻る）。
 *
 * `focusInstance` は `_revealEditor` の前に `setActiveInstance` を済ませている。外さないと、
 * 見えない別のスペースの端末がアクティブとして残り、「選択範囲をアクティブなターミナルで実行」が
 * 本文と Enter をそこへ送り、「アクティブなターミナルを終了」がそれを殺す。
 *
 * 代わりには、今のアクティブなグループで開いているエディタの端末（直前まで使っていたもの）を
 * アクティブにする。単に外すと `terminalService` は残りのホスト（パネル）のアクティブを選び直し
 * （`_evaluateActiveInstance`）、今のスペースのエディタの端末へは戻らない。無ければ外すだけ。
 */
export function paradisHoldBackTerminalEditorReveal(instance: ITerminalInstance, host: { readonly activeInstance: ITerminalInstance | undefined; setActiveInstance(instance: ITerminalInstance | undefined): void }): boolean {
	if (!paradisShouldHoldBackTerminalEditorReveal(instance)) {
		return false;
	}
	if (host.activeInstance === instance) {
		let replacement: ITerminalInstance | undefined;
		try {
			replacement = editorRevealGuard?.replacementFor(instance);
		} catch {
			replacement = undefined;
		}
		host.setActiveInstance(replacement);
	}
	return true;
}

/**
 * 指定スコープにパーク中のエディタターミナルがあるか（台帳は変更しない）。
 * パーク中の端末は working set にも可視エディタ配置にも現れないので、
 * 「このスコープを捨ててよいか」を判断する側はここも見ないと PTY を巻き添えにする。
 */
export function paradisHasParkedTerminalEditorInstances(stateKey: string): boolean {
	for (const entry of parkedInstances.values()) {
		if (entry.stateKey === stateKey) {
			return true;
		}
	}
	return false;
}

/**
 * 指定した nonce が**すべて**そのスコープ向けにパークされたまま生きているか。
 *
 * 復元前に「孤児 PTY の索引を引く必要があるか」を判断するために使う。`reviveInput` は
 * **台帳を先に引き、当たれば索引を一切参照しない**（`terminalEditorService.ts` の PARA-PATCH）。
 * つまり復元対象の端末がすべてこの台帳に載っているなら、索引は誰も読まない。
 *
 * **件数の比較で代用してはいけない。** 台帳の母集団はそのスコープの working set に閉じておらず、
 * `assignInstanceScope` による付け替え park、起動時の孤児復活 park、切り替え失敗時の再 park で
 * **working set に無い端末が同じスコープへ載る**。一方 park 中に PTY が死ねばエントリだけ消える。
 * したがって「1つ死んで1つ余計に載っている」だけで件数は釣り合い、死んだ側の入力は台帳で
 * 引けないまま索引なしで ② の経路（upstream の `_revivedPtyIdMap`）へ落ちる。それは
 * このファイル冒頭が「取り違えより明確に悪い」と書いた多世代 misattach の窓そのもの。
 * だから**名指しで包含を確かめる**。
 */
export function paradisAreAllParkedForScope(nonces: ReadonlySet<string>, stateKey: string): boolean {
	for (const nonce of nonces) {
		const entry = parkedInstances.get(nonce);
		// `isDisposed` も見る。`onDisposed` 掃除は監視リスナーの張り替えを跨ぐ経路
		// （ドレイン → 再 park）があるため、閾値として使う以上は明示的に弾く。
		if (!entry || entry.stateKey !== stateKey || entry.instance.isDisposed) {
			return false;
		}
	}
	return true;
}

/**
 * パネル側の park 台帳（グループ単位）を引くための問い合わせ口。実体はターミナルスコープの
 * contribution が持っていて DI では循環するため、ここへ関数を預けてもらう形にしている。
 * 写しではなく実体を都度引くので、台帳の更新漏れで食い違うことがない。
 */
let parkedGroupProbe: ((stateKey: string) => boolean) | undefined;

export function paradisRegisterParkedTerminalGroupProbe(probe: (stateKey: string) => boolean): IDisposable {
	parkedGroupProbe = probe;
	return toDisposable(() => {
		if (parkedGroupProbe === probe) {
			parkedGroupProbe = undefined;
		}
	});
}

/**
 * 指定スコープにパーク中のターミナルがあるか（エディタ側・パネル側の両方）。
 * スコープを捨てる前の判定はこちらを使うこと。エディタ側だけ見ると、
 * 端末グリッド（パネル側）しか置いていないスペースを巻き添えにする。
 */
export function paradisHasParkedTerminals(stateKey: string): boolean {
	return paradisHasParkedTerminalEditorInstances(stateKey) || (parkedGroupProbe?.(stateKey) ?? false);
}

/**
 * パーク中の全インスタンスを列挙する（台帳からは取り出さない）。
 * モバイルリレーが「他ワークスペースへ退避中のエディタターミナル」も一覧・attach できるようにするための読み取り専用ビュー。
 * terminalService.instances にも paradisParkedGroups にも現れないのはこの台帳のインスタンスだけなので、
 * 全ターミナル列挙はこの3つの合算で完全になる。
 */
export function paradisListParkedTerminalEditorInstances(): ITerminalInstance[] {
	return [...parkedInstances.values()].map(e => e.instance);
}

/** Lists visible and parked terminal instances without depending on a concrete group service implementation. */
export function paradisCollectAllTerminalInstances(
	terminalService: Pick<ITerminalService, 'instances'>,
	terminalGroupService: Pick<ITerminalGroupService, 'paradisParkedGroups'>,
	parkedEditorInstances: readonly ITerminalInstance[] = paradisListParkedTerminalEditorInstances(),
): ITerminalInstance[] {
	const result: ITerminalInstance[] = [];
	const seenInstanceIds = new Set<number>();
	const add = (instance: ITerminalInstance): void => {
		if (!instance.isDisposed && !seenInstanceIds.has(instance.instanceId)) {
			seenInstanceIds.add(instance.instanceId);
			result.push(instance);
		}
	};
	for (const instance of terminalService.instances) {
		add(instance);
	}
	for (const group of terminalGroupService.paradisParkedGroups ?? []) {
		for (const instance of group.terminalInstances) {
			add(instance);
		}
	}
	for (const instance of parkedEditorInstances) {
		add(instance);
	}
	return result;
}

/**
 * park中インスタンスの instanceId → park元スコープの stateKey を引く（スコープ解決用）。
 * エディタエリアのターミナルはパネルのグループ台帳 (_groupRepositories) に乗らないため、
 * IParadisTerminalScopeService.getStateKeyForInstance がこの台帳を第二の解決先として使う。
 */
export function paradisGetParkedTerminalEditorStateKey(instanceId: number): string | undefined {
	for (const entry of parkedInstances.values()) {
		if (entry.instance.instanceId === instanceId) {
			return entry.stateKey;
		}
	}
	return undefined;
}

/** park 中のこのインスタンスだけを台帳から取り出す。park 中でなければ false。 */
export function paradisUnparkTerminalEditorInstance(instance: ITerminalInstance): boolean {
	for (const [nonce, entry] of parkedInstances) {
		if (entry.instance === instance) {
			parkedInstances.delete(nonce);
			entry.onDisposedListener.dispose();
			paradisReleaseTerminalLayout(instance);
			return true;
		}
	}
	return false;
}

/**
 * 指定スコープの park 中インスタンスをすべて取り出す（台帳から消え、監視リスナーも解除される）。
 *
 * エディタターミナルの復元は本来 working set の deserialize → reviveInput
 * (terminalEditorService.ts の PARA-PATCH) が担うが、復路で適用される working set が
 * park した世代と一致しない場合など、reviveInput の台帳ルックアップに到達しないことがある。
 * その場合インスタンスは誰にも回収されず PTY だけが不可視のまま生き続ける（リーク）。
 * スコープ切り替え完了時にこの関数で残留分を回収し、明示的にエディタとして開き直す
 * フォールバックに使う（paradisTerminalScope.contribution.ts の applyScope）。
 */
export function paradisTakeParkedTerminalEditorInstancesForScope(stateKey: string): ITerminalInstance[] {
	const taken: ITerminalInstance[] = [];
	for (const [nonce, entry] of [...parkedInstances]) {
		if (entry.stateKey !== stateKey) {
			continue;
		}
		parkedInstances.delete(nonce);
		entry.onDisposedListener.dispose();
		paradisReleaseTerminalLayout(entry.instance);
		taken.push(entry.instance);
	}
	return taken;
}

/**
 * 直列化されたエディタ入力に対応するパーク済みインスタンスを取り出す
 * （一度取り出したら台帳から消え、監視リスナーも解除される）。
 *
 * 突き合わせは nonce のみで行う。`deserializedInput.id` は保存した世代の pty id で、
 * 現在の台帳キーとは別の番号空間にあるため、一致しても同一性の証拠にならない。
 * nonce が無い（型上は必須だが実行時ガードは `'id' in obj && 'pid' in obj` しか見ていない）
 * 入力は同一性を証明できないので、park を再利用せず通常の attach 経路へ委ねる。
 */
export function paradisTakeParkedTerminalEditorInstance(deserializedInput: IDeserializedTerminalEditorInput): ITerminalInstance | undefined {
	const nonce = paradisTerminalIdentityNonce(deserializedInput.shellIntegrationNonce);
	if (nonce === undefined) {
		return undefined;
	}
	const entry = parkedInstances.get(nonce);
	if (!entry) {
		return undefined;
	}
	// nonce は「どの端末か」は証明するが「どのスペースのものか」は証明しない。スペース復元中は
	// 所有スコープの一致まで要求し、「正しい端末を、間違ったスペースへ出す」を残さない。
	const expectedStateKey = paradisTerminalRestoreStateKey(deserializedInput.shellIntegrationNonce);
	if (paradisIsTerminalRestoreInputAmbiguous(deserializedInput.shellIntegrationNonce)) {
		return undefined;
	}
	if (expectedStateKey !== undefined && entry.stateKey !== expectedStateKey) {
		return undefined;
	}
	parkedInstances.delete(nonce);
	entry.onDisposedListener.dispose();
	// 取り出した端末はこれからエディタかパネルに開かれる。開くときの layout が当たるよう、離れる間に
	// 止めた layout をここで戻す (paradisTerminalLayoutHold.ts)。
	paradisReleaseTerminalLayout(entry.instance);
	return entry.instance;
}
