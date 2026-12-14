/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisFilterSentryEnvelope } from '../../common/paradisSentryEnvelope.js';
import { ParadisSentryRecordLog, paradisFormatSentryRecord } from '../../common/paradisSentryRecordLog.js';

suite('ParadisSentryRecordLog', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps the newest decisions, with what was sent after redaction and binary payloads as sizes', () => {
		const log = new ParadisSentryRecordLog(2);
		const sent = paradisFilterSentryEnvelope([{}, [[{ type: 'event' }, { platform: 'native', message: 'at /Users/alice/a.ts' }], [{ type: 'attachment', attachment_type: 'event.minidump' }, new Uint8Array(4)]]], 'crash');
		log.add({ time: 0, outcome: 'sent', level: 'crash', decision: sent });
		log.add({ time: 1000, outcome: 'blocked', level: 'off', decision: paradisFilterSentryEnvelope([{}, [[{ type: 'event' }, {}]]], 'off') });
		log.add({ time: 2000, outcome: 'blocked', level: 'crash', decision: paradisFilterSentryEnvelope([{}, [[{ type: 'transaction' }, {}]]], 'crash') });
		assert.deepStrictEqual(log.list(), [
			{ time: '1970-01-01T00:00:02.000Z', outcome: 'blocked', level: 'crash', dropped: [{ type: 'transaction', reason: 'level' }] },
			{ time: '1970-01-01T00:00:01.000Z', outcome: 'blocked', level: 'off', dropped: [{ type: 'event', reason: 'level' }] },
		]);
		const fresh = new ParadisSentryRecordLog();
		fresh.add({ time: 0, outcome: 'sent', level: 'crash', decision: sent });
		assert.deepStrictEqual(fresh.list()[0].envelope?.items.map(item => item.payload), [{ platform: 'native', message: 'at ~/a.ts' }, { binary: true, bytes: 4 }]);
	});

	test('formats the snapshot as commented JSON', () => {
		assert.strictEqual(paradisFormatSentryRecord({ state: 'ready', level: 'all', entries: [] }, ['a', 'b']), '// a\n// b\n{\n\t"state": "ready",\n\t"level": "all",\n\t"entries": []\n}\n');
	});
});
