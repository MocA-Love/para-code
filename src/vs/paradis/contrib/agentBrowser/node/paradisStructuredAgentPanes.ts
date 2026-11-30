/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ターミナルのペインを持たずに shared process が起こすエージェント（構造化した会話。Agent SDK が起こす `claude`、
// Bot ごとの `codex app-server`）の身元の表。ペインのエージェントは、ウィンドウが同期するペイントークンとシェルの PID で
// 「どのペインか」「接続元がそのペインのシェルの子孫か」を確かめられる。構造化した子にはシェルもウィンドウも無いので、
// 何もしなければ para-browser の入口で断られるか、Bot の制限（paradisBotPanes.ts）の外で動いてしまう。
//
// ここで shared process の中だけからトークンを発行し、子プロセスの PID を「シェルの PID」の代わりの根として載せる。
// para-browser のサーバー（paradisAgentBrowserService.ts）は、ウィンドウが持たないトークンをこの表で受け、接続元の照合・
// ほかのペインのなりすましの照合・hook の持ち主の判定で、この PID をシェルの PID と同じに扱う。
//
// - トークンは乱数で作り、子の環境変数（PARA_CODE_TERMINAL_PANE_ID）にだけ渡す。引数・ログ・保存には出さない
//   （同じ利用者のプロセスは `ps eww` で環境変数を読めるのはペインと同じ。名乗っただけでは通らないよう、制限のある道具は
//   接続元がこの PID の子孫かを確かめる）
// - 外せるのは発行した側の `dispose` だけ（子プロセスの本物の終わり）。hook や道具の呼び出しからは外せない
// - ウィンドウの口（チャネル）からは発行も取り消しもできない

import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IParadisBindingOwnedTokenLease } from '../common/paradisBindingAuthority.js';
import { PARADIS_PANE_TOKEN_ENV_VAR } from '../common/paradisAgentBrowser.js';

/** 構造化した子のトークンの頭（ログやテストで見分けるため。値の残りは乱数）。 */
const STRUCTURED_TOKEN_PREFIX = 'structured-';

/** 構造化した子の身元のトークンの形か（保存しない・ペインとして扱わない、の見分け）。 */
export function paradisIsStructuredAgentToken(token: string): boolean {
	return token.startsWith(STRUCTURED_TOKEN_PREFIX);
}

/** 構造化した子の 1 件（サーバーがシェルの PID の代わりに使う）。 */
export interface IParadisStructuredAgentPaneShell {
	readonly token: string;
	/** 子プロセスの PID。まだ起こしていなければ無い（接続元は確かめられないので、制限のある道具は断られる）。 */
	readonly shellPid?: number;
}

/** 発行した身元。起こす側（構造化した会話の実装）だけが持つ。 */
export interface IParadisStructuredAgentPane extends IDisposable {
	/** 子プロセスに渡す環境変数（トークン）。ここ以外へトークンを渡さない。 */
	env(): Readonly<Record<string, string>>;
	/**
	 * 起こした子プロセスの PID を載せる。1 回だけ。1 以下・Para Code 自身・ほかの身元かペインに載っている PID は断る（false）。
	 * 断ったら子を起こさないこと（照合の根が無いまま動かさない）。
	 */
	attach(pid: number): boolean;
	/**
	 * 載せた PID の起動時刻（{@link paradisReadProcessStartKey}）を控える。照合のたびに同じ PID のプロセスの起動時刻と比べ、
	 * 違えば（子が終わって PID が使い回された）その根を使わない。控える前に照合が来たら、そのときに読んで控える。
	 */
	recordStart(startKey: string): void;
	/** 子プロセスが本当に終わった（発行した側が終了を見た）。身元を外す。2 回目以降は何もしない。 */
	dispose(): void;
}

interface IEntry {
	readonly lease: IParadisBindingOwnedTokenLease;
	shellPid?: number;
	/** 子の起動時刻（OS の表記のまま比べる）。 */
	startKey?: string;
	/** 根を使えなくした（起動時刻が違った・ウィンドウのシェルと PID が重なった）。身元と Bot の制限は残す。 */
	revoked?: true;
	/** 直近に起動時刻を確かめた時刻と結果（同じ接続の連続した呼び出しで ps を何度も起こさない）。 */
	checkedAt?: number;
}

/** 起動時刻の確かめを使い回す長さ。 */
const START_CHECK_TTL_MS = 2_000;

/**
 * プロセスの起動時刻（PID の使い回しを見分けるための鍵）。macOS・Linux は `ps -o lstart=`、Windows は Win32_Process の
 * CreationDate。読めなければ undefined。
 */
export function paradisReadProcessStartKey(pid: number): Promise<string | undefined> {
	if (!Number.isSafeInteger(pid) || pid <= 1) {
		return Promise.resolve(undefined);
	}
	return new Promise(resolve => {
		const [command, args] = process.platform === 'win32'
			? ['powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue).CreationDate.ToUniversalTime().Ticks`]] as const
			: ['ps', ['-o', 'lstart=', '-p', String(pid)]] as const;
		execFile(command, [...args], { timeout: 5_000, windowsHide: true }, (error, stdout) => {
			const key = String(stdout ?? '').trim();
			resolve(error === null && key.length > 0 ? key : undefined);
		});
	});
}

/**
 * 構造化した子の身元の表（shared process に 1 つ）。
 */
export class ParadisStructuredAgentPanes {

	private readonly entries = new Map<string, IEntry>();

	private readonly _onDidRelease = new Emitter<string>();
	/** 身元が外れた（子プロセスの本物の終わり）。値はトークン（ログに出さないこと）。 */
	readonly onDidRelease: Event<string> = this._onDidRelease.event;

	/**
	 * @param ownPid Para Code（shared process）自身の PID（根に載せない）。
	 * @param pidInUse ほかの表（ウィンドウが同期したシェルの PID）に載っている PID か。
	 */
	constructor(
		private readonly ownPid: number = process.pid,
		private pidInUse: (pid: number) => boolean = () => false,
		private readonly createToken: () => string = () => `${STRUCTURED_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`,
		private readonly readStartKey: (pid: number) => Promise<string | undefined> = paradisReadProcessStartKey,
		private readonly now: () => number = Date.now,
	) { }

	/** ウィンドウが同期したシェルの PID の表を渡す（para-browser のサーバーが起動時に 1 回）。 */
	setPidInUse(pidInUse: (pid: number) => boolean): IDisposable {
		this.pidInUse = pidInUse;
		return { dispose: () => { if (this.pidInUse === pidInUse) { this.pidInUse = () => false; } } };
	}

	/** 身元を発行する。 */
	register(): IParadisStructuredAgentPane {
		let token = this.createToken();
		while (this.entries.has(token)) {
			token = this.createToken();
		}
		const entry: IEntry = { lease: Object.freeze({ token }) };
		this.entries.set(token, entry);
		let disposed = false;
		return {
			env: () => ({ [PARADIS_PANE_TOKEN_ENV_VAR]: token }),
			attach: pid => {
				if (disposed || entry.shellPid !== undefined || !Number.isSafeInteger(pid) || pid <= 1 || pid === this.ownPid || this.pidInUse(pid) || this.hasPid(pid)) {
					return false;
				}
				entry.shellPid = pid;
				return true;
			},
			recordStart: startKey => {
				if (!disposed && entry.shellPid !== undefined && entry.startKey === undefined && startKey.length > 0) {
					entry.startKey = startKey;
				}
			},
			dispose: () => {
				if (disposed) {
					return;
				}
				disposed = true;
				if (this.entries.get(token) === entry) {
					this.entries.delete(token);
					this._onDidRelease.fire(token);
				}
			},
		};
	}

	/** 今ある身元のトークン（会話の写しで「生きているペイン」に数える）。 */
	tokens(): string[] {
		return [...this.entries.keys()];
	}

	/** 構造化した子のトークンか（外れた後は false）。 */
	has(token: string): boolean {
		return this.entries.has(token);
	}

	/** 入口で使う lease（{@link has} が false なら undefined）。外れて発行し直したトークンは別の lease になる。 */
	leaseOf(token: string): IParadisBindingOwnedTokenLease | undefined {
		return this.entries.get(token)?.lease;
	}

	/** 前に受け取った lease がまだ生きているか。 */
	isLeaseCurrent(lease: IParadisBindingOwnedTokenLease): boolean {
		return this.entries.get(lease.token)?.lease === lease;
	}

	/** その身元の照合の根（無ければ undefined。根を使えなくした身元は PID を返さない）。起動時刻は確かめない。 */
	shellOf(token: string): IParadisStructuredAgentPaneShell | undefined {
		const entry = this.entries.get(token);
		return entry === undefined ? undefined : { token, ...(entry.shellPid !== undefined && entry.revoked === undefined ? { shellPid: entry.shellPid } : {}) };
	}

	/** PID の分かっている身元（照合の表へ足す）。起動時刻は確かめない（{@link verifiedShells}）。 */
	shells(): { readonly token: string; readonly shellPid: number }[] {
		const shells: { readonly token: string; readonly shellPid: number }[] = [];
		for (const [token, entry] of this.entries) {
			if (entry.shellPid !== undefined && entry.revoked === undefined) {
				shells.push({ token, shellPid: entry.shellPid });
			}
		}
		return shells;
	}

	/**
	 * {@link shellOf} のうち、その PID のプロセスの起動時刻が控えと同じもの。違えば（子が終わった後に PID が使い回された）
	 * 根を使えなくして undefined を返す（制限のある道具は接続元を確かめられずに断られる。Bot の制限の印は残る）。
	 * 起動時刻が読めない（プロセスが無い）ときも undefined。
	 */
	async verifiedShellOf(token: string): Promise<IParadisStructuredAgentPaneShell | undefined> {
		const entry = this.entries.get(token);
		const pid = entry?.shellPid;
		if (entry === undefined || pid === undefined || entry.revoked !== undefined) {
			return entry === undefined ? undefined : { token };
		}
		if (entry.checkedAt !== undefined && this.now() - entry.checkedAt < START_CHECK_TTL_MS) {
			return { token, shellPid: pid };
		}
		const current = await this.readStartKey(pid).catch(() => undefined);
		if (this.entries.get(token) !== entry || entry.revoked !== undefined || entry.shellPid !== pid) {
			return this.shellOf(token);
		}
		if (current === undefined) {
			return { token };
		}
		if (entry.startKey === undefined) {
			entry.startKey = current;
		} else if (entry.startKey !== current) {
			entry.revoked = true;
			return { token };
		}
		entry.checkedAt = this.now();
		return { token, shellPid: pid };
	}

	/** {@link shells} のうち、起動時刻が控えと同じもの（{@link verifiedShellOf}）。 */
	async verifiedShells(): Promise<{ readonly token: string; readonly shellPid: number }[]> {
		const verified = await Promise.all([...this.entries.keys()].map(token => this.verifiedShellOf(token)));
		return verified.flatMap(shell => shell?.shellPid !== undefined ? [{ token: shell.token, shellPid: shell.shellPid }] : []);
	}

	/**
	 * ウィンドウがこの PID のシェルを同期した。生きている子はターミナルのシェルにならないので、子は終わって PID が使い回された
	 * と読み、その根を使えなくする（ウィンドウのペインを優先する。身元と Bot の制限の印は、起こした側の dispose まで残す）。
	 * 使えなくしたら true。
	 */
	revokePid(pid: number): boolean {
		let revoked = false;
		for (const entry of this.entries.values()) {
			if (entry.shellPid === pid && entry.revoked === undefined) {
				entry.revoked = true;
				revoked = true;
			}
		}
		return revoked;
	}

	/** この PID がどれかの身元の根か。 */
	hasPid(pid: number): boolean {
		return [...this.entries.values()].some(entry => entry.shellPid === pid);
	}

	dispose(): void {
		this.entries.clear();
		this._onDidRelease.dispose();
	}
}

/** shared process に 1 つの表。para-browser のサーバーと、構造化した会話を起こす側が使う。 */
export const paradisStructuredAgentPanes = new ParadisStructuredAgentPanes();
