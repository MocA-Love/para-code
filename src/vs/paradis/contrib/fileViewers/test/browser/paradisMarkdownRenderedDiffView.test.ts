/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) - not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisMarkdownRenderedDiffView } from '../../browser/paradisMarkdownRenderedDiffView.js';

suite('ParadisMarkdownRenderedDiffView working tree', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function workingTree(folder: string, resource: string): string {
		const view = Object.assign(Object.create(ParadisMarkdownRenderedDiffView.prototype) as object, {
			_workspaceContextService: { getWorkspace: () => ({ folders: [{ uri: URI.parse(folder) }] }) },
		});
		const workingTreeResource = Reflect.get(view, 'workingTreeResource') as (resource: URI) => URI;
		return workingTreeResource.call(view, URI.parse(resource)).toString();
	}

	test('a git version is mapped to the working tree on the machine of the workspace, also outside its folders', () => {
		const remote = 'vscode-remote://ssh-remote%2Bhost/home/u/repo/docs';
		assert.deepStrictEqual([
			workingTree(remote, 'git:/home/u/repo/docs/a.md?x'),
			workingTree(remote, 'git:/home/u/repo/README.md?x'),
			workingTree('file:///home/u/repo/docs', 'git:/home/u/repo/README.md?x'),
		], [
			'vscode-remote://ssh-remote%2Bhost/home/u/repo/docs/a.md',
			'vscode-remote://ssh-remote%2Bhost/home/u/repo/README.md',
			'file:///home/u/repo/README.md',
		]);
	});
});
