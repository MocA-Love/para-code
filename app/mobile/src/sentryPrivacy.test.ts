// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, it } from 'vitest';
import { isMobileSimulatorEvent, sanitizeMobileSentryEvent, sanitizeMobileSentryText } from './sentryPrivacy.js';

describe('mobile Sentry privacy', () => {
	it('redacts pairing tokens, user paths, and URL parameters', () => {
		const value = sanitizeMobileSentryText(
			'Bearer pair-secret /Users/alice/workspace/file.ts wss://127.0.0.1:9999/socket?token=pair-secret#state',
		);

		expect(value).not.toContain('pair-secret');
		expect(value).not.toContain('alice');
		expect(value).not.toContain('?token=');
		expect(value).not.toContain('#state');
		expect(value).toContain('Bearer [Filtered]');
	});

	it('uses the same rules as the PC: e-mail, IP, paths outside the home, repository URLs', () => {
		expect([
			'mail alice@example.test',
			'connect 192.168.1.20:8443 failed',
			'open /Volumes/Work/acme/plan.md',
			'GET https://api.github.com/repos/acme/secret/pulls',
		].map(sanitizeMobileSentryText)).toEqual([
			'mail [email]',
			'connect [ip]:8443 failed',
			'open [path]/plan.md',
			'GET https://api.github.com/…',
		]);
	});

	it('removes user, request, unsafe extras, the device name and foreign span attributes while retaining Para diagnostic tags', () => {
		const event = sanitizeMobileSentryEvent({
			message: 'relay failed with token=secret',
			user: { id: 'device-id' },
			request: { url: 'wss://relay.test/?token=secret' },
			tags: { 'para.scope': 'owned', 'para.feature': 'mobile-relay', unsafe: 'secret=secret' },
			extra: { prompt: 'private prompt', safe_count: 2 },
			contexts: {
				device: { name: 'Alice\'s iPhone', model: 'iPhone16,1', simulator: false },
				trace: { trace_id: 't', data: { 'url.full': 'https://relay.test/device/abc', safe_ms: 4 } },
			},
			exception: {
				values: [{
					value: 'failed at /Users/alice/private.ts',
					stacktrace: { frames: [{ filename: '/Users/alice/private.ts' }] },
				}],
			},
			threads: {
				values: [{
					stacktrace: { frames: [{ abs_path: '/Users/alice/native.ts' }] },
				}],
			},
		});

		// Only an empty geo is sent, so that Sentry does not fill in the city of the connection's IP.
		expect(event.user).toEqual({ geo: {} });
		expect(event.request).toBeUndefined();
		expect(event.extra).toEqual({ safe_count: 2 });
		expect(event.tags?.['para.feature']).toBe('mobile-relay');
		expect(event.tags?.unsafe).toBe('secret=[Filtered]');
		expect(event.contexts).toEqual({ device: { model: 'iPhone16,1', simulator: false }, trace: { trace_id: 't', data: { safe_ms: 4 } } });
		expect(event.exception?.values?.[0]?.stacktrace?.frames?.[0]?.filename).not.toContain('alice');
		expect(event.threads?.values?.[0]?.stacktrace?.frames?.[0]?.abs_path).not.toContain('alice');
	});

	it('recognises events from a simulator', () => {
		expect([
			isMobileSimulatorEvent({ contexts: { device: { simulator: true } } }),
			isMobileSimulatorEvent({ contexts: { device: { simulator: false } } }),
			isMobileSimulatorEvent({}),
		]).toEqual([true, false, false]);
	});
});
