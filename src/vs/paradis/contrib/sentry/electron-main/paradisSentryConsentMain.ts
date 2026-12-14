/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { TELEMETRY_CRASH_REPORTER_SETTING_ID, TELEMETRY_OLD_SETTING_ID, TELEMETRY_SETTING_ID } from '../../../../platform/telemetry/common/telemetry.js';
import { getTelemetryLevel } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { paradisSentryLevelFromTelemetryLevel } from '../common/paradisSentryEnvelope.js';
import { setParadisSentryLevel } from './paradisSentryMain.js';

/**
 * Hands `telemetry.telemetryLevel` to the Sentry gate now and on every change, so turning telemetry
 * off stops sending at once instead of from the next startup (upstream's crash reporter only follows
 * the setting through argv.json, one startup late). Uses upstream's `getTelemetryLevel`, which also
 * honours the older `telemetry.enableTelemetry` / `telemetry.enableCrashReporter` switches.
 */
export function paradisRegisterSentryConsent(configurationService: IConfigurationService, disableTelemetry: boolean, disposables: DisposableStore): void {
	// `--disable-telemetry` turns everything off for this run, whatever the setting says.
	const apply = () => setParadisSentryLevel(disableTelemetry ? 'off' : paradisSentryLevelFromTelemetryLevel(getTelemetryLevel(configurationService)));
	apply();
	disposables.add(configurationService.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration(TELEMETRY_SETTING_ID) || event.affectsConfiguration(TELEMETRY_CRASH_REPORTER_SETTING_ID) || event.affectsConfiguration(TELEMETRY_OLD_SETTING_ID)) {
			apply();
		}
	}));
}
