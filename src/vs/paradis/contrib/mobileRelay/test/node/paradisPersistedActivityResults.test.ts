/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisClaudeActivityResult, IParadisOpenTranscript, IParadisTranscriptStamp, paradisCompactClaudeChildEntry, paradisCompactClaudeRootEntry, ParadisPersistedActivityResults, paradisReadClaudeActivity } from '../../node/paradisPersistedActivityResults.js';
import { IParadisClaudeSubagentMeta, paradisParseClaudeAdvisorsEntries, paradisParseClaudePersistedActivityEntries, paradisParseTranscriptEntries } from '../../node/paradisPersistedAgentActivity.js';
import { ParadisTranscriptEntryWindows } from '../../node/paradisTranscriptEntryWindow.js';

const HEAD = 4 * 1024;
const TAIL = 24 * 1024;
const MINUTE = 60_000;
const START = Date.parse('2026-12-22T00:00:00.000Z');

/** 毎回ファイル全体を窓で読み直し、元の行のまま解析する（控えを入れる前の求め方）。 */
function readFromScratch(content: Buffer, ownerId: string | undefined, meta: IParadisClaudeSubagentMeta | undefined, mtime: number, now: number): IParadisClaudeActivityResult {
	const lines = (part: Buffer) => part.toString('utf8').split('\n');
	const entries = paradisParseTranscriptEntries((content.length <= HEAD + TAIL ? lines(content) : [...lines(content.subarray(0, HEAD)).slice(0, -1), ...lines(content.subarray(content.length - TAIL)).slice(1)]).filter(Boolean));
	return { activity: paradisParseClaudePersistedActivityEntries(ownerId, entries, mtime, now, meta), advisors: paradisParseClaudeAdvisorsEntries(ownerId, entries, now) };
}

function comparable(result: IParadisClaudeActivityResult): string {
	return JSON.stringify(result, (_key, value) => value instanceof Map ? [...value] : value);
}

class FakeTranscript {
	content = Buffer.alloc(0);
	ino = 1;
	mtimeMs = START;
	opens = 0;
	bytesRead = 0;
	generation = 0;
	allowed = true;
	/** 記録を開いて印を取った後、読む前に起きること（同時の追記）。 */
	beforeRead: (() => void) | undefined;

	readonly results: ParadisPersistedActivityResults;

	constructor(isRoot = false) {
		this.results = new ParadisPersistedActivityResults(new ParadisTranscriptEntryWindows(HEAD, TAIL, 1024 * 1024, isRoot ? paradisCompactClaudeRootEntry : paradisCompactClaudeChildEntry), () => this.open(), () => this.generation);
	}

	get stamp(): IParadisTranscriptStamp {
		return { dev: 1, ino: this.ino, size: this.content.length, mtimeMs: this.mtimeMs };
	}

	append(text: string, at: number): void {
		this.content = Buffer.concat([this.content, Buffer.from(text)]);
		this.mtimeMs = at;
	}

	private async open(): Promise<IParadisOpenTranscript | undefined> {
		if (!this.allowed) {
			return undefined;
		}
		this.opens++;
		let stats = 0;
		return {
			stat: async () => {
				// 1 回目が控えの印、2 回目は窓を読む側
				if (++stats === 2) {
					this.beforeRead?.();
					this.beforeRead = undefined;
				}
				return this.stamp;
			},
			read: async (buffer, offset, length, position) => {
				const bytesRead = this.content.copy(buffer, offset, position, Math.min(this.content.length, position + length));
				this.bytesRead += bytesRead;
				return { bytesRead };
			},
			close: async () => { },
		};
	}

	read(now: number, ownerId?: string, meta?: IParadisClaudeSubagentMeta): Promise<IParadisClaudeActivityResult> {
		return paradisReadClaudeActivity(this.results, 'log', this.stamp, ownerId, meta, now);
	}
}

const line = (entry: object) => JSON.stringify(entry) + '\n';
const at = (ms: number) => new Date(ms).toISOString();
const assistant = (ms: number, content: object[], stop_reason?: string) => ({ type: 'assistant', timestamp: at(ms), message: { content, stop_reason } });
const user = (ms: number, content: unknown, more: object = {}) => ({ type: 'user', timestamp: at(ms), message: { content }, ...more });

/** 決まった種から、活動の解析が見る行と見ない行を混ぜて作る。 */
class TranscriptWriter {
	private readonly open: { readonly id: string; readonly resume: boolean }[] = [];
	private advisor: string | undefined;
	private serial = 0;
	time = START;

	constructor(private state: number) { }

	private next(limit: number): number {
		this.state = (this.state * 1103515245 + 12345) % 2147483648;
		return Math.floor(this.state / 2147483648 * limit);
	}

	private filler(): string {
		const unit = ['出力の行 ', '  spaced\n', '<system-reminder>x</system-reminder> ', 'agentId: inside '][this.next(4)];
		return unit.repeat(this.next(3) === 0 ? 150 + this.next(300) : this.next(5));
	}

	write(): string {
		this.time += this.next(90_000);
		const id = `a${this.next(6)}`;
		const callId = `toolu_${this.serial++}`;
		const notice = `<task-notification><task-id>${id}</task-id><status>${['completed', 'failed', 'stopped'][this.next(3)]}</status></task-notification>`;
		switch (this.next(14)) {
			case 0: this.open.push({ id: callId, resume: false }); return line(assistant(this.time, [{ type: 'tool_use', id: callId, name: this.next(2) ? 'Agent' : 'Task', input: { description: this.next(2) ? this.filler() : undefined, prompt: `do ${this.filler()}`, subagent_type: 'Explore' } }], 'tool_use'));
			case 1: this.open.push({ id: callId, resume: true }); return line(assistant(this.time, [{ type: 'tool_use', id: callId, name: 'SendMessage', input: { to: id } }]));
			case 2: case 3: {
				const call = this.open.splice(this.next(this.open.length), 1)[0];
				if (call === undefined) {
					return line(user(this.time, this.filler()));
				}
				const body = call.resume ? `{"success":true,"resumedAgentId":"${id}"}`
					: [`Async agent launched successfully.\nagentId: ${id}`, `${this.filler()}\nagentId: ${id}`, `Spawned successfully.\nagent_id: ${id}@team\nThe agent is now running.`][this.next(3)];
				return line(user(this.time, [{ type: 'tool_result', tool_use_id: call.id, content: this.next(2) ? body : [{ type: 'text', text: body }] }], this.next(2) ? { toolUseResult: { [call.resume ? 'resumedAgentId' : 'agentId']: id, stdout: this.filler() } } : {}));
			}
			case 4: return line(user(this.time, notice));
			case 5: return line({ type: 'attachment', timestamp: at(this.time), attachment: { type: 'queued_command', prompt: this.next(2) ? notice : `続けて ${this.filler()}` } });
			case 6: return line({ type: 'attachment', timestamp: at(this.time), attachment: { type: 'file', content: this.filler() } });
			case 7: return line(assistant(this.time, [{ type: 'thinking', thinking: this.filler() }, { type: 'text', text: this.filler() }]));
			case 8: return line(assistant(this.time, [{ type: 'text', text: 'done' }], 'end_turn'));
			case 9: return line(user(this.time, this.next(2) ? `  頼む ${this.filler()}` : [{ type: 'text', text: this.filler() }, { type: 'image', source: { data: this.filler() } }]));
			case 10: this.advisor = callId; return line({ ...assistant(this.time, [{ type: 'server_tool_use', id: callId, name: 'advisor' }]), advisorModel: 'claude-x', isSidechain: this.next(4) === 0 });
			case 11: return line(assistant(this.time, [{ type: 'advisor_tool_result', tool_use_id: this.advisor ?? callId, content: this.next(2) ? { type: 'advisor_result', text: this.filler() } : { type: 'advisor_tool_result_error', error_code: 'overloaded' } }]));
			default: return line(user(this.time, [{ type: 'tool_result', tool_use_id: 'toolu_bash', content: this.filler() }], { toolUseResult: { stdout: this.filler() } }));
		}
	}
}

suite('ParadisPersistedActivityResults', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('returns what parsing the whole window from scratch returns, at every age, while transcripts grow past the window, are cut and are replaced', async () => {
		const mismatches: string[] = [];
		let pastWindow = 0;
		let compared = 0;
		for (let seed = 1; seed <= 40; seed++) {
			const ownerId = seed % 2 === 0 ? `owner${seed}` : undefined;
			const file = new FakeTranscript(ownerId === undefined);
			const writer = new TranscriptWriter(seed);
			const meta = seed % 4 === 0 ? { agentType: 'reviewer', description: '見る', name: 'rev', spawnDepth: 2 } : undefined;
			for (let step = 0; step < 30; step++) {
				if (step === 20) {
					file.content = file.content.subarray(0, file.content.indexOf(0x0a) + 1);
				} else if (step === 25) {
					file.content = Buffer.alloc(0);
					file.ino++;
				}
				const partial = step % 7 === 3 ? '{"type":"assistant","mess' : '';
				file.append(Array.from({ length: 1 + (seed + step) % 9 }, () => writer.write()).join('') + partial, writer.time);
				for (const age of [1_000, 2 * MINUTE, 2 * MINUTE + 1, 15 * MINUTE, 15 * MINUTE + 1, 60 * MINUTE]) {
					const now = file.mtimeMs + age;
					compared++;
					if (comparable(await file.read(now, ownerId, meta)) !== comparable(readFromScratch(file.content, ownerId, meta, file.mtimeMs, now))) {
						mismatches.push(`seed ${seed} step ${step} age ${age}`);
					}
				}
				pastWindow += file.content.length > HEAD + TAIL ? 1 : 0;
				if (partial.length > 0) {
					// 書きかけの行が書き終わる
					file.append('age":{"content":[{"type":"text","text":"x"}]}}\n', writer.time + 1);
				}
			}
		}
		assert.deepStrictEqual({ mismatches, compared, coversTheWindow: pastWindow > 100 }, { mismatches: [], compared: 7200, coversTheWindow: true });
	});

	test('does not open an unchanged transcript again, even when its child turns stale or its consultation is given up', async () => {
		const file = new FakeTranscript();
		file.append(line(user(START, '調べて')) + line({ ...assistant(START, [{ type: 'server_tool_use', id: 'adv1', name: 'advisor' }]), advisorModel: 'claude-x' }) + line(assistant(START, [{ type: 'text', text: 'これから' }])), START);
		const states = [];
		for (const age of [0, 2 * MINUTE, 2 * MINUTE + 1, 15 * MINUTE + 1]) {
			const { activity, advisors } = await file.read(START + age, 'child');
			states.push([activity.owner?.status, advisors.map(advisor => advisor.status)]);
		}
		assert.deepStrictEqual({ states, opens: file.opens }, {
			states: [['running', ['running']], ['running', ['running']], ['completed', ['running']], ['completed', ['interrupted']]],
			opens: 1,
		});
	});

	test('reads only the appended rows when a finished child is resumed', async () => {
		const file = new FakeTranscript();
		file.append(line(user(START, '調べて')) + line(assistant(START + 1, [{ type: 'text', text: 'x'.repeat(5_000) }], 'end_turn')), START + 1);
		const before = await file.read(START + 2, 'child');
		file.bytesRead = 0;
		const appended = line({ type: 'attachment', timestamp: at(START + MINUTE), attachment: { type: 'queued_command', prompt: '続けて' } });
		file.append(appended, START + MINUTE);
		const after = await file.read(START + MINUTE + 1, 'child');
		// 追記した分と、同じファイルかの確かめ（先頭 64 バイトと読んだ位置の直前 1 バイト）
		assert.deepStrictEqual([before.activity.owner?.status, after.activity.owner?.status, file.bytesRead], ['completed', 'running', appended.length + 64 + 1 + Buffer.byteLength(appended) - appended.length]);
	});

	test('keeps the first request of a child the same when it is a long tool output that ends in spaces', async () => {
		const details = [];
		for (const output of ['x' + ' '.repeat(1_002), 'x'.repeat(999) + ' '.repeat(50) + 'y', 'x'.repeat(3_000)]) {
			const file = new FakeTranscript();
			file.append(line(user(START, [{ type: 'tool_result', tool_use_id: 'toolu_bash', content: output }, { type: 'text', text: 'z' }])), START);
			details.push([(await file.read(START + 1, 'child')).activity.owner?.detail, readFromScratch(file.content, 'child', undefined, START, START + 1).activity.owner?.detail]);
		}
		assert.deepStrictEqual(details.map(([actual, expected]) => expected !== undefined && actual === expected), [true, true, true]);
	});

	test('picks up rows appended while the transcript is being read', async () => {
		const file = new FakeTranscript();
		file.append(line(user(START, '調べて')), START);
		const listed = file.stamp;
		file.beforeRead = () => file.append(line(assistant(START + 5, [{ type: 'text', text: '終わり' }], 'end_turn')), START + 5);
		await paradisReadClaudeActivity(file.results, 'log', listed, 'child', undefined, START + 6);
		const next = await file.read(START + 7, 'child');
		assert.strictEqual(comparable(next), comparable(readFromScratch(file.content, 'child', undefined, START + 5, START + 7)));
	});

	test('starts over when the copy of a remote transcript was rewritten, even with the same first rows', async () => {
		const file = new FakeTranscript();
		const first = line(user(START, '接続先の会話の始まり'.repeat(5)));
		file.append(first + line(assistant(START + 1, [{ type: 'tool_use', id: 'toolu_1', name: 'Agent', input: { description: '古い' } }])) + line(user(START + 2, [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'Async agent launched\nagentId: old' }])), START + 2);
		const before = await file.read(START + 3);
		const replaced = first + line(assistant(START + 1, [{ type: 'tool_use', id: 'toolu_1', name: 'Agent', input: { description: '新しい' } }])) + line(user(START + 2, [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'Async agent launched\nagentId: new' }]));
		file.content = Buffer.from(replaced);
		file.generation++;
		const after = await file.read(START + 3);
		assert.deepStrictEqual([before, after].map(result => result.activity.spawned.map(agent => agent.id)), [['old'], ['new']]);
	});

	test('reads nothing from a transcript that may not be opened, and does not remember that', async () => {
		const file = new FakeTranscript();
		file.append(line(user(START, '秘密')), START);
		file.allowed = false;
		const refused = await file.read(START + 1, 'child');
		file.allowed = true;
		const allowed = await file.read(START + 1, 'child');
		assert.deepStrictEqual([refused.activity.owner?.detail, allowed.activity.owner?.detail], [undefined, '秘密']);
	});
});
