/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Since 1.149 the workbench's GitHub service keeps the session's pull request current (keepSessionPullRequestCurrent),
// and the workbench cannot import vs/sessions, so the implementation lives in vs/paradis/contrib/githubPolling.
export * from '../../../../paradis/contrib/githubPolling/browser/sessionGithubReviewThreadsRefresh.js';
