/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// utility process の中で `ParadisSpeech voice-io` を起動し、マイクの音を受け取り、読み上げの音を渡す。
// 音声は renderer に渡さない（聞き取りと読み上げの接続も同じ utility process に置くため）。
// 約束は ../common/paradisVoiceIo.ts の冒頭を参照。

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import type { IParadisSpeechEngineHost, IParadisSpeechHelperProcess } from '../../dictation/node/paradisSpeechEngineService.js';
import {
	IParadisVoiceIoEvent,
	paradisParseVoiceIoLine,
	paradisVoiceIoMuteLine,
	paradisVoiceIoPlayLine,
	paradisVoiceIoRateLine,
	paradisVoiceIoStopLine,
	ParadisVoiceIoErrorCode,
} from '../common/paradisVoiceIo.js';

/** 終わりを頼んでから補助プログラムが終わるまで待つ上限。過ぎたら SIGTERM を送る。 */
const DEFAULT_CLOSE_TIMEOUT_MS = 2_000;
/** 失敗の説明に添える標準エラーの末尾の長さ。 */
const STDERR_TAIL_LENGTH = 2000;

export interface IParadisVoiceIoFailure {
	readonly code: ParadisVoiceIoErrorCode;
	readonly message: string;
}

/** 1 回の音声会話の間だけ補助プログラムを動かす。dispose で止める。 */
export class ParadisVoiceIo extends Disposable {

	private readonly _onDidReceiveEvent = this._register(new Emitter<IParadisVoiceIoEvent>());
	/** 補助プログラムからの知らせ。失敗（error）は 1 回だけ届き、その後は何も届かない。 */
	readonly onDidReceiveEvent = this._onDidReceiveEvent.event;

	private process: IParadisSpeechHelperProcess | undefined;
	private closing = false;
	private failed = false;
	private pending = '';
	private stderrTail = '';
	private exited: Promise<void> | undefined;

	constructor(
		private readonly host: IParadisSpeechEngineHost,
		private readonly closeTimeoutMs = DEFAULT_CLOSE_TIMEOUT_MS,
	) {
		super();
		this._register({ dispose: () => this.kill() });
	}

	get running(): boolean {
		return this.process !== undefined && !this.closing && !this.failed;
	}

	/** 補助プログラムを起動する。マイクの許可を初めて聞くのはこの時（聞く窓は Para Code のもの）。 */
	async start(rate: number): Promise<void> {
		if (this.process !== undefined) {
			return;
		}
		const helperPath = await this.host.helperPath();
		if (this._store.isDisposed || this.process !== undefined) {
			return;
		}
		if (helperPath === undefined) {
			this.fail({ code: 'helperMissing', message: '' });
			return;
		}
		let process: IParadisSpeechHelperProcess;
		try {
			process = this.host.spawn(helperPath, ['voice-io', '--rate', String(rate)]);
		} catch (error) {
			this.fail({ code: 'exited', message: error instanceof Error ? error.message : String(error) });
			return;
		}
		this.process = process;
		this.exited = new Promise<void>(resolve => {
			process.once('exit', (code, signal) => {
				if (!this.closing && !this.failed) {
					const detail = this.stderrTail.trim().split('\n').pop() || (signal ? `signal ${signal}` : `exit ${code}`);
					this.fail({ code: 'exited', message: detail });
				}
				resolve();
			});
			process.once('error', error => {
				if (!this.closing && !this.failed) {
					this.fail({ code: 'exited', message: error.message });
				}
				resolve();
			});
		});
		// 補助プログラムが先に終わっても、書き込みの失敗（EPIPE）で utility process を落とさない
		process.stdin.on('error', () => { /* 終わり方は exit で見る */ });
		process.stdout.setEncoding('utf8');
		process.stdout.on('data', (chunk: string) => this.onStdout(chunk));
		process.stderr.setEncoding('utf8');
		process.stderr.on('data', (chunk: string) => {
			this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL_LENGTH);
		});
	}

	/** 返事の音を積む。gen は返事の世代。 */
	play(gen: number, pcm: Uint8Array): void {
		this.write(paradisVoiceIoPlayLine(gen, pcm));
	}

	/** 割り込み: 積んだ読み上げを捨てる。nextGen は次の返事に使う世代。 */
	stopPlayback(nextGen: number): void {
		this.write(paradisVoiceIoStopLine(nextGen));
	}

	setRate(rate: number): void {
		this.write(paradisVoiceIoRateLine(rate));
	}

	/** 押して話す: 離している間はマイクを送らせない。 */
	setMuted(muted: boolean): void {
		this.write(paradisVoiceIoMuteLine(muted));
	}

	/** 標準入力を閉じて終わりを頼み、終わるまで待つ。待ちきれなければ SIGTERM で止める。 */
	async close(): Promise<void> {
		const process = this.process;
		if (process === undefined || this.closing) {
			return;
		}
		this.closing = true;
		process.stdin.end();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = await Promise.race([
			(this.exited ?? Promise.resolve()).then(() => false),
			new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), this.closeTimeoutMs); }),
		]);
		clearTimeout(timer);
		if (timedOut) {
			process.kill('SIGTERM');
		}
	}

	private write(line: string): void {
		const process = this.process;
		if (process === undefined || this.closing || this.failed || process.stdin.writableEnded) {
			return;
		}
		process.stdin.write(line);
	}

	private onStdout(chunk: string): void {
		this.pending += chunk;
		const lines = this.pending.split('\n');
		this.pending = lines.pop() ?? '';
		for (const line of lines) {
			if (this.failed || this.closing) {
				return;
			}
			const event = line.trim() ? paradisParseVoiceIoLine(line) : undefined;
			if (event === undefined) {
				continue;
			}
			if (event.type === 'error') {
				this.fail({ code: event.code, message: event.message });
			} else {
				this._onDidReceiveEvent.fire(event);
			}
		}
	}

	private fail(failure: IParadisVoiceIoFailure): void {
		if (this.failed) {
			return;
		}
		this.failed = true;
		this._onDidReceiveEvent.fire({ type: 'error', code: failure.code, message: failure.message });
		this.process?.kill('SIGTERM');
	}

	private kill(): void {
		const process = this.process;
		if (process !== undefined && !this.failed) {
			this.closing = true;
			process.kill('SIGTERM');
		}
	}
}
