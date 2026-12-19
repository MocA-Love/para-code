// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { IParadisRexKey, IParadisRexListMessage, IParadisRexPane, ParadisRexClosedReason } from '@para/protocol';
import type { RexPane, RexState, RexWindow } from './rex.js';
import type { RexInput, RexStreamFrame } from './rexStream.js';
import { rexAgentStatus } from './rexAgentTerminals.js';

/**
 * Rex 連携の通信の形（rex.terminal.v1）と画面の形（`rex.ts`）の読み替え（純関数）。つなぎ込みは `rexWire.ts`。
 */

function paneOf(pane: IParadisRexPane): RexPane {
	const title = pane.title !== undefined && pane.title.trim().length > 0 ? pane.title : pane.label;
	const agent = pane.agent;
	const status = rexAgentStatus(agent);
	return {
		id: pane.pane, title, ...(pane.label.length > 0 ? { command: pane.label } : {}),
		...(agent !== undefined ? { agent: { kind: agent.kind, running: agent.running === true, ...(status !== undefined ? { status } : {}), ...(agent.unavailable !== undefined ? { unavailable: agent.unavailable } : {}) } } : {}),
	};
}

/** PC の一覧（`rex-list`）を画面の形にする。 */
export function rexStateFromList(message: IParadisRexListMessage): RexState {
	const base = {
		enabled: message.status !== 'off',
		access: message.status === 'denied' ? 'none' as const : message.access ?? 'view',
		server: message.status === 'not-running' ? 'not-found' as const
			: message.status === 'outdated' ? 'too-old' as const
				: message.status === 'error' ? 'error' as const
					: 'running' as const,
		...(message.rexVersion !== undefined ? { version: message.rexVersion } : {}),
		...(message.fit === true ? { fit: true as const } : {}),
	};
	return {
		...base,
		hosts: message.hosts.map(host => ({
			id: host.hostId,
			name: host.label,
			local: host.hostId === 'local',
			sessions: host.sessions.map(session => {
				const windows: RexWindow[] = session.windows.map(window => ({ id: window.windowId, name: window.label, panes: window.panes.map(paneOf) }));
				if (session.detached !== undefined && session.detached.length > 0) {
					windows.push({ id: `detached:${session.sessionId}`, name: 'ウィンドウの外', panes: session.detached.map(paneOf) });
				}
				return { id: session.sessionId, name: session.label, windows };
			}),
		})),
	};
}

/** 入力 1 回ぶんを、PC へ送る `rex-input` の中身（`text` / `paste` / `key` / `data` のどれか 1 つ）の並びにする。 */
export function rexInputBodies(input: RexInput): ({ readonly paste: string } | { readonly text: string } | { readonly key: IParadisRexKey } | { readonly data: string })[] {
	switch (input.kind) {
		case 'text': {
			const bodies: ({ readonly paste: string } | { readonly text: string } | { readonly key: IParadisRexKey })[] = [];
			const body = input.execute ? input.text.replace(/\r?\n$/, '') : input.text;
			if (body.length > 0) {
				// 1 行なら打った文字として送る（vim の `:q!` のように、TUI のコマンドとして効かせる。貼り付けにすると
				// vim は本文へ挿入してしまう）。複数行は貼り付けとして送る（1 行目で実行されないよう、Rex が
				// bracketed paste を判断する）
				bodies.push(/[\r\n]/.test(body) ? { paste: body } : { text: body });
			}
			if (input.execute) {
				bodies.push({ key: { name: 'enter' } });
			}
			return bodies;
		}
		case 'keys':
			return input.data.length === 0 ? [] : input.data === '\r' ? [{ key: { name: 'enter' } }] : [{ data: input.data }];
		case 'arrow':
			return [{ key: { name: input.key } }];
	}
}

/** ペインの配信が終わった理由を、店の配信の様子にする。ペインが無くなったものは「閉じた」、それ以外は取り直せる失敗。 */
export function rexClosedFrame(reason: ParadisRexClosedReason, epoch: number): RexStreamFrame {
	return reason === 'exited' || reason === 'closed' || reason === 'not-found' ? { kind: 'closed', epoch } : { kind: 'failed', epoch };
}
