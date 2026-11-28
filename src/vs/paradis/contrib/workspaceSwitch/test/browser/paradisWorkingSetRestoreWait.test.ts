/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisWaitForRestoredEditor } from '../../browser/paradisWorkingSetRestoreWait.js';

suite('paradisWaitForRestoredEditor (applyWorkingSet of a space switch)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a space switch waits for the restored editor only up to the limit; other callers wait as upstream does', async () => {
		const settled = (promise: Promise<void>) => {
			let done = false;
			promise.then(() => done = true);
			return () => done;
		};
		const neverLoads = new DeferredPromise<void>();
		const loadsSoon = new DeferredPromise<void>();
		const spaceSwitch = settled(paradisWaitForRestoredEditor(neverLoads.p, { preserveAuxiliaryWindows: true }, 20));
		const fastSwitch = settled(paradisWaitForRestoredEditor(loadsSoon.p, { preserveAuxiliaryWindows: true }, 10_000));
		const otherCaller = settled(paradisWaitForRestoredEditor(neverLoads.p, { preserveAuxiliaryWindows: false }, 20));
		const noOptions = settled(paradisWaitForRestoredEditor(neverLoads.p, undefined, 20));
		loadsSoon.complete();
		await timeout(60);
		assert.deepStrictEqual({ spaceSwitch: spaceSwitch(), fastSwitch: fastSwitch(), otherCaller: otherCaller(), noOptions: noOptions() }, { spaceSwitch: true, fastSwitch: true, otherCaller: false, noOptions: false });
		neverLoads.complete();
	});
});
