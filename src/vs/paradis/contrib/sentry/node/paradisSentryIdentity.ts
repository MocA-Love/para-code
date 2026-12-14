/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { homedir, hostname, userInfo } from 'os';
import { configureParadisSentryIdentityLiterals } from '../common/paradisSentryCommon.js';

/**
 * Registers this machine's home directory, user name and host name with the Sentry text sanitizer, so
 * they are redacted wherever they appear in what is sent (see `configureParadisSentryIdentityLiterals`).
 */
export function configureParadisSentryIdentityFromOs(env: Readonly<Record<string, string | undefined>>): void {
	let userName: string | undefined;
	try {
		userName = userInfo().username;
	} catch {
		userName = env.USER ?? env.USERNAME;
	}
	configureParadisSentryIdentityLiterals({ homes: [homedir(), env.HOME, env.USERPROFILE], userNames: [userName, env.USER, env.USERNAME], hostNames: [hostname()] });
}
