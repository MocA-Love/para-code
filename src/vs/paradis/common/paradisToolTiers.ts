/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Para Code の MCP の道具（para CLI も同じ一覧）を、危なさで段に分けた表。人が自分で頼む経路（音声エージェント・
// Bot の操作）が、段ごとに確かめ方を変えるために使う。道具の一覧そのものは持たない（MCP の tools/list のまま）。
//
// 段は外の CLI の設計（T1 読む・T2a 操作・T2b エージェントに頼む・T3 人だけ）と同じ分け方にし、取り返せない操作
// （消す・閉じる）と、人が頼む経路では使わない道具を分けて持つ。設定（「エージェントに許すこと」など）が断るものは、
// 段に関係なく断る（この表は「通してよいか」ではなく「どう確かめるか」を決める）。
//
// 表に無い道具（後から足された道具など）は、MCP の注釈（readOnlyHint・destructiveHint）を見て、それも無ければ
// 一番慎重な「人だけ」にする。表の載せ忘れは src/vs/paradis/test/node/paradisToolTiers.test.ts が見張る。

/**
 * 道具の段。
 * - `read`: 読むだけ（外の CLI の T1）
 * - `act`: Para Code の中で完結する操作（T2a）。作る・送る・開く・切り替える
 * - `delegate`: エージェントに仕事を頼む（T2b）。頼まれたエージェントは利用者の既定の権限で動く
 * - `human`: 人だけ（T3）。利用者の権限でコマンドが走る・利用者の画面や認証の値を扱う
 * - `delete`: 取り返せない（消す・閉じる）。人が頼む経路でも、画面の確認を通す
 * - `never`: 人が頼む経路では使わない（Bot・ボードのペインの中だけの道具、人へ聞く道具など）
 */
export type ParadisToolTier = 'read' | 'act' | 'delegate' | 'human' | 'delete' | 'never';

export const PARADIS_TOOL_TIERS: readonly ParadisToolTier[] = ['read', 'act', 'delegate', 'human', 'delete', 'never'];

/** 道具の名前 → 段。名前は MCP の道具の名前（para CLI では `para <分野> <名前>`）。 */
export const PARADIS_TOOL_TIER_TABLE: Readonly<Record<string, ParadisToolTier>> = Object.freeze({
	// read
	capture_screenshot: 'read',
	close_heapsnapshot: 'read',
	compare_heapsnapshots: 'read',
	computer_get_app_state: 'read',
	computer_list_apps: 'read',
	computer_list_windows: 'read',
	computer_status: 'read',
	get_console_message: 'read',
	get_heapsnapshot_class_nodes: 'read',
	get_heapsnapshot_details: 'read',
	get_heapsnapshot_dominators: 'read',
	get_heapsnapshot_duplicate_strings: 'read',
	get_heapsnapshot_edges: 'read',
	get_heapsnapshot_retainers: 'read',
	get_heapsnapshot_retaining_paths: 'read',
	get_heapsnapshot_summary: 'read',
	get_network_request: 'read',
	get_page_network_overrides: 'read',
	get_process_snapshot: 'read',
	get_session_health: 'read',
	get_shared_page: 'read',
	get_tab_id: 'read',
	get_text: 'read',
	highlight_element: 'read',
	inspect_element: 'read',
	lighthouse_audit: 'read',
	list_3p_developer_tools: 'read',
	// 音声エージェントが読む、エージェントの承認・質問の待ち（voiceAgent/common/paradisVoiceAgentAskTools.ts）
	list_agent_requests: 'read',
	list_agent_sessions: 'read',
	list_bookmarks: 'read',
	list_bots: 'read',
	list_browser_profiles: 'read',
	list_browser_tabs: 'read',
	list_console_messages: 'read',
	list_docs: 'read',
	list_extensions: 'read',
	list_init_scripts: 'read',
	list_network_requests: 'read',
	list_pages: 'read',
	list_port_forwards: 'read',
	list_recipes: 'read',
	list_site_notes: 'read',
	list_space_notes: 'read',
	list_spaces: 'read',
	list_terminals: 'read',
	list_viewports: 'read',
	// 音声エージェントの見張りの一覧（Para Code の中だけで動く道具。voiceAgent/common/paradisVoiceAgentWatchTools.ts）
	list_watches: 'read',
	list_webmcp_tools: 'read',
	mobile_get_attached_device: 'read',
	mobile_list_devices: 'read',
	mobile_read_log: 'read',
	mobile_screenshot: 'read',
	mobile_ui_find: 'read',
	mobile_ui_snapshot: 'read',
	performance_analyze_insight: 'read',
	preview_file: 'read',
	read_agent_history: 'read',
	read_doc_comments: 'read',
	read_download: 'read',
	read_para_code_guide: 'read',
	read_space_note: 'read',
	read_terminal: 'read',
	take_screenshot: 'read',
	take_snapshot: 'read',
	wait_for: 'read',
	wait_for_terminal: 'read',
	wait_until: 'read',
	// act
	add_init_script: 'act',
	add_repository_space: 'act',
	add_space_note_task: 'act',
	adopt_doc: 'act',
	// 音声エージェントの見張りを外す（知らせるだけなので取り返しがつく）
	cancel_watch: 'act',
	check_space_note_task: 'act',
	click: 'act',
	click_at: 'act',
	click_by: 'act',
	close_browser_tab: 'act',
	create_bot: 'act',
	create_browser_profile: 'act',
	create_scheduled_run: 'act',
	create_space: 'act',
	create_space_section: 'act',
	download_by_click: 'act',
	drag: 'act',
	edit_bookmarks: 'act',
	emulate: 'act',
	fill: 'act',
	fill_by: 'act',
	fill_form: 'act',
	forward_port: 'act',
	handle_dialog: 'act',
	hover: 'act',
	mobile_fold: 'act',
	mobile_gesture: 'act',
	mobile_launch_app: 'act',
	mobile_press_button: 'act',
	mobile_release_device: 'act',
	mobile_request_device: 'act',
	mobile_rotate: 'act',
	mobile_swipe: 'act',
	mobile_tap: 'act',
	mobile_type_text: 'act',
	mobile_ui_tap: 'act',
	mouse_action: 'act',
	move_space_to_section: 'act',
	navigate_page: 'act',
	open_browser_profile: 'act',
	open_browser_tab: 'act',
	performance_start_trace: 'act',
	performance_stop_trace: 'act',
	press_key: 'act',
	reattach_browser_tab: 'act',
	reforward_port: 'act',
	reload_extension: 'act',
	// 音声エージェントの「〇分後に教えて」
	remind_me: 'act',
	reply_doc_comment: 'act',
	request_browser_page: 'act',
	run_recipe: 'act',
	run_steps: 'act',
	save_page_as_pdf: 'act',
	save_recipe: 'act',
	schedule_bot_task: 'act',
	screencast_start: 'act',
	screencast_stop: 'act',
	scroll_to: 'act',
	select_browser_tab: 'act',
	select_page: 'act',
	set_cursor_label: 'act',
	set_viewport: 'act',
	start_bot: 'act',
	stop_bot: 'act',
	stop_port_forward: 'act',
	switch_browser_profile: 'act',
	take_heapsnapshot: 'act',
	trigger_extension_action: 'act',
	type_text: 'act',
	update_bot: 'act',
	update_space_section: 'act',
	upload_file: 'act',
	upload_file_to_drop_zone: 'act',
	// 音声エージェントの「終わったら教えて」
	watch_terminal: 'act',
	write_site_note: 'act',
	write_space_note: 'act',
	// delegate
	launch_agent: 'delegate',
	send_terminal_input: 'delegate',
	send_terminal_key: 'delegate',
	// human
	// 音声エージェントがエージェントの承認・質問に答える（窓の「許可」か、押しながらの「はい」だけで行う）
	answer_agent_request: 'human',
	computer_activate_app: 'human',
	computer_click: 'human',
	computer_drag: 'human',
	computer_hotkey: 'human',
	computer_paste_text: 'human',
	computer_press_key: 'human',
	computer_scroll: 'human',
	computer_set_value: 'human',
	computer_type_text: 'human',
	create_terminal: 'human',
	execute_3p_developer_tool: 'human',
	evaluate_script: 'human',
	execute_webmcp_tool: 'human',
	handle_permission_request: 'human',
	install_extension: 'human',
	mobile_grant_permission: 'human',
	mobile_install_app: 'human',
	set_extra_http_headers: 'human',
	set_http_credentials: 'human',
	set_request_rules: 'human',
	// delete
	clean_up_port_forwards: 'delete',
	close_terminal: 'delete',
	delete_browser_profile: 'delete',
	delete_recipe: 'delete',
	delete_site_note: 'delete',
	delete_space_note_task: 'delete',
	remove_bot: 'delete',
	remove_init_script: 'delete',
	remove_space: 'delete',
	remove_space_section: 'delete',
	uninstall_extension: 'delete',
	// never
	ask_human: 'never',
	board_ask_human: 'never',
	board_complete_step: 'never',
	bot_ask: 'never',
	bot_board_add_task: 'never',
	bot_github_news: 'never',
	bot_inbox: 'never',
	bot_item_add: 'never',
	bot_item_list: 'never',
	bot_item_show: 'never',
	bot_item_update: 'never',
	bot_memory_tidy_read: 'never',
	bot_memory_tidy_write: 'never',
	bot_schedule_once: 'never',
	bot_suggest: 'never',
	bot_tell: 'never',
	close_page: 'never',
	get_cdp_endpoint: 'never',
	new_page: 'never',
	resize_page: 'never',
});

/** MCP の道具の注釈のうち、段を決めるのに使うもの。 */
export interface IParadisToolTierAnnotations {
	readonly readOnlyHint?: boolean;
	readonly destructiveHint?: boolean;
}

/** 道具の段。表に無ければ注釈から決め、それも無ければ `human`（一番慎重な確かめ方）にする。 */
export function paradisToolTier(name: string, annotations?: IParadisToolTierAnnotations): ParadisToolTier {
	const listed = Object.prototype.hasOwnProperty.call(PARADIS_TOOL_TIER_TABLE, name) ? PARADIS_TOOL_TIER_TABLE[name] : undefined;
	if (listed !== undefined) {
		return listed;
	}
	if (annotations?.destructiveHint === true) {
		return 'delete';
	}
	if (annotations?.readOnlyHint === true) {
		return 'read';
	}
	return 'human';
}

/**
 * 人が声などで頼んだときの確かめ方。
 * - `none`: 確かめずに行い、結果を伝える
 * - `restate`: 中身を復唱し、「送って」（または画面のボタン）で行う
 * - `holdKey`: 中身を読み上げ、話しかけるキーを押しながら「許可」と言ったとき（または画面のボタン）だけ行う
 * - `screen`: 声では行わず、画面に今の確認ダイアログを出す
 * - `refuse`: 行わない
 */
export type ParadisToolConfirmation = 'none' | 'restate' | 'holdKey' | 'screen' | 'refuse';

export function paradisToolConfirmation(tier: ParadisToolTier): ParadisToolConfirmation {
	switch (tier) {
		case 'read': return 'none';
		case 'act':
		case 'delegate': return 'restate';
		case 'human': return 'holdKey';
		case 'delete': return 'screen';
		case 'never': return 'refuse';
	}
}

/**
 * ターミナルへ送る道具で、送り先がシェル（エージェントでない）で Enter を押すものは、コマンドの実行になるので
 * `human` に上げる（外の CLI の T3 と同じ）。それ以外は表の段のまま。
 */
export function paradisTerminalSendTier(name: string, target: { readonly agent: boolean; readonly pressesEnter: boolean }): ParadisToolTier {
	const tier = paradisToolTier(name);
	if ((name === 'send_terminal_input' || name === 'send_terminal_key') && !target.agent && target.pressesEnter) {
		return 'human';
	}
	return tier;
}
