/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisSentryProcessEnvironment, isParadisSentryDevelopmentBuild, isParadisSentryTaggedRelease, paradisSentryCaptureFile, paradisSentryEnvironment, paradisSentryRelease } from '../../common/paradisSentryConfiguration.js';

suite('paradisSentryRelease', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reports the release stamped at package time and falls back to version and commit without it', () => {
		assert.deepStrictEqual([
			paradisSentryRelease('1.139.1', 'abc123', 'para-code@1.139.1.148+abc123'),
			paradisSentryRelease('1.139.1', 'abc123', ' para-code@1.139.1.148-beta.1+abc123 '),
			paradisSentryRelease('1.139.1', 'abc123', ''),
			paradisSentryRelease('1.139.1', 'abc123', undefined),
			paradisSentryRelease('1.139.1', undefined, undefined),
		], [
			'para-code@1.139.1.148+abc123',
			'para-code@1.139.1.148-beta.1+abc123',
			'para-code@1.139.1+abc123',
			'para-code@1.139.1+abc123',
			'para-code@1.139.1',
		]);
	});
});

suite('paradisSentryEnvironment', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('skips builds run out of sources and files CI smoke tests of the packaged build under local', () => {
		const cases: IParadisSentryProcessEnvironment[] = [
			{},
			{ VSCODE_DEV: '1' },
			{ VSCODE_DEV: '1', CI: 'true' },
			{ VSCODE_DEV: '' },
			{ CI: 'true' },
			{ GITHUB_ACTIONS: 'true' },
			{ CI: 'false' },
			{ CI: '0', GITHUB_ACTIONS: '' },
		];
		assert.deepStrictEqual(cases.map(env => ({
			skipped: isParadisSentryDevelopmentBuild(env),
			environment: paradisSentryEnvironment(env),
		})), [
			{ skipped: false, environment: 'production' },
			{ skipped: true, environment: 'local' },
			{ skipped: true, environment: 'local' },
			{ skipped: false, environment: 'production' },
			{ skipped: false, environment: 'local' },
			{ skipped: false, environment: 'local' },
			{ skipped: false, environment: 'production' },
			{ skipped: false, environment: 'production' },
		]);
	});
});

suite('isParadisSentryTaggedRelease', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reports only builds made from a release tag', () => {
		const releases = [
			'para-code@1.139.1.148+0123456789abcdef0123456789abcdef01234567',
			'para-code@1.139.1.148-beta.2+0123abc',
			'para-code@1.139.1.148',
			'para-code@1.139.1+0123abc',
			'para-code@1.139.1',
			'',
			undefined,
			'para-code@1.139.1.148+abc; other',
		];
		assert.deepStrictEqual(releases.map(isParadisSentryTaggedRelease), [true, true, true, false, false, false, false, false]);
	});

	test('reads the capture file only when it names one', () => {
		assert.deepStrictEqual([
			paradisSentryCaptureFile({}),
			paradisSentryCaptureFile({ PARA_CODE_SENTRY_CAPTURE_FILE: '  ' }),
			paradisSentryCaptureFile({ PARA_CODE_SENTRY_CAPTURE_FILE: '/tmp/x.jsonl' }),
		], [undefined, undefined, '/tmp/x.jsonl']);
	});
});
