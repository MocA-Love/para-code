// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex 連携（Rex のターミナルを PC の Para Code 経由で一覧し、開いたペインを見て入力する）の純関数。
 *
 * 画面（`rexSection.tsx`・`rexPaneScreen.tsx`）はここで決めた形を描くだけにする。通信の形は PC 側（rex-pc）が
 * `app/protocol` に足す型に合わせて `rexWire.ts` で読み替え、ここでは画面に要るものだけを持つ。
 *
 * 決まり（引き継ぎメモ）:
 *  - 一覧は全件、画面の配信は開いたペインだけ
 *  - 見ているだけで Mac 側のペインの大きさとフォーカスを変えない（寸法の申告をしない）。PC の設定
 *    「スマホの大きさに合わせる」がオンのときだけ、開いている間ペインをこの端末の大きさにする（`rexFit.ts`）
 *  - 切断中の入力は送らず、つながっても自動では送らない
 */

/** Rex のペイン 1 つ（Rex の block）。`id` は Rex の中で安定した ID。 */
export interface RexPane {
	readonly id: string;
	/** ペインの名前（タイトル。無ければ動いているコマンド）。 */
	readonly title: string;
	/** 動いているコマンド（`vim`・`zsh` など）。 */
	readonly command?: string;
	/** 手前で動いている Claude Code・Codex（会話表示で開ける）。 */
	readonly agent?: RexPaneAgentMark;
}

/** 一覧・タブに出すエージェントの印。 */
export interface RexPaneAgentMark {
	readonly kind: 'claude' | 'codex' | 'opencode' | 'antigravity';
	/** 会話を開けない理由（同じフォルダに 2 つ以上で決められない・Rex のペインでは写せない）。 */
	readonly unavailable?: 'ambiguous' | 'unsupported';
	/** 今も動いている（終わった後も会話は開ける）。 */
	readonly running: boolean;
	/** 今のターミナルと同じ言葉の状態（`agentStatus.ts` が読む）。分からなければ無い。 */
	readonly status?: string;
}

/** Rex のウィンドウ（タブ）。中に分割したペインが並ぶ。 */
export interface RexWindow {
	readonly id: string;
	readonly name: string;
	readonly panes: readonly RexPane[];
}

/** Rex のセッション。 */
export interface RexSession {
	readonly id: string;
	readonly name: string;
	readonly windows: readonly RexWindow[];
}

/** Rex のホスト。今はこの Mac のローカルの Rex だけ。外部ホストは将来ここに増える。 */
export interface RexHost {
	readonly id: string;
	readonly name: string;
	readonly local: boolean;
	readonly sessions: readonly RexSession[];
}

/** この端末に許されていること（PC の「設定 (Para Code)」→「Rex 連携」→「許可する端末」）。 */
export type RexAccess = 'none' | 'view' | 'input';

/** PC から見た Rex のサーバーの様子。 */
export type RexServerStatus = 'running' | 'not-found' | 'too-old' | 'error';

/** PC が知らせる Rex 連携の様子と一覧。 */
export interface RexState {
	/** PC の設定で Rex 連携がオンか。 */
	readonly enabled: boolean;
	readonly access: RexAccess;
	readonly server: RexServerStatus;
	/** 見つかった Rex の版（あれば）。 */
	readonly version?: string;
	/** PC の設定「スマホの大きさに合わせる」がオンで、この端末が合わせてよい。 */
	readonly fit?: true;
	readonly hosts: readonly RexHost[];
}

/** 一覧の行（ペイン 1 つ）。 */
export interface RexPaneRow {
	readonly hostId: string;
	readonly sessionId: string;
	readonly windowId: string;
	readonly pane: RexPane;
	/** 行の補足（「editor · ペイン 1」。ウィンドウが 1 つのセッションは「ペイン 1」）。 */
	readonly meta: string;
}

/** 一覧のセッションの段。 */
export interface RexSessionBlock {
	readonly key: string;
	readonly hostId: string;
	readonly session: RexSession;
	readonly rows: readonly RexPaneRow[];
}

/**
 * PC の画面の「Rex」の節に出すもの。
 *  - `hidden`: 節を出さない（PC が古い・連携がオフ・この端末を許可していない・まだ届いていない）
 *  - `notice`: 節の見出しの下に 1 行の案内（Rex が動いていない・版が古い・ペインが 1 つも無い）
 *  - `list`: セッションごとの段
 */
export type RexSectionModel =
	| { readonly kind: 'hidden' }
	| { readonly kind: 'notice'; readonly notice: RexSectionNotice; readonly hostLabel: string }
	| { readonly kind: 'list'; readonly hostLabel: string; readonly total: number; readonly blocks: readonly RexSessionBlock[] };

/** 節の中の 1 行の案内の種類。 */
export type RexSectionNotice = 'not-running' | 'too-old' | 'error' | 'empty';

/** 節の開閉の鍵（PC の画面の段の開閉と同じ保存先。スペースの鍵 `space:…` と重ならない）。 */
export const REX_SECTION_KEY = 'rex';

/** セッションの段の開閉の鍵。 */
export function rexSessionKey(hostId: string, sessionId: string): string {
	return `rex:${hostId}:${sessionId}`;
}

/** ホストの札（「この Mac」）。 */
export function rexHostLabel(host: Pick<RexHost, 'local' | 'name'> | undefined): string {
	return host === undefined || host.local ? 'この Mac' : host.name;
}

/** ペインの表示名（名前が空なら動いているコマンド、それも無ければ「ペイン」）。 */
export function rexPaneTitle(pane: RexPane): string {
	const title = pane.title.trim();
	if (title.length > 0) {
		return title;
	}
	return pane.command !== undefined && pane.command.trim().length > 0 ? pane.command.trim() : 'ペイン';
}

/** セッションの中のペインの数。 */
export function rexPaneCount(session: RexSession): number {
	return session.windows.reduce((count, window) => count + window.panes.length, 0);
}

/** 行の補足。ウィンドウが 2 つ以上のときだけウィンドウ名を付ける（モックの `rexRow`）。 */
export function rexPaneMeta(session: RexSession, window: RexWindow, paneIndex: number): string {
	const position = `ペイン ${paneIndex + 1}`;
	return session.windows.length > 1 ? `${window.name} · ${position}` : position;
}

/** セッションのペインを、ウィンドウの順・ウィンドウの中の順に平らに並べる。 */
export function rexSessionRows(hostId: string, session: RexSession): RexPaneRow[] {
	return session.windows.flatMap(window => window.panes.map((pane, index) => ({
		hostId,
		sessionId: session.id,
		windowId: window.id,
		pane,
		meta: rexPaneMeta(session, window, index),
	})));
}

function matchesQuery(row: RexPaneRow, session: RexSession, query: string): boolean {
	if (query.length === 0) {
		return true;
	}
	const haystack = [rexPaneTitle(row.pane), row.pane.command ?? '', session.name, row.meta].join('\n').toLocaleLowerCase();
	return haystack.includes(query);
}

/**
 * PC の画面の「Rex」の節を組み立てる。`query` は PC の画面の検索語（ペイン名・コマンド・セッション名に効かせる）。
 * 検索で 1 件も残らなければ節ごと隠す（スペースの段と同じく、一致しない塊は出さない）。
 */
export function buildRexSection(state: RexState | undefined, query: string): RexSectionModel {
	if (state === undefined || !state.enabled || state.access === 'none') {
		return { kind: 'hidden' };
	}
	const host = state.hosts[0];
	const hostLabel = rexHostLabel(host);
	const needle = query.trim().toLocaleLowerCase();
	if (state.server !== 'running') {
		return needle.length > 0 ? { kind: 'hidden' } : { kind: 'notice', notice: state.server === 'too-old' ? 'too-old' : state.server === 'error' ? 'error' : 'not-running', hostLabel };
	}
	const blocks: RexSessionBlock[] = [];
	for (const candidate of state.hosts) {
		for (const session of candidate.sessions) {
			const rows = rexSessionRows(candidate.id, session).filter(row => matchesQuery(row, session, needle));
			if (rows.length > 0) {
				blocks.push({ key: rexSessionKey(candidate.id, session.id), hostId: candidate.id, session, rows });
			}
		}
	}
	if (blocks.length === 0) {
		return needle.length > 0 ? { kind: 'hidden' } : { kind: 'notice', notice: 'empty', hostLabel };
	}
	return { kind: 'list', hostLabel, total: blocks.reduce((count, block) => count + block.rows.length, 0), blocks };
}

/** ペインの居場所（一覧から引いたもの）。 */
export interface RexPaneLocation {
	readonly host: RexHost;
	readonly session: RexSession;
	readonly window: RexWindow;
	readonly pane: RexPane;
	readonly paneIndex: number;
}

/** 一覧からペインを探す。見つからなければ `undefined`（Rex 側で閉じた）。 */
export function findRexPane(state: RexState | undefined, hostId: string, paneId: string): RexPaneLocation | undefined {
	const host = state?.hosts.find(candidate => candidate.id === hostId);
	if (host === undefined) {
		return undefined;
	}
	for (const session of host.sessions) {
		for (const window of session.windows) {
			const paneIndex = window.panes.findIndex(candidate => candidate.id === paneId);
			if (paneIndex >= 0) {
				return { host, session, window, pane: window.panes[paneIndex]!, paneIndex };
			}
		}
	}
	return undefined;
}

/** ペインの画面の見出しの補足（「Rex · build › editor」。ウィンドウが 1 つなら「Rex · build」）。 */
export function rexPaneSubtitle(location: Pick<RexPaneLocation, 'session' | 'window'>): string {
	return location.session.windows.length > 1 ? `Rex · ${location.session.name} › ${location.window.name}` : `Rex · ${location.session.name}`;
}

/**
 * 開いたペインへの配信の様子（`rexStore.ts` が持つ）。
 *  - `idle`: まだ頼んでいない
 *  - `attaching`: 頼んで初期画面を待っている（`hadSnapshot` で初回かつなぎ直しかを分ける）
 *  - `live`: 初期画面を受け取り、ライブの出力を受けている
 *  - `closed`: Rex 側でペインが終了した
 *  - `failed`: PC が配信を断った（Rex に届かない等）。つなぎ直しで取り直せる
 */
export type RexStreamPhase = 'idle' | 'attaching' | 'live' | 'closed' | 'failed';

/** PC とのつながり（アプリ全体の接続から読む）。 */
export type RexRelayStatus = 'online' | 'connecting' | 'offline';

/**
 * ペインの画面の状態（モックの 3 章の 9 状態と「見るだけ」「読み込み中」「版が古い Rex」）。
 *  - `connecting`: 初めての初期画面を待っている
 *  - `live`: ライブ表示（入力できる）
 *  - `view`: ライブ表示（この端末は見るだけ）
 *  - `down`: 接続が切れた（最後の画面を薄くして残す）
 *  - `retry`: つなぎ直し中
 *  - `closed`: ペインが閉じた
 *  - `off`: Rex 連携がオフ
 *  - `deny`: この端末は未許可
 *  - `not-running`: Rex が動いていない
 *  - `rex-too-old`: Rex の版が古い
 *  - `rex-error`: Rex に問い合わせられなかった（そのほかの失敗）
 *  - `pc-too-old`: PC が Rex 連携に対応していない
 */
export type RexPaneState =
	| 'connecting'
	| 'live'
	| 'view'
	| 'down'
	| 'retry'
	| 'closed'
	| 'off'
	| 'deny'
	| 'not-running'
	| 'rex-too-old'
	| 'rex-error'
	| 'pc-too-old';

export interface RexPaneStateInput {
	/** PC が Rex 連携に対応しているか（capability）。 */
	readonly pcSupported: boolean;
	/** PC から届いた様子（まだなら `undefined`）。 */
	readonly state: RexState | undefined;
	readonly relay: RexRelayStatus;
	/** 一覧にこのペインがあるか。 */
	readonly paneListed: boolean;
	readonly phase: RexStreamPhase;
	/** このペインの初期画面を一度でも受け取ったか（つなぎ直しと初回を分ける）。 */
	readonly hadSnapshot: boolean;
}

/** ペインの画面の状態を決める。上から順に強い（連携そのものが使えないなら、配信の様子は見ない）。 */
export function rexPaneState(input: RexPaneStateInput): RexPaneState {
	if (!input.pcSupported) {
		return 'pc-too-old';
	}
	const state = input.state;
	if (state !== undefined) {
		if (!state.enabled) {
			return 'off';
		}
		if (state.access === 'none') {
			return 'deny';
		}
		if (state.server === 'not-found') {
			return 'not-running';
		}
		if (state.server === 'too-old') {
			return 'rex-too-old';
		}
		if (state.server === 'error') {
			return 'rex-error';
		}
	}
	if (input.relay === 'offline') {
		return 'down';
	}
	if (input.phase === 'closed' || (state !== undefined && input.relay === 'online' && !input.paneListed)) {
		return 'closed';
	}
	if (input.phase === 'failed') {
		// 初期画面を受け取る前でも、読み込み中のまま止めずに「つなぎ直す」を出す
		return 'down';
	}
	if (input.relay === 'connecting' || input.phase !== 'live') {
		return input.hadSnapshot ? 'retry' : 'connecting';
	}
	return state?.access === 'view' ? 'view' : 'live';
}

/** その状態で入力（文字・キー・スクロール）を送ってよいか。 */
export function rexCanSend(state: RexPaneState): boolean {
	return state === 'live';
}

/** ターミナルの表示を残す状態か（残さない状態は本文を案内に差し替える）。 */
export function rexShowsTerminal(state: RexPaneState): boolean {
	return state === 'connecting' || state === 'live' || state === 'view' || state === 'down' || state === 'retry';
}

/** 入力欄の書きかけの鍵（Para Code のターミナルの鍵 `pcId:terminalKey` と重ならないよう名前を分ける）。 */
export function rexDraftKey(pcId: string | undefined, hostId: string, paneId: string): string {
	return `${pcId ?? ''}:rex:${hostId}:${paneId}`;
}

/** 案内（ペインを開けない状態）の文言。 */
export interface RexNotice {
	readonly title: string;
	readonly body: string;
}

/** 本文を案内に差し替える状態の文言（モックの `UNAVAILABLE`）。 */
export function rexNoticeFor(state: RexPaneState, pcName: string): RexNotice | undefined {
	switch (state) {
		case 'closed':
			return { title: 'このペインは閉じられました', body: 'Rex 側で終了したペインです。Rex のほかのペインは一覧から開けます。' };
		case 'off':
			return { title: 'Rex 連携がオフです', body: `${pcName} の Para Code で「設定 (Para Code)」→「Rex 連携」をオンにすると、Rex のターミナルが一覧に出ます。` };
		case 'deny':
			return { title: 'この端末には Rex を見せていません', body: `${pcName} の Para Code の「設定 (Para Code)」→「Rex 連携」→「許可する端末」で、この端末をオンにしてください。` };
		case 'not-running':
			return { title: 'Rex が起動していません', body: `${pcName} で Rex を起動すると、ここに一覧が出ます。Para Code から Rex を起動することはしません。` };
		case 'rex-too-old':
			return { title: 'Rex を更新してください', body: `${pcName} の Rex の版では、画面の配信に使う機能がありません。Rex を最新にすると使えるようになります。` };
		case 'rex-error':
			return { title: 'Rex に問い合わせられませんでした', body: `${pcName} の Para Code から Rex に届きませんでした。少し待ってから、もう一度確かめてください。` };
		case 'pc-too-old':
			return { title: `${pcName} の Para Code を更新してください`, body: 'Rex 連携には新しい Para Code が要ります。PC で更新すると使えるようになります。' };
		default:
			return undefined;
	}
}

/** 節の中の 1 行の案内の文言。 */
export function rexSectionNoticeText(notice: RexSectionNotice): string {
	switch (notice) {
		case 'not-running': return 'Rex が動いていません';
		case 'too-old': return 'Rex の版が古いため開けません';
		case 'error': return 'Rex に問い合わせられませんでした';
		case 'empty': return 'Rex のペインはありません';
	}
}
