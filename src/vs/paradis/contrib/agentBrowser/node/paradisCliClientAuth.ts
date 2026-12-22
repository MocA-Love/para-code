/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// `para auth login / status / logout`（Para Code の外のターミナルから使う）。設計は mock/cli-external/cli-external-design.html。
//
// login は Ed25519 の鍵の組を作り、公開鍵だけを Para Code へ送って確認を頼む。Para Code の画面に出る確認コードと同じ
// コードをここに出し、利用者が Touch ID で許可したら、接続先の ID と秘密鍵を `~/.para-code/cli/credentials.json`
// （0600）へ書く。以後の要求は秘密鍵で署名する（`paradisCliClientProtocol.ts`）。
//
// 単体で動く CLI のスクリプトから使うので、node の組み込みと fork の純関数だけに依存する。

import { createHash, createPrivateKey, generateKeyPairSync, KeyObject, randomBytes, sign } from 'crypto';
import { paradisCliClientCliTimeout } from '../common/paradisCliClientTimeouts.js';
import { promises as fs } from 'fs';
import { dirname, join } from '../../../../base/common/path.js';
import {
	IParadisCliPairStarted, ParadisCliPairOutcome, paradisCliClientSigningInput, paradisFormatCliClientAuthorization, paradisFormatCliClientKey,
	paradisParseCliClientKey, PARADIS_CLI_CLIENT_LOGOUT_METHOD, PARADIS_CLI_CLIENT_WHOAMI_METHOD, PARADIS_CLI_PAIR_PATH, PARADIS_CLI_PAIR_TIMEOUT_MS, PARADIS_CLI_PAIR_WAIT_PATH,
} from '../common/paradisCliClientProtocol.js';

/** 登録の控えのファイルを変える環境変数（既定は `~/.para-code/cli/credentials.json`）。 */
export const PARADIS_CLI_CLIENT_CREDENTIALS_ENV = 'PARA_CODE_CLIENT_CREDENTIALS';
const PORT_FILE_ENV = 'PARA_CODE_MCP_PORT_FILE';
const PORT_FILE_NAME = 'paradis-browser-mcp.json';
const CREDENTIALS_VERSION = 1;

/** CLI の外の世界（テストで差し替える）。 */
export interface IParadisCliAuthRuntime {
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly home: string;
	readonly platform: NodeJS.Platform;
	stdout(text: string): void;
	stderr(text: string): void;
	/** 127.0.0.1 の番号へ POST を 1 回送る。つながらなければ投げる。 */
	readonly post: (port: number, path: string, body: string, headers: Readonly<Record<string, string>>, timeoutMs: number) => Promise<{ readonly status: number; readonly text: string }>;
	readonly isProcessAlive: (pid: number) => boolean;
	readonly now: () => number;
}

/** 保存する登録の控え。 */
interface ICredentials {
	readonly version: number;
	readonly id: string;
	readonly key: string;
	readonly name: string;
	readonly portFile: string;
}

export class ParadisCliAuthError extends Error {
	constructor(message: string, readonly exitCode: number) {
		super(message);
	}
}

export function paradisCliCredentialsPath(runtime: Pick<IParadisCliAuthRuntime, 'env' | 'home'>): string {
	return runtime.env[PARADIS_CLI_CLIENT_CREDENTIALS_ENV] || join(runtime.home, '.para-code', 'cli', 'credentials.json');
}

/** Para Code の受け口のポートファイルの既定の場所（配布版。開発版などは `PARA_CODE_MCP_PORT_FILE` か `--port-file` で渡す）。 */
export function paradisCliDefaultPortFile(runtime: Pick<IParadisCliAuthRuntime, 'env' | 'home' | 'platform'>): string {
	if (runtime.env[PORT_FILE_ENV]) {
		return runtime.env[PORT_FILE_ENV]!;
	}
	switch (runtime.platform) {
		case 'darwin': return join(runtime.home, 'Library', 'Application Support', 'Para Code', PORT_FILE_NAME);
		case 'win32': return join(runtime.env.APPDATA || join(runtime.home, 'AppData', 'Roaming'), 'Para Code', PORT_FILE_NAME);
		default: return join(runtime.env.XDG_CONFIG_HOME || join(runtime.home, '.config'), 'Para Code', PORT_FILE_NAME);
	}
}

/** ポートファイルを読み、書いたプロセスが生きていれば番号を返す（偽の受け口へ送らないため、pid の無いファイルは使わない）。 */
async function endpointPort(runtime: IParadisCliAuthRuntime, portFile: string): Promise<number> {
	let record: { readonly port?: unknown; readonly pid?: unknown };
	try {
		record = JSON.parse(await fs.readFile(portFile, 'utf8')) as { readonly port?: unknown; readonly pid?: unknown };
	} catch {
		throw new ParadisCliAuthError(`Para Code is not running, or its port file was not found at ${portFile}. Start Para Code, or pass --port-file.`, 3);
	}
	const port = record.port;
	const pid = record.pid;
	if (typeof port !== 'number' || !Number.isSafeInteger(port) || port <= 0 || port > 65_535 || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1) {
		throw new ParadisCliAuthError(`The Para Code port file at ${portFile} is not usable. Start Para Code again.`, 3);
	}
	if (!runtime.isProcessAlive(pid)) {
		throw new ParadisCliAuthError('Para Code is not running: it was closed, or it is restarting. Start Para Code and run the command again.', 3);
	}
	return port;
}

async function readCredentials(runtime: IParadisCliAuthRuntime): Promise<{ readonly credentials: ICredentials; readonly privateKey: KeyObject } | undefined> {
	let parsed: Partial<ICredentials>;
	try {
		parsed = JSON.parse(await fs.readFile(paradisCliCredentialsPath(runtime), 'utf8')) as Partial<ICredentials>;
	} catch {
		return undefined;
	}
	const key = paradisParseCliClientKey(parsed.key);
	if (parsed.version !== CREDENTIALS_VERSION || !key || key.id !== parsed.id || typeof parsed.portFile !== 'string' || typeof parsed.name !== 'string') {
		return undefined;
	}
	try {
		const privateKey = createPrivateKey({ key: Buffer.from(key.privateKey, 'base64url'), format: 'der', type: 'pkcs8' });
		return privateKey.asymmetricKeyType === 'ed25519' ? { credentials: parsed as ICredentials, privateKey } : undefined;
	} catch {
		return undefined;
	}
}

async function writeCredentials(runtime: IParadisCliAuthRuntime, credentials: ICredentials): Promise<string> {
	const path = paradisCliCredentialsPath(runtime);
	await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
	await fs.chmod(dirname(path), 0o700).catch(() => undefined);
	const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
	await fs.writeFile(temporary, `${JSON.stringify(credentials, undefined, '\t')}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
	await fs.rename(temporary, path);
	await fs.chmod(path, 0o600).catch(() => undefined);
	return path;
}

/** 署名した JSON-RPC を 1 回送り、`result` を返す。 */
async function signedRpc(runtime: IParadisCliAuthRuntime, method: string, params?: Record<string, unknown>): Promise<unknown> {
	const stored = await readCredentials(runtime);
	if (!stored) {
		throw new ParadisCliAuthError('This terminal is not connected to Para Code. Run: para auth login', 3);
	}
	const port = await endpointPort(runtime, stored.credentials.portFile);
	const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params !== undefined ? { params } : {}) });
	const timestamp = runtime.now();
	const nonce = randomBytes(16).toString('hex');
	const host = `127.0.0.1:${port}`;
	const bodyHash = createHash('sha256').update(body).digest('hex');
	const signature = sign(null, Buffer.from(paradisCliClientSigningInput(stored.credentials.id, timestamp, nonce, 'POST', host, '/', bodyHash)), stored.privateKey).toString('base64url');
	let response: { readonly status: number; readonly text: string };
	try {
		// 待ちは要求ごとに、Para Code の中の待ち（shared process・窓）より長く（Touch ID を待つ間に切らない）
		response = await runtime.post(port, '/', body, { authorization: paradisFormatCliClientAuthorization({ id: stored.credentials.id, timestamp, nonce, signature }) }, paradisCliClientCliTimeout(method, params));
	} catch {
		throw new ParadisCliAuthError('Para Code did not answer. Start Para Code and run the command again.', 3);
	}
	let parsed: { readonly result?: unknown; readonly error?: { readonly message?: unknown } | string };
	try {
		parsed = JSON.parse(response.text) as typeof parsed;
	} catch {
		throw new ParadisCliAuthError('Para Code sent an answer that is not JSON.', 1);
	}
	if (response.status !== 200 || parsed.error !== undefined) {
		const message = typeof parsed.error === 'string' ? parsed.error : typeof parsed.error?.message === 'string' ? parsed.error.message : `HTTP ${response.status}`;
		throw new ParadisCliAuthError(message, response.status === 401 || response.status === 403 ? 3 : 1);
	}
	return parsed.result;
}

/**
 * Para Code の外のターミナルで、登録の控えがあれば、その鍵で署名した JSON-RPC を送って `result` を返す。控えが無ければ
 * undefined（呼ぶ側はペインのトークンが無いという案内を出す）。失敗は {@link ParadisCliAuthError}。
 */
export async function paradisCliClientRpc(runtime: IParadisCliAuthRuntime, method: string, params: Record<string, unknown> | undefined): Promise<{ readonly result: unknown } | undefined> {
	if (!await readCredentials(runtime)) {
		return undefined;
	}
	return { result: await signedRpc(runtime, method, params) };
}

function defaultName(env: Readonly<Record<string, string | undefined>>): string {
	const program = env.TERM_PROGRAM ?? '';
	const known: Record<string, string> = { 'Apple_Terminal': 'Terminal', 'iTerm.app': 'iTerm2', 'WarpTerminal': 'Warp', 'ghostty': 'Ghostty', 'WezTerm': 'WezTerm', 'vscode': 'VS Code' };
	return known[program] ?? (program || 'Terminal');
}

function flagValue(argv: readonly string[], flag: string): string | undefined {
	const index = argv.indexOf(flag);
	return index >= 0 ? argv[index + 1] : undefined;
}

async function login(runtime: IParadisCliAuthRuntime, argv: readonly string[]): Promise<number> {
	const name = flagValue(argv, '--name') ?? defaultName(runtime.env);
	const portFile = flagValue(argv, '--port-file') ?? paradisCliDefaultPortFile(runtime);
	const port = await endpointPort(runtime, portFile);
	// ログインし直すときは、前の登録を外しておく（鍵を失った登録を台帳に残さない。外せなくても続ける）
	if (await readCredentials(runtime)) {
		await signedRpc(runtime, PARADIS_CLI_CLIENT_LOGOUT_METHOD).catch(() => undefined);
	}
	const { publicKey, privateKey } = generateKeyPairSync('ed25519');
	const publicKeyText = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
	const answer = async (path: string, payload: unknown, timeoutMs: number) => {
		let response: { readonly status: number; readonly text: string };
		try {
			response = await runtime.post(port, path, JSON.stringify(payload), {}, timeoutMs);
		} catch {
			throw new ParadisCliAuthError('Para Code did not answer. Start Para Code and run the command again.', 3);
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(response.text);
		} catch {
			throw new ParadisCliAuthError('Para Code sent an answer that is not JSON.', 1);
		}
		if (response.status !== 200) {
			const message = parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string' ? (parsed as { error: string }).error : `HTTP ${response.status}`;
			throw new ParadisCliAuthError(message, response.status === 403 ? 3 : 1);
		}
		return parsed;
	};
	const started = await answer(PARADIS_CLI_PAIR_PATH, { name, publicKey: publicKeyText }, 30_000) as IParadisCliPairStarted;
	if (typeof started?.requestId !== 'string' || typeof started.code !== 'string') {
		throw new ParadisCliAuthError('Para Code sent an unexpected answer.', 1);
	}
	runtime.stdout(`Asked Para Code to connect this terminal as "${name}". Check that Para Code shows the same code, then allow it there:\n  ${started.code}\n`);
	const outcome = await answer(PARADIS_CLI_PAIR_WAIT_PATH, { requestId: started.requestId }, PARADIS_CLI_PAIR_TIMEOUT_MS + 15_000) as ParadisCliPairOutcome;
	if (!outcome || outcome.approved !== true) {
		const reason = outcome && outcome.approved === false ? outcome.reason : 'unknown';
		throw new ParadisCliAuthError(reason === 'timeout' ? 'Nobody answered in Para Code in time. Run para auth login again.'
			: reason === 'not-written' ? 'Para Code could not save the connection. Run para auth login again.'
				: 'Para Code did not allow this terminal.', 1);
	}
	const privateKeyText = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
	const path = await writeCredentials(runtime, { version: CREDENTIALS_VERSION, id: outcome.id, key: paradisFormatCliClientKey(outcome.id, privateKeyText), name, portFile });
	runtime.stdout(`Allowed: ${outcome.kind === 'agent' ? 'as an agent, ' : ''}scope "${outcome.scope.tier}", spaces "${outcome.scope.spaces === 'window' ? 'all in the window' : outcome.scope.spaces.join(', ')}", expires ${outcome.expiresAt}${outcome.kind === 'person' ? ' (extended on use, up to 90 days)' : ''}.\nSaved to ${path}\n`);
	return 0;
}

/** `para auth …`。終了コードを返す。 */
export async function paradisCliAuth(runtime: IParadisCliAuthRuntime, argv: readonly string[]): Promise<number> {
	const [command, ...rest] = argv;
	try {
		switch (command) {
			case 'login':
				return await login(runtime, rest);
			case 'status': {
				const result = await signedRpc(runtime, PARADIS_CLI_CLIENT_WHOAMI_METHOD) as { name?: unknown; kind?: unknown; scope?: { tier?: unknown }; expiresAt?: unknown };
				runtime.stdout(`Connected as "${String(result?.name)}" (${String(result?.kind)}), scope "${String(result?.scope?.tier)}", expires ${String(result?.expiresAt)}.\n`);
				return 0;
			}
			case 'logout': {
				await signedRpc(runtime, PARADIS_CLI_CLIENT_LOGOUT_METHOD);
				await fs.unlink(paradisCliCredentialsPath(runtime)).catch(() => undefined);
				runtime.stdout('Removed this terminal from Para Code.\n');
				return 0;
			}
			default:
				runtime.stderr('Usage: para auth login [--name <name>] [--port-file <path>] | para auth status | para auth logout\n');
				return 2;
		}
	} catch (error) {
		if (error instanceof ParadisCliAuthError) {
			runtime.stderr(`para: ${error.message}\n`);
			return error.exitCode;
		}
		throw error;
	}
}

/** 本物の POST（127.0.0.1 へ 1 回）。 */
export async function paradisCliAuthHttpPost(port: number, path: string, body: string, headers: Readonly<Record<string, string>>, timeoutMs: number): Promise<{ readonly status: number; readonly text: string }> {
	const { request } = await import('http');
	return new Promise((resolve, reject) => {
		const req = request({ host: '127.0.0.1', port, path, method: 'POST', agent: false, timeout: timeoutMs, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers } }, res => {
			const chunks: Buffer[] = [];
			res.on('data', (chunk: Buffer) => chunks.push(chunk));
			res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
			res.on('error', reject);
		});
		req.on('timeout', () => req.destroy(new Error('timeout')));
		req.on('error', reject);
		req.end(body);
	});
}
