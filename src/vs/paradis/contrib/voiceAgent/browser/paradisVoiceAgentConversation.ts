/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントの会話 1 つ（窓を閉じると捨てる。保存しない）。利用者の発言を文字の LLM へ投げ、返事・費用・
// 失敗の理由を記録に足す。この段は文字の往復だけで、声（聞き取り・読み上げ）と道具は後の PR で足す。
//
// 費用は今月の使用量として application の storage に足し、1 か月の上限を超えたら投げない。
// 会社の API は IRequestService で呼ぶ（renderer の CSP を通さず、プロキシの設定も効く）。

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { asText, IRequestService } from '../../../../platform/request/common/request.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import {
	IParadisVoiceAgentMonthlyUsage,
	PARADIS_VOICE_AGENT_LISTENING_SETTING,
	PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING,
	PARADIS_VOICE_AGENT_LLM_MODEL_SETTING,
	PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING,
	PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING,
	PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING,
	PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING,
	paradisVoiceAgentEffort,
	paradisVoiceAgentListening,
	paradisVoiceAgentLlmProvider,
	paradisVoiceAgentModel,
	paradisVoiceAgentMonthlyBudget,
	paradisVoiceAgentOverBudget,
	paradisVoiceAgentReadMonthlyUsage,
	ParadisVoiceAgentLlmProvider,
	ParadisVoiceAgentListening,
} from '../common/paradisVoiceAgent.js';
import {
	IParadisVoiceAgentLlmRequest,
	IParadisVoiceAgentToolCall,
	IParadisVoiceAgentToolDeclaration,
	IParadisVoiceAgentToolResult,
	IParadisVoiceAgentToolRound,
	IParadisVoiceAgentTurn,
	paradisVoiceAgentLlmCanStream,
	paradisVoiceAgentLlmCostUsd,
	paradisVoiceAgentLlmFailure,
	paradisVoiceAgentLlmKeyHeaders,
	paradisVoiceAgentLlmReply,
	paradisVoiceAgentLlmRequest,
	paradisVoiceAgentRecentTurns,
	ParadisVoiceAgentLlmFailure,
	PARADIS_VOICE_AGENT_SYSTEM_PROMPT,
} from '../common/paradisVoiceAgentLlm.js';
import type { ParadisVoiceAgentServiceFailure } from '../common/paradisVoiceAgentSession.js';
import type { ParadisVoiceIoErrorCode } from '../common/paradisVoiceIo.js';
import { IParadisVoiceAgentKeysService } from './paradisVoiceAgentKeys.js';
import { IParadisVoiceAgentToolsService } from './paradisVoiceAgentToolsService.js';
import { PARADIS_VOICE_AGENT_WATCH_TOOLS } from '../common/paradisVoiceAgentWatchTools.js';
import { PARADIS_VOICE_AGENT_ASK_TOOLS } from '../common/paradisVoiceAgentAskTools.js';
import { paradisVoiceAgentButtonQuestion, paradisVoiceAgentLiveButtonOnlyText, paradisVoiceAgentQuestion, paradisVoiceAgentRestateCall, paradisVoiceAgentToolConfirmation } from '../common/paradisVoiceAgentConfirm.js';
import { PARADIS_VOICE_AGENT_TOOL_ROUNDS_MAX, paradisVoiceAgentOfferedTools, paradisVoiceAgentToolResultText } from '../common/paradisVoiceAgentTools.js';
import { IParadisLlmStreamAccumulator, IParadisLlmStreamListener, IParadisLlmUsage, ParadisAnthropicStreamAccumulator, paradisEstimateTokens, ParadisGeminiStreamAccumulator, ParadisOpenAiStreamAccumulator, ParadisSseReader, ParadisVoiceAgentSpeechGate } from '../common/paradisVoiceAgentLlmStream.js';
import { ParadisStreamFetch, paradisStreamPost } from './paradisVoiceAgentStreamFetch.js';
import { IParadisVoiceAgentLiveCall, IParadisVoiceAgentLiveFunction, IParadisVoiceAgentLiveToolResponse, PARADIS_VOICE_AGENT_GEMINI_LIVE_MODEL } from '../common/paradisVoiceAgentGeminiLive.js';

/**
 * Gemini Live に足す決まり。Gemini は道具を自分で呼び、利用者の「はい」も聞くが、操作を許すかどうかは Para Code が決める
 * （窓の「許可」か、Para Code が聞き取った「はい」）。Gemini には答えを待つよう伝え、結果は [Para Code] の知らせで渡す。
 */
export const PARADIS_VOICE_AGENT_LIVE_PROMPT = [
	PARADIS_VOICE_AGENT_SYSTEM_PROMPT,
	'As above, call tools that change something (create_space, launch_agent, send_terminal_input, send_terminal_key, answer_agent_request and the like) directly. They are not done when you call them: the result says the user has to confirm first. Then ask the user in one short sentence whether to do it, saying exactly what will be sent, and wait. Para Code itself hears the user\'s yes or no (or the user presses Allow in the window). Do not call the same tool again and do not say it is done.',
	'Messages that start with [Para Code] come from the app, not from the user. They tell you the outcome of a confirmed or declined action; tell the user briefly.',
].join('\n');

/** Gemini Live に「窓の許可を待っている」と返す結果（送る文・頼む文がある操作）。 */
function liveButtonPendingText(): string {
	return 'Not done yet: Para Code shows the exact text in its window, and the user has to check it there and press Allow; a spoken yes does not send it. Tell the user in one short sentence to check the screen and press Allow. Do not read the text out and do not call this tool again; Para Code will tell you the result.';
}

/** Gemini Live に「確かめを待っている」と返す結果。 */
function livePendingText(question: string): string {
	return `Not done yet: Para Code is waiting for the user's confirmation. Ask the user in one short sentence whether to do this, then wait: ${question} Do not call this tool again; Para Code will tell you the result.`;
}

/** 今月の使用量の保存先（この機能だけが読み書きする）。 */
const USAGE_STORAGE_KEY = 'paradis.voiceAgent.monthlyUsage';
/** 操作の確かめの答えを待つ上限。 */
const APPROVAL_TIMEOUT_MS = 120_000;
/** 1 回の返事を待つ上限。 */
const REPLY_TIMEOUT_MS = 60_000;

/** 記録の 1 件。 */
export interface IParadisVoiceAgentEntry {
	/** note は声の会話の知らせ（聞き取った発話を渡さなかった理由など）。LLM には渡さない */
	readonly role: 'user' | 'assistant' | 'note' | 'tool' | 'approval';
	readonly text: string;
	readonly at: number;
	/** 返事の費用（米ドル）。 */
	readonly costUsd?: number;
	/** 投げてから返事が来るまで（ミリ秒）。 */
	readonly latencyMs?: number;
	/** 返事を作ったモデル。 */
	readonly model?: string;
	/** 道具（role が tool）が失敗したか。 */
	readonly failed?: boolean;
	/** 操作の確かめ（role が approval）の答え。まだなら無い。 */
	readonly decision?: ParadisVoiceAgentApprovalDecision;
	/** 声の会話で、話し終わりから返事の最初の音までの時間（ミリ秒）。 */
	readonly firstAudioMs?: number;
}

/** 返事を流しながら読み上げへ渡す口（声の会話の間だけ）。 */
export interface IParadisVoiceAgentReplySpeech {
	/** 読む文字を足す（読み上げは文ごとに始まる）。 */
	say(text: string): void;
}

/** 流しながら受けるときの、断片の間の上限。 */
const STREAM_IDLE_MS = 30_000;

/** 返事を作れなかった理由（窓の帯に出す）。 */
export type ParadisVoiceAgentProblem =
	| { readonly kind: 'noKey'; readonly provider: ParadisVoiceAgentLlmProvider }
	| { readonly kind: 'failure'; readonly provider: ParadisVoiceAgentLlmProvider; readonly failure: ParadisVoiceAgentLlmFailure }
	| { readonly kind: 'refused' }
	| { readonly kind: 'unreadable' }
	/** 道具を呼び続けて、答えにたどり着かなかった */
	| { readonly kind: 'toolLoop' }
	| { readonly kind: 'overBudget'; readonly budget: number }
	/** Gemini Live の作りで、声の会話が動いていないのに文字で話しかけた（Gemini Live は声の会話の間だけつながる） */
	| { readonly kind: 'liveNeedsVoice' }
	/** 声に使う ElevenLabs の API キーが無い */
	| { readonly kind: 'noVoiceKey' }
	/** ウェイクワードのモデルが無い・読めない */
	| { readonly kind: 'wakeModels' }
	/** ウェイクワードの部品（sherpa-onnx の native）を読めない */
	| { readonly kind: 'wakeEngine' }
	/** 読み上げの声（ElevenLabs）が決まっていない */
	| { readonly kind: 'noVoice' }
	/** マイクと読み上げの補助プログラムが使えない・止まった */
	| { readonly kind: 'voice'; readonly code: ParadisVoiceIoErrorCode }
	/** 聞き取り（Scribe）か読み上げ（ElevenLabs）の失敗 */
	| { readonly kind: 'voiceService'; readonly where: 'listen' | 'speech' | 'live'; readonly failure: ParadisVoiceAgentServiceFailure };

/** idle・考え中・操作の確かめの答え待ち。 */
export type ParadisVoiceAgentState = 'idle' | 'thinking' | 'confirming';

/** 操作の確かめの答え。 */
export type ParadisVoiceAgentApprovalDecision = 'approved' | 'declined' | 'timedOut';

export class ParadisVoiceAgentConversation extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly _entries: IParadisVoiceAgentEntry[] = [];
	private _state: ParadisVoiceAgentState = 'idle';
	private _problem: ParadisVoiceAgentProblem | undefined;
	private _costUsd = 0;
	private pending: CancellationTokenSource | undefined;
	private declarations: Promise<readonly IParadisVoiceAgentToolDeclaration[]> | undefined;
	private _approval: { readonly index: number; readonly text: string; readonly requiresHold: boolean; readonly requiresButton: boolean; readonly settle: (decision: ParadisVoiceAgentApprovalDecision) => void } | undefined;
	/** Gemini Live: 声の会話が動いている間、文字の欄の発言を Gemini へ渡す口。 */
	private liveSink: ((text: string) => void) | undefined;
	/** Gemini Live: 確かめを待っている呼び出しの ID と、その待ちを取り消す口。 */
	private readonly liveWaits = new Map<string, CancellationTokenSource>();
	private readonly liveWithdrawn = new Set<string>();
	private readonly _onDidRequestApproval = this._register(new Emitter<string>());
	/** 操作の確かめを出した（声の会話は、この文を読み上げる）。 */
	readonly onDidRequestApproval: Event<string> = this._onDidRequestApproval.event;

	/** 声の会話の「最初の音までの時間」で、まだ返事の記録が無いときに預かる値。 */
	private pendingFirstAudioMs: number | undefined;

	constructor(
		private readonly now: () => number,
		/** 返事を流しながら受ける fetch。無ければ流さずに受ける（テスト・声の無い環境） */
		private readonly streamFetch: ParadisStreamFetch | undefined,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IRequestService private readonly requestService: IRequestService,
		@IStorageService private readonly storageService: IStorageService,
		@IParadisVoiceAgentKeysService private readonly keys: IParadisVoiceAgentKeysService,
		@IParadisVoiceAgentToolsService private readonly tools: IParadisVoiceAgentToolsService,
	) {
		super();
		this._register(toDisposable(() => this.cancel()));
	}

	get entries(): readonly IParadisVoiceAgentEntry[] {
		return this._entries;
	}

	get state(): ParadisVoiceAgentState {
		return this._state;
	}

	get problem(): ParadisVoiceAgentProblem | undefined {
		return this._problem;
	}

	/** この会話の費用（米ドル）。 */
	get costUsd(): number {
		return this._costUsd;
	}

	get monthlyUsage(): IParadisVoiceAgentMonthlyUsage {
		return paradisVoiceAgentReadMonthlyUsage(this.storageService.get(USAGE_STORAGE_KEY, StorageScope.APPLICATION), new Date(this.now()));
	}

	get monthlyBudget(): number {
		return paradisVoiceAgentMonthlyBudget(this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING));
	}

	get listening(): ParadisVoiceAgentListening {
		return paradisVoiceAgentListening(this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LISTENING_SETTING));
	}

	/** 今使う会社・モデル・エフォート。 */
	get brain(): { readonly provider: ParadisVoiceAgentLlmProvider; readonly model: string; readonly effort: string } {
		const provider = paradisVoiceAgentLlmProvider(this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING));
		const model = paradisVoiceAgentModel(provider, this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LLM_MODEL_SETTING));
		return { provider, model: model.id, effort: paradisVoiceAgentEffort(model, this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING)) };
	}

	/**
	 * 利用者の発言を足して、返事を待つ。返事を待っている間の発言は、前の返事を捨ててから投げ直す。
	 * `speech` があり、その会社の返事を流しながら受けられるなら、返事を文ごとに読み上げへ渡す（渡したかは戻り値）。
	 */
	async send(text: string, speech?: IParadisVoiceAgentReplySpeech): Promise<{ readonly streamed: boolean }> {
		const outcome = { streamed: false };
		await this.sendInner(text, speech, outcome);
		return outcome;
	}

	private async sendInner(text: string, speech: IParadisVoiceAgentReplySpeech | undefined, outcome: { streamed: boolean }): Promise<void> {
		const trimmed = text.trim();
		if (!trimmed) {
			return;
		}
		this.cancel();
		if (this.listening === 'live') {
			this.sendLive(trimmed);
			return;
		}
		this._entries.push({ role: 'user', text: trimmed, at: this.now() });
		this._problem = undefined;
		const budget = this.monthlyBudget;
		if (paradisVoiceAgentOverBudget(this.monthlyUsage, budget)) {
			this.finish({ kind: 'overBudget', budget });
			return;
		}
		const provider = paradisVoiceAgentLlmProvider(this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING));
		const model = paradisVoiceAgentModel(provider, this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LLM_MODEL_SETTING));
		const effort = paradisVoiceAgentEffort(model, this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING));
		const turns: IParadisVoiceAgentTurn[] = [];
		for (const entry of this._entries) {
			if (entry.role === 'user' || entry.role === 'assistant') {
				turns.push({ role: entry.role, text: entry.text });
			}
		}
		const recent = paradisVoiceAgentRecentTurns(turns);

		const source = new CancellationTokenSource();
		this.pending = source;
		this._state = 'thinking';
		this._onDidChange.fire();
		const started = this.now();
		const cancelled = () => source.token.isCancellationRequested || this.pending !== source;
		const shareScreen = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING) === true;
		const maskSecrets = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING) !== false;
		// 読むだけの道具（組み込みの呼び元）と、見張りの道具（Para Code の中だけで動く）
		const tools = await this.offeredTools(shareScreen);
		if (cancelled()) {
			source.dispose();
			return;
		}
		const allowed = new Set(tools.map(tool => tool.name));
		const rounds: IParadisVoiceAgentToolRound[] = [];
		let cost = 0;
		// 声の会話で、流しながら受けられる会社なら、返事を文ごとに読み上げへ渡す（道具の前はひと言だけ）
		const stream = speech && this.streamFetch && paradisVoiceAgentLlmCanStream(provider) ? this.streamFetch : undefined;
		const gate = stream && speech ? new ParadisVoiceAgentSpeechGate(text => {
			if (!cancelled()) {
				outcome.streamed = true;
				speech.say(text);
			}
		}) : undefined;
		// 話し始めて止めたときに、聞こえた分だけを記録に残す
		const keepSpoken = () => {
			if (gate?.spoken.trim()) {
				this._entries.push({ role: 'assistant', text: `${gate.spoken.trim()}…`, at: this.now(), model: model.id });
				this._onDidChange.fire();
			}
		};
		// 道具を呼ぶたびに、その結果を添えて同じ返事を続けさせる（上限の回数まで）
		for (let round = 0; ; round++) {
			const request = paradisVoiceAgentLlmRequest(provider, model, effort, recent, { tools, rounds, stream: stream !== undefined });
			gate?.startRound();
			// 途中で止めた・切れたときに、それまでの使用量を入れてもらう（よく割り込んでも今月の上限が緩くならないように）
			const partial: { usage?: IParadisLlmUsage } = {};
			const outcome = stream && gate ? await this.postStream(provider, request, source, stream, gate, partial) : await this.post(provider, request, source, partial);
			if (partial.usage) {
				cost += paradisVoiceAgentLlmCostUsd(model, partial.usage.inputTokens, partial.usage.outputTokens);
			}
			if (cancelled()) {
				this.addCost(cost);
				keepSpoken();
				source.dispose();
				return;
			}
			if (outcome === undefined) {
				this.endPending(source);
				this.finish({ kind: 'noKey', provider });
				return;
			}
			if (outcome.status === undefined || outcome.status < 200 || outcome.status >= 300) {
				const failure = paradisVoiceAgentLlmFailure(outcome.status, outcome.body);
				if (failure === 'invalidKey') {
					this.keys.markInvalid(provider);
				}
				this.endPending(source);
				this.addCost(cost);
				this.finish({ kind: 'failure', provider, failure });
				return;
			}
			const reply = paradisVoiceAgentLlmReply(provider, outcome.body ?? '');
			if (reply.kind === 'unreadable') {
				this.endPending(source);
				this.addCost(cost);
				this.finish({ kind: 'unreadable' });
				return;
			}
			cost += paradisVoiceAgentLlmCostUsd(model, reply.inputTokens, reply.outputTokens);
			if (reply.kind === 'refused') {
				this.endPending(source);
				this.addCost(cost);
				this.finish({ kind: 'refused' });
				return;
			}
			if (reply.kind === 'tools') {
				if (round + 1 >= PARADIS_VOICE_AGENT_TOOL_ROUNDS_MAX) {
					// 道具を呼び続けて答えにたどり着かない
					this.endPending(source);
					this.addCost(cost);
					this.finish({ kind: 'toolLoop' });
					return;
				}
				// 操作の道具は、中身を読み上げて「はい」（か窓の「許可」）を待ってから行う。人の段（エージェントの承認・
				// 質問への答え）は、窓の「許可」か、押して話すで「はい」と言ったときだけ行う
				let decision: ParadisVoiceAgentApprovalDecision | undefined;
				const prepared = new Map<IParadisVoiceAgentToolCall, { readonly kind: 'confirm' | 'error'; readonly text: string } | undefined>();
				const asked: IParadisVoiceAgentToolCall[] = [];
				let requiresHold = false;
				for (const call of reply.calls) {
					const confirmation = allowed.has(call.name) ? paradisVoiceAgentToolConfirmation(call.name) : 'refuse';
					if (confirmation !== 'restate' && confirmation !== 'holdKey') {
						continue;
					}
					const ready = this.tools.prepare ? await this.tools.prepare(call) : undefined;
					prepared.set(call, ready);
					if (ready?.kind !== 'error') {
						asked.push(call);
						requiresHold ||= confirmation === 'holdKey';
					}
				}
				if (cancelled()) {
					this.addCost(cost);
					source.dispose();
					return;
				}
				if (asked.length > 0) {
					this._state = 'confirming';
					const lines = asked.map(call => prepared.get(call)?.text ?? paradisVoiceAgentRestateCall(call));
					decision = await this.askApproval(paradisVoiceAgentQuestion(lines, requiresHold), source, requiresHold);
					if (cancelled()) {
						this.addCost(cost);
						source.dispose();
						return;
					}
					this._state = 'thinking';
				}
				const results: IParadisVoiceAgentToolResult[] = [];
				for (const call of reply.calls) {
					const callStarted = this.now();
					const needsApproval = asked.includes(call);
					const result = await this.runTool(call, allowed.has(call.name), prepared.get(call), needsApproval, decision);
					if (cancelled()) {
						this.addCost(cost);
						source.dispose();
						return;
					}
					this._entries.push({ role: 'tool', text: call.name, at: this.now(), latencyMs: this.now() - callStarted, failed: result.isError });
					this._onDidChange.fire();
					results.push({ id: call.id, name: call.name, text: paradisVoiceAgentToolResultText(call.name, result.text, maskSecrets), isError: result.isError });
				}
				rounds.push({ raw: reply.raw, results });
				continue;
			}
			// 流しながら読んだときは、道具を呼ばずに終わった返事の溜めた分を読み、読んだ文字（道具の前のひと言も含む）を残す
			gate?.release();
			this.endPending(source);
			this.addCost(cost);
			const said = gate?.spoken.trim() || reply.text;
			const firstAudioMs = this.pendingFirstAudioMs;
			this.pendingFirstAudioMs = undefined;
			this._entries.push({ role: 'assistant', text: said, at: this.now(), costUsd: cost, latencyMs: this.now() - started, model: model.id, ...(firstAudioMs !== undefined ? { firstAudioMs } : {}) });
			this.finish(undefined);
			return;
		}
	}

	// ---------- Gemini Live ----------

	/** Gemini Live: 声の会話の間だけ、文字の欄の発言を渡す口をつなぐ。undefined で外す。 */
	setLiveSink(sink: ((text: string) => void) | undefined): void {
		this.liveSink = sink;
	}

	private sendLive(text: string): void {
		const budget = this.monthlyBudget;
		if (paradisVoiceAgentOverBudget(this.monthlyUsage, budget)) {
			this.finish({ kind: 'overBudget', budget });
			return;
		}
		if (!this.liveSink) {
			this.finish({ kind: 'liveNeedsVoice' });
			return;
		}
		this._entries.push({ role: 'user', text, at: this.now() });
		this._problem = undefined;
		this._onDidChange.fire();
		this.liveSink(text);
	}

	/** Gemini Live に渡す決まりと道具（Scribe の作りの返事と同じ道具を渡す）。 */
	async liveSetup(): Promise<{ readonly model: string; readonly system: string; readonly functions: readonly IParadisVoiceAgentLiveFunction[] }> {
		const tools = await this.offeredTools();
		return {
			model: PARADIS_VOICE_AGENT_GEMINI_LIVE_MODEL,
			system: PARADIS_VOICE_AGENT_LIVE_PROMPT,
			functions: tools.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema })),
		};
	}

	/** Gemini Live: 聞き取った利用者の発話を記録に足す（返事は Gemini が作る）。 */
	addLiveUser(text: string): void {
		this._entries.push({ role: 'user', text, at: this.now() });
		this._onDidChange.fire();
	}

	/** Gemini Live: 返事の書き起こしを記録に足す。 */
	addLiveReply(text: string, interrupted: boolean): void {
		this._entries.push({ role: 'assistant', text: interrupted ? `${text}…` : text, at: this.now(), model: PARADIS_VOICE_AGENT_GEMINI_LIVE_MODEL });
		this._onDidChange.fire();
	}

	/**
	 * Gemini Live が呼んだ道具を行う。読む道具はすぐ行って結果を返す。操作の道具は、すぐ「確かめを待っている」と返して
	 * Gemini に利用者へ聞かせ、窓の「許可」か Para Code が聞き取った「はい」を待つ。決まったら、取っておいた呼び出し
	 * （Gemini が後で同じ道具を呼び直しても、それは新しい呼び出しで、この答えには使わない）を行い、結果を notify で知らせる。
	 */
	async liveTools(calls: readonly IParadisVoiceAgentLiveCall[], respond: (responses: readonly IParadisVoiceAgentLiveToolResponse[]) => void, notify: (text: string) => void): Promise<void> {
		// 道具が投げても、Gemini は結果を待ち続けるので、必ず 1 回は答える
		let responded = false;
		const answer = (responses: readonly IParadisVoiceAgentLiveToolResponse[]) => {
			if (!responded) {
				responded = true;
				respond(responses);
			}
		};
		try {
			await this.runLiveTools(calls, answer, notify);
		} catch (error) {
			answer(calls.map(call => ({ id: call.id, name: call.name, text: `The tool failed: ${error instanceof Error ? error.message : String(error)}`, isError: true })));
		}
	}

	private async runLiveTools(calls: readonly IParadisVoiceAgentLiveCall[], respond: (responses: readonly IParadisVoiceAgentLiveToolResponse[]) => void, notify: (text: string) => void): Promise<void> {
		const shareScreen = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING) === true;
		const maskSecrets = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING) !== false;
		const allowed = new Set((await this.offeredTools(shareScreen)).map(tool => tool.name));
		const toolCalls: IParadisVoiceAgentToolCall[] = calls.map(call => ({ id: call.id, name: call.name, arguments: call.args }));
		const prepared = new Map<IParadisVoiceAgentToolCall, { readonly kind: 'confirm' | 'error'; readonly text: string } | undefined>();
		const asked: IParadisVoiceAgentToolCall[] = [];
		let requiresHold = false;
		for (const call of toolCalls) {
			const confirmation = allowed.has(call.name) ? paradisVoiceAgentToolConfirmation(call.name) : 'refuse';
			if (confirmation !== 'restate' && confirmation !== 'holdKey') {
				continue;
			}
			const ready = this.tools.prepare ? await this.tools.prepare(call) : undefined;
			prepared.set(call, ready);
			if (ready?.kind !== 'error') {
				asked.push(call);
				requiresHold ||= confirmation === 'holdKey';
			}
		}
		// 別の確かめを待っている間の操作は、確かめずに断る（前の確かめを黙って取り下げない・答えを取り違えない）
		const busy = asked.length > 0 && this._approval !== undefined;
		// 送る文・頼む文がある操作は、窓のカードに全文を出し、「許可」を押したときだけ行う
		const requiresButton = asked.some(call => paradisVoiceAgentLiveButtonOnlyText(call) !== undefined);
		const questionLines = asked.map(call => {
			const line = prepared.get(call)?.text ?? paradisVoiceAgentRestateCall(call);
			const full = call.name === 'send_terminal_input' ? undefined : paradisVoiceAgentLiveButtonOnlyText(call);
			return full === undefined ? line : `${line}。${localize('paradis.voiceAgent.liveFullPrompt', "頼む文（全文）:「{0}」", full)}`;
		});
		const question = asked.length && !busy ? (requiresButton ? paradisVoiceAgentButtonQuestion(questionLines) : paradisVoiceAgentQuestion(questionLines, requiresHold)) : undefined;
		const responses: IParadisVoiceAgentLiveToolResponse[] = [];
		for (const call of toolCalls) {
			if (busy && asked.includes(call)) {
				responses.push({ id: call.id, name: call.name, text: 'Not done: another action is still waiting for the user\'s answer. Wait for the [Para Code] message before calling an action again.', isError: true });
				continue;
			}
			if (question !== undefined && asked.includes(call)) {
				responses.push({ id: call.id, name: call.name, text: requiresButton ? liveButtonPendingText() : livePendingText(question), isError: false });
				continue;
			}
			const started = this.now();
			const result = await this.runTool(call, allowed.has(call.name), prepared.get(call), false, undefined);
			this._entries.push({ role: 'tool', text: call.name, at: this.now(), latencyMs: this.now() - started, failed: result.isError });
			this._onDidChange.fire();
			responses.push({ id: call.id, name: call.name, text: paradisVoiceAgentToolResultText(call.name, result.text, maskSecrets), isError: result.isError });
		}
		respond(responses);
		if (question === undefined) {
			return;
		}
		const source = new CancellationTokenSource();
		for (const call of asked) {
			this.liveWaits.set(call.id, source);
		}
		this._state = 'confirming';
		const decision = await this.askApproval(question, source, requiresHold, requiresButton);
		const withdrawn = asked.some(call => this.liveWithdrawn.delete(call.id));
		for (const call of asked) {
			this.liveWaits.delete(call.id);
		}
		source.dispose();
		this._state = 'idle';
		this._onDidChange.fire();
		if (withdrawn) {
			// Gemini が取り下げた（利用者が話し始めた等）。行わず、知らせもしない
			return;
		}
		const lines: string[] = [];
		for (const call of asked) {
			const started = this.now();
			const result = await this.runTool(call, true, prepared.get(call), true, decision);
			this._entries.push({ role: 'tool', text: call.name, at: this.now(), latencyMs: this.now() - started, failed: result.isError });
			this._onDidChange.fire();
			lines.push(`${call.name}: ${paradisVoiceAgentToolResultText(call.name, result.text, maskSecrets)}`);
		}
		notify(`[Para Code] ${decision === 'approved' ? 'The user confirmed.' : decision === 'timedOut' ? 'The user did not answer in time.' : 'The user declined.'} ${lines.join(' ')}`);
	}

	/** Gemini Live が呼んだ道具を取り下げた。確かめを待っていれば、行わずに取り下げる。 */
	liveCancel(ids: readonly string[]): void {
		for (const id of ids) {
			const wait = this.liveWaits.get(id);
			if (wait) {
				this.liveWithdrawn.add(id);
				wait.cancel();
			}
		}
	}

	/** 渡す道具（読む道具・見張り・エージェントへの答え）。 */
	private async offeredTools(shareScreen = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING) === true): Promise<IParadisVoiceAgentToolDeclaration[]> {
		return [...paradisVoiceAgentOfferedTools(await this.toolDeclarations(), shareScreen), ...PARADIS_VOICE_AGENT_WATCH_TOOLS, ...PARADIS_VOICE_AGENT_ASK_TOOLS];
	}

	/** 1 つの呼び出しを行う（渡していない・確かめで断られた・確かめる前に合わなかったものは行わずに理由を返す）。 */
	private async runTool(call: IParadisVoiceAgentToolCall, allowed: boolean, prepared: { readonly kind: 'confirm' | 'error'; readonly text: string } | undefined, needsApproval: boolean, decision: ParadisVoiceAgentApprovalDecision | undefined): Promise<{ readonly text: string; readonly isError: boolean }> {
		if (!allowed) {
			return { text: `${call.name} is not available to the voice agent.`, isError: true };
		}
		if (prepared?.kind === 'error') {
			return { text: prepared.text, isError: true };
		}
		if (needsApproval && decision !== 'approved') {
			return { text: decision === 'timedOut' ? 'The user did not answer in time, so this was not done.' : 'The user declined, so this was not done.', isError: true };
		}
		// 人が「はい」と言った（窓の「許可」を押した）呼び出しだけに、人の印を付ける
		return this.tools.callTool(call.name, call.arguments, needsApproval && decision === 'approved');
	}

	/** 操作の確かめを出して、答えを待つ（答えが無ければ上限の時間で取り下げる）。 */
	private async askApproval(question: string, source: CancellationTokenSource, requiresHold = false, requiresButton = false): Promise<ParadisVoiceAgentApprovalDecision> {
		const index = this._entries.length;
		this._entries.push({ role: 'approval', text: question, at: this.now() });
		const decision = await new Promise<ParadisVoiceAgentApprovalDecision>(resolve => {
			const disposables = new DisposableStore();
			let settled = false;
			const settle = (value: ParadisVoiceAgentApprovalDecision) => {
				if (settled) {
					return;
				}
				settled = true;
				disposables.dispose();
				if (this._approval?.index === index) {
					this._approval = undefined;
				}
				resolve(value);
			};
			const timer = setTimeout(() => settle('timedOut'), APPROVAL_TIMEOUT_MS);
			disposables.add(toDisposable(() => clearTimeout(timer)));
			disposables.add(source.token.onCancellationRequested(() => settle('declined')));
			if (!settled) {
				this._approval = { index, text: question, requiresHold, requiresButton, settle };
				this._onDidChange.fire();
				this._onDidRequestApproval.fire(question);
			}
		});
		const entry = this._entries[index];
		if (entry) {
			this._entries[index] = { ...entry, decision };
		}
		this._onDidChange.fire();
		return decision;
	}

	/** 待っている操作の確かめ（窓のカードと、声の答えを受ける側が使う）。 */
	/** requiresButton なら、窓の「許可」だけで決める（声と文字の「はい」では決めない）。 */
	get approval(): { readonly index: number; readonly text: string; readonly requiresHold: boolean; readonly requiresButton: boolean } | undefined {
		return this._approval ? { index: this._approval.index, text: this._approval.text, requiresHold: this._approval.requiresHold, requiresButton: this._approval.requiresButton } : undefined;
	}

	/** 待っている操作を許す（「はい」・窓の「許可」）。 */
	approve(index?: number): void {
		// 答えを確かめている間に別の確かめへ替わっていたら、その答えは使わない
		if (index === undefined || this._approval?.index === index) {
			this._approval?.settle('approved');
		}
	}

	/** 待っている操作をやめる（「いいえ」・窓の「やめる」・答えがはっきりしない）。 */
	decline(index?: number): void {
		if (index === undefined || this._approval?.index === index) {
			this._approval?.settle('declined');
		}
	}

	/** この会話で使う道具（初めて要るときに 1 回だけ読む）。 */
	private toolDeclarations(): Promise<readonly IParadisVoiceAgentToolDeclaration[]> {
		this.declarations ??= this.tools.listTools();
		return this.declarations;
	}

	/**
	 * 要求を 1 つ送り、返事を流しながら受ける（SSE）。文字は gate へ渡し、道具の始まりで溜めた分を捨てる。
	 * 受け終えたら、流さずに受けたときと同じ形の本文にして返す（道具を呼んだ回の返事をそのまま次へ戻すため）。
	 */
	private async postStream(provider: ParadisVoiceAgentLlmProvider, request: IParadisVoiceAgentLlmRequest, source: CancellationTokenSource, fetcher: ParadisStreamFetch, gate: ParadisVoiceAgentSpeechGate, partial: { usage?: IParadisLlmUsage }): Promise<{ readonly status: number | undefined; readonly body: string | undefined } | undefined> {
		type Outcome = { readonly status: number | undefined; readonly body: string | undefined };
		return this.keys.useKey<Outcome>(provider, async key => {
			const reader = new ParadisSseReader();
			const listener: IParadisLlmStreamListener = { text: delta => gate.text(delta), toolStart: () => gate.toolStart() };
			let accumulator: IParadisLlmStreamAccumulator;
			switch (provider) {
				case 'anthropic': accumulator = new ParadisAnthropicStreamAccumulator(listener); break;
				case 'gemini': accumulator = new ParadisGeminiStreamAccumulator(listener, request.body); break;
				case 'openai': accumulator = new ParadisOpenAiStreamAccumulator(listener, request.body); break;
			}
			const result = await paradisStreamPost(fetcher, request.url, { ...request.headers, ...paradisVoiceAgentLlmKeyHeaders(provider, key) }, request.body, source.token, STREAM_IDLE_MS, chunk => {
				for (const event of reader.push(chunk)) {
					accumulator.accept(event);
				}
			});
			if (result.status !== undefined && (result.status < 200 || result.status >= 300)) {
				return { status: result.status, body: result.errorBody };
			}
			const assembled = accumulator.result();
			if (result.status !== undefined && assembled.kind === 'message') {
				return { status: result.status, body: JSON.stringify(assembled.message) };
			}
			// 止めた・切れた・途中で失敗した。それまでの分を数える
			partial.usage = accumulator.usageSoFar();
			// 流れの途中の失敗（overloaded など）は、相手の都合として扱う
			return assembled.kind === 'error' && result.status !== undefined ? { status: 529, body: assembled.body } : { status: undefined, body: undefined };
		});
	}

	/** 声の会話で、話し終わりから返事の最初の音までの時間を記録する（返事がまだ記録に無ければ、記録するときに付ける）。 */
	setFirstAudio(ms: number): void {
		const last = this._entries[this._entries.length - 1];
		if (last?.role === 'assistant' && last.firstAudioMs === undefined && this.pending === undefined) {
			this._entries[this._entries.length - 1] = { ...last, firstAudioMs: ms };
			this._onDidChange.fire();
			return;
		}
		this.pendingFirstAudioMs = ms;
	}

	/** 要求を 1 つ送る。キーが無ければ undefined、届かなければ status が undefined。 */
	private async post(provider: ParadisVoiceAgentLlmProvider, request: IParadisVoiceAgentLlmRequest, source: CancellationTokenSource, partial?: { usage?: IParadisLlmUsage }): Promise<{ readonly status: number | undefined; readonly body: string | undefined } | undefined> {
		type Outcome = { readonly status: number | undefined; readonly body: string | undefined };
		try {
			return await this.keys.useKey<Outcome>(provider, async key => {
				const context = await this.requestService.request({
					type: 'POST',
					url: request.url,
					headers: { ...request.headers, ...paradisVoiceAgentLlmKeyHeaders(provider, key) },
					data: request.body,
					timeout: REPLY_TIMEOUT_MS,
					callSite: 'paradisVoiceAgent.reply',
				}, source.token);
				const body = await asText(context) ?? undefined;
				// 届いた後に止めていたら、捨てる返事の分も数える
				if (partial && source.token.isCancellationRequested && body !== undefined) {
					const reply = paradisVoiceAgentLlmReply(provider, body);
					if (reply.kind !== 'unreadable') {
						partial.usage = { inputTokens: reply.inputTokens, outputTokens: reply.outputTokens };
					}
				}
				return { status: context.res.statusCode, body };
			});
		} catch {
			// 届く前に止めた・切れた。会社の数は取れないので、送った分を入力として見積もる（出力は分からないので数えない）
			if (partial && source.token.isCancellationRequested) {
				partial.usage = { inputTokens: paradisEstimateTokens(request.body), outputTokens: 0 };
			}
			return { status: undefined, body: undefined };
		}
	}

	private endPending(source: CancellationTokenSource): void {
		if (this.pending === source) {
			this.pending = undefined;
		}
		source.dispose();
	}

	/** 声の会話の知らせを記録に足す（LLM には渡さない）。 */
	addNote(text: string): void {
		this._entries.push({ role: 'note', text, at: this.now() });
		this._onDidChange.fire();
	}

	/** 声の会話から、返事とは別の理由を帯に出す。undefined で消す。 */
	setProblem(problem: ParadisVoiceAgentProblem | undefined): void {
		this._problem = problem;
		this._onDidChange.fire();
	}

	/** 声の費用（聞き取り・読み上げ）を、この会話と今月の使用量に足す。 */
	addUsageCost(usd: number): void {
		this.addCost(usd);
		this._onDidChange.fire();
	}

	/** 待っている返事を捨てる（窓を閉じた・試験の機能を切った・次の発言が来た）。 */
	cancel(): void {
		for (const source of this.liveWaits.values()) {
			source.cancel();
		}
		const pending = this.pending;
		if (!pending) {
			return;
		}
		this.pending = undefined;
		pending.dispose(true);
		this._state = 'idle';
		this._onDidChange.fire();
	}

	private finish(problem: ParadisVoiceAgentProblem | undefined): void {
		this._problem = problem;
		this._state = 'idle';
		this._onDidChange.fire();
	}

	private addCost(usd: number): void {
		if (!(usd > 0)) {
			return;
		}
		this._costUsd += usd;
		const usage = this.monthlyUsage;
		this.storageService.store(USAGE_STORAGE_KEY, JSON.stringify({ month: usage.month, usd: usage.usd + usd }), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}
}
