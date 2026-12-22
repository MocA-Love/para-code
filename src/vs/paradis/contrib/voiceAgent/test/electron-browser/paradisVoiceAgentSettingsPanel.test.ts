/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { AppResourcePath, FileAccess } from '../../../../../base/common/network.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IParadisDialogService } from '../../../confirmDialog/browser/paradisDialogService.js';
import { IParadisAivisSettings, IParadisNotificationsSettingsService } from '../../../notifications/browser/paradisNotificationsSettings.js';
import { IParadisVoiceAgentKeysService } from '../../browser/paradisVoiceAgentKeys.js';
import { IParadisVoiceAgentVoiceService } from '../../browser/paradisVoiceAgentVoice.js';
import { IParadisVoiceAgentWakeService } from '../../browser/paradisVoiceAgentWake.js';
import { ParadisVoiceAgentKeyProvider, ParadisVoiceAgentKeyVerdict } from '../../common/paradisVoiceAgent.js';
import { ParadisVoiceAgentSettingsPanel } from '../../electron-browser/paradisVoiceAgentSettingsPanel.js';

// 「音声エージェント」の節を実物の CSS で組み、出し分け（試験の機能のオン・オフ、作りで要るキー）と寸法を確かめる。
const STYLESHEETS: AppResourcePath[] = [
	'vs/paradis/browser/media/paradisTokens.css',
	'vs/paradis/browser/media/paradisButton.css',
	'vs/paradis/browser/media/paradisSwitch.css',
	'vs/paradis/browser/media/paradisSelect.css',
	'vs/paradis/browser/media/paradisSegmented.css',
	'vs/paradis/browser/media/paradisInputField.css',
	'vs/paradis/browser/media/paradisBadges.css',
	'vs/paradis/contrib/paradisSettings/electron-browser/media/paradisSettingsDialog.css',
	'vs/paradis/contrib/voiceAgent/electron-browser/media/paradisVoiceAgentSettings.css',
];

function loadStylesheet(path: AppResourcePath): Promise<HTMLLinkElement> {
	const link = mainWindow.document.createElement('link');
	link.rel = 'stylesheet';
	link.href = FileAccess.asBrowserUri(path).toString(true);
	const loaded = new Promise<HTMLLinkElement>((resolve, reject) => {
		link.addEventListener('load', () => resolve(link), { once: true });
		link.addEventListener('error', () => reject(new Error(`could not load ${path}`)), { once: true });
	});
	mainWindow.document.head.appendChild(link);
	return loaded;
}

/** キーの有無と結果だけを持つ代わり（値は持たない）。 */
function fakeKeys(present: readonly ParadisVoiceAgentKeyProvider[], verdicts: Partial<Record<ParadisVoiceAgentKeyProvider, ParadisVoiceAgentKeyVerdict>>): IParadisVoiceAgentKeysService {
	return upcastPartial<IParadisVoiceAgentKeysService>({
		onDidChange: Event.None,
		whenLoaded: async () => { },
		hasKey: provider => present.includes(provider),
		getVerdict: provider => verdicts[provider],
		isSessionOnly: () => false,
		checkKey: async (_provider: ParadisVoiceAgentKeyProvider, _token: CancellationToken) => undefined,
	});
}

suite('ParadisVoiceAgentSettingsPanel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let workbench: HTMLElement;
	let links: HTMLLinkElement[] = [];

	setup(async () => {
		workbench = mainWindow.document.createElement('div');
		workbench.className = 'monaco-workbench';
		mainWindow.document.body.appendChild(workbench);
		links = await Promise.all(STYLESHEETS.map(loadStylesheet));
	});

	teardown(() => {
		workbench.remove();
		for (const link of links) {
			link.remove();
		}
		links = [];
	});

	function build(width: number, settings: Record<string, unknown>, keys: IParadisVoiceAgentKeysService) {
		const area = mainWindow.document.createElement('div');
		area.className = 'paradis-settings-area';
		area.style.display = 'flex';
		area.style.width = `${width}px`;
		workbench.appendChild(area);
		const content = mainWindow.document.createElement('div');
		content.className = 'psd-content';
		area.appendChild(content);
		const section = mainWindow.document.createElement('section');
		section.className = 'psd-section';
		content.appendChild(section);
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService(settings));
		instantiationService.stub(IContextViewService, upcastPartial<IContextViewService>({ showContextView: () => ({ close: () => { } }), hideContextView: () => { }, layout: () => { } }));
		instantiationService.stub(IParadisDialogService, upcastPartial<IParadisDialogService>({ confirm: async () => ({ confirmed: false }) }));
		instantiationService.stub(IParadisVoiceAgentKeysService, keys);
		instantiationService.stub(IParadisVoiceAgentVoiceService, upcastPartial<IParadisVoiceAgentVoiceService>({
			supported: true,
			listVoices: async () => keys.hasKey('elevenlabs') ? [
				{ voiceId: 'voice-a', name: 'Aki', description: '日本語 · 女性', category: 'premade', previewUrl: null, japanese: true },
				{ voiceId: 'voice-b', name: 'Ben', description: '', category: 'premade', previewUrl: null, japanese: false },
			] : undefined,
		}));
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({ executeCommand: async () => undefined }));
		instantiationService.stub(IParadisVoiceAgentWakeService, upcastPartial<IParadisVoiceAgentWakeService>({
			onDidChange: Event.None,
			models: { kind: 'missing' },
			enrolled: false,
			downloadBytes: 466_894_780,
		}));
		instantiationService.stub(IParadisNotificationsSettingsService, upcastPartial<IParadisNotificationsSettingsService>({
			onDidChange: Event.None,
			getAivisSettings: () => upcastPartial<IParadisAivisSettings>({ elevenLabsVoiceId: 'voice-a' }),
		}));
		store.add(instantiationService.createInstance(ParadisVoiceAgentSettingsPanel, section));
		return { content, section };
	}

	test('draws nothing below the switch while the experiment is off', () => {
		const { section } = build(900, { 'paradis.voiceAgent.enabled': false }, fakeKeys(['gemini'], {}));
		const panel = section.querySelector<HTMLElement>('.paradis-voice-agent-settings')!;
		assert.deepStrictEqual({ rows: panel.querySelectorAll('.psd-row').length, hidden: mainWindow.getComputedStyle(panel).display }, { rows: 0, hidden: 'none' });
	});

	test('marks the keys the chosen mode needs, dims the text LLM under Gemini Live, and never shows a key value', () => {
		const { section } = build(900, { 'paradis.voiceAgent.enabled': true, 'paradis.voiceAgent.listening': 'live' }, fakeKeys(['elevenlabs', 'anthropic'], { anthropic: 'invalid' }));
		const rows = [...section.querySelectorAll<HTMLElement>('.paradis-voice-agent-key-row')].map(row => ({
			label: row.querySelector('.psd-row-label > span')!.textContent,
			chips: [...row.querySelectorAll('.paradis-chip')].map(chip => chip.textContent),
			warning: !!row.querySelector('.psd-row-warning'),
			masked: !!row.querySelector('.paradis-voice-agent-masked'),
		}));
		const dimmedLlmRows = section.querySelectorAll('.psd-row.paradis-voice-agent-dimmed select:disabled').length;
		assert.deepStrictEqual({ rows, dimmedLlmRows, keyTextShown: section.textContent?.includes('key-') ?? false }, {
			rows: [
				{ label: 'ElevenLabs の API キー', chips: ['未確認'], warning: false, masked: true },
				{ label: 'Gemini の API キー', chips: ['未設定', '今の作りで要る'], warning: true, masked: false },
				{ label: 'Anthropic の API キー', chips: ['通らない'], warning: true, masked: true },
				{ label: 'OpenAI の API キー', chips: ['未設定'], warning: false, masked: false },
			],
			// 文字の LLM の 3 行と、ウェイクワードがオフの間のウェイクワードの選択
			dimmedLlmRows: 4,
			keyTextShown: false,
		});
	});

	test('keeps every control beside its text in a wide body and inside the body at 370px', () => {
		const settings = { 'paradis.voiceAgent.enabled': true, 'paradis.voiceAgent.listening': 'scribe', 'paradis.voiceAgent.llm.provider': 'gemini' };
		const keys = fakeKeys(['elevenlabs'], { elevenlabs: 'valid' });
		const wide = build(900, settings, keys);
		const wideLayout = [...wide.section.querySelectorAll<HTMLElement>('.psd-row')].map(row => {
			const main = (row.firstElementChild as HTMLElement).getBoundingClientRect();
			const control = (row.lastElementChild as HTMLElement).getBoundingClientRect();
			return Math.round(control.top) < Math.round(main.bottom) && control.left >= main.right;
		});
		const narrow = build(370, settings, keys);
		const right = narrow.content.getBoundingClientRect().right;
		const narrowInside = [...narrow.section.querySelectorAll<HTMLElement>('.psd-row')].every(row => [...row.children].every(child => child.getBoundingClientRect().right <= right + 0.5));
		assert.deepStrictEqual({
			wideRows: wideLayout.length,
			wideBeside: wideLayout.every(Boolean),
			narrowScrollsSideways: narrow.content.scrollWidth > narrow.content.clientWidth,
			narrowInside,
		}, { wideRows: 17, wideBeside: true, narrowScrollsSideways: false, narrowInside: true });
	});

	test('offers the notification voice first and the ElevenLabs voices after it, and the hold-to-talk switch', async () => {
		const { section } = build(900, { 'paradis.voiceAgent.enabled': true, 'paradis.voiceAgent.voiceId': 'voice-old' }, fakeKeys(['elevenlabs'], { elevenlabs: 'valid' }));
		await new Promise<void>(resolve => setTimeout(resolve, 10));
		const labels = [...section.querySelectorAll<HTMLElement>('.psd-row-label > span')].map(label => label.textContent);
		const voiceSelect = [...section.querySelectorAll<HTMLElement>('.psd-row')].find(row => row.querySelector('.psd-row-label > span')?.textContent === '声')!.querySelector('select')!;
		assert.deepStrictEqual({
			hasRows: ['声', '押している間だけ聞く', 'ウェイクワードで起きる', 'ウェイクワード', '登録した声'].every(label => labels.includes(label)),
			options: [...voiceSelect.options].map(option => [option.value, option.textContent]),
			selected: voiceSelect.value,
		}, {
			hasRows: true,
			options: [
				['', '通知の音声報告と同じ声（Aki）'],
				['voice-a', 'Aki（日本語 · 女性）'],
				['voice-b', 'Ben'],
				['voice-old', '選んだ声（voice-old）'],
			],
			selected: 'voice-old',
		});
	});
});
