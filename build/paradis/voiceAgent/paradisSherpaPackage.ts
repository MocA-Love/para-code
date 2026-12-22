/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// The voice agent's wake word uses sherpa-onnx-node, whose native addon (and the onnxruntime and sherpa-onnx dylibs it
// loads) lives in a platform package (sherpa-onnx-darwin-arm64 / -x64). pnpm only installs the package of the machine
// that runs the install, so a cross-architecture macOS build materializes the target's package first, the same way
// build/lib/osProxyResolver.ts does for @vscode/os-proxy-resolver. Only macOS ships the wake word.

import * as path from 'path';
import { ensureNpmPackage, type EnsureNpmPackageOptions } from '../../lib/npmPackage.ts';

const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win-x64', 'win-arm64', 'win-ia32'];

function target(platform: string, arch: string): string | undefined {
	return platform === 'darwin' && (arch === 'arm64' || arch === 'x64') ? `darwin-${arch}` : undefined;
}

export function getParadisSherpaPlatformFiles(platform: string, arch: string, nodeModulesRoot = 'node_modules'): string[] {
	const name = target(platform, arch);
	// gulp.src throws "Invalid glob argument" on an empty list, so targets without a package (Linux, Windows) get a glob that matches nothing.
	return [path.posix.join(nodeModulesRoot, `sherpa-onnx-${name ?? 'none'}`, '**')];
}

/** Drops the platform packages of other targets (and all of them off macOS). */
export function getParadisSherpaExcludeFilter(platform: string, arch: string): string[] {
	const name = target(platform, arch);
	return ['**', ...PLATFORMS.filter(candidate => candidate !== name).map(candidate => `!**/node_modules/sherpa-onnx-${candidate}/**`)];
}

export function ensureParadisSherpaPlatformPackage(platform: string, arch: string, nodeModulesRoot = 'node_modules', options: EnsureNpmPackageOptions = {}): void {
	const name = target(platform, arch);
	if (name) {
		ensureNpmPackage(`sherpa-onnx-${name}`, nodeModulesRoot, options);
	}
}
