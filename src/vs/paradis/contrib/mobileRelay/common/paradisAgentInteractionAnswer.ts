/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// モバイルから届いた質問・承認の答え（`action/interaction`）を、エージェントの TUI へキーで打つ手順。
//
// もとは持ち主のウィンドウ（electron-browser/paradisMobileWorkspaceProvider.ts）の中にあった。ターミナルのインスタンスの
// 代わりに「画面を読む・キーを打つ」口（{@link IParadisAgentAnswerTerminal}）を受けるようにして切り出し、Rex のペイン
// （shared process が Rex の画面の文字を読み、`block.event` でキーを送る。rexBridge/node/paradisRexBridge.ts）でも同じ
// 確かめ方で答えられるようにした。キー列そのものは shared process（paradisMobileAgentChat.ts）が組み立てる。

import type { IParadisMobileAgentInteraction } from './paradisMobileAgentAction.js';
import { type IParadisAgentQuestionKeyCheck, paradisCodexMobileApprovalKeys, paradisConfirmQuestionChecks, paradisReadQuestionKeyChecks } from './paradisAgentQuestionKeys.js';
import { type IParadisAgentApprovalOption, paradisApprovalOptionsForMobile, paradisClaudeApprovalAllowKey, paradisCodexApprovalFormShown, paradisMobileApprovalOptionKey, paradisParseApprovalOptions, paradisParsePermissionWarning, paradisReadExpectedApprovalOption } from './paradisAgentApprovalOptions.js';
import { PARADIS_ANTIGRAVITY_ALLOW_KEY, PARADIS_ANTIGRAVITY_DENY_KEY, paradisAntigravityPermissionPromptShows, paradisAntigravityQuestionScreenShows, paradisReadAntigravityQuestionScreens } from './paradisAntigravityAnswerKeys.js';
import { PARADIS_ANTIGRAVITY_ANSWER_ON_PC_MESSAGE } from '../../agentChat/common/paradisAgentChatActionSupport.js';
import { PARADIS_COMPOSER_NOT_EMPTY_CODE } from './paradisAgentSlashCommand.js';
import { paradisPermissionPromptHash, paradisPermissionPromptParts, paradisPromptRegionShows, paradisScreenShowsClaudeDraftHold, paradisScreenShowsClaudeYesNoPlanPrompt, paradisScreenShowsPermissionPrompt, paradisSendAgentInteractionKeys } from '../../agentChat/common/paradisAgentTuiScreen.js';

/** 許可にあたる選択肢を画面で確かめられなかった（Claude Code）。 */
export const PARADIS_CLAUDE_ALLOW_ON_PC_CODE = 'approval-on-pc';
export const PARADIS_CLAUDE_ALLOW_ON_PC_MESSAGE = 'PC の画面で、許可にあたる選択肢を確かめられなかったため送りませんでした。PC のターミナルで選んでください';
/** 通知の「承認」で、普通の承認の選択肢（編集を自動で受け入れない行）を画面で見つけられなかったときの断り。 */
const PARADIS_CLAUDE_PLAIN_ALLOW_UNAVAILABLE_MESSAGE = 'PC の画面で普通の承認の選択肢を確かめられなかったため送りませんでした。アプリで答えてください';
/** 子エージェントの計画の承認（番号の無い Yes / No）が出ている。キーでは答えられない。 */
export const PARADIS_CLAUDE_PLAN_APPROVAL_ON_PC_CODE = 'plan-approval-on-pc';
export const PARADIS_CLAUDE_PLAN_APPROVAL_ON_PC_MESSAGE = 'PC のターミナルに子エージェントの計画の承認が出ています。PC で選んでください';
/** PC の入力欄の書きかけのために、Claude Code が質問・許可を止めている。 */
export const PARADIS_PC_DRAFT_HOLD_MESSAGE = 'PC の Claude Code の入力欄に書きかけの文があります。その文を送るか消すまで質問・許可には答えられないので、何も打っていません。PC で送るか消してから答えてください';

/** 答える先のターミナル（画面を読む・キーを打つ）。 */
export interface IParadisAgentAnswerTerminal {
	/** 見えている範囲の画面（折り返しはそのまま）。 */
	readScreen(): string;
	/** 見えている範囲の画面（端末の自動折り返しでつながった行は 1 行にまとめる）。 */
	readLogicalScreen(): string;
	/** キーを 1 つ打つ（Enter は足さない）。 */
	sendKey(key: string): Promise<void>;
}

/** 打つ前・各キーの前の確かめ。 */
export interface IParadisAgentAnswerChecks {
	/** 答える先のペインがまだ同じか（作り直されていないか）。 */
	sameTarget(): boolean;
	/** 引き受けた答えがまだ有効か（shared process の continueInteractionAction）。 */
	continueInteraction(): Promise<'valid' | 'completed' | 'stale'>;
	wait(ms: number): Promise<void>;
	/** 複数選択のチェックの確かめの結果を記録する。 */
	log?(level: 'info' | 'warn', message: string): void;
}

/** 答えた結果。`silent` は答えずにやめた（理由はもう別の経路で伝わっている）。 */
export type ParadisAgentAnswerResult =
	| { readonly kind: 'accepted' }
	| { readonly kind: 'rejected'; readonly code: string; readonly message: string }
	| { readonly kind: 'silent' };

/** 複数選択の問いのチェックを画面で確かめる（paradisConfirmQuestionChecks）。送信ボタンへ降りてよいときだけ true。 */
async function confirmQuestionChecks(terminal: IParadisAgentAnswerTerminal, checks: IParadisAgentAnswerChecks, check: IParadisAgentQuestionKeyCheck, delayMs: number, stillCurrent: () => Promise<boolean>): Promise<boolean | 'stale'> {
	const outcome = await paradisConfirmQuestionChecks({
		read: () => terminal.readScreen(),
		send: key => terminal.sendKey(key),
		wait: ms => checks.wait(ms),
		stillCurrent,
	}, check, delayMs);
	if (outcome === 'stale') {
		checks.log?.('info', '[paradisMobileRelay] the question changed while checking the multi-select checks; not retyping');
		return 'stale';
	}
	if (outcome === 'unreadable') {
		checks.log?.('warn', '[paradisMobileRelay] could not read the multi-select checks on the screen; sending as before');
	} else if (outcome === 'retyped') {
		checks.log?.('info', '[paradisMobileRelay] retyped multi-select checks the TUI did not take');
	} else if (outcome !== 'ok') {
		checks.log?.('warn', `[paradisMobileRelay] multi-select checks did not match the screen (${outcome}); stopped before the submit button`);
	}
	return outcome === 'ok' || outcome === 'retyped' || outcome === 'unreadable';
}

/**
 * 質問・承認の答えのキーを、画面を確かめながら打つ。先頭の打鍵の前に画面を確かめ、各キーの直前に作り直しと差し替えを
 * 確かめる（待ちの間に PC で答えられた・別の質問に変わった場合に、消えた質問の跡地へ打鍵しないため）。
 */
export async function paradisAnswerAgentInteraction(terminal: IParadisAgentAnswerTerminal, checks: IParadisAgentAnswerChecks, msg: IParadisMobileAgentInteraction): Promise<ParadisAgentAnswerResult> {
	const keyTarget = { sendText: (text: string) => terminal.sendKey(text) };
	// Antigravity CLI の許可・質問は、測ったキー（paradisAntigravityAnswerKeys.ts）だけを、画面がその許可・質問の画面だと
	// 確かめてから打つ。形の分からないもの（古い shared process から届いた・目印が無い）は打たずに PC で答えてもらう
	if (msg.agent === 'antigravity') {
		const kind = typeof msg.interaction === 'object' && msg.interaction !== null ? (msg.interaction as { kind?: unknown }).kind : undefined;
		const piece = typeof msg.approvalPiece === 'string' && msg.approvalPiece.length <= 500 ? msg.approvalPiece : undefined;
		const screens = kind === 'question' ? paradisReadAntigravityQuestionScreens(msg.antigravityScreens, msg.parts.length) : undefined;
		// 許可はどの許可の画面かを確かめる一片が要る（無ければ打たない）
		const approval = kind === 'approval' && piece !== undefined && msg.parts.length === 1 && (msg.parts[0] === PARADIS_ANTIGRAVITY_ALLOW_KEY || msg.parts[0] === PARADIS_ANTIGRAVITY_DENY_KEY);
		if (!approval && screens === undefined) {
			return { kind: 'rejected', code: 'agent-unsupported', message: PARADIS_ANTIGRAVITY_ANSWER_ON_PC_MESSAGE };
		}
		const shows = (screen: string, index: number) => approval ? paradisAntigravityPermissionPromptShows(screen, piece) : screens !== undefined && paradisAntigravityQuestionScreenShows(screen, screens[index]);
		const stoppedAgy: { reason?: { readonly code: string; readonly message: string } } = {};
		let agyIndex = -1;
		const agySent = await paradisSendAgentInteractionKeys(keyTarget, msg.parts, msg.delayMs, {
			readScreen: () => terminal.readScreen(),
			// 許可の画面は hook が終わってから描かれる。出るまで待ち、出なければ直前の確かめで断る
			ready: (screen: string) => shows(screen, 0),
			strict: false,
			source: 'mobile',
		}, async () => {
			agyIndex++;
			if (!checks.sameTarget()) {
				stoppedAgy.reason = { code: 'stale-session', message: '操作対象のターミナルが変わりました' };
				return false;
			}
			const continuation = await checks.continueInteraction();
			if (continuation !== 'valid') {
				stoppedAgy.reason = continuation === 'completed'
					? { code: 'interaction-completed', message: '回答対象は別の操作で完了しました' }
					: { code: 'stale-interaction', message: '回答対象の質問または承認要求が変わりました' };
				return false;
			}
			if (!shows(terminal.readScreen(), agyIndex)) {
				stoppedAgy.reason = { code: 'stale-interaction', message: 'PC の画面でこの確認を確かめられなかったため送りませんでした。PC の画面で答えてください' };
				return false;
			}
			return true;
		});
		if (agySent !== 'sent') {
			return stoppedAgy.reason !== undefined ? { kind: 'rejected', ...stoppedAgy.reason } : { kind: 'silent' };
		}
		return { kind: 'accepted' };
	}
	let parts = [...msg.parts];
	// Codex の承認の「拒否」は版でキーが違う（0.155.1 は Esc、それより前は `d`）。中継は画面を
	// 見られないので `d` を送ってくる。画面の選択肢の表記に合わせて差し替える（`d` の版はそのまま）。
	// MCP のツールの許可のフォームには近道が無いので、カードの承認の確認だと確かめられたら `y` も `1` に差し替える
	// （拒否は Esc）。差し替えは最初のキーの直前に、そのときの画面で行う（paradisCodexMobileApprovalKeys）。
	const interactionKind = typeof msg.interaction === 'object' && msg.interaction !== null ? (msg.interaction as { kind?: unknown }).kind : undefined;
	const expectOption = interactionKind === 'approval' ? paradisReadExpectedApprovalOption(msg.expectOption) : undefined;
	const expectPromptHash = typeof msg.expectPromptHash === 'string' && /^[0-9a-f]{40}$/.test(msg.expectPromptHash) ? msg.expectPromptHash : undefined;
	if (msg.expectOption !== undefined && (expectOption === undefined || parts.length !== 1)) {
		// 番号の選択肢の回答は 1 打鍵だけ（L3）。形が違うものは送らない。
		return { kind: 'rejected', code: 'invalid-answer', message: '承認の選択肢が更新されました' };
	}
	const optionAgent = msg.agent === 'codex' ? 'codex' : 'claude';
	// PC の入力欄の書きかけのために Claude Code が質問・許可を止めている（2.1.339 から）。キーを打つと書きかけの末尾に入り、
	// 続く Enter で書きかけごと発言として送られる。打たずに断る（承認・拒否・質問・番号の選択肢のどれも）
	const draftHold = optionAgent === 'claude' ? paradisScreenShowsClaudeDraftHold : undefined;
	if (draftHold !== undefined && draftHold(terminal.readScreen())) {
		return { kind: 'rejected', code: PARADIS_COMPOSER_NOT_EMPTY_CODE, message: PARADIS_PC_DRAFT_HOLD_MESSAGE };
	}
	// 子エージェントの計画の承認は番号が無く、承認の `1` はフォーカスを No へ移すだけ（Claude Code 2.1.326 で実測）。打たずに PC で選んでもらう
	if (optionAgent === 'claude' && interactionKind === 'approval' && paradisScreenShowsClaudeYesNoPlanPrompt(terminal.readScreen())) {
		return { kind: 'rejected', code: PARADIS_CLAUDE_PLAN_APPROVAL_ON_PC_CODE, message: PARADIS_CLAUDE_PLAN_APPROVAL_ON_PC_MESSAGE };
	}
	const approvalPiece = typeof msg.approvalPiece === 'string' && msg.approvalPiece.length <= 500 ? msg.approvalPiece : undefined;
	const codexApprovalKey = interactionKind === 'approval' && expectOption === undefined && optionAgent === 'codex' && parts.length === 1
		&& (parts[0] === 'd' || parts[0] === 'y') ? parts[0] : undefined;
	// Claude Code の「許可」（番号の選択肢でない yes。中継は画面を見られないので `1` を送ってくる）は、送る直前の画面の
	// 選択肢から番号を決める（{@link paradisClaudeApprovalAllowKey}）。2.1.332 の計画の確定は 1 番が auto mode に入る行で、
	// 承認が保留された計画は 1 番が自由入力の行。読めなければ打たずに、PC で確かめてもらう
	const claudeAllow = interactionKind === 'approval' && expectOption === undefined && optionAgent === 'claude' && parts.length === 1 && parts[0] === '1';
	// 選択肢は、許可の確認の見出しより後の行から読む（上に残った本文の番号付きの箇条書きを拾わない）。見出しを知らない形の
	// 確認は、画面の下端の並びから読む（今まで `1` で通っていた確認を断らない）
	// 通知の「承認」は普通の許可の行だけを選ぶ（編集を自動で受け入れる行を選ばない）
	const plainAllow = msg.plainAllow === true;
	const claudeAllowKeyOn = (screen: string): string | undefined => paradisClaudeApprovalAllowKey(paradisPermissionPromptParts(screen)?.options ?? screen, plainAllow);
	// 画面の番号付きの選択肢で答えたとき（W2-21）は、送る直前に画面を読み直し、その番号が同じ文言のままかを
	// 確かめる。違えば送らない（押したものと違う選択肢を確定させないため）。キーもここで画面から決める。
	let optionCheckPending = expectOption !== undefined;
	const checkExpectedOption = (): boolean => {
		if (expectOption === undefined || !optionCheckPending) {
			return true;
		}
		optionCheckPending = false;
		// 許可の確認が出ていて（M1）、見出しまでが選択肢を見せたときと同じで（M2）、その番号が同じ文言のときだけ送る。
		const screen = terminal.readLogicalScreen();
		const prompt = paradisPermissionPromptParts(screen);
		if (prompt === undefined || (expectPromptHash !== undefined && paradisPermissionPromptHash(prompt.context) !== expectPromptHash)) {
			return false;
		}
		const key = paradisMobileApprovalOptionKey(optionAgent, screen, prompt.options, expectOption, approvalPiece);
		if (key === undefined) {
			return false;
		}
		parts = [key];
		return true;
	};
	// 先頭の打鍵の前に画面を確かめ、各キーの直前に作り直しと差し替えを確かめる
	// （paradisSendAgentInteractionKeys。待ちの間に PC で答えられた・別の質問に変わった場合に、
	// 消えた質問の跡地へ打鍵しないため）。
	const stopped: { reason?: { readonly code: string; readonly message: string } } = {};
	// 複数選択の問いは、送信ボタンへ降りる前にチェックを画面で確かめる（paradisAgentQuestionKeyPlan）
	const questionChecks = interactionKind === 'question' ? paradisReadQuestionKeyChecks(msg.questionChecks, parts.length) : [];
	let keyIndex = -1;
	const sendTarget = expectOption === undefined && codexApprovalKey === undefined && !claudeAllow ? keyTarget : {
		// 送る直前に確かめたキー（Codex は行末の近道・フォームの番号）へ差し替えて送る。
		sendText: () => terminal.sendKey(parts[0]),
	};
	const sent = await paradisSendAgentInteractionKeys(sendTarget, parts, msg.delayMs, {
		// 番号の選択肢で答えるときは、折り返しをつないだ画面で見る（選択肢の読み取りと同じ画面）
		readScreen: () => expectOption !== undefined || claudeAllow ? terminal.readLogicalScreen() : terminal.readScreen(),
		// 選択肢が画面に出るまで待つ（出なければ待ちの上限の後、直前の確かめで断る）。
		ready: expectOption !== undefined
			? (screen: string) => {
				const prompt = paradisPermissionPromptParts(screen);
				return prompt !== undefined && paradisParseApprovalOptions(prompt.options)?.some(candidate => candidate.n === expectOption.n) === true;
			}
			: claudeAllow
				// 許可にあたる `Yes` の行が読めるまで待つ（出なければ待ちの上限の後、直前の確かめで断る）
				? (screen: string) => claudeAllowKeyOn(screen) !== undefined
				: codexApprovalKey !== undefined && approvalPiece !== undefined
					// どの承認の確認かを確かめる一片が見えるまで待つ（出なければ待ちの上限の後、そのときの画面でキーを決める）
					? (screen: string) => paradisScreenShowsPermissionPrompt(screen) && paradisPromptRegionShows(screen, approvalPiece)
					: msg.readyMarker,
		strict: false,
		source: 'mobile',
		...(draftHold !== undefined ? { blocked: draftHold } : {}),
	}, async () => {
		keyIndex++;
		if (!checks.sameTarget()) {
			stopped.reason = { code: 'stale-session', message: '操作対象のターミナルが変わりました' };
			return false;
		}
		const continuation = await checks.continueInteraction();
		if (continuation === 'completed') {
			stopped.reason = { code: 'interaction-completed', message: '回答対象は別の操作で完了しました' };
			return false;
		}
		if (continuation === 'stale') {
			stopped.reason = { code: 'stale-interaction', message: '回答対象の質問または承認要求が変わりました' };
			return false;
		}
		if (!checkExpectedOption()) {
			stopped.reason = { code: 'options-changed', message: 'PC の選択肢が変わっていたため送りませんでした。選択肢を確かめてから選び直してください' };
			return false;
		}
		if (claudeAllow) {
			const key = claudeAllowKeyOn(terminal.readLogicalScreen());
			if (key === undefined) {
				stopped.reason = { code: PARADIS_CLAUDE_ALLOW_ON_PC_CODE, message: plainAllow ? PARADIS_CLAUDE_PLAIN_ALLOW_UNAVAILABLE_MESSAGE : PARADIS_CLAUDE_ALLOW_ON_PC_MESSAGE };
				return false;
			}
			parts = [key];
		}
		if (codexApprovalKey !== undefined) {
			const screen = terminal.readScreen();
			// どの承認の確認かを確かめる一片が届いていて、確認に見えない（待ちの上限を過ぎた・別の確認に変わった）なら送らない
			if (approvalPiece !== undefined && !(paradisScreenShowsPermissionPrompt(screen) && paradisPromptRegionShows(screen, approvalPiece))) {
				stopped.reason = { code: 'stale-interaction', message: 'PC の画面でこの承認の確認を確かめられなかったため送りませんでした。PC の画面で確かめてください' };
				return false;
			}
			parts = paradisCodexMobileApprovalKeys(codexApprovalKey, screen, approvalPiece);
		}
		// 答える相手がまだこの質問だと確かめてから、画面のチェックを見る（打ち直しが別の画面へ落ちないように）
		const check = questionChecks.find(candidate => candidate.beforePart === keyIndex);
		if (check !== undefined) {
			// 書きかけの待ちの画面へ変わったら、チェックを打ち直さない（数字が書きかけに入る）
			const stillCurrent = async () => checks.sameTarget()
				&& await checks.continueInteraction() === 'valid'
				&& !(draftHold?.(terminal.readScreen()) ?? false);
			const confirmed = await confirmQuestionChecks(terminal, checks, check, msg.delayMs, stillCurrent);
			if (confirmed === 'stale') {
				stopped.reason = { code: 'stale-interaction', message: '回答対象の質問または承認要求が変わりました' };
				return false;
			}
			if (!confirmed) {
				stopped.reason = { code: 'checks-mismatch', message: '複数選択のチェックが PC の画面と合わなかったため、送信の手前で止めました。PC の画面で確かめて回答してください' };
				return false;
			}
		}
		return true;
	});
	if (sent === 'blocked') {
		return { kind: 'rejected', code: PARADIS_COMPOSER_NOT_EMPTY_CODE, message: PARADIS_PC_DRAFT_HOLD_MESSAGE };
	}
	if (sent !== 'sent') {
		return stopped.reason !== undefined ? { kind: 'rejected', ...stopped.reason } : { kind: 'silent' };
	}
	return { kind: 'accepted' };
}

/**
 * 許可の確認の画面から、モバイルに見せる選択肢を読む（`approval-options` の答え）。選択肢は許可の確認の見出しより後の行から
 * だけ読み、見出しまでの指紋（回答で返させる）と、見出しの上の警告の行（Claude Code だけ）を添える。読めなければ undefined。
 */
export function paradisApprovalOptionsFromScreen(agent: 'claude' | 'codex', screen: string): { readonly options: readonly IParadisAgentApprovalOption[]; readonly promptHash: string; readonly warning?: string } | undefined {
	const prompt = paradisPermissionPromptParts(screen);
	if (prompt === undefined) {
		return undefined;
	}
	// Codex の MCP のツールの許可のフォームは近道が無く、数字で選ぶ（paradisApprovalOptionKey）
	const options = paradisApprovalOptionsForMobile(agent, paradisParseApprovalOptions(prompt.options), paradisCodexApprovalFormShown(screen));
	if (options === undefined) {
		return undefined;
	}
	const warning = agent === 'claude' ? paradisParsePermissionWarning(prompt.context) : undefined;
	return { options, promptHash: paradisPermissionPromptHash(prompt.context), ...(warning !== undefined ? { warning } : {}) };
}
