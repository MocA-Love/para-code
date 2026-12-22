// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useAppStore } from '../appState.js';
import type { RexState } from '../features/rex/rex.js';
import { receiveRexFit, receiveRexFrame, receiveRexState, resyncRexPanesOf, setRexFitter, setRexRefresher, setRexTransport } from '../features/rex/rexStore.js';
import type { RexPaneRef } from '../features/rex/rexStream.js';
import { REX_CAPABILITY, REX_FIT_CAPABILITY, startRexWire } from '../features/rex/rexWire.js';

/**
 * 開発ビルド専用: PC とつながっていないシミュレータで、Rex 連携の一覧とペインの画面を見る見本。
 *
 * `demo()`（`demoData.ts`）の中で呼ばれる。ペインの画面の状態は `globalThis.__paraDev.rexDemo(mode)` で切り替える:
 *  - `live`（既定）・`view`（見るだけ）・`down`（切断）・`retry`（つなぎ直し中）・`closed`（開いているペインを閉じる）
 *  - `off`（連携がオフ）・`deny`（この端末は未許可）・`noserver`（Rex が動いていない）・`oldrex`（Rex が古い）・`oldpc`（PC が古い）
 *  - `fit`（スマホの大きさに合わせる）・`fitmac`（合わせた後に Mac へ譲った）・`fitfailed`（合わせられなかった）。
 *    `fitmac`・`fitfailed` の「スマホに合わせる」を押すと `fit` と同じ表示になる
 *
 * 一覧の名前はすべて見本（Rex の実データは写さない）。`__DEV__` でなければ何もしない。
 */

export type RexDemoMode = 'live' | 'view' | 'down' | 'retry' | 'closed' | 'off' | 'deny' | 'noserver' | 'oldrex' | 'oldpc' | 'fit' | 'fitmac' | 'fitfailed';

const ESC = '\x1b[';

const DEMO_STATE: RexState = {
	enabled: true,
	access: 'input',
	server: 'running',
	version: '1.0.1',
	hosts: [{
		id: 'local',
		name: 'この Mac',
		local: true,
		sessions: [
			{
				id: 'demo-build', name: 'build', windows: [
					{ id: 'demo-editor', name: 'editor', panes: [{ id: 'demo-vim', title: 'vim src/app.ts', command: 'vim' }, { id: 'demo-zsh', title: 'zsh', command: 'zsh' }] },
					{ id: 'demo-server', name: 'server', panes: [{ id: 'demo-dev', title: 'npm run dev', command: 'node' }] },
				],
			},
			{ id: 'demo-agents', name: 'agents', windows: [{ id: 'demo-main', name: 'main', panes: [{ id: 'demo-claude', title: 'claude', command: 'claude' }] }] },
			{ id: 'demo-scratch', name: 'scratch', windows: [{ id: 'demo-one', name: '1', panes: [{ id: 'demo-scratch-zsh', title: 'zsh', command: 'zsh' }] }] },
		],
	}],
};

function vimScreen(): string {
	const lines = [
		`${ESC}33m  1 ${ESC}0m${ESC}35mimport${ESC}0m { createServer } ${ESC}35mfrom${ESC}0m ${ESC}32m'./server'${ESC}0m;`,
		`${ESC}33m  2 ${ESC}0m`,
		`${ESC}33m  3 ${ESC}0m${ESC}35mexport function${ESC}0m ${ESC}34mmain${ESC}0m(): ${ESC}36mvoid${ESC}0m {`,
		`${ESC}33m  4 ${ESC}0m  ${ESC}35mconst${ESC}0m port = ${ESC}34mNumber${ESC}0m(process.env.PORT ?? ${ESC}33m3000${ESC}0m);`,
		`${ESC}33m  5 ${ESC}0m  createServer().listen(port);`,
		`${ESC}33m  6 ${ESC}0m  console.log(${ESC}32m\`listening on \${port}\`${ESC}0m);`,
		`${ESC}33m  7 ${ESC}0m}`,
		...Array.from({ length: 14 }, () => `${ESC}34m~${ESC}0m`),
		`${ESC}7m src/app.ts [+]                              6,49  All ${ESC}0m`,
		`${ESC}1m-- INSERT --${ESC}0m`,
	];
	return `${ESC}2J${ESC}H${lines.join('\r\n')}`;
}

function shellScreen(): string {
	const lines = [
		`${ESC}32mdemo@mac${ESC}0m ~/projects/web-app % npm test`,
		'',
		'> web-app@0.1.0 test',
		'> vitest run',
		'',
		` ${ESC}32m✓${ESC}0m src/server.test.ts (4 tests) 38ms`,
		` ${ESC}32m✓${ESC}0m src/app.test.ts (2 tests) 12ms`,
		` ${ESC}31m×${ESC}0m src/login.test.ts (3 tests | 1 failed) 51ms`,
		'',
		` Test Files  ${ESC}31m1 failed${ESC}0m | ${ESC}32m2 passed${ESC}0m (3)`,
		`      Tests  ${ESC}31m1 failed${ESC}0m | ${ESC}32m8 passed${ESC}0m (9)`,
		'',
		`${ESC}32mdemo@mac${ESC}0m ~/projects/web-app % `,
	];
	return `${ESC}2J${ESC}H${lines.join('\r\n')}`;
}

function chooserScreen(): string {
	const lines = [
		' ╭──────────────────────────────────────────────╮',
		' │ Edit file                                    │',
		' │ src/app.ts                                   │',
		` │ ${ESC}32m+ console.log(\`listening on \${port}\`);${ESC}0m       │`,
		' ╰──────────────────────────────────────────────╯',
		'',
		' Do you want to make this edit to app.ts?',
		` ${ESC}36m❯ 1. Yes${ESC}0m`,
		'   2. Yes, allow all edits during this session',
		'   3. No, and tell Claude what to do differently (esc)',
	];
	return `${ESC}2J${ESC}H${lines.join('\r\n')}`;
}

function screenOf(paneId: string): string {
	return paneId === 'demo-vim' ? vimScreen() : paneId === 'demo-claude' ? chooserScreen() : shellScreen();
}

let mode: RexDemoMode = 'live';
/** 合わせている大きさ（`fit` のとき）。無ければ Mac の大きさ（64×24）で描く。 */
let fitted: { readonly cols: number; readonly rows: number } | undefined;
/** 画面が最後に頼んだ大きさ。 */
let wantedFit: { readonly cols: number; readonly rows: number } | undefined;

function isFitMode(value: RexDemoMode): boolean {
	return value === 'fit' || value === 'fitmac' || value === 'fitfailed';
}

function sendDemoScreen(ref: RexPaneRef, epoch: number): void {
	receiveRexFrame(ref, { kind: 'snapshot', epoch, seq: 0, data: screenOf(ref.paneId), cols: fitted?.cols ?? 64, rows: fitted?.rows ?? 24 });
}
const attached = new Map<string, { ref: RexPaneRef; epoch: number; seq: number }>();

function keyOf(ref: RexPaneRef): string {
	return `${ref.hostId}/${ref.paneId}`;
}

function stateFor(next: RexDemoMode): RexState {
	switch (next) {
		case 'view': return { ...DEMO_STATE, access: 'view' };
		case 'off': return { ...DEMO_STATE, enabled: false };
		case 'deny': return { ...DEMO_STATE, access: 'none' };
		case 'noserver': return { ...DEMO_STATE, server: 'not-found', hosts: [] };
		case 'oldrex': return { ...DEMO_STATE, server: 'too-old', version: '0.9.2' };
		case 'fit': case 'fitmac': case 'fitfailed': return { ...DEMO_STATE, fit: true };
		default: return DEMO_STATE;
	}
}

function setCapability(on: boolean): void {
	const workspace = useAppStore.getState().workspace;
	if (workspace === undefined) {
		return;
	}
	const capabilities = (workspace.capabilities ?? []).filter(item => item !== REX_CAPABILITY && item !== REX_FIT_CAPABILITY);
	useAppStore.setState({ workspace: { ...workspace, capabilities: on ? [...capabilities, REX_CAPABILITY, REX_FIT_CAPABILITY] : capabilities } });
}

/** 見本の Rex を入れる（`demo()` から呼ぶ）。 */
export function installRexDemo(): void {
	if (!__DEV__) {
		return;
	}
	const pcId = useAppStore.getState().activePcId;
	if (pcId === undefined) {
		return;
	}
	// 本物のつなぎ込みを先に済ませ、送る口だけを見本に差し替える（後から画面がつなぎ込んでも上書きされない）
	startRexWire();
	setRexTransport({
		attach: (ref, epoch) => {
			if (mode === 'down') {
				return false;
			}
			attached.set(keyOf(ref), { ref, epoch, seq: 0 });
			if (mode !== 'retry') {
				setTimeout(() => sendDemoScreen(ref, epoch), 150);
			}
			return true;
		},
		detach: ref => { attached.delete(keyOf(ref)); },
		input: async (ref, input) => {
			const entry = attached.get(keyOf(ref));
			if (entry === undefined || (mode !== 'live' && !isFitMode(mode))) {
				return 'failed';
			}
			// 入力をそのまま映す（Enter で改行）。見本なので実行はしない
			const echo = input.kind === 'text' ? `${input.text}${input.execute ? '\r\n' : ''}`
				: input.kind === 'keys' ? input.data.replace(/\r/g, '\r\n')
					: '';
			if (echo.length > 0) {
				entry.seq++;
				receiveRexFrame(ref, { kind: 'data', epoch: entry.epoch, seq: entry.seq, data: echo });
			}
			return 'sent';
		},
	});
	setRexFitter((ref, grid, takeover, forget) => {
		if (forget === true || (grid === undefined && !takeover)) {
			wantedFit = undefined;
			receiveRexFit(ref, undefined);
			return;
		}
		wantedFit = grid ?? wantedFit;
		if (wantedFit !== undefined && (mode === 'fit' || takeover)) {
			mode = 'fit';
			fitted = wantedFit;
			receiveRexFit(ref, { holder: 'self', ...fitted });
			resyncRexPanesOf(pcId);
		}
	});
	setRexRefresher(() => rexDemo('live'));
	rexDemo('live');
}

/** 見本の状態を切り替える。 */
export function rexDemo(next: RexDemoMode): string {
	if (!__DEV__) {
		return '';
	}
	const pcId = useAppStore.getState().activePcId;
	if (pcId === undefined) {
		return 'no pc';
	}
	mode = next;
	setCapability(next !== 'oldpc');
	if (next === 'closed') {
		for (const entry of attached.values()) {
			receiveRexFrame(entry.ref, { kind: 'closed', epoch: entry.epoch });
		}
		return next;
	}
	receiveRexState(pcId, stateFor(next));
	fitted = next === 'fit' ? wantedFit : undefined;
	for (const { ref } of attached.values()) {
		receiveRexFit(ref, next === 'fit' && fitted !== undefined ? { holder: 'self', ...fitted }
			: next === 'fitmac' ? { holder: 'mac' }
				: next === 'fitfailed' ? { holder: 'none', reason: 'failed' }
					: undefined);
	}
	if (next === 'live' || next === 'view' || next === 'down' || next === 'retry' || isFitMode(next)) {
		resyncRexPanesOf(pcId);
	}
	return fitted !== undefined ? `${next} ${fitted.cols}x${fitted.rows}` : next;
}
