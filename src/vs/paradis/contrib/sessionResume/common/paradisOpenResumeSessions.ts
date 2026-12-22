/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { IParadisAgentPaneSession } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisTerminalCommandEvidence, paradisFinishedCommandsSince, paradisLiveSessionTerminalKeys } from '../../mobileRelay/common/paradisMobileAgentResume.js';

/** このウィンドウのターミナル 1 つの、今の様子。 */
export interface IParadisOpenResumeTerminal {
	readonly instanceId: number;
	readonly token: string | undefined;
	/** シェル統合の記録。シェル統合が無ければ undefined。 */
	readonly evidence: IParadisTerminalCommandEvidence | undefined;
}

/**
 * このウィンドウのターミナルで開いていると言い切れる会話の指紋（`paradisAgentSessionKey`）。まとめて再開の対象から外すのに使う。
 *
 * 言い切れない会話は含めない（選べなくすると、再開したい会話を再開できなくなる）。hook の控えは、SessionEnd を送らない Codex や
 * 強制終了では残り続けるので、次の両方を満たすペインのものだけを使う:
 * - 前面でコマンドが動いている（シェルだけが残ったターミナルではない）
 * - 最後の hook より後に終わったコマンドが無い（そのエージェントが終わった後に別のコマンドを動かしているのではない）
 */
export function paradisOpenResumeSessionKeys(paneSessions: readonly IParadisAgentPaneSession[], terminals: readonly IParadisOpenResumeTerminal[]): ReadonlySet<string> {
	const byToken = new Map(terminals.filter(terminal => terminal.token !== undefined).map(terminal => [terminal.token, terminal]));
	const running = paneSessions.filter(session => {
		const evidence = byToken.get(session.token)?.evidence;
		return evidence?.executing !== undefined && paradisFinishedCommandsSince(evidence, session.at) !== 'finished';
	});
	// hook が会話を知らせたペインでは、起動のコマンドの ID は古いことがある（/clear・/resume で会話が替わる）
	const hooked = new Set(running.map(session => session.token));
	return new Set(paradisLiveSessionTerminalKeys({
		paneSessions: running,
		// 終わりを知らせない Antigravity CLI は、会話を名指しして動いているコマンドだけで見分ける
		antigravityPaneSessions: [],
		terminalKeyOfPane: token => String(byToken.get(token)?.instanceId),
		commandEvidenceOfPane: token => byToken.get(token)?.evidence,
		executing: terminals.flatMap(terminal => terminal.evidence?.executing !== undefined && !(terminal.token !== undefined && hooked.has(terminal.token))
			? [{ commandLine: terminal.evidence.executing, terminalKey: () => String(terminal.instanceId) }]
			: []),
	}).keys());
}
