/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { URI } from '../../../../base/common/uri.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IRemoteAgentService } from '../../../../workbench/services/remote/common/remoteAgentService.js';
import { paradisResolveHostPath } from '../../../common/paradisHostPath.js';
import { reportParadisDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { PARADIS_AGENT_BROWSER_CHANNEL } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisCodexLaunchHomeService } from '../../codexAccounts/browser/paradisCodexLaunchHomeService.js';
import { IParadisResumeListRequest, IParadisResumeOpenCodeDatabase, IParadisResumePreview, IParadisResumeSearchResult, IParadisResumeSession, IParadisResumeSessionDetails, IParadisResumeSpace, PARADIS_RESUME_MAX_CLAUDE_SESSIONS_PER_SPACE, PARADIS_RESUME_MAX_SESSIONS, PARADIS_SESSION_RESUME_CHANNEL, paradisCompareResumeSessions } from '../common/paradisSessionResume.js';


/** list() に渡す空間。transcript を探すマシンを URI の scheme/authority から決めるため、cwd 文字列ではなく URI を持つ。 */
export interface IParadisResumeSpaceWithUri {
	readonly stateKey: string;
	readonly name: string;
	readonly uri: URI;
	readonly current: boolean;
	/** ワークツリーの場合、その親リポジトリの stateKey。リポジトリ自体は undefined（左ナビのツリー折りたたみに使う）。 */
	readonly repositoryStateKey?: string;
}

export interface IParadisResumeListRequestWithUri {
	readonly spaces: readonly IParadisResumeSpaceWithUri[];
	readonly includeArchived?: boolean;
}

/**
 * セッション履歴のチャネルを「そのスペースがあるマシン」へ繋ぎ分ける。
 *
 * shared process 版は常に手元のマシンで動くため、SSH 接続先のスペースを渡しても手元の
 * ~/.claude・~/.codex を探しにいって何も見つからない。接続先の transcript は接続先の
 * REH サーバー（registerParadisSessionResumeForServer）へ問い合わせる必要がある。
 *
 * 手元とリモートのスペースが同じウィンドウに混在しうるため（統合フローで手元を選んだ場合や、
 * 手元のフォルダを追加した場合）、catalogId ごとに発行元のチャネルを覚えておき、preview・search
 * を必ず同じマシンへ返す。これを怠ると、別マシンの catalogId を誤って読みに行って
 * "Session is no longer available" になったり、最悪同名ハッシュで無関係な transcript を返しうる。
 */
export class ParadisSessionResumeClient {
	// list() が完了するまでは前回の結果を指す。in-flight の list を preview/search が手元へ
	// 誤って落とさないよう、更新は list() が settle してから丸ごと差し替える（部分更新しない）。
	private catalogHost = new Map<string, IChannel>();
	/** 手元のマシン（shared process）から来た会話の catalogId。 */
	private readonly localCatalogIds = new Set<string>();

	constructor(
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@IRemoteAgentService private readonly remoteAgentService: IRemoteAgentService,
		@ILogService private readonly logService: ILogService,
		@IParadisCodexLaunchHomeService private readonly codexLaunchHomeService: IParadisCodexLaunchHomeService,
	) { }

	/** ほかの client が取った一覧の会話を、同じマシンへ問い合わせられるようにする（自分の {@link list} が済むまで使う）。 */
	adoptHosts(source: ParadisSessionResumeClient, sessions: readonly IParadisResumeSession[]): void {
		for (const { catalogId } of sessions) {
			const channel = source.catalogHost.get(catalogId);
			if (channel !== undefined) {
				this.catalogHost.set(catalogId, channel);
			}
			if (source.localCatalogIds.has(catalogId)) {
				this.localCatalogIds.add(catalogId);
			}
		}
	}

	/**
	 * 最後の {@link list} で、会話が無いと確かめられたら false。答えなかったマシンの会話と、一覧が上限まで届いていて
	 * 押し出されただけかもしれない会話は true。
	 */
	mayStillExist(catalogId: string): boolean {
		return this.catalogHost.has(catalogId);
	}

	// `remoteAuthority` という名前で持つのは、そのまま `paradisResolveHostPath` の接続情報として
	// 渡せるようにするため（接続先の同定とパスの綴りを別々に書き下さない）。
	private hosts(): { local: IChannel; remote?: { channel: IChannel; remoteAuthority: string } } {
		const local = this.sharedProcessService.getChannel(PARADIS_SESSION_RESUME_CHANNEL);
		const connection = this.remoteAgentService.getConnection();
		if (!connection) {
			return { local };
		}
		return {
			local,
			remote: { channel: connection.getChannel(PARADIS_SESSION_RESUME_CHANNEL), remoteAuthority: connection.remoteAuthority.toLowerCase() },
		};
	}

	async list(request: IParadisResumeListRequestWithUri): Promise<readonly IParadisResumeSession[]> {
		const { local, remote } = this.hosts();
		const localSpaces: IParadisResumeSpace[] = [];
		const remoteSpaces: IParadisResumeSpace[] = [];
		for (const space of request.spaces) {
			// 別ホストの vscode-remote、または未接続なのに vscode-remote なスペースは、どちらの
			// マシンのものとも確証が持てないため、手元へ流さずスキップする（undefined が返る）。
			// fsPath は vscode-remote でもパスをそのまま返してしまい、無関係な手元の同名パスを
			// 拾いかねない。
			const resolved = paradisResolveHostPath(space.uri, remote);
			if (!resolved) {
				// 黙って落とすと「スペースはあるのに履歴だけ出ない」の切り分けができないので痕跡を残す。
				this.logService.trace(`[ParadisSessionResume] skipping a space that belongs to no reachable machine: ${space.uri.toString()}`);
				continue;
			}
			const resumeSpace: IParadisResumeSpace = { stateKey: space.stateKey, name: space.name, cwd: resolved.path, current: space.current };
			(resolved.host === 'remote' ? remoteSpaces : localSpaces).push(resumeSpace);
		}
		// 「呼び出さなかった（該当スペースが無い）」と「呼び出して失敗した」を区別するため、実際に
		// 呼び出したものだけを集める。区別しないと、片方のマシンにしかスペースが無い構成で、その
		// 唯一の呼び出しが失敗しても「もう片方は最初から成功扱い」でエラーが握り潰されてしまう。
		const attempts: { readonly channel: IChannel; readonly local: boolean; readonly promise: Promise<readonly IParadisResumeSession[]> }[] = [];
		if (localSpaces.length > 0) {
			// Codex のアカウントの選択は、ウィンドウのマシン（接続先のウィンドウなら接続先）のホームを指す。
			// 同じ会話が複数のホームにあるときは、新しく開くターミナルと同じホームのものを残してもらう。
			attempts.push({ channel: local, local: true, promise: this.callList(local, localSpaces, request.includeArchived, undefined, remote === undefined ? this.codexLaunchHomeService.getLaunchHome() : undefined) });
		}
		if (remote !== undefined && remoteSpaces.length > 0) {
			// 接続先で確かめて覚えた OpenCode 互換 CLI の DB は手元の Para Code が覚えているので、接続先へ渡す（接続先で確かめ直してから読む）
			const openCodeDatabases = this.sharedProcessService.getChannel(PARADIS_AGENT_BROWSER_CHANNEL).call<readonly IParadisResumeOpenCodeDatabase[]>('listOpenCodeCompatibleDatabases', [remote.remoteAuthority]).catch(() => []);
			attempts.push({ channel: remote.channel, local: false, promise: openCodeDatabases.then(databases => this.callList(remote.channel, remoteSpaces, request.includeArchived, databases, this.codexLaunchHomeService.getLaunchHome())) });
		}
		const results = await Promise.allSettled(attempts.map(attempt => attempt.promise));
		const sessions: IParadisResumeSession[] = [];
		const rejections: Error[] = [];
		results.forEach((result, index) => {
			const channel = attempts[index].channel;
			if (result.status === 'fulfilled') {
				// このマシン由来の古い記録を消してから、今回の結果で置き換える。失敗したマシンの
				// 記録には触れない（stale のままでも、"preview/search が丸ごと失効する"よりまし）。
				// getChannel は呼ぶたびに別のオブジェクトを返すので、channel どうしは比べない。
				// 上限まで届いた一覧では、載っていない会話も消えたとは限らないので、前の記録を残す。
				const cut = reachedLimit(result.value);
				for (const catalogId of [...this.catalogHost.keys()]) {
					if (!cut && this.localCatalogIds.has(catalogId) === attempts[index].local) {
						this.catalogHost.delete(catalogId);
						this.localCatalogIds.delete(catalogId);
					}
				}
				for (const session of result.value) {
					this.catalogHost.set(session.catalogId, channel);
					if (attempts[index].local) {
						this.localCatalogIds.add(session.catalogId);
					}
				}
				sessions.push(...result.value);
			} else {
				rejections.push(result.reason);
				// Warning, not error: when only one machine fails (e.g. an SSH host is down) the list
				// still renders with the other machine's sessions, so this is a silent partial result
				// rather than an outright failure — but it was previously invisible either way.
				reportParadisDiagnosticError('owned', 'session-resume', 'transcript-list-partial-failure', result.reason, {
					safe_failed_attempts: rejections.length,
					safe_total_attempts: attempts.length,
				}, 'warning');
				this.logService.warn('[ParadisSessionResume] a machine failed to list sessions', result.reason);
			}
		});
		if (attempts.length > 0 && rejections.length === attempts.length) {
			throw rejections[0];
		}
		return sessions.sort(paradisCompareResumeSessions).slice(0, PARADIS_RESUME_MAX_SESSIONS);
	}

	private async callList(channel: IChannel, spaces: readonly IParadisResumeSpace[], includeArchived: boolean | undefined, openCodeDatabases?: readonly IParadisResumeOpenCodeDatabase[], preferredCodexHome?: string): Promise<readonly IParadisResumeSession[]> {
		const request: IParadisResumeListRequest = { spaces, includeArchived, ...(openCodeDatabases !== undefined && openCodeDatabases.length > 0 ? { openCodeDatabases } : {}), ...(preferredCodexHome !== undefined ? { preferredCodexHome } : {}) };
		return channel.call<readonly IParadisResumeSession[]>('list', [request]);
	}

	/**
	 * 選んでいる Codex のアカウントのホームに無い会話を、そのホームへリンクし、再開に使うホームを返す
	 * （`IParadisResumeSession.otherCodexAccount`）。選択はウィンドウのマシンのホームを指すので、別のマシンの会話には
	 * 選択を添えない（そのマシンの既定のホームへリンクする）。
	 */
	linkCodexSession(catalogId: string): Promise<string> {
		const channel = this.catalogHost.get(catalogId);
		if (!channel) {
			return Promise.reject(new Error('Session is no longer available.'));
		}
		const onWindowHost = this.localCatalogIds.has(catalogId) === (this.remoteAgentService.getConnection() === null);
		const preferredCodexHome = onWindowHost ? this.codexLaunchHomeService.getLaunchHome() : undefined;
		return channel.call('linkCodexSession', [catalogId, preferredCodexHome]);
	}

	/** 会話ログの置き場所と最初の依頼の全文。 */
	details(catalogId: string): Promise<IParadisResumeSessionDetails> {
		const channel = this.catalogHost.get(catalogId);
		if (!channel) {
			return Promise.reject(new Error('Session is no longer available.'));
		}
		return channel.call('details', [catalogId]);
	}

	/**
	 * この会話が手元のマシン（shared process）から来たものか。SSH 接続先の会話のログは
	 * Finder で表示できず、全文索引（手元だけ）にも入らない。
	 */
	isLocal(catalogId: string): boolean {
		return this.localCatalogIds.has(catalogId);
	}

	preview(catalogId: string, query?: string): Promise<IParadisResumePreview> {
		const channel = this.catalogHost.get(catalogId);
		if (!channel) {
			return Promise.reject(new Error('Session is no longer available.'));
		}
		return channel.call('preview', [catalogId, query]);
	}

	async search(query: string, catalogIds: readonly string[], caller?: string): Promise<readonly IParadisResumeSearchResult[]> {
		const grouped = new Map<IChannel, string[]>();
		for (const catalogId of catalogIds) {
			const channel = this.catalogHost.get(catalogId);
			if (!channel) {
				continue;
			}
			const ids = grouped.get(channel);
			if (ids) {
				ids.push(catalogId);
			} else {
				grouped.set(channel, [catalogId]);
			}
		}
		// list() と同じく、1 台（落ちた SSH 先など）の失敗で、答えたマシンの一致まで捨てない。全部が失敗したときだけ投げる
		const results = await Promise.allSettled([...grouped.entries()].map(([channel, ids]) => channel.call<readonly IParadisResumeSearchResult[]>('search', caller !== undefined ? [query, ids, caller] : [query, ids])));
		const matches: IParadisResumeSearchResult[] = [];
		const rejections: Error[] = [];
		for (const result of results) {
			if (result.status === 'fulfilled') {
				matches.push(...result.value);
			} else {
				rejections.push(result.reason);
				// 入力した検索語は送らない（ダイアログの transcript-search-failed と同じ）
				reportParadisDiagnosticError('owned', 'session-resume', 'transcript-search-partial-failure', result.reason, {
					safe_failed_attempts: rejections.length,
					safe_total_attempts: results.length,
				}, 'warning');
				this.logService.warn('[ParadisSessionResume] a machine failed to search sessions', result.reason);
			}
		}
		if (results.length > 0 && rejections.length === results.length) {
			throw rejections[0];
		}
		return matches;
	}
}

/** 1 台のマシンの一覧が、件数の上限で切られているかもしれないか。 */
function reachedLimit(sessions: readonly IParadisResumeSession[]): boolean {
	const claudeBySpace = new Map<string, number>();
	for (const session of sessions) {
		if (session.agent === 'claude') {
			claudeBySpace.set(session.spaceStateKey, (claudeBySpace.get(session.spaceStateKey) ?? 0) + 1);
		}
	}
	return sessions.length >= PARADIS_RESUME_MAX_SESSIONS || [...claudeBySpace.values()].some(count => count >= PARADIS_RESUME_MAX_CLAUDE_SESSIONS_PER_SPACE);
}
