/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// スマホの一覧へ、PC の「スペース」の一覧のセクションを載せる（Q700、capability `state.sections.v1`）。
//
// 台帳をまるごと送らず、State の項目ごとに所属するセクションの名前を埋める。
// - リポジトリの項目: プロジェクトのセクション（Q601）の id・名前・色（hex）
// - ワークツリーの項目: スペースのセクション（Q683）の id・名前
// 順は送らない（項目を PC の一覧と同じ順に並べて送るので、届いた順がセクション順になる）。開閉はスマホだけで持つ。
// 項目の中に置くので、共有プロセスの合流（窓ごとに項目を広げる）にもアプリの部分 State の合流にも手を入れずに済む。

import { Event } from '../../../../base/common/event.js';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { IParadisSpaceSection } from '../../workspaceSwitch/common/paradisSpaceSections.js';
import { IParadisWorkspaceSections, paradisSectionOf } from '../../workspaceSwitch/common/paradisWorkspaceSections.js';
import { paradisWorkspaceColorHex } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';

/** State のリポジトリの項目に付けるプロジェクトのセクション。 */
export interface IParadisMobileProjectSection {
	readonly id: string;
	readonly name: string;
	/** `#rrggbb`。PC で色を付けていなければ無い。 */
	readonly color?: string;
}

/** State のワークツリーの項目に付けるスペースのセクション。 */
export interface IParadisMobileSpaceSection {
	readonly id: string;
	readonly name: string;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * PC の色（PARADIS_WORKSPACE_COLORS のパレット id）を、スマホが描ける `#rrggbb` にする。
 * id のまま送ると、アプリは React Native の色名として描き、`slate` のように色名に無いものは色が出ず、
 * `indigo` や `purple` は PC と違う色になる。既に hex ならそのまま返し、知らない値は送らない。
 */
export function paradisMobileWorkspaceColor(color: string | undefined): string | undefined {
	if (color === undefined || color.length === 0) {
		return undefined;
	}
	return paradisWorkspaceColorHex(color) ?? (HEX_COLOR.test(color) ? color.toLowerCase() : undefined);
}

/** リポジトリが入っているプロジェクトのセクション。未分類なら undefined。 */
export function paradisMobileProjectSectionOf(state: IParadisWorkspaceSections, repositoryId: string): IParadisMobileProjectSection | undefined {
	const sectionId = paradisSectionOf(state, repositoryId);
	const section = sectionId === undefined ? undefined : state.sections.find(candidate => candidate.id === sectionId);
	if (section === undefined) {
		return undefined;
	}
	const color = paradisMobileWorkspaceColor(section.color);
	return color === undefined ? { id: section.id, name: section.name } : { id: section.id, name: section.name, color };
}

/** スペースが入っているスペースのセクション。セクションなし・local なら undefined。 */
export function paradisMobileSpaceSectionOf(sections: readonly IParadisSpaceSection[], sectionId: string | undefined): IParadisMobileSpaceSection | undefined {
	const section = sectionId === undefined ? undefined : sections.find(candidate => candidate.id === sectionId);
	return section === undefined ? undefined : { id: section.id, name: section.name };
}

/**
 * 2 つのセクションのサービスのどちらかが変わったら知らせる。名前・色・割り当てだけの変更は並び（リポジトリ・ワークツリーの
 * 一覧の変化）を伴わないので、State を送り直すにはこれが要る。開閉だけの変更でも呼ばれるが、State は変わらないので
 * 送る側が同じ中身を送らずに済ませる。
 */
export function paradisOnDidChangeMobileSections(services: { readonly workspaceSections: { readonly onDidChange: Event<void> }; readonly spaceSections: { readonly onDidChange: Event<void> } }, listener: () => void): IDisposable {
	const store = new DisposableStore();
	store.add(services.workspaceSections.onDidChange(listener));
	store.add(services.spaceSections.onDidChange(listener));
	return store;
}
