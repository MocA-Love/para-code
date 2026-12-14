/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// main の transport に差し込む関門。送るかどうか（telemetry.telemetryLevel）と、送る前の最後の伏せを持つ。
// SDK には依存しない（transport の形だけを自前で持つ）ので、単体テストで網に出ないことを確かめられる。

import { IParadisSentryEnvelopeDecision, ParadisSentryEnvelope, ParadisSentryLevel, paradisFilterSentryEnvelope } from './paradisSentryEnvelope.js';

/** The part of a Sentry transport the gate uses (`@sentry/core`'s `Transport`). */
export interface IParadisSentryTransport {
	send(envelope: ParadisSentryEnvelope): PromiseLike<unknown>;
	flush(timeout?: number): PromiseLike<boolean>;
}

/** What happened to one envelope at the gate, for the local record ("what was sent"). */
export interface IParadisSentryGateRecord {
	readonly time: number;
	/** `sent`: handed to the network. `captured`: written to the local capture file instead. `blocked`: nothing left after filtering. */
	readonly outcome: 'sent' | 'captured' | 'blocked';
	readonly level: ParadisSentryLevel;
	readonly decision: IParadisSentryEnvelopeDecision;
}

/**
 * How long envelopes wait for the level before the gate decides without it. The level comes from the
 * settings, which main reads before it opens the first window; this only matters if that never happens.
 */
const PARADIS_SENTRY_LEVEL_WAIT_MS = 60_000;

/** The level used when the settings were never read: crash reports only, the least that was agreed to at startup. */
const PARADIS_SENTRY_LEVEL_FALLBACK: ParadisSentryLevel = 'crash';

/**
 * Holds the current level. Until {@link ParadisSentryGate.setLevel} is called the level is unknown and
 * envelopes wait, so nothing is sent before the user's `telemetry.telemetryLevel` has been read: the
 * startup decision comes from argv.json, which upstream rewrites from the setting one startup late.
 */
export class ParadisSentryGate {
	private level: ParadisSentryLevel | undefined;
	private readonly waiters: ((level: ParadisSentryLevel) => void)[] = [];

	constructor(private readonly waitMs: number = PARADIS_SENTRY_LEVEL_WAIT_MS) { }

	setLevel(level: ParadisSentryLevel): void {
		this.level = level;
		for (const resolve of this.waiters.splice(0)) {
			resolve(level);
		}
	}

	get currentLevel(): ParadisSentryLevel | undefined {
		return this.level;
	}

	whenLevelKnown(): Promise<ParadisSentryLevel> {
		if (this.level !== undefined) {
			return Promise.resolve(this.level);
		}
		return new Promise(resolve => {
			const timer = setTimeout(() => {
				const index = this.waiters.indexOf(onLevel);
				if (index !== -1) {
					this.waiters.splice(index, 1);
				}
				resolve(this.level ?? PARADIS_SENTRY_LEVEL_FALLBACK);
			}, this.waitMs);
			const onLevel = (level: ParadisSentryLevel) => {
				clearTimeout(timer);
				resolve(level);
			};
			this.waiters.push(onLevel);
		});
	}
}

export interface IParadisGatedTransportOptions {
	readonly gate: ParadisSentryGate;
	/**
	 * The network transport. `undefined` in capture mode: then nothing is ever sent, and every
	 * envelope that would have been sent goes to {@link capture} instead.
	 */
	readonly network: IParadisSentryTransport | undefined;
	readonly capture?: (record: IParadisSentryGateRecord) => void | Promise<void>;
	/** Called for every envelope, after the decision (the local "what was sent" record). */
	readonly record?: (record: IParadisSentryGateRecord) => void;
	readonly now?: () => number;
}

/**
 * A transport that sends only what the current level allows, after the final redaction pass. Every
 * envelope from main, the renderers and the shared process reaches the network through here.
 */
export function createParadisGatedTransport(options: IParadisGatedTransportOptions): IParadisSentryTransport {
	const now = options.now ?? Date.now;
	return {
		async send(envelope) {
			const level = await options.gate.whenLevelKnown();
			const decision = paradisFilterSentryEnvelope(envelope, level);
			const outcome: IParadisSentryGateRecord['outcome'] = decision.envelope === undefined ? 'blocked' : options.network ? 'sent' : 'captured';
			const record: IParadisSentryGateRecord = { time: now(), outcome, level, decision };
			try {
				options.record?.(record);
			} catch {
				// The local record must never stop or change what is sent.
			}
			if (decision.envelope === undefined) {
				return {};
			}
			if (!options.network) {
				await options.capture?.(record);
				return {};
			}
			return options.network.send(decision.envelope);
		},
		flush(timeout) {
			return options.network ? options.network.flush(timeout) : Promise.resolve(true);
		},
	};
}
