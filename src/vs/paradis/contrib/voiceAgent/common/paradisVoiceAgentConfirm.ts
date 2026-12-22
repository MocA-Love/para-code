/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントが操作の道具を使う前の確かめ（設計書 9 章。段と確かめ方は src/vs/paradis/common/paradisToolTiers.ts）。
// - 読むだけ（read）は確かめない
// - 操作（act）とエージェントに頼む（delegate）は、中身を読み上げて「はい」（か窓の「許可」）で行う（restate）
// - 消す（delete）は声では確かめず、窓の確認ダイアログに任せる（screen。shared process が必ず出す）
// - 人の印が要る（human）と、使わせない（never）は、この段では LLM に渡さない
// ここは副作用の無い関数だけ。

import { localize } from '../../../../nls.js';
import { paradisToolConfirmation, paradisToolTier, ParadisToolConfirmation } from '../../../common/paradisToolTiers.js';
import type { IParadisVoiceAgentToolCall } from './paradisVoiceAgentLlm.js';
import { paradisNormalizeJa } from './paradisVoiceAgentEchoGuard.js';

/**
 * Para Code の中だけで動く音声エージェントの道具の確かめ方（段の表には載せていない。表は MCP の道具の表のため）。
 * 見張りの道具と、待ちの一覧は確かめない。エージェントの承認・質問への答えは人の段（holdKey）。
 */
const LOCAL_TOOL_CONFIRMATION: Readonly<Record<string, ParadisToolConfirmation>> = {
	watch_terminal: 'none',
	remind_me: 'none',
	list_watches: 'none',
	cancel_watch: 'none',
	list_agent_requests: 'none',
	answer_agent_request: 'holdKey',
};

/** その道具を声で使う前の確かめ方。表に無い道具は human の段（holdKey）になる。 */
export function paradisVoiceAgentToolConfirmation(name: string): ParadisToolConfirmation {
	return Object.prototype.hasOwnProperty.call(LOCAL_TOOL_CONFIRMATION, name) ? LOCAL_TOOL_CONFIRMATION[name] : paradisToolConfirmation(paradisToolTier(name));
}

/** 声の確かめ（restate）が要る呼び出しがあるか。 */
export function paradisVoiceAgentNeedsRestate(calls: readonly IParadisVoiceAgentToolCall[]): boolean {
	return calls.some(call => paradisVoiceAgentToolConfirmation(call.name) === 'restate');
}

function text(args: unknown, key: string): string | undefined {
	if (args === null || typeof args !== 'object') {
		return undefined;
	}
	const value = (args as Record<string, unknown>)[key];
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** 頼みの本文は長いことがあるので、読み上げでは頭だけにする。 */
function short(value: string, max = 40): string {
	return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** 1 つの呼び出しを、読み上げる一文にする。 */
export function paradisVoiceAgentRestateCall(call: IParadisVoiceAgentToolCall): string {
	const args = call.arguments;
	switch (call.name) {
		case 'create_space': {
			const name = text(args, 'name') ?? text(args, 'branch') ?? text(args, 'existing_branch');
			const agent = text(args, 'agent');
			const prompt = text(args, 'prompt');
			const space = name ? localize('paradis.voiceAgent.confirm.createNamed', "スペース「{0}」を作ります", name) : localize('paradis.voiceAgent.confirm.create', "新しいスペースを作ります");
			return agent && prompt
				? localize('paradis.voiceAgent.confirm.createAndAsk', "{0}。{1} を起動して「{2}」と頼みます", space, agent, short(prompt))
				: agent ? localize('paradis.voiceAgent.confirm.createAndLaunch', "{0}。{1} を起動します", space, agent) : space;
		}
		case 'launch_agent': {
			const agent = text(args, 'agent') ?? localize('paradis.voiceAgent.confirm.someAgent', "エージェント");
			const space = text(args, 'space');
			const prompt = text(args, 'prompt');
			if (space) {
				return prompt
					? localize('paradis.voiceAgent.confirm.launchInAndAsk', "{0} で {1} を起動して「{2}」と頼みます", space, agent, short(prompt))
					: localize('paradis.voiceAgent.confirm.launchIn', "{0} で {1} を起動します", space, agent);
			}
			return prompt
				? localize('paradis.voiceAgent.confirm.launchAndAsk', "{0} を起動して「{1}」と頼みます", agent, short(prompt))
				: localize('paradis.voiceAgent.confirm.launch', "{0} を起動します", agent);
		}
		case 'send_terminal_input': {
			// 送る文は省かずに全文を読む（何がエージェントへ渡るかを、聞いて確かめられるように）
			const body = text(args, 'text') ?? '';
			const enter = args !== null && typeof args === 'object' && (args as Record<string, unknown>).press_enter === true;
			return enter
				? localize('paradis.voiceAgent.confirm.sendEnter', "ターミナルに「{0}」と入れて Enter を押します", body)
				: localize('paradis.voiceAgent.confirm.sendNoEnter', "ターミナルに「{0}」と入れます（Enter は押しません）", body);
		}
		case 'send_terminal_key':
			return localize('paradis.voiceAgent.confirm.sendKey', "ターミナルで {0} キーを押します", KEY_NAMES[text(args, 'key') ?? ''] ?? text(args, 'key') ?? '');
		default:
			return localize('paradis.voiceAgent.confirm.other', "{0} を使います", call.name);
	}
}

/**
 * Gemini Live で、声の「はい」では行わない呼び出しの、窓のカードに出す全文（ターミナルへ送る文・エージェントへ頼む文）。
 * Gemini は読み上げで言い換えることがあり、利用者が実際に送る文を聞かずに許すことになるため、窓の「許可」だけで行う。
 * 該当しなければ undefined。
 */
export function paradisVoiceAgentLiveButtonOnlyText(call: IParadisVoiceAgentToolCall): string | undefined {
	switch (call.name) {
		case 'send_terminal_input':
			return text(call.arguments, 'text') ?? '';
		case 'launch_agent':
		case 'create_space':
			return text(call.arguments, 'prompt');
		default:
			return undefined;
	}
}

/** 窓の「許可」だけで行う確かめの文（カードに全文を出す）。 */
export function paradisVoiceAgentButtonQuestion(lines: readonly string[]): string {
	return localize('paradis.voiceAgent.confirm.questionButton', "{0}。送る文をこのカードで確かめて、よければ「許可」を押してください（声の「はい」では送りません）。", lines.join('。'));
}

/** 読み上げるキーの名前。 */
const KEY_NAMES: Readonly<Record<string, string>> = {
	enter: 'Enter',
	escape: 'Escape',
	ctrl_c: 'Control C',
	tab: 'Tab',
	backspace: 'Backspace',
	up: localize('paradis.voiceAgent.confirm.keyUp', "上矢印"),
	down: localize('paradis.voiceAgent.confirm.keyDown', "下矢印"),
	left: localize('paradis.voiceAgent.confirm.keyLeft', "左矢印"),
	right: localize('paradis.voiceAgent.confirm.keyRight', "右矢印"),
};

/** 確かめの問い（読み上げと、窓の確かめのカードの文）。 */
export function paradisVoiceAgentRestate(calls: readonly IParadisVoiceAgentToolCall[]): string {
	return paradisVoiceAgentQuestion(calls.filter(call => paradisVoiceAgentToolConfirmation(call.name) === 'restate').map(paradisVoiceAgentRestateCall), false);
}

/** 読み上げる文を並べて問いにする。`requiresHold` なら、許可のしかた（押しながら・窓のボタン）も添える。 */
export function paradisVoiceAgentQuestion(lines: readonly string[], requiresHold: boolean): string {
	return requiresHold
		? localize('paradis.voiceAgent.confirm.questionHold', "{0}。よろしければ、押して話すで「はい」と言うか、窓の「許可」を押してください。", lines.join('。'))
		: localize('paradis.voiceAgent.confirm.question', "{0}。よろしいですか？", lines.join('。'));
}

// 正規表現の中の日本語は \uXXXX で書く（デスクトップの workbench の起動バンドルを 1 バイト文字に保つ決まり。build/next/bundle.ts）。
// 読み: const YES = /^(はい|うん|ええ|おねがい|お願い|おねがいします|お願いします|いいよ|いいです|いいですよ|ok|okay|オーケー|おけ|どうぞ|やって|やってください|送って|おくって|許可|きょか|実行|じっこう|それで|よろしく)+(します|してください|お願いします|おねがいします)?$/;
const YES = /^(\u306f\u3044|\u3046\u3093|\u3048\u3048|\u304a\u306d\u304c\u3044|\u304a\u9858\u3044|\u304a\u306d\u304c\u3044\u3057\u307e\u3059|\u304a\u9858\u3044\u3057\u307e\u3059|\u3044\u3044\u3088|\u3044\u3044\u3067\u3059|\u3044\u3044\u3067\u3059\u3088|ok|okay|\u30aa\u30fc\u30b1\u30fc|\u304a\u3051|\u3069\u3046\u305e|\u3084\u3063\u3066|\u3084\u3063\u3066\u304f\u3060\u3055\u3044|\u9001\u3063\u3066|\u304a\u304f\u3063\u3066|\u8a31\u53ef|\u304d\u3087\u304b|\u5b9f\u884c|\u3058\u3063\u3053\u3046|\u305d\u308c\u3067|\u3088\u308d\u3057\u304f)+(\u3057\u307e\u3059|\u3057\u3066\u304f\u3060\u3055\u3044|\u304a\u9858\u3044\u3057\u307e\u3059|\u304a\u306d\u304c\u3044\u3057\u307e\u3059)?$/;
// 読み: const NO = /^(いいえ|いや|やめ|やめて|やめる|やめよう|やっぱりやめ|キャンセル|きゃんせる|だめ|ダメ|ストップ|すとっぷ|ちょっと待って|まって|待って|no|いらない|なし)/;
const NO = /^(\u3044\u3044\u3048|\u3044\u3084|\u3084\u3081|\u3084\u3081\u3066|\u3084\u3081\u308b|\u3084\u3081\u3088\u3046|\u3084\u3063\u3071\u308a\u3084\u3081|\u30ad\u30e3\u30f3\u30bb\u30eb|\u304d\u3083\u3093\u305b\u308b|\u3060\u3081|\u30c0\u30e1|\u30b9\u30c8\u30c3\u30d7|\u3059\u3068\u3063\u3077|\u3061\u3087\u3063\u3068\u5f85\u3063\u3066|\u307e\u3063\u3066|\u5f85\u3063\u3066|no|\u3044\u3089\u306a\u3044|\u306a\u3057)/;

/**
 * 確かめの「はい」を言ったのが、登録した利用者の声か（11b の話者の確かめでつなぐ）。
 * - `match`: 登録した声
 * - `mismatch`: 別の人の声（確かめは通さない）
 * - `unavailable`: 声を登録していない・確かめられない（今までどおり「はい」で通す）
 */
export type ParadisVoiceAgentSpeakerVerdict = 'match' | 'mismatch' | 'unavailable';

/** 話者の確かめの口。確定した発話（聞き取りの 1 回分）について答える。 */
export interface IParadisVoiceAgentSpeakerCheck {
	verifyLastUtterance(): Promise<ParadisVoiceAgentSpeakerVerdict>;
}

/** 確かめの答え。はっきりしなければ undefined（確かめは取り下げ、その発話は新しい話として扱う）。 */
export function paradisVoiceAgentConfirmAnswer(utterance: string): 'yes' | 'no' | undefined {
	const normalized = paradisNormalizeJa(utterance);
	if (!normalized) {
		return undefined;
	}
	if (NO.test(normalized)) {
		return 'no';
	}
	return YES.test(normalized) ? 'yes' : undefined;
}
