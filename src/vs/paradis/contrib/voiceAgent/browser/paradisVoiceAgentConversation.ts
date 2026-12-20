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
	paradisVoiceAgentLlmCostUsd,
	paradisVoiceAgentLlmFailure,
	paradisVoiceAgentLlmKeyHeaders,
	paradisVoiceAgentLlmReply,
	paradisVoiceAgentLlmRequest,
	paradisVoiceAgentRecentTurns,
	ParadisVoiceAgentLlmFailure,
} from '../common/paradisVoiceAgentLlm.js';
import type { ParadisVoiceAgentServiceFailure } from '../common/paradisVoiceAgentSession.js';
import type { ParadisVoiceIoErrorCode } from '../common/paradisVoiceIo.js';
import { IParadisVoiceAgentKeysService } from './paradisVoiceAgentKeys.js';
import { IParadisVoiceAgentToolsService } from './paradisVoiceAgentToolsService.js';
import { PARADIS_VOICE_AGENT_WATCH_TOOLS } from '../common/paradisVoiceAgentWatchTools.js';
import { PARADIS_VOICE_AGENT_ASK_TOOLS } from '../common/paradisVoiceAgentAskTools.js';
import { paradisVoiceAgentQuestion, paradisVoiceAgentRestateCall, paradisVoiceAgentToolConfirmation } from '../common/paradisVoiceAgentConfirm.js';
import { PARADIS_VOICE_AGENT_TOOL_ROUNDS_MAX, paradisVoiceAgentOfferedTools, paradisVoiceAgentToolResultText } from '../common/paradisVoiceAgentTools.js';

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
}

/** 返事を作れなかった理由（窓の帯に出す）。 */
export type ParadisVoiceAgentProblem =
	| { readonly kind: 'noKey'; readonly provider: ParadisVoiceAgentLlmProvider }
	| { readonly kind: 'failure'; readonly provider: ParadisVoiceAgentLlmProvider; readonly failure: ParadisVoiceAgentLlmFailure }
	| { readonly kind: 'refused' }
	| { readonly kind: 'unreadable' }
	/** 道具を呼び続けて、答えにたどり着かなかった */
	| { readonly kind: 'toolLoop' }
	| { readonly kind: 'overBudget'; readonly budget: number }
	/** Gemini Live の作りは後の PR で足す。 */
	| { readonly kind: 'liveNotYet' }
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
	| { readonly kind: 'voiceService'; readonly where: 'listen' | 'speech'; readonly failure: ParadisVoiceAgentServiceFailure };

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
	private _approval: { readonly index: number; readonly text: string; readonly requiresHold: boolean; readonly settle: (decision: ParadisVoiceAgentApprovalDecision) => void } | undefined;
	private readonly _onDidRequestApproval = this._register(new Emitter<string>());
	/** 操作の確かめを出した（声の会話は、この文を読み上げる）。 */
	readonly onDidRequestApproval: Event<string> = this._onDidRequestApproval.event;

	constructor(
		private readonly now: () => number,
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

	/** 利用者の発言を足して、返事を待つ。返事を待っている間の発言は、前の返事を捨ててから投げ直す。 */
	async send(text: string): Promise<void> {
		const trimmed = text.trim();
		if (!trimmed) {
			return;
		}
		this.cancel();
		this._entries.push({ role: 'user', text: trimmed, at: this.now() });
		this._problem = undefined;
		if (this.listening === 'live') {
			this.finish({ kind: 'liveNotYet' });
			return;
		}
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
		const tools = [...paradisVoiceAgentOfferedTools(await this.toolDeclarations(), shareScreen), ...PARADIS_VOICE_AGENT_WATCH_TOOLS, ...PARADIS_VOICE_AGENT_ASK_TOOLS];
		if (cancelled()) {
			source.dispose();
			return;
		}
		const allowed = new Set(tools.map(tool => tool.name));
		const rounds: IParadisVoiceAgentToolRound[] = [];
		let cost = 0;
		// 道具を呼ぶたびに、その結果を添えて同じ返事を続けさせる（上限の回数まで）
		for (let round = 0; ; round++) {
			const request = paradisVoiceAgentLlmRequest(provider, model, effort, recent, { tools, rounds });
			const outcome = await this.post(provider, request, source);
			if (cancelled()) {
				this.addCost(cost);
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
			this.endPending(source);
			this.addCost(cost);
			this._entries.push({ role: 'assistant', text: reply.text, at: this.now(), costUsd: cost, latencyMs: this.now() - started, model: model.id });
			this.finish(undefined);
			return;
		}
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
	private async askApproval(question: string, source: CancellationTokenSource, requiresHold = false): Promise<ParadisVoiceAgentApprovalDecision> {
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
				this._approval = { index, text: question, requiresHold, settle };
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
	get approval(): { readonly index: number; readonly text: string; readonly requiresHold: boolean } | undefined {
		return this._approval ? { index: this._approval.index, text: this._approval.text, requiresHold: this._approval.requiresHold } : undefined;
	}

	/** 待っている操作を許す（「はい」・窓の「許可」）。 */
	approve(): void {
		this._approval?.settle('approved');
	}

	/** 待っている操作をやめる（「いいえ」・窓の「やめる」・答えがはっきりしない）。 */
	decline(): void {
		this._approval?.settle('declined');
	}

	/** この会話で使う道具（初めて要るときに 1 回だけ読む）。 */
	private toolDeclarations(): Promise<readonly IParadisVoiceAgentToolDeclaration[]> {
		this.declarations ??= this.tools.listTools();
		return this.declarations;
	}

	/** 要求を 1 つ送る。キーが無ければ undefined、届かなければ status が undefined。 */
	private async post(provider: ParadisVoiceAgentLlmProvider, request: IParadisVoiceAgentLlmRequest, source: CancellationTokenSource): Promise<{ readonly status: number | undefined; readonly body: string | undefined } | undefined> {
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
				return { status: context.res.statusCode, body: await asText(context) ?? undefined };
			});
		} catch {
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
