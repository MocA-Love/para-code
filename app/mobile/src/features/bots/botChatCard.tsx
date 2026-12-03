// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { memo, useCallback, useMemo, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { CircleCheck } from 'lucide-react-native';
import { QuestionCard, QuestionGroupCard } from '../../components/questionCard.js';
import { haptic } from '../../haptics.js';
import { useParaToast } from '../../paraToast.js';
import type { AgentMessageSendResult, AgentQuestionAnswer } from '../../store.js';
import { colors, radius, space, type } from '../../theme.js';
import { Icon, iconSize } from '../../ui/index.js';
import { PermissionCard } from '../session/permissionCard.js';
import { botChatCardKey, botChatPermissionChoiceId, botChatPermissionChoices, botChatQuestionAnswer, botChatQuestionMessages, botRefusalText, newBotOpId, type BotChatCard, type BotChatCardAnswer } from './bots.js';
import { answerBotChatCard } from './botStore.js';

/**
 * 会話タブの、構造化した会話（PC の吹き出しで受け取る会話）が答えを待っているカード（`bots.chat.cards.v1`）。
 *
 * 許可・計画の確認はセッションの画面の許可のカード、質問は要対応と同じ質問のカードをそのまま使う。答えは PC の窓で答えるのと
 * 同じ口へ渡る。答えたら「答えました」に替え、PC かほかの場所で答えられたら次の読み直しでカードが消える（会話タブが待っている
 * 間は読み直し続ける）。
 */
export const BotChatCardView = memo(function BotChatCardView({ pcId, botId, card, answered, onAnswered, disabled }: {
	pcId: string;
	botId: string;
	card: BotChatCard;
	/** このカードにここで答えた（読み直しでカードが消えるまで「答えました」を出す）。 */
	answered: boolean;
	onAnswered: (key: string) => void;
	/** PC とつながっていない。 */
	disabled: boolean;
}) {
	const key = botChatCardKey(card);
	// 同じ答えの押し直しは同じ opId で送る（PC が 2 回当てない）。断られたら次は新しくする
	const opIds = useRef(new Map<string, string>());
	const send = useCallback(async (answer: BotChatCardAnswer): Promise<AgentMessageSendResult> => {
		const answerKey = JSON.stringify(answer);
		const opId = opIds.current.get(answerKey) ?? newBotOpId();
		opIds.current.set(answerKey, opId);
		const result = await answerBotChatCard(pcId, botId, card, answer, opId);
		if (result.ok) {
			haptic('success');
			onAnswered(key);
			return { status: 'accepted' };
		}
		if (result.code !== undefined) {
			opIds.current.delete(answerKey);
		}
		const message = botRefusalText(result.code);
		useParaToast.getState().show({ key: `bot-card-${botId}`, text: '答えられませんでした', sub: message, icon: 'alert-circle-outline', tone: 'warn' }, 3_500);
		return { status: 'rejected', message };
	}, [pcId, botId, card, key, onAnswered]);

	const permissionChoices = useMemo(() => (card.kind === 'approval' ? botChatPermissionChoices(card.choices) : []), [card]);
	const messages = useMemo(() => (card.kind === 'question' ? botChatQuestionMessages(card) : []), [card]);
	const answerQuestions = useCallback((answers: readonly (AgentQuestionAnswer | undefined)[]): Promise<AgentMessageSendResult> => {
		const items = answers.map(answer => (answer !== undefined ? botChatQuestionAnswer(answer) : undefined));
		if (items.length === 0 || !items.every(item => item !== undefined)) {
			return Promise.resolve({ status: 'rejected', message: botRefusalText('invalid') });
		}
		return send({ kind: 'question', answers: items as Extract<BotChatCardAnswer, { kind: 'question' }>['answers'] });
	}, [send]);

	if (answered) {
		return (
			<View style={styles.answered} accessibilityRole="text">
				<Icon icon={CircleCheck} size={iconSize.sm} color={colors.green} />
				<Text style={styles.answeredText}>答えました。PC の会話が続きます</Text>
			</View>
		);
	}
	if (card.kind === 'approval') {
		return (
			<PermissionCard
				interactionId={key}
				onApprove={(_id, choice) => send({ kind: 'approval', choice: botChatPermissionChoiceId(choice) })}
				{...(card.title !== undefined ? { title: card.title } : {})}
				{...(card.detail !== undefined ? { detail: card.detail } : {})}
				choices={permissionChoices}
				refreshing={disabled}
			/>
		);
	}
	return messages.length === 1 && messages[0] !== undefined ? (
		<QuestionCard
			message={messages[0]}
			answered={false}
			refreshing={disabled}
			onAnswer={(_id, _shape, index) => answerQuestions([{ kind: 'option', index }])}
			onMulti={(_id, _shape, indices) => answerQuestions([{ kind: 'multi', indices }])}
			onFreeText={(_id, shape, text) => answerQuestions([{ kind: 'text', optionCount: shape.optionCount, text }])}
		/>
	) : (
		<QuestionGroupCard messages={messages} answered={false} refreshing={disabled} onSubmit={(_id, _shapes, answers) => answerQuestions(answers)} />
	);
});

const styles = StyleSheet.create({
	answered: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		paddingHorizontal: space.md,
		paddingVertical: space.sm,
		borderRadius: radius.card,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.border,
		backgroundColor: colors.panel,
	},
	answeredText: {
		flexShrink: 1,
		fontSize: type.meta,
		color: colors.textDim,
	},
});
