/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 「Sentry に送った内容を見る」の元になる記録。main のメモリにだけ持ち、ファイルにも網にも出さない。
// 関門（paradisSentryGate.ts）が決めた後の形、つまり伏せた後に実際に送った（または止めた）中身を残す。

import { IParadisSentryEnvelopeSummary, ParadisSentryDropReason, ParadisSentryLevel, paradisSummarizeSentryEnvelope } from './paradisSentryEnvelope.js';
import { IParadisSentryGateRecord } from './paradisSentryGate.js';

/** The IPC channel the renderer reads the record from (main process). */
export const PARADIS_SENTRY_RECORD_CHANNEL = 'paradisSentryRecord';

/** Opens the document that explains what Para Code sends to Sentry. */
export const PARADIS_SHOW_SENTRY_DATA_POLICY_COMMAND_ID = 'paradis.showSentryDataPolicy';
/** Opens what this app run sent (or held back), after redaction. */
export const PARADIS_SHOW_SENTRY_SENT_DATA_COMMAND_ID = 'paradis.showSentrySentData';

/** How many envelopes are kept. Older ones are forgotten. */
export const PARADIS_SENTRY_RECORD_LIMIT = 50;

export interface IParadisSentryRecordEntry {
	/** ISO time of the decision. */
	readonly time: string;
	readonly outcome: IParadisSentryGateRecord['outcome'];
	readonly level: ParadisSentryLevel;
	readonly dropped: readonly { readonly type: string; readonly reason: ParadisSentryDropReason }[];
	/** What left (or would have left) the machine; absent when nothing did. */
	readonly envelope?: IParadisSentryEnvelopeSummary;
}

export interface IParadisSentryRecordSnapshot {
	/** Whether Sentry runs in this app run, or why not (`ready`, `opted-out-argv`, `dev-build`, `untagged-build`, ...). */
	readonly state: string;
	/** The level the gate applies now; `undefined` until the setting was read. */
	readonly level: ParadisSentryLevel | undefined;
	/** Newest first. */
	readonly entries: readonly IParadisSentryRecordEntry[];
}

/** The service the channel exposes. */
export interface IParadisSentryRecordService {
	getSnapshot(): Promise<IParadisSentryRecordSnapshot>;
}

/** Keeps the last {@link PARADIS_SENTRY_RECORD_LIMIT} gate decisions, summarized (binary payloads become their size). */
export class ParadisSentryRecordLog {
	private readonly entries: IParadisSentryRecordEntry[] = [];

	constructor(private readonly limit: number = PARADIS_SENTRY_RECORD_LIMIT) { }

	add(record: IParadisSentryGateRecord): void {
		this.entries.unshift({
			time: new Date(record.time).toISOString(),
			outcome: record.outcome,
			level: record.level,
			dropped: record.decision.dropped,
			...(record.decision.envelope ? { envelope: paradisSummarizeSentryEnvelope(record.decision.envelope) } : {}),
		});
		this.entries.length = Math.min(this.entries.length, this.limit);
	}

	list(): readonly IParadisSentryRecordEntry[] {
		return [...this.entries];
	}
}

/**
 * The text shown by "Show What Was Sent to Sentry": a short explanation as JSON comments, then the
 * snapshot. Written for a person, so the explanation is in the user's language.
 */
export function paradisFormatSentryRecord(snapshot: IParadisSentryRecordSnapshot, explanation: readonly string[]): string {
	return [...explanation.map(line => `// ${line}`), JSON.stringify(snapshot, undefined, '\t')].join('\n') + '\n';
}
