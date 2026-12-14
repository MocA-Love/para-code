/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisCodexPendingQuestion, paradisCodexPlanMenuLabel, paradisCodexPlanMenuOptions, paradisCodexPlanMenuShows, paradisCodexQuestionKeyPlan, paradisCodexQuestionScreenShows } from '../../common/paradisCodexChoiceKeys.js';
import { CODEX_174_PLAN_MENU_SCREEN, CODEX_174_QUESTION_SCREEN, CODEX_174_TWO_QUESTIONS_FIRST_SCREEN, CODEX_174_TWO_QUESTIONS_SECOND_SCREEN, CODEX_ONE_QUESTION_ARGUMENTS as ONE, CODEX_TWO_QUESTIONS_ARGUMENTS as TWO, codexQuestionCall } from './paradisCodexChoiceScreens.js';

suite('paradisCodexChoiceKeys', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the pending request_user_input call, and nothing from a cut, unreadable or too wide call', () => {
		const nine = JSON.stringify({ questions: [{ question: 'Many?', options: Array.from({ length: 9 }, (_, index) => ({ label: `o${index}` })) }] });
		assert.deepStrictEqual({
			one: paradisCodexPendingQuestion(codexQuestionCall(ONE)),
			truncated: paradisCodexPendingQuestion(codexQuestionCall(ONE, 'call_1', true)),
			broken: paradisCodexPendingQuestion(codexQuestionCall(ONE.slice(0, 40))),
			nine: paradisCodexPendingQuestion(codexQuestionCall(nine)),
			noOptions: paradisCodexPendingQuestion(codexQuestionCall(JSON.stringify({ questions: [{ question: 'Free?', options: [] }] }))),
			otherTool: paradisCodexPendingQuestion({ ...codexQuestionCall(ONE), tool: 'exec_command' }),
		}, {
			one: { callId: 'call_1', questions: [{ text: 'Which environment should I deploy to?', options: [{ label: 'Development (Recommended)', description: 'dev' }, { label: 'Staging', description: 'stage' }, { label: 'Production', description: 'prod' }] }] },
			truncated: undefined, broken: undefined, nine: undefined, noOptions: undefined, otherTool: undefined,
		});
	});

	test('types one digit per question and never Enter, and checks each question and option on the screen before its key', () => {
		const two = paradisCodexPendingQuestion(codexQuestionCall(TWO))!;
		const plan = paradisCodexQuestionKeyPlan(two, [1, 1])!;
		assert.deepStrictEqual({
			parts: plan.parts,
			noEnter: plan.parts.every(part => /^[1-9]$/.test(part)),
			firstShows: paradisCodexQuestionScreenShows(CODEX_174_TWO_QUESTIONS_FIRST_SCREEN, plan.screens[0]),
			secondOnFirst: paradisCodexQuestionScreenShows(CODEX_174_TWO_QUESTIONS_FIRST_SCREEN, plan.screens[1]),
			secondShows: paradisCodexQuestionScreenShows(CODEX_174_TWO_QUESTIONS_SECOND_SCREEN, plan.screens[1]),
			otherLabel: paradisCodexQuestionScreenShows(CODEX_174_TWO_QUESTIONS_SECOND_SCREEN, { ...plan.screens[1], label: 'Huge' }),
			oneQuestion: paradisCodexQuestionScreenShows(CODEX_174_QUESTION_SCREEN, paradisCodexQuestionKeyPlan(paradisCodexPendingQuestion(codexQuestionCall(ONE))!, [2])!.screens[0]),
			onPlanMenu: paradisCodexQuestionScreenShows(CODEX_174_PLAN_MENU_SCREEN, plan.screens[0]),
			// 答えた後・中断した後に、質問の文言が会話の中に残っているだけ（最後の行が操作説明でない）
			leftAbove: paradisCodexQuestionScreenShows(`${CODEX_174_TWO_QUESTIONS_FIRST_SCREEN}\n\n\u203a Ask Codex to do anything`, plan.screens[0]),
			// 「None of the above」（Codex が足す行）とメモは打たない
			noneOfTheAbove: paradisCodexQuestionKeyPlan(two, [2, 0]),
			countMismatch: paradisCodexQuestionKeyPlan(two, [0]),
		}, {
			parts: ['2', '2'],
			noEnter: true,
			firstShows: true,
			secondOnFirst: false,
			secondShows: true,
			otherLabel: false,
			oneQuestion: true,
			onPlanMenu: false,
			leftAbove: false,
			noneOfTheAbove: undefined,
			countMismatch: undefined,
		});
	});

	test('reads the Implement this plan? choices and picks one only while the same choice is at that number', () => {
		const options = paradisCodexPlanMenuOptions(CODEX_174_PLAN_MENU_SCREEN)!;
		assert.deepStrictEqual({
			options,
			labels: options.map(paradisCodexPlanMenuLabel),
			shows: paradisCodexPlanMenuShows(CODEX_174_PLAN_MENU_SCREEN, options[0]),
			moved: paradisCodexPlanMenuShows(CODEX_174_PLAN_MENU_SCREEN, { n: 1, text: options[2].text }),
			onQuestion: paradisCodexPlanMenuOptions(CODEX_174_QUESTION_SCREEN),
		}, {
			options: [
				{ n: 1, text: 'Yes, implement this plan - Switch to Default and start coding' },
				{ n: 2, text: 'Yes, clear context and implement - Fresh thread with this plan' },
				{ n: 3, text: 'No, stay in Plan mode - Continue planning with the model' },
			],
			labels: ['Yes, implement this plan', 'Yes, clear context and implement', 'No, stay in Plan mode'],
			shows: true,
			moved: false,
			onQuestion: undefined,
		});
	});
});
