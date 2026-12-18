/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex のデータ接続（`GET /api/data`、`rex.data.terminal.v1`）のバイト列を読む。依存の無い純粋なコード。
 *
 * - 握手: クライアントは HELLO（`0x01` ＋ 16 バイトのチケット）か RESUME（`0x02` ＋ 16 バイトのトークン ＋
 *   受け取ったバイト数の u64 LE）を送り、サーバーは WELCOME（32 バイト: `0x81`・トークン 16・0 が 3・保持の
 *   ミリ秒 u32 LE・nonce u64 LE）か REJECT（`0x82` ＋理由）を返す。
 * - 中身: 最初は Ghostty の `GHOSTSNP` のスナップショット（2 進。xterm.js では読めない）。枠
 *   （u16 の種類・u32 の長さ・u32 の CRC・本体）だけを読み、種類 6（終わり）までを捨てる。
 * - その後はプログラムの出力そのもので、Rex の知らせ `ESC _ rex1;<nonce>;<json> ESC \`（resize・theme・
 *   child_exited）が挟まる。nonce が違うものはプログラムが印字したものなので、出力として残す。
 */

const SNAPSHOT_MAGIC = [0x47, 0x48, 0x4f, 0x53, 0x54, 0x53, 0x4e, 0x50]; // GHOSTSNP
/** 印字の後ろの u16 の版。記録はその後ろから始まる。 */
const SNAPSHOT_PREFIX_BYTES = SNAPSHOT_MAGIC.length + 2;
const RECORD_HEADER_BYTES = 10;
const RECORD_FINISH = 6;
/** 枠が言う長さの上限（これを超えたら枠が壊れているとみなし、以後を出力として扱う）。 */
const MAX_RECORD_BYTES = 64 * 1024 * 1024;
/** 終わらない Rex の知らせらしきものを、これ以上は待たずに出力として流す。 */
const MAX_HELD_CHARS = 64 * 1024;

const APC_START = '\x1b_';
const ST = '\x1b\\';

export type ParadisRexDataHandshake =
	| { readonly kind: 'welcome'; readonly token: Uint8Array; readonly keepMs: number; readonly nonce: string }
	| { readonly kind: 'reject'; readonly reason: number }
	| { readonly kind: 'invalid' };

/** HELLO（チケットは base64url、パディング無し）。 */
export function paradisRexDataHello(ticket: string): Uint8Array | undefined {
	const bytes = decodeBase64Url(ticket);
	if (bytes === undefined || bytes.length !== 16) {
		return undefined;
	}
	const out = new Uint8Array(17);
	out[0] = 0x01;
	out.set(bytes, 1);
	return out;
}

/** RESUME（最新の WELCOME のトークンと、使った出力のバイト数）。 */
export function paradisRexDataResume(token: Uint8Array, received: number): Uint8Array {
	const out = new Uint8Array(25);
	out[0] = 0x02;
	out.set(token.subarray(0, 16), 1);
	new DataView(out.buffer).setBigUint64(17, BigInt(received), true);
	return out;
}

/** 握手の返事を読む。 */
export function paradisParseRexDataHandshake(bytes: Uint8Array): ParadisRexDataHandshake {
	if (bytes.length >= 2 && bytes[0] === 0x82) {
		return { kind: 'reject', reason: bytes[1] };
	}
	if (bytes.length !== 32 || bytes[0] !== 0x81) {
		return { kind: 'invalid' };
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const nonce = view.getBigUint64(24, true);
	if (nonce === BigInt(0)) {
		return { kind: 'invalid' };
	}
	return { kind: 'welcome', token: bytes.slice(1, 17), keepMs: view.getUint32(20, true), nonce: nonce.toString() };
}

function decodeBase64Url(value: string): Uint8Array | undefined {
	if (!/^[A-Za-z0-9_-]+$/.test(value)) {
		return undefined;
	}
	const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
	try {
		const binary = atob(base64);
		const out = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			out[i] = binary.charCodeAt(i);
		}
		return out;
	} catch {
		return undefined;
	}
}

/** Rex がストリームに挟む知らせ（知らない `type` もそのまま渡す。使う側が捨てる）。 */
export interface IParadisRexInbandMessage {
	readonly type: string;
	readonly cols?: number;
	readonly rows?: number;
	readonly exitCode?: number;
}

export type ParadisRexStreamEvent =
	| { readonly kind: 'snapshot-end' }
	| { readonly kind: 'output'; readonly data: string }
	| { readonly kind: 'message'; readonly message: IParadisRexInbandMessage };

/**
 * WELCOME の後のバイト列を、スナップショットの終わり・出力・Rex の知らせに分ける。1 本の接続を順に読む
 * （RESUME でつなぎ直しても同じ decoder に続きを渡す）。
 */
export class ParadisRexStreamDecoder {
	private decided = false;
	private snapshotDone = false;
	private held: number[] = [];
	private seen = 0;
	private readonly header = new Uint8Array(RECORD_HEADER_BYTES);
	private headerHave = 0;
	private payloadLeft = 0;
	private finishing = false;
	private readonly text = new TextDecoder('utf-8');
	private pending = '';
	private readonly prefix: string;

	constructor(nonce: string) {
		this.prefix = `${APC_START}rex1;${nonce};`;
	}

	/** スナップショットを読み終えたか。 */
	get snapshotFinished(): boolean {
		return this.snapshotDone;
	}

	feed(bytes: Uint8Array): ParadisRexStreamEvent[] {
		const events: ParadisRexStreamEvent[] = [];
		if (bytes.length === 0) {
			return events;
		}
		let rest: Uint8Array = bytes;
		if (!this.snapshotDone) {
			rest = this.walkSnapshot(bytes, events);
		}
		if (rest.length > 0) {
			this.output(this.text.decode(rest, { stream: true }), events);
		}
		return events;
	}

	/** スナップショットの枠を読み進め、その後ろ（出力）を返す。 */
	private walkSnapshot(chunk: Uint8Array, events: ParadisRexStreamEvent[]): Uint8Array {
		let data = chunk;
		if (!this.decided) {
			for (const byte of chunk) {
				this.held.push(byte);
			}
			for (let i = 0; i < Math.min(this.held.length, SNAPSHOT_MAGIC.length); i++) {
				if (this.held[i] !== SNAPSHOT_MAGIC[i]) {
					// スナップショットで始まらないストリーム（古い Rex など）は、最初のバイトから出力
					this.decided = true;
					this.finishSnapshot(events);
					const output = Uint8Array.from(this.held);
					this.held = [];
					return output;
				}
			}
			if (this.held.length < SNAPSHOT_MAGIC.length) {
				return new Uint8Array(0);
			}
			this.decided = true;
			data = Uint8Array.from(this.held);
			this.held = [];
		}
		let i = 0;
		if (this.seen < SNAPSHOT_PREFIX_BYTES) {
			const skip = Math.min(SNAPSHOT_PREFIX_BYTES - this.seen, data.length);
			this.seen += skip;
			i = skip;
		}
		while (i < data.length) {
			if (this.payloadLeft > 0) {
				const take = Math.min(this.payloadLeft, data.length - i);
				this.payloadLeft -= take;
				this.seen += take;
				i += take;
				if (this.payloadLeft === 0 && this.finishing) {
					this.finishSnapshot(events);
					return data.subarray(i);
				}
				continue;
			}
			this.header[this.headerHave++] = data[i++];
			this.seen++;
			if (this.headerHave < RECORD_HEADER_BYTES) {
				continue;
			}
			this.headerHave = 0;
			const view = new DataView(this.header.buffer);
			const tag = view.getUint16(0, true);
			const length = view.getUint32(2, true);
			if (length > MAX_RECORD_BYTES) {
				// 枠が壊れている。ここから先は出力として扱う（画面は取り直すので崩れは残らない）
				this.finishSnapshot(events);
				return data.subarray(i);
			}
			if (tag === RECORD_FINISH) {
				this.finishing = true;
			}
			this.payloadLeft = length;
			if (length === 0 && this.finishing) {
				this.finishSnapshot(events);
				return data.subarray(i);
			}
		}
		return new Uint8Array(0);
	}

	private finishSnapshot(events: ParadisRexStreamEvent[]): void {
		if (!this.snapshotDone) {
			this.snapshotDone = true;
			events.push({ kind: 'snapshot-end' });
		}
	}

	/** 出力から Rex の知らせを抜く。分かれて届いた知らせの頭は次まで持つ。 */
	private output(chunk: string, events: ParadisRexStreamEvent[]): void {
		const text = this.pending + chunk;
		this.pending = '';
		let out = '';
		let pos = 0;
		while (pos < text.length) {
			const start = text.indexOf(this.prefix, pos);
			if (start === -1) {
				// 末尾が知らせの頭の途中で切れているなら、その分だけ次まで持つ
				const keep = partialPrefixLength(text, pos, this.prefix);
				out += text.slice(pos, text.length - keep);
				if (keep > 0) {
					this.pending = text.slice(text.length - keep);
				}
				break;
			}
			const end = text.indexOf(ST, start + this.prefix.length);
			if (end === -1) {
				if (text.length - start > MAX_HELD_CHARS) {
					// 終わらない。プログラムが印字した偽物とみなして流す
					out += text.slice(pos, start + 1);
					pos = start + 1;
					continue;
				}
				out += text.slice(pos, start);
				this.pending = text.slice(start);
				break;
			}
			out += text.slice(pos, start);
			const message = parseInband(text.slice(start + this.prefix.length, end));
			if (message !== undefined) {
				if (out.length > 0) {
					events.push({ kind: 'output', data: out });
					out = '';
				}
				events.push({ kind: 'message', message });
			}
			pos = end + ST.length;
		}
		if (out.length > 0) {
			events.push({ kind: 'output', data: out });
		}
	}
}

/** `text` の末尾（`from` より後）が `prefix` の頭の途中と一致する長さ。 */
function partialPrefixLength(text: string, from: number, prefix: string): number {
	const max = Math.min(prefix.length - 1, text.length - from);
	for (let length = max; length > 0; length--) {
		if (text.endsWith(prefix.slice(0, length))) {
			return length;
		}
	}
	return 0;
}

function parseInband(json: string): IParadisRexInbandMessage | undefined {
	try {
		const value = JSON.parse(json) as Record<string, unknown>;
		if (value === null || typeof value !== 'object' || typeof value.type !== 'string') {
			return undefined;
		}
		const positive = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 10_000 ? n : undefined;
		const cols = positive(value.cols);
		const rows = positive(value.rows);
		return {
			type: value.type,
			...(cols !== undefined && rows !== undefined ? { cols, rows } : {}),
			...(typeof value.exit_code === 'number' && Number.isSafeInteger(value.exit_code) ? { exitCode: value.exit_code } : {}),
		};
	} catch {
		return undefined;
	}
}
