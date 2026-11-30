/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 定期実行のチャネルと保存先（shared process）。登録は `paradis.sharedProcess.contribution.ts` の
// 副作用 import で行う。
//
// 保存先は `<userData>/paradis/scheduledRuns.json`（フォルダ 0700、ファイル 0600）。エージェントへの
// 指示の本文が入るため、本人だけが読める権限で書く。

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { createParadisShellEnvResolver, ParadisCachedShellEnv } from '../../../../platform/shell/node/paradisCachedShellEnv.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ParadisSharedProcessContributions } from '../../../common/paradisProcessContributions.js';
import { paradisWriteFileAtomic } from '../../../node/paradisWriteFileAtomic.js';
import { onParadisAgentHookEvent } from '../../agentBrowser/node/paradisAgentHookBus.js';
import {
	IParadisBotOnceTombstone,
	IParadisScheduledRunDefinition,
	IParadisScheduledRunRecord,
	PARADIS_SCHEDULED_RUNS_CHANNEL,
} from '../common/paradisScheduledRuns.js';
import { paradisSanitizeScheduledRunDraft } from '../common/paradisScheduledRunsSanitize.js';
import { IParadisScheduledRunsStore, IParadisScheduledRunsStoredState, ParadisScheduledRunsService } from './paradisScheduledRunsService.js';
import { createParadisScheduledRunPrecheckRunner } from './paradisScheduledRunPrecheck.js';
import { ParadisScheduledRunToolProvider } from './paradisScheduledRunToolProvider.js';
import { paradisRegisterMcpToolProvider } from '../../agentBrowser/common/paradisMcpToolProvider.js';
import { isRecord } from '../../../common/paradisGuards.js';

export class ParadisScheduledRunsChannel implements IServerChannel<string> {

	constructor(private readonly service: ParadisScheduledRunsService) { }

	listen<T>(ctx: string, event: string): Event<T> {
		switch (event) {
			case 'onDidChange': return this.service.onDidChange as Event<T>;
			case 'onDidRequestRun': return this.service.onDidRequestRun as Event<T>;
			// 停止の依頼は受け持っているウィンドウにだけ流す
			case 'onDidRequestStop': return Event.map(Event.filter(this.service.onDidRequestStop, request => request.claimedBy === ctx), request => request.runId) as Event<T>;
		}
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(ctx: string, command: string, arg?: unknown, cancellationToken?: CancellationToken): Promise<T> {
		const args = Array.isArray(arg) ? arg : [];
		const text = (index: number) => {
			const value = args[index];
			if (typeof value !== 'string' || value.length > 200) {
				throw new Error(`Invalid argument for ${command}`);
			}
			return value;
		};
		switch (command) {
			case 'getState': await this.service.whenReady(); return this.service.getState() as T;
			case 'save': return this.service.save(args[0]) as Promise<T>;
			case 'setEnabled': {
				if (typeof args[1] !== 'boolean') {
					throw new Error('Invalid argument for setEnabled');
				}
				return this.service.setEnabled(text(0), args[1]) as Promise<T>;
			}
			case 'delete': return this.service.delete(text(0)) as Promise<T>;
			case 'runNow': return this.service.runNow(text(0)) as Promise<T>;
			case 'stop': return this.service.stop(text(0)) as Promise<T>;
			case 'forgetSpace': return this.service.forgetSpace(text(0)) as Promise<T>;
			case 'claim': return this.service.claim(ctx, text(0)) as Promise<T>;
			case 'report': return this.service.report(ctx, args[0]) as Promise<T>;
			case 'recordSpace': return this.service.recordSpace(ctx, text(0), args[1]) as Promise<T>;
			case 'heartbeat': {
				const ids = Array.isArray(args[0]) ? args[0].filter((id): id is string => typeof id === 'string').slice(0, 100) : [];
				return this.service.heartbeat(ctx, ids) as Promise<T>;
			}
			case 'getPendingRequests': return this.service.getPendingRequests() as Promise<T>;
			case 'runPrecheck': {
				if (typeof args[1] !== 'boolean') {
					throw new Error('Invalid argument for runPrecheck');
				}
				return this.service.runPrecheck(ctx, text(0), args[1]) as Promise<T>;
			}
			case 'testPrecheck': return this.service.testPrecheck(args[0], args[1], cancellationToken) as Promise<T>;
			// Bot の見回り（Bot のページから）
			case 'getBotPatrol': return this.service.getBotPatrol(text(0)) as Promise<T>;
			case 'setBotPatrol': return this.service.setBotPatrol(text(0), args[1]) as Promise<T>;
			case 'runBotPatrolNow': return this.service.runBotPatrolNow(text(0)) as Promise<T>;
			case 'getBotTasks': return this.service.getBotTasks(text(0)) as Promise<T>;
			// ウィンドウの画面（Bot のページ）からの保存。エージェントの道具からは byAgent を付けて呼ぶ（ここからは付けさせない）
			case 'setBotTask': return this.service.setBotTask(text(0), args[1]) as Promise<T>;
			case 'deleteBotTask': return this.service.deleteBotTask(text(0), text(1)) as Promise<T>;
			case 'getBotMemoryTidy': return this.service.getBotMemoryTidy(text(0)) as Promise<T>;
			case 'setBotMemoryTidy': return this.service.setBotMemoryTidy(text(0), args[1]) as Promise<T>;
			case 'runBotMemoryTidyNow': return this.service.runBotMemoryTidyNow(text(0)) as Promise<T>;
		}
		throw new Error(`Call not found: ${command}`);
	}
}

// ---------- 保存先 ----------

function isStoredDefinition(value: unknown): value is IParadisScheduledRunDefinition {
	return isRecord(value)
		&& typeof value.id === 'string'
		&& typeof value.enabled === 'boolean'
		&& typeof value.createdAt === 'number'
		&& typeof value.updatedAt === 'number'
		&& paradisSanitizeScheduledRunDraft(value, { allowBot: true }) !== undefined;
}

const RUN_STATUSES: ReadonlySet<string> = new Set(['pending', 'starting', 'running', 'needsAttention', 'completed', 'timedOut', 'failed', 'skipped', 'cancelled', 'lost']);
const RUN_TRIGGERS: ReadonlySet<string> = new Set(['schedule', 'catchUp', 'manual']);

function optionalTime(value: unknown): boolean {
	return value === undefined || (typeof value === 'number' && Number.isFinite(value));
}

function isStoredRun(value: unknown): value is IParadisScheduledRunRecord {
	return isRecord(value)
		&& typeof value.id === 'string'
		&& typeof value.definitionId === 'string'
		&& typeof value.status === 'string' && RUN_STATUSES.has(value.status)
		&& typeof value.trigger === 'string' && RUN_TRIGGERS.has(value.trigger)
		&& typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
		&& optionalTime(value.scheduledFor) && optionalTime(value.startedAt) && optionalTime(value.finishedAt) && optionalTime(value.heartbeatAt)
		&& (value.precheck === undefined || (isRecord(value.precheck) && typeof value.precheck.durationMs === 'number'));
}

/** 読んだ JSON を保存の形へ直す。形の違う項目は捨てる（1 件の破損で全部を失わない）。 */
export function paradisParseScheduledRunsState(raw: string): IParadisScheduledRunsStoredState | undefined {
	const parsed: unknown = JSON.parse(raw);
	if (!isRecord(parsed) || parsed.version !== 1) {
		return undefined;
	}
	const definitions = Array.isArray(parsed.definitions) ? parsed.definitions.filter(isStoredDefinition) : [];
	const ids = new Set(definitions.map(definition => definition.id));
	const runs = Array.isArray(parsed.runs) ? parsed.runs.filter(isStoredRun).filter(run => ids.has(run.definitionId)) : [];
	const lastEvaluatedAt: Record<string, number> = {};
	if (isRecord(parsed.lastEvaluatedAt)) {
		for (const [id, value] of Object.entries(parsed.lastEvaluatedAt)) {
			if (ids.has(id) && typeof value === 'number' && Number.isFinite(value)) {
				lastEvaluatedAt[id] = value;
			}
		}
	}
	// 済んで消した一回きりのタイマーの控え（形の違うものは捨てる）
	const onceTombstones = Array.isArray(parsed.onceTombstones) ? parsed.onceTombstones.filter((value): value is IParadisBotOnceTombstone => isRecord(value)
		&& typeof value.botId === 'string' && value.botId.length > 0 && value.botId.length <= 200
		&& typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
		&& typeof value.scheduledFor === 'number' && Number.isFinite(value.scheduledFor)
		&& typeof value.ran === 'boolean').slice(-1000) : [];
	return { version: 1, definitions, runs, lastEvaluatedAt, ...(onceTombstones.length > 0 ? { onceTombstones } : {}) };
}

/** 定義の中身の指紋（書き込み時と読み込み時で比べる）。 */
export function paradisScheduledRunDefinitionDigest(definition: IParadisScheduledRunDefinition): string {
	const { id, name, enabled, schedule, target, agentId, modelId, effortId, permissionId, prompt, dailyLimit, precheck } = definition;
	const fields: unknown[] = [id, name, enabled, schedule, target.kind, target.repositoryUri, target.repositoryName, target.baseRef ?? '', agentId, modelId ?? '', effortId ?? '', permissionId ?? '', prompt, dailyLimit];
	// 事前確認は時刻で走るシェルのコマンドなので、外で書き足された・書き換えられたものも見分ける。事前確認の無い定義は
	// 前と同じ指紋のまま（足す前から有効だった定義を、更新しただけで無効に戻さないため）
	if (precheck) {
		fields.push('precheck', precheck.command, precheck.timeoutSeconds);
	}
	// Bot の見回りは、どの Bot かも見分ける（ほかの kind の指紋は前と同じまま）
	if (target.kind === 'bot') {
		fields.push('bot', target.botId ?? '');
		// 定期実行は道具の段も見分ける（外で「読むだけ」から「Bot の権限」へ書き換えたものを有効のまま残さない）
		if (target.botTask !== undefined) {
			fields.push('botTask', target.botTask.tools);
			// 一回きりのタイマーは時刻も見分ける（無いものは前と同じ指紋のまま）
			if (target.botTask.once !== undefined) {
				fields.push('once', target.botTask.once.at);
			}
		}
	}
	return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

/**
 * 保存先。定義の中身の指紋を別のファイル（`scheduledRuns.digest.json`）に持ち、読み込んだときに
 * 前回 Para Code が書いた中身から変わっていた有効な定義は無効に戻す。
 *
 * 指紋は鍵の無い sha256 で、同じフォルダに置いているので、両方を書き換える相手は防げない。
 * 防げるのは、定義のファイルだけを書き換えた・書き足した場合（手作業や、指紋を知らない
 * スクリプト・エージェント）だけ。鍵で守るにはキーチェーン等の置き場所が要り、shared process からは
 * まだ使えないため見送っている。
 */
export function createParadisScheduledRunsFileStore(userDataPath: string, writeFileAtomic: (path: string, data: Buffer) => Promise<void> = paradisWriteFileAtomic): IParadisScheduledRunsStore {
	const directory = join(userDataPath, 'paradis');
	const file = join(directory, 'scheduledRuns.json');
	const digestFile = join(directory, 'scheduledRuns.digest.json');
	const digestsOf = (definitions: readonly IParadisScheduledRunDefinition[]): Record<string, string> => {
		const digests: Record<string, string> = {};
		for (const definition of definitions) {
			digests[definition.id] = paradisScheduledRunDefinitionDigest(definition);
		}
		return digests;
	};
	// 今ディスクにある定義（読み込んだとき・前に書いたとき）の指紋。次に書くとき、指紋のファイルにこれも残す
	let committedDigests: Record<string, string> = {};
	const readText = async (path: string): Promise<string | undefined> => {
		try {
			return await fs.readFile(path, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return undefined;
			}
			throw error;
		}
	};
	return {
		async read() {
			const raw = await readText(file);
			if (raw === undefined) {
				return undefined;
			}
			const state = paradisParseScheduledRunsState(raw);
			if (!state) {
				return undefined;
			}
			let digests: Record<string, unknown> = {};
			try {
				const parsed: unknown = JSON.parse(await readText(digestFile) ?? '{}');
				digests = isRecord(parsed) ? parsed : {};
			} catch {
				digests = {};
			}
			const known = (id: string, digest: string) => {
				const value = digests[id];
				return value === digest || (Array.isArray(value) && value.includes(digest));
			};
			const definitions = state.definitions.map(definition => definition.enabled && !known(definition.id, paradisScheduledRunDefinitionDigest(definition))
				? { ...definition, enabled: false, disabledReason: 'modifiedOutside' as const }
				: definition);
			committedDigests = digestsOf(definitions);
			return { ...state, definitions };
		},
		async write(state) {
			await fs.mkdir(directory, { recursive: true, mode: 0o700 });
			const next = digestsOf(state.definitions);
			// 1. 今ディスクにある定義の指紋と新しい指紋の両方を書く。定義を書く前に落ちても、残っている古い定義は
			//    古い指紋で通る（外で書き換えられたものとして無効に戻さない）
			// 2. 定義を書く
			// 3. 新しい指紋だけにする。古い指紋を残したままにすると、無効にした定義を外で `"enabled": true` に
			//    戻しただけで、前の指紋に一致して通ってしまう
			const both: Record<string, string | string[]> = {};
			for (const id of new Set([...Object.keys(committedDigests), ...Object.keys(next)])) {
				const values = [...new Set([committedDigests[id], next[id]].filter((value): value is string => value !== undefined))];
				both[id] = values.length === 1 ? values[0] : values;
			}
			await writeFileAtomic(digestFile, Buffer.from(JSON.stringify(both)));
			await writeFileAtomic(file, Buffer.from(JSON.stringify(state, undefined, '\t')));
			committedDigests = next;
			await writeFileAtomic(digestFile, Buffer.from(JSON.stringify(next)));
		},
	};
}

let shared: ParadisScheduledRunsService | undefined;

/** shared process に 1 つだけの定期実行のサービス。登録の前は undefined。Bot のサービスが見回りの門を差し込むのに使う。 */
export function paradisSharedScheduledRunsService(): ParadisScheduledRunsService | undefined {
	return shared;
}

ParadisSharedProcessContributions.register('scheduledRuns', ({ server, accessor }) => {
	const logService = accessor.get(ILogService);
	const environmentService = accessor.get(INativeEnvironmentService);
	// 事前確認は Dock から起動した Para Code でも `gh` などが見つかるよう、ログインシェルの環境で走らせる
	const shellEnv = new ParadisCachedShellEnv(logService, 'ParadisScheduledRuns', createParadisShellEnvResolver(logService, accessor.get(IConfigurationService), environmentService.args));
	const precheckRunner = createParadisScheduledRunPrecheckRunner(() => shellEnv.getEnv(), error => logService.trace('[ParadisScheduledRuns] failed to stop the precheck: ' + error));
	const service = new ParadisScheduledRunsService(createParadisScheduledRunsFileStore(environmentService.userDataPath), { now: () => Date.now() }, logService, { hookEvents: onParadisAgentHookEvent, precheckRunner });
	server.registerChannel(PARADIS_SCHEDULED_RUNS_CHANNEL, new ParadisScheduledRunsChannel(service));
	shared = service;
	return toDisposable(() => {
		if (shared === service) {
			shared = undefined;
		}
		service.dispose();
	});
});

// para-browser MCP の create_scheduled_run（作るのは無効の定期実行だけ）
ParadisSharedProcessContributions.register('scheduledRunTools', () => paradisRegisterMcpToolProvider(new ParadisScheduledRunToolProvider()));
