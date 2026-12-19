// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { PARADIS_REX_AGENT_WINDOW_ID, type IParadisRexListMessage, type IParadisRexPane, type IParadisRexPaneAgent } from '@para/protocol';

/**
 * Rex のペインで動く Claude Code・Codex の会話を、今のターミナルのエージェントと同じ会話表示で開くための読み替え（純関数）。
 *
 * PC は Rex のペインを、ウィンドウの番号が {@link PARADIS_REX_AGENT_WINDOW_ID} の仮のペインとして agent チャネルに載せ、
 * 一覧（`rex-list`）のペインに会話を開く鍵（`agent.chat` の id と token）を付ける。アプリはそれを今のターミナルと
 * 同じ形（`terminalKey`・`id`・`agentToken`）にして、会話の購読・操作の宛先に使う。`terminalKey` は Rex のペインの鍵
 * （`rex:…`）そのもの（Para Code のターミナルの鍵とは重ならない）。
 */

/** 会話表示に渡す、Rex のペインのエージェントのターミナル（`WorkspaceState['terminals'][number]` と同じ形）。 */
export interface RexAgentTerminal {
	readonly terminalKey: string;
	readonly id: number;
	readonly windowId: number;
	readonly rendererGeneration: number;
	readonly title: string;
	readonly agent: true;
	readonly agentToken: string;
	readonly agentStatus?: string;
	/** `claude` / `codex`。 */
	readonly agentKind: IParadisRexPaneAgent['kind'];
	/** 今も手前で動いている。 */
	readonly running: boolean;
}

/** Rex のペインのエージェントの状態を、今のターミナルの `agentStatus` の言葉にする（`agentStatus.ts` が読む）。 */
export function rexAgentStatus(agent: Pick<IParadisRexPaneAgent, 'running' | 'state' | 'waitKind'> | undefined): string | undefined {
	if (agent === undefined || agent.running !== true) {
		return undefined;
	}
	switch (agent.state) {
		case 'working': return 'working';
		case 'blocked': return agent.waitKind === 'question' ? 'question' : 'permission';
		case 'error': return 'error';
		case 'done': return 'done';
		default: return undefined;
	}
}

function terminalOf(pane: IParadisRexPane): RexAgentTerminal | undefined {
	const agent = pane.agent;
	// 会話を開けないペイン（どの会話か決められない・Rex のペインでは写せない）は宛先にしない
	if (agent?.chat === undefined) {
		return undefined;
	}
	const chat = agent.chat;
	const title = pane.title !== undefined && pane.title.trim().length > 0 ? pane.title : pane.label;
	const agentStatus = rexAgentStatus(agent);
	return {
		terminalKey: pane.pane,
		id: chat.id,
		windowId: PARADIS_REX_AGENT_WINDOW_ID,
		rendererGeneration: 1,
		title: title.length > 0 ? title : agent.kind,
		agent: true,
		agentToken: chat.token,
		...(agentStatus !== undefined ? { agentStatus } : {}),
		agentKind: agent.kind,
		running: agent.running === true,
	};
}

/** PC の一覧から、会話を開けるペインを集める。 */
export function rexAgentTerminalsFromList(message: IParadisRexListMessage): RexAgentTerminal[] {
	const terminals: RexAgentTerminal[] = [];
	if (message.status !== 'ok') {
		return terminals;
	}
	for (const host of message.hosts) {
		for (const session of host.sessions) {
			for (const pane of [...session.windows.flatMap(window => window.panes), ...(session.detached ?? [])]) {
				const terminal = terminalOf(pane);
				if (terminal !== undefined) {
					terminals.push(terminal);
				}
			}
		}
	}
	return terminals;
}

/** Rex のペインの会話のターミナルか（ウィンドウではなく Rex ブリッジが宛先）。 */
export function isRexAgentTerminal(terminal: { readonly windowId: number } | undefined): boolean {
	return terminal?.windowId === PARADIS_REX_AGENT_WINDOW_ID;
}

/**
 * 会話の購読・操作の宛先の印（今のターミナルの「どのウィンドウのどの世代か」の代わり）。id か token が替わったら
 * （PC が Rex につなぎ直した）購読し直す。
 */
export function rexAgentRendererTarget(terminal: Pick<RexAgentTerminal, 'id' | 'agentToken'>): string {
	return JSON.stringify(['rex', terminal.id, terminal.agentToken]);
}

/** 同じ中身なら前の配列を返す（購読している画面を描き直さない）。 */
export function sameRexAgentTerminals(previous: readonly RexAgentTerminal[], next: readonly RexAgentTerminal[]): boolean {
	return previous.length === next.length && previous.every((terminal, index) => {
		const other = next[index]!;
		return terminal.terminalKey === other.terminalKey && terminal.id === other.id && terminal.agentToken === other.agentToken
			&& terminal.title === other.title && terminal.agentStatus === other.agentStatus && terminal.agentKind === other.agentKind && terminal.running === other.running;
	});
}
