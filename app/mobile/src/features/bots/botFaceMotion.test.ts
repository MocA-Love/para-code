// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import { botFaceMotion, botFacePhaseMs } from './botFaceMotion.js';
import type { BotFaceState } from './bots.js';

describe('Bot の顔の動き', () => {
	test('様子ごとの動きは PC の帯と同じ周期で、止まる様子は動かさない。位相は Bot ごとに 0〜3.9 秒', () => {
		const states: BotFaceState[] = ['idle', 'work', 'patrol', 'ask', 'need', 'sleep', 'halt', 'paused', 'off'];
		expect({
			motion: Object.fromEntries(states.map(state => [state, botFaceMotion(state)])),
			phase: [botFacePhaseMs('bot-release'), botFacePhaseMs('bot-release'), botFacePhaseMs('')].map(value => value >= 0 && value < 4_000 && value % 100 === 0),
		}).toEqual({
			motion: {
				idle: { body: { kind: 'breathe', periodMs: 3_200 }, blinkMs: 4_600 },
				work: { body: { kind: 'breathe', periodMs: 2_400 }, eyes: { kind: 'look', periodMs: 2_400 }, blinkMs: 4_600, prop: { kind: 'dots', periodMs: 1_000 } },
				patrol: { body: { kind: 'nod', periodMs: 1_400 }, eyes: { kind: 'scan', periodMs: 1_400 }, blinkMs: 4_600, prop: { kind: 'float', periodMs: 1_600 } },
				ask: { body: { kind: 'hop', periodMs: 4_000 }, blinkMs: 3_000 },
				need: { prop: { kind: 'drip', periodMs: 1_400 } },
				sleep: { body: { kind: 'breathe', periodMs: 4_000 }, prop: { kind: 'float', periodMs: 2_400 } },
				halt: {},
				paused: {},
				off: {},
			},
			phase: [true, true, true],
		});
	});
});
