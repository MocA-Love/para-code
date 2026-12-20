/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * sherpa-onnx-node ships no type declarations. The voice agent's wake word listener
 * (src/vs/paradis/contrib/voiceAgent/node/paradisVoiceAgentWakeListener.ts) describes the
 * part it uses itself, so the module is declared without types here.
 */
declare module 'sherpa-onnx-node' {
	const sherpa: unknown;
	export default sherpa;
}
