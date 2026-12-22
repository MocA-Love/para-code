/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 通知の読み上げの行き先。音声エージェントの声の会話が動いている間は、通知の読み上げをその会話に通して鳴らす
// （同じプロセスで鳴らすので、マイクの回り込みが消え、話し始めれば止まる）。受け口が無い・読めなかったときは、
// 今までどおり shared process の notifyAudio で鳴らす。
//
// 決まり:
// - 受け口が無いとき（声の会話が動いていない・ウェイクワードの待ち受け中）は、今までと同じ 1 回の notifyAudio
// - 受け口へ渡すときは、着信音とモバイルへだけの読み上げを先に送る（PC で読み終えるのを待たない。聞いているモバイルが
//   無ければ合成しない）
// - 受け口が読めなかったら、読み上げを PC でだけ notifyAudio で鳴らす（黙って消さない・モバイルへ二重に送らない）
// - 外部へ渡してよい文（plainText）が無ければ、受け口を使わない（外へ送らない設定を守るため、元の文で代えない）

import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { IParadisNotifyAudioRequest } from '../common/paradisNotifications.js';

/** 受け口へ渡す読み上げ。 */
export interface IParadisSpeechAnnouncement {
	/** 通知の読み上げの文（設定のテンプレート・見張りの文。タブ名やメモを含むことがある） */
	readonly text: string;
	/** Para Code が作った文だけ（タブ名・メモ・画面の文字を含まない）。外部の LLM へ渡すときに使う */
	readonly plainText: string;
	readonly priority: 'normal' | 'high';
}

export interface IParadisSpeechSink {
	/** 読み上げる。鳴らせたら（途中で話し始めて止めた場合も）true、何も鳴らせなかったら false。 */
	announce(announcement: IParadisSpeechAnnouncement): Promise<boolean>;
}

export const IParadisSpeechRouteService = createDecorator<IParadisSpeechRouteService>('paradisSpeechRouteService');

export interface IParadisSpeechRouteService {
	readonly _serviceBrand: undefined;
	/** 受け口をつなぐ（1 つだけ。後からつないだものが使われる）。外すと受け口が無くなる。 */
	setSink(sink: IParadisSpeechSink): IDisposable;
	readonly sink: IParadisSpeechSink | undefined;
}

export class ParadisSpeechRouteService extends Disposable implements IParadisSpeechRouteService {
	declare readonly _serviceBrand: undefined;
	private current: IParadisSpeechSink | undefined;

	get sink(): IParadisSpeechSink | undefined {
		return this.current;
	}

	setSink(sink: IParadisSpeechSink): IDisposable {
		this.current = sink;
		return toDisposable(() => {
			if (this.current === sink) {
				this.current = undefined;
			}
		});
	}
}

registerSingleton(IParadisSpeechRouteService, ParadisSpeechRouteService, InstantiationType.Delayed);

/**
 * 通知の音を出す。読み上げがあり、受け口があれば、読み上げは受け口へ渡す（読めなかったら notifyAudio へ戻す）。
 * モバイルへだけ流す要求（おやすみモード中）は受け口へ渡さない。
 */
export async function paradisSendNotificationAudio(
	sink: IParadisSpeechSink | undefined,
	request: IParadisNotifyAudioRequest,
	plainText: string,
	text: string,
	send: (request: IParadisNotifyAudioRequest) => Promise<void>,
): Promise<void> {
	const speech: Pick<IParadisNotifyAudioRequest, 'aivis' | 'elevenLabs'> = {
		...(request.aivis ? { aivis: request.aivis } : {}),
		...(request.elevenLabs ? { elevenLabs: request.elevenLabs } : {}),
	};
	if (!sink || request.mobileOnly || (!speech.aivis && !speech.elevenLabs) || !text.trim() || !plainText.trim()) {
		await send(request);
		return;
	}
	if (request.ringtone) {
		await send({ ringtone: request.ringtone, priority: request.priority });
	}
	// モバイルへは PC の読み上げを待たずに送る（承認待ちの知らせを遅らせない）
	await send({ ...speech, priority: request.priority, mobileOnly: true });
	let spoken = false;
	try {
		spoken = await sink.announce({ text, plainText, priority: request.priority });
	} catch {
		spoken = false;
	}
	// 読めなかったら PC でだけ読む（モバイルへは送ってある）
	if (!spoken) {
		await send({ ...speech, priority: request.priority, pcOnly: true });
	}
}
