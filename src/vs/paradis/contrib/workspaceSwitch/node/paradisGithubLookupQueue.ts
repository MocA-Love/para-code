/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * 定期の `gh` の問い合わせを、同時に決まった数までに抑える列。スペースが多いと期限の切れた分が一度に数十本起動し、
 * その間 shared process が 1 秒以上止まることがある（2026-12-23 の測定）。
 *
 * 利用者が見ているスペースの問い合わせ（`urgent`）は列に入れず、枠の空きを待たずに始める。列で待っている同じ問い合わせが
 * 急ぎになったら {@link promote} で列から出して始める。
 */
export class ParadisGithubLookupQueue {
	private readonly waiting = new Map<string, () => Promise<void>>();
	private running = 0;

	/**
	 * @param limit 同時に走らせる数
	 * @param slotMs 1 本が枠を持てる長さ。終わりが来なくても（止めたプロセスが消えないなど）、これを過ぎたら次を始める
	 */
	constructor(private readonly limit: number, private readonly slotMs: number) { }

	/** `key` は待っている間に重ならないこと（同じ問い合わせは呼ぶ側で 1 本にまとめる）。 */
	run<T>(key: string, urgent: boolean, task: () => Promise<T>): Promise<T> {
		if (urgent) {
			return task();
		}
		return new Promise<T>((resolve, reject) => {
			this.waiting.set(key, () => task().then(resolve, reject));
			this.startNext();
		});
	}

	/** 列で待っていれば、枠の空きを待たずに始める。もう始まっていれば何もしない。 */
	promote(key: string): void {
		const start = this.waiting.get(key);
		if (start !== undefined) {
			this.waiting.delete(key);
			void start();
		}
	}

	private startNext(): void {
		while (this.running < this.limit) {
			const next = this.waiting.entries().next();
			if (next.done === true) {
				return;
			}
			const [key, start] = next.value;
			this.waiting.delete(key);
			this.running++;
			let held = true;
			const release = () => {
				if (held) {
					held = false;
					clearTimeout(timer);
					this.running--;
					this.startNext();
				}
			};
			const timer = setTimeout(release, this.slotMs);
			void start().then(release);
		}
	}
}
