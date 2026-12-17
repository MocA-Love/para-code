/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PARADIS_PREFETCH_NO_SPARE_RENDERER_FEATURE, paradisWithExtensionSafeSpareRenderer } from '../../common/paradisExtensionSpareRenderer.js';

suite('ParadisExtensionSpareRenderer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('appends the prefetch flag once and leaves a feature the user set alone', () => {
		// mainImpl.ts の組み立ては、利用者の指定が空のとき末尾がカンマで終わる
		const runtime = 'NetAdapterMaxBufSizeFeature:NetAdapterMaxBufSize/8192,EarlyEstablishGpuChannel,';
		assert.deepStrictEqual({
			flag: PARADIS_PREFETCH_NO_SPARE_RENDERER_FEATURE,
			trailingComma: paradisWithExtensionSafeSpareRenderer(runtime, ''),
			withUserFeature: paradisWithExtensionSafeSpareRenderer('A,B', undefined),
			empty: paradisWithExtensionSafeSpareRenderer('', undefined),
			userEnabled: paradisWithExtensionSafeSpareRenderer('A,PrefetchUseContentRefactor:start_spare_renderer/true', ''),
			userDisabled: paradisWithExtensionSafeSpareRenderer('A', 'X,PrefetchUseContentRefactor'),
			userTrial: paradisWithExtensionSafeSpareRenderer('A,*PrefetchUseContentRefactor<Study', ''),
			similarName: paradisWithExtensionSafeSpareRenderer('PrefetchUseContentRefactorV2', ''),
		}, {
			flag: 'PrefetchUseContentRefactor:start_spare_renderer/false',
			trailingComma: 'NetAdapterMaxBufSizeFeature:NetAdapterMaxBufSize/8192,EarlyEstablishGpuChannel,PrefetchUseContentRefactor:start_spare_renderer/false',
			withUserFeature: 'A,B,PrefetchUseContentRefactor:start_spare_renderer/false',
			empty: 'PrefetchUseContentRefactor:start_spare_renderer/false',
			userEnabled: 'A,PrefetchUseContentRefactor:start_spare_renderer/true',
			userDisabled: 'A',
			userTrial: 'A,*PrefetchUseContentRefactor<Study',
			similarName: 'PrefetchUseContentRefactorV2,PrefetchUseContentRefactor:start_spare_renderer/false',
		});
	});
});
