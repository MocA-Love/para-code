/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントが LLM に渡す道具の選び方と、道具の結果を LLM の会社へ送る前に整える決まり。副作用の無い関数だけ。
// 道具そのものは、外の CLI と同じ経路（組み込みの呼び元、agentBrowser/common/paradisBuiltinCaller.ts）で呼ぶ。

import { paradisToolTier } from '../../../common/paradisToolTiers.js';
import type { IParadisVoiceAgentToolDeclaration } from './paradisVoiceAgentLlm.js';

/** 画面の文字を返す道具（設定「画面の文字を外部へ送る」がオフの間は LLM に渡さない）。 */
export const PARADIS_VOICE_AGENT_SCREEN_TOOLS: ReadonlySet<string> = new Set(['read_terminal']);

/** 1 回の返事で道具を呼ぶ回数の上限（超えたら道具なしで答えさせる）。 */
export const PARADIS_VOICE_AGENT_TOOL_ROUNDS_MAX = 4;

/** LLM の会社へ送る道具の結果の長さの上限（文字）。 */
const RESULT_MAX_CHARS = 6000;

/** LLM に渡す段。人の印が要る道具（human）と使わせない道具（never）は渡さない。 */
const OFFERED_TIERS: ReadonlySet<string> = new Set(['read', 'act', 'delegate', 'delete']);

/**
 * 組み込みの呼び元に開いている道具から、LLM に渡す道具を選ぶ。読む・操作・エージェントに頼む・消すの段に限り
 * （操作と頼むは声で確かめ、消すは窓のダイアログで確かめる）、画面の文字を送らない設定なら画面を読む道具も外す。
 */
export function paradisVoiceAgentOfferedTools(offered: readonly IParadisVoiceAgentToolDeclaration[], shareScreenText: boolean): IParadisVoiceAgentToolDeclaration[] {
	return offered.filter(tool => OFFERED_TIERS.has(paradisToolTier(tool.name)) && (shareScreenText || !PARADIS_VOICE_AGENT_SCREEN_TOOLS.has(tool.name)));
}

const HOME_PATH = /(?:\/Users|\/home)\/[^/\s"'`]+/g;
const WINDOWS_HOME_PATH = /[A-Za-z]:\\\\?Users\\\\?[^\\\s"'`]+/g;
/** 決まった形のトークン（GitHub・OpenAI・Anthropic・Slack・AWS・Google）。 */
const KNOWN_TOKEN = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/g;
/** 32 文字以上続く英数字（鍵・トークンらしいもの）。 */
const LONG_SECRET = /\b[A-Za-z0-9+/_-]{32,}={0,2}\b/g;

/**
 * パス（ホームの下の利用者名）と決まった形のトークンを伏せる。`screen` なら、長く続く英数字（鍵らしいもの）も伏せる。
 * 一覧の道具の結果には、次の道具の引数に使う ID が入っているので、長い英数字は画面の文字のときだけ伏せる。
 */
export function paradisVoiceAgentMaskSecrets(text: string, screen: boolean): string {
	const masked = text
		.replace(HOME_PATH, '~')
		.replace(WINDOWS_HOME_PATH, '~')
		.replace(KNOWN_TOKEN, '[secret]');
	return screen ? masked.replace(LONG_SECRET, '[secret]') : masked;
}

/** 道具の結果を LLM の会社へ送る形に整える（伏せる設定なら伏せ、長すぎれば末尾を残して切る）。 */
export function paradisVoiceAgentToolResultText(name: string, text: string, maskSecrets: boolean): string {
	const masked = maskSecrets ? paradisVoiceAgentMaskSecrets(text, PARADIS_VOICE_AGENT_SCREEN_TOOLS.has(name)) : text;
	// 画面の読み取りは最後の方（今の状態）が大事なので、先頭を落とす
	return masked.length > RESULT_MAX_CHARS ? `[... ${masked.length - RESULT_MAX_CHARS} characters cut ...]\n${masked.slice(-RESULT_MAX_CHARS)}` : masked;
}
