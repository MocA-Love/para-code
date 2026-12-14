/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.
//
// The Para Code plugin for OpenCode 2.x. The `opencode` pane launcher (resources/paradis/bin/opencode)
// loads it through OPENCODE_CONFIG_CONTENT and starts the TUI with `--standalone`, so the plugin runs in
// the TUI's private server (`opencode serve --stdio`, a child of the TUI that inherits the pane's
// environment). It speaks the bridge contract of OpenCode-compatible CLIs:
//  - hooks: POST /agent-hook?event=<name>&pid=<TUI pid> with `agent_kind: "opencode"`, the session, the
//    database and the working directory (SessionStart registers the session with Para Code);
//  - requests: POST /opencode-bridge/poll and /opencode-bridge/result, answered through the plugin API
//    (send a message, interrupt, answer a permission or a question, list commands, read the messages).
// The pane token travels in an Authorization header and is never logged. Every failure is swallowed: the
// plugin must never stop or slow down OpenCode.
//
// The idea (a plugin in a private server, loaded without touching the user's configuration) follows
// Orca's OpenCode status plugin; the code is written for Para Code's own contract and shares no code with it.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

const PANE_TOKEN_ENV = 'PARA_CODE_TERMINAL_PANE_ID';
const PORT_FILE_ENV = 'PARA_CODE_MCP_PORT_FILE';
const POLL_INTERVAL_MS = 400;
const REQUEST_TIMEOUT_MS = 3_000;
/** How long OpenCode waits for the last hook when it shuts down. */
const END_TIMEOUT_MS = 500;
/** How long one request from Para Code may run in OpenCode before it is answered as failed. */
const OPERATION_TIMEOUT_MS = 10_000;
/** How often a session Para Code does not know (yet) is announced again (Para Code restarted, or was not reachable). */
const REANNOUNCE_INTERVAL_MS = 5_000;
/** Para Code refuses bridge results over 2 MiB; the message history stays under this. */
const MAX_HISTORY_BYTES = 1_536 * 1024;
/** Tool input and output in the history (the chat view shows the start). */
const MAX_TOOL_TEXT = 32 * 1024;
const MAX_MESSAGES = 400;
const MAX_TEXT = 256 * 1024;
/** Channels whose database is `opencode.db` (OpenCode 2.5: the database name follows the release channel otherwise). */
const SHARED_DATABASE_CHANNELS = new Set(['latest', 'dev', 'beta', 'next', 'prod']);

/** The database file OpenCode uses, as OpenCode 2.x resolves it. */
export function openCodeDatabasePath(env, channel, home = homedir()) {
	const dataDir = join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'opencode');
	const disabled = env.OPENCODE_DISABLE_CHANNEL_DB === '1' || env.OPENCODE_DISABLE_CHANNEL_DB === 'true';
	const name = env.OPENCODE_DB ?? (typeof channel !== 'string' || SHARED_DATABASE_CHANNELS.has(channel) || disabled ? 'opencode.db' : `opencode-${channel.replace(/[^a-zA-Z0-9._-]/g, '-')}.db`);
	if (name === ':memory:') {
		return undefined;
	}
	return isAbsolute(name) ? name : resolve(dataDir, name);
}

function readPort(portFile) {
	try {
		const port = JSON.parse(readFileSync(portFile, 'utf8')).port;
		return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined;
	} catch {
		return undefined;
	}
}

function record(value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value) {
	return typeof value === 'string' ? value : '';
}

/** Para Code's question card (Claude Code's AskUserQuestion input) for an OpenCode question form. */
export function questionInput(form) {
	const fields = Array.isArray(form.fields) ? form.fields.filter(field => !field.hidden) : [];
	return {
		questions: fields.map(field => ({
			question: text(field.description) || text(field.title) || text(field.key),
			header: text(field.title),
			options: (Array.isArray(field.options) ? field.options : []).map(option => ({ label: text(option.label) || String(option.value ?? ''), ...(option.description ? { description: text(option.description) } : {}) })),
			multiSelect: field.type === 'multiselect',
		})),
	};
}

/** The form answer for Para Code's answers (the chosen labels of each question, in order). */
export function formAnswer(form, answers) {
	const fields = Array.isArray(form.fields) ? form.fields.filter(field => !field.hidden) : [];
	const answer = {};
	fields.forEach((field, index) => {
		const chosen = Array.isArray(answers[index]) ? answers[index].filter(value => typeof value === 'string') : [];
		const options = Array.isArray(field.options) ? field.options : [];
		const values = chosen.map(label => {
			const option = options.find(item => text(item.label) === label || item.value === label);
			return option !== undefined ? option.value ?? option.label : label;
		});
		if (field.type === 'multiselect') {
			answer[field.key] = values.map(String);
		} else if (values.length > 0) {
			answer[field.key] = field.type === 'boolean' ? values[0] === true || values[0] === 'true' : values[0];
		}
	});
	return answer;
}

/** What a permission card shows: the command of a shell permission, the resources (paths, patterns) of the others. */
export function permissionInput(request) {
	const resources = Array.isArray(request.resources) ? request.resources.filter(resource => typeof resource === 'string') : [];
	const message = request.message ? { message: text(request.message) } : {};
	if (request.action === 'shell' || request.action === 'bash') {
		return { command: resources.join('\n'), ...message };
	}
	return { resources, ...message };
}

function messageParts(id, parts, ordinals, ts) {
	return parts.flatMap((part, position) => {
		const index = ordinals?.[position] ?? position;
		const type = text(part.type);
		if ((type === 'text' || type === 'reasoning') && typeof part.text === 'string' && part.text.length > 0) {
			return [{ id: `${id}:${type}:${text(part.id) || index}`, role: 'assistant', kind: type === 'reasoning' ? 'thinking' : 'message', text: part.text.slice(0, MAX_TEXT), ...(ts !== undefined ? { ts } : {}) }];
		}
		if (type === 'tool') {
			const state = record(part.state);
			const output = Array.isArray(state.content) ? state.content.map(item => text(record(item).text)).filter(Boolean).join('\n') : text(state.output) || text(state.error);
			const name = text(part.name) || text(part.tool);
			const input = state.input === undefined ? undefined : typeof state.input === 'string' ? state.input : JSON.stringify(state.input);
			return [{ id: `${id}:tool:${text(part.id) || text(part.callID) || index}`, role: 'assistant', kind: 'tool', text: name, tool: { name, ...(input !== undefined ? { input: input.slice(0, MAX_TOOL_TEXT) } : {}), output: output.slice(0, MAX_TOOL_TEXT), status: text(state.status) }, ...(ts !== undefined ? { ts } : {}) }];
		}
		return [];
	});
}

/**
 * The last messages of a session from OpenCode 2.x's database, in the shape and with the IDs Para Code's
 * session history reader gives them (src/vs/paradis/contrib/sessionResume/node/paradisOpenCodeHistory.ts):
 * the answer parts are in `session_part` (2.4+) or inline in `content` (2.3).
 */
export function readMessages(database, sessionId) {
	const rows = database.query(`SELECT id, type, data, time_created FROM session_message WHERE session_id = ? AND type IN ('user', 'assistant') ORDER BY seq DESC LIMIT ${MAX_MESSAGES}`).all(sessionId).reverse();
	const decoded = rows.map(row => {
		let data = {};
		try { data = record(JSON.parse(row.data)); } catch { }
		return { id: text(row.id), type: row.type, data, ts: typeof row.time_created === 'number' ? row.time_created : undefined };
	});
	const separate = decoded.filter(row => row.type === 'assistant' && (!Array.isArray(row.data.content) || row.data.content.length === 0)).map(row => row.id);
	const parts = new Map();
	const hasParts = (database.query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_part'`).get() ?? null) !== null;
	for (let offset = 0; hasParts && offset < separate.length; offset += 500) {
		const batch = separate.slice(offset, offset + 500);
		for (const row of database.query(`SELECT message_id, ordinal, type, data FROM session_part WHERE session_id = ? AND message_id IN (${batch.map(() => '?').join(',')}) ORDER BY message_id, ordinal`).all(sessionId, ...batch)) {
			let part;
			try { part = record(JSON.parse(row.data)); } catch { continue; }
			if (Object.keys(part).length === 0 || typeof row.ordinal !== 'number') {
				continue;
			}
			const list = parts.get(row.message_id) ?? [];
			list.push({ ordinal: row.ordinal, part: typeof part.type === 'string' ? part : { ...part, type: text(row.type) } });
			parts.set(row.message_id, list);
		}
	}
	const messages = decoded.flatMap(row => {
		if (row.type === 'user') {
			return text(row.data.text) ? [{ id: row.id, role: 'user', kind: 'message', text: text(row.data.text).slice(0, MAX_TEXT), ...(row.ts !== undefined ? { ts: row.ts } : {}) }] : [];
		}
		const separated = parts.get(row.id);
		if (separated !== undefined) {
			return messageParts(row.id, separated.map(entry => entry.part), separated.map(entry => entry.ordinal), row.ts);
		}
		return Array.isArray(row.data.content) ? messageParts(row.id, row.data.content.map(record), undefined, row.ts) : [];
	});
	// Keep the newest messages that fit in one bridge result
	let bytes = 0;
	let start = messages.length;
	while (start > 0) {
		bytes += Buffer.byteLength(JSON.stringify(messages[start - 1]));
		if (bytes > MAX_HISTORY_BYTES) {
			break;
		}
		start--;
	}
	return messages.slice(start);
}

/**
 * The bridge between one private OpenCode server and the Para Code pane that started it. `transport` posts
 * JSON to Para Code (`(path, body) => Promise<{ status, json }>`); `openDatabase` opens the database read-only.
 */
export class ParaCodeOpenCodeBridge {
	constructor(ctx, options) {
		this.ctx = ctx;
		this.transport = options.transport;
		this.pid = options.pid;
		this.dbPath = options.dbPath;
		this.cwd = options.cwd;
		this.openDatabase = options.openDatabase;
		/** The root session Para Code knows this pane by (the last one the user worked in). */
		this.sessionId = undefined;
		this.registered = false;
		/** Bumped on every announcement, so a late answer about an older one cannot change `registered`. */
		this.generation = 0;
		this.announcedAt = 0;
		/** Root session of each session seen (a subagent's session reports on its root). */
		this.roots = new Map();
		/** Pending permission (`per_…`) and question (`frm_…`) requests: their session and, for questions, the form. */
		this.permissions = new Map();
		this.forms = new Map();
		/** The model of the current request of the pane's session (`{ id, providerID, variant }`). */
		this.model = undefined;
		/** Context limits by `providerID/modelID` (undefined when OpenCode does not know the model). */
		this.limits = new Map();
		this.limitsLoading = undefined;
		this.limitsLoaded = false;
		/** The last `opencode_status` with a request, sent again when the session is announced again. */
		this.lastStatus = undefined;
		this.timer = undefined;
		this.polling = false;
		this.disposed = false;
	}

	hook(event, sessionId, extra = {}) {
		if (this.dbPath === undefined) {
			return Promise.resolve(undefined);
		}
		return this.transport(`/agent-hook?event=${encodeURIComponent(event)}&pid=${this.pid}`, {
			agent_kind: 'opencode', hook_event_name: event, session_id: sessionId, transcript_path: this.dbPath, cwd: this.cwd, ...extra,
		}).catch(() => undefined);
	}

	async rootOf(sessionId) {
		if (typeof sessionId !== 'string') {
			return undefined;
		}
		const known = this.roots.get(sessionId);
		if (known !== undefined) {
			return known;
		}
		let root = sessionId;
		try {
			for (let depth = 0; depth < 8; depth++) {
				const info = record(await this.ctx.session.get({ sessionID: root }));
				const parent = text(info.parentID) || text(record(info.data).parentID);
				if (!parent) {
					break;
				}
				root = parent;
			}
		} catch {
			// Unknown parent: treat the session as a root.
		}
		this.roots.set(sessionId, root);
		if (this.roots.size > 500) {
			this.roots.delete(this.roots.keys().next().value);
		}
		return root;
	}

	/** Make `sessionId` the pane's session (a new conversation, or one the user switched to). */
	async adopt(sessionId) {
		if (this.sessionId === sessionId && this.registered) {
			return;
		}
		if (this.sessionId !== sessionId) {
			// Requests, the model and the usage of the previous conversation are no longer the pane's
			this.permissions.clear();
			this.forms.clear();
			this.model = undefined;
			this.lastStatus = undefined;
		}
		this.sessionId = sessionId;
		this.registered = false;
		const generation = ++this.generation;
		this.announcedAt = Date.now();
		// Poll even before Para Code answers: an unanswered announcement is repeated from the poll loop
		this.startPolling();
		this.loadLimits();
		const response = await this.hook('SessionStart', sessionId, { source: 'startup' });
		if (generation !== this.generation) {
			return;
		}
		// Para Code registers the session and answers `{ ok: false, reason: 'ignored event' }` (SessionStart changes no
		// status). A hook it refused (another reason) or did not take as this pane's own (`nested` under another agent,
		// `background`) registers nothing.
		const answer = record(response?.json);
		this.registered = response !== undefined && response.status >= 200 && response.status < 300
			&& (answer.ok === true || answer.reason === 'ignored event') && answer.nested !== true && answer.background !== true;
		// Para Code restarted (or the pane was announced again): show the model and usage it knew before the next request
		if (this.registered && this.lastStatus !== undefined) {
			await this.hook('OpenCodeStatus', sessionId, { opencode_status: this.lastStatus });
		}
	}

	async onEvent(event) {
		if (this.disposed) {
			return;
		}
		const type = text(event?.type);
		const data = record(event?.data);
		switch (type) {
			case 'session.inbox.enqueued': {
				const item = record(data.item);
				const root = await this.rootOf(data.sessionID);
				if (item.type !== 'user' || root === undefined || root !== data.sessionID) {
					return;
				}
				await this.adopt(root);
				await this.hook('UserPromptSubmit', root, { prompt: text(record(item.payload).text).slice(0, MAX_TEXT) });
				return;
			}
			case 'session.execution.started': {
				const root = await this.rootOf(data.sessionID);
				if (root !== undefined && root === data.sessionID && this.sessionId !== root) {
					await this.adopt(root);
				}
				return;
			}
			case 'session.step.started': {
				if (data.sessionID === this.sessionId && record(data.model).id !== undefined) {
					this.model = record(data.model);
				}
				return;
			}
			case 'session.step.ended': {
				if (data.sessionID !== this.sessionId || typeof data.assistantMessageID !== 'string') {
					return;
				}
				const tokens = record(data.tokens);
				const cache = record(tokens.cache);
				const model = this.model;
				const window = model !== undefined ? this.limits.get(`${text(model.providerID)}/${text(model.id)}`) : undefined;
				this.loadLimits();
				await this.reportStatus({
					...(model !== undefined ? { model: text(model.id), ...(model.variant ? { variant: text(model.variant) } : {}) } : {}),
					step: {
						id: data.assistantMessageID, at: typeof event.created === 'number' ? event.created : Date.now(),
						input: tokens.input, cacheRead: cache.read, cacheWrite: cache.write, ...(window !== undefined ? { window } : {}),
					},
				});
				return;
			}
			case 'session.compaction.ended': {
				if (data.sessionID === this.sessionId) {
					await this.hook('OpenCodeStatus', this.sessionId, { opencode_status: { compactedAt: typeof event.created === 'number' ? event.created : Date.now() } });
				}
				return;
			}
			case 'session.execution.succeeded':
			case 'session.execution.failed': {
				if (data.sessionID === this.sessionId) {
					await this.hook(type === 'session.execution.failed' ? 'StopFailure' : 'Stop', this.sessionId);
				}
				return;
			}
			// Stopped, not finished: Esc (`user`) or a declined permission or question (OpenCode interrupts the run itself, which
			// reports `shutdown`). Para Code shows the pane as idle with no completion notice, as for Claude Code's and Codex's
			// Interrupt hook. A run that timed out (`inactivity`) ended without the user, so it is reported as a failure.
			// `superseded` means a newer run took over and reports its own end, so it changes nothing here.
			case 'session.execution.interrupted': {
				if (data.sessionID !== this.sessionId || data.reason === 'superseded') {
					return;
				}
				if (data.reason === 'inactivity') {
					await this.hook('StopFailure', this.sessionId);
				} else {
					await this.hook('Interrupt', this.sessionId, typeof data.reason === 'string' ? { reason: data.reason } : {});
				}
				return;
			}
			case 'permission.asked': {
				const root = await this.rootOf(data.sessionID);
				if (root === undefined || root !== this.sessionId || typeof data.id !== 'string') {
					return;
				}
				this.permissions.set(data.id, data.sessionID);
				await this.hook('PermissionRequest', root, {
					tool_name: text(data.action) || 'permission',
					tool_input: permissionInput(data),
					opencode_request_id: data.id,
				});
				return;
			}
			case 'permission.replied': {
				const requestId = text(data.requestID);
				if (!this.permissions.delete(requestId) || this.sessionId === undefined) {
					return;
				}
				await this.hook(data.reply === 'reject' ? 'PermissionDenied' : 'PostToolUse', this.sessionId, { opencode_request_id: requestId });
				return;
			}
			case 'form.created': {
				const form = record(data.form);
				const root = await this.rootOf(form.sessionID);
				if (root === undefined || root !== this.sessionId || typeof form.id !== 'string' || record(form.metadata).kind !== 'question') {
					return;
				}
				this.forms.set(form.id, form);
				await this.hook('PreToolUse', root, { tool_name: 'AskUserQuestion', tool_input: questionInput(form), opencode_request_id: form.id });
				return;
			}
			case 'form.replied':
			case 'form.cancelled': {
				const id = text(data.id);
				if (!this.forms.delete(id) || this.sessionId === undefined) {
					return;
				}
				await this.hook('PostToolUse', this.sessionId, { tool_name: 'AskUserQuestion', opencode_request_id: id });
				return;
			}
			case 'location.shutdown':
				await this.end();
				return;
		}
	}

	/** The context limit of a model, from OpenCode's model list (looked up once per model). */
	/**
	 * Load the context limits of OpenCode's models in the background (once at a time; a failure is tried again on the
	 * next request). A request that ends before they arrive is reported without a limit; the event loop never waits.
	 */
	loadLimits() {
		if (this.limitsLoading !== undefined || this.limitsLoaded) {
			return;
		}
		this.limitsLoading = (async () => {
			try {
				const listed = await withTimeout(Promise.resolve(this.ctx.model?.list?.()), OPERATION_TIMEOUT_MS);
				const models = Array.isArray(listed) ? listed : Array.isArray(record(listed).data) ? record(listed).data : [];
				for (const item of models.map(record)) {
					const context = record(item.limit).context;
					if (typeof item.providerID === 'string' && typeof context === 'number' && Number.isFinite(context) && context > 0) {
						for (const id of [item.id, item.modelID]) {
							if (typeof id === 'string') {
								this.limits.set(`${item.providerID}/${id}`, context);
							}
						}
					}
				}
				this.limitsLoaded = true;
			} catch {
				// Try again on the next request
			} finally {
				this.limitsLoading = undefined;
			}
		})();
	}

	/** Send the model and request to Para Code, and keep them to send again after Para Code restarts. */
	async reportStatus(status) {
		this.lastStatus = status;
		await this.hook('OpenCodeStatus', this.sessionId, { opencode_status: status });
	}

	startPolling() {
		if (this.timer !== undefined || this.disposed) {
			return;
		}
		this.timer = setInterval(() => { void this.poll(); }, POLL_INTERVAL_MS);
		this.timer.unref?.();
	}

	async poll() {
		if (this.polling || this.sessionId === undefined) {
			return;
		}
		if (!this.registered) {
			// Para Code restarted (new port) or was not reachable: announce the session again now and then
			if (Date.now() - this.announcedAt >= REANNOUNCE_INTERVAL_MS) {
				this.polling = true;
				try { await this.adopt(this.sessionId); } catch { } finally { this.polling = false; }
			}
			return;
		}
		this.polling = true;
		const sessionId = this.sessionId;
		try {
			const query = `?session_id=${encodeURIComponent(sessionId)}&pid=${this.pid}`;
			const response = await this.transport(`/opencode-bridge/poll${query}`, { session_id: sessionId });
			if (response === undefined || response.status !== 200) {
				// Para Code is not reachable (it restarted on another port) or no longer knows this session: announce it again
				if (response === undefined || response.status === 403 || response.status === 404 || response.status === 409) {
					this.registered = false;
				}
				return;
			}
			const requests = Array.isArray(record(response.json).requests) ? record(response.json).requests : [];
			for (const request of requests) {
				const item = record(request);
				if (typeof item.id !== 'string' || item.sessionId !== sessionId) {
					continue;
				}
				let ok = false;
				let value;
				try {
					value = await withTimeout(this.perform(text(item.operation), record(item.input), sessionId), OPERATION_TIMEOUT_MS);
					ok = true;
				} catch {
					value = undefined;
				}
				await this.transport(`/opencode-bridge/result${query}`, { session_id: sessionId, id: item.id, ok, value }).catch(() => undefined);
			}
		} catch {
			// Try again on the next tick.
		} finally {
			this.polling = false;
		}
	}

	async perform(operation, input, sessionId) {
		switch (operation) {
			case 'sendMessage': {
				if (typeof input.text !== 'string' || input.text.length === 0) {
					return false;
				}
				await this.ctx.session.prompt({ sessionID: sessionId, text: input.text });
				return true;
			}
			case 'interrupt':
				await this.ctx.session.interrupt({ sessionID: sessionId });
				return true;
			case 'answerPermission': {
				const requestId = text(input.requestId);
				const owner = this.permissions.get(requestId);
				const decision = input.response === 'always' || input.response === 'reject' ? input.response : input.response === 'once' ? 'once' : undefined;
				if (owner === undefined || decision === undefined) {
					return false;
				}
				await this.ctx.permission.reply({ sessionID: owner, requestID: requestId, decision });
				return true;
			}
			case 'answerQuestion': {
				const form = this.forms.get(text(input.requestId));
				if (form === undefined || !Array.isArray(input.answers)) {
					return false;
				}
				await this.ctx.session.form.reply({ sessionID: form.sessionID, formID: form.id, answer: formAnswer(form, input.answers) });
				return true;
			}
			case 'listCommands': {
				const listed = await this.ctx.command.list();
				const commands = Array.isArray(listed) ? listed : Array.isArray(record(listed).data) ? record(listed).data : [];
				return commands.map(record).filter(command => typeof command.name === 'string').map(command => ({ name: command.name, description: text(command.description), source: 'built-in' }));
			}
			case 'readMessages': {
				const database = await this.openDatabase(this.dbPath);
				try {
					return readMessages(database, sessionId);
				} finally {
					database.close();
				}
			}
			default:
				throw new Error('unknown operation');
		}
	}

	async end() {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		if (this.timer !== undefined) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
		// TerminalExit, as compatible CLIs send at the end: Para Code clears the pane's status (SessionEnd would mark it done)
		if (this.sessionId !== undefined && this.registered) {
			await withTimeout(this.hook('TerminalExit', this.sessionId), END_TIMEOUT_MS).catch(() => undefined);
		}
	}
}

function withTimeout(promise, ms) {
	let timer;
	return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), ms); })]).finally(() => clearTimeout(timer));
}

/**
 * Posts to Para Code's local gateway. The port is read from the port file on every call: Para Code writes a new one
 * when it restarts, and a request to the old port must not carry the pane token to whoever listens there now.
 */
function httpTransport(portFile, token) {
	return async (path, body) => {
		const port = readPort(portFile);
		if (port === undefined) {
			return undefined;
		}
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
		try {
			const response = await fetch(`http://127.0.0.1:${port}${path}`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
				body: JSON.stringify(body),
				signal: controller.signal,
			});
			let json;
			try { json = await response.json(); } catch { json = undefined; }
			return { status: response.status, json };
		} catch {
			return undefined;
		} finally {
			clearTimeout(timer);
		}
	};
}

export default {
	id: 'para-code',
	setup: async ctx => {
		const token = process.env[PANE_TOKEN_ENV];
		const portFile = process.env[PORT_FILE_ENV];
		// Only the TUI's private server (`serve --stdio`, started by `--standalone`) belongs to this pane. A shared
		// background server (`serve --service`) started from this terminal serves other terminals too: stay silent there.
		if (!token || !portFile || !process.argv.includes('--stdio') || !Number.isInteger(process.ppid) || process.ppid < 2) {
			return;
		}
		const bridge = new ParaCodeOpenCodeBridge(ctx, {
			transport: httpTransport(portFile, token),
			// The hook names the TUI (this server's parent): Para Code checks that it runs in the pane.
			pid: process.ppid,
			dbPath: openCodeDatabasePath(process.env, ctx.app?.channel),
			cwd: text(ctx.location?.directory) || process.cwd(),
			openDatabase: async path => {
				const { Database } = await import('bun:sqlite');
				return new Database(path, { readonly: true });
			},
		});
		let stopped = false;
		void (async () => {
			try {
				for await (const event of ctx.event.subscribe()) {
					if (stopped) {
						break;
					}
					try { await bridge.onEvent(event); } catch { }
				}
			} catch {
				// The event stream ended (the server is shutting down).
			}
		})();
		return async () => {
			stopped = true;
			await bridge.end().catch(() => undefined);
		};
	},
};
