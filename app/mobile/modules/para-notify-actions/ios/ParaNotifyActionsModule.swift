// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import ExpoModulesCore
import ExpoNotifications
import UIKit
import UserNotifications

/// 裏で送る通知のボタン（許可・拒否）の識別子。`src/notificationActions.ts` の `NOTIFY_ACTION_IDS` と一致させる。
private let backgroundActionIdentifiers: Set<String> = ["para.approve", "para.deny"]

/// iOS が裏でアプリを動かしてくれる時間（約 30 秒）より少し短い上限。JS が終わりを知らせなくても、これで手放す。
private let holdTimeout: TimeInterval = 28

/// 裏での実行時間（`beginBackgroundTask`）を 1 本だけ持つ。主スレッドで扱う。
final class ParaNotifyBackgroundHold {
	static let shared = ParaNotifyBackgroundHold()

	private var task: UIBackgroundTaskIdentifier = .invalid
	private var timeoutWork: DispatchWorkItem?
	/// 今の実行時間を頼んだ時刻（UNIX 時刻のミリ秒）。iOS の持ち時間はここから数えるので、JS の締め切りもここから数える。
	/// JS のスレッドからも読むので、鍵をかけて読み書きする。
	private var startedAtMsValue: Double?
	private let startedAtLock = NSLock()
	var startedAtMs: Double? {
		get { startedAtLock.lock(); defer { startedAtLock.unlock() }; return startedAtMsValue }
		set { startedAtLock.lock(); startedAtMsValue = newValue; startedAtLock.unlock() }
	}

	/// 実行時間を頼む（持っていれば期限だけ延ばす）。
	func begin(timeout: TimeInterval = holdTimeout) {
		onMain {
			if self.task == .invalid {
				self.task = UIApplication.shared.beginBackgroundTask(withName: "para.notify-action") { [weak self] in
					self?.end()
				}
				if self.task != .invalid {
					self.startedAtMs = Date().timeIntervalSince1970 * 1000
				}
			}
			self.timeoutWork?.cancel()
			let work = DispatchWorkItem { [weak self] in self?.end() }
			self.timeoutWork = work
			DispatchQueue.main.asyncAfter(deadline: .now() + min(timeout, holdTimeout), execute: work)
		}
	}

	/// 手放す（持っていなければ何もしない）。
	func end() {
		onMain {
			self.timeoutWork?.cancel()
			self.timeoutWork = nil
			if self.task != .invalid {
				UIApplication.shared.endBackgroundTask(self.task)
				self.task = .invalid
			}
			self.startedAtMs = nil
		}
	}

	private func onMain(_ body: @escaping () -> Void) {
		if Thread.isMainThread {
			body()
		} else {
			DispatchQueue.main.async(execute: body)
		}
	}
}

/// 通知の応答を、expo-notifications が completionHandler を呼ぶより前に見る。
/// expo-notifications は JS へ知らせた直後に completionHandler を呼ぶので、そのままだと iOS は JS がリレーへつなぐ前に
/// アプリを止めうる。裏で送るボタンなら、ここで実行時間を頼んでおく。応答そのものは扱わない（false を返す）。
final class ParaNotifyResponseObserver: NotificationDelegate {
	static let shared = ParaNotifyResponseObserver()

	func didReceive(_ response: UNNotificationResponse, completionHandler: @escaping () -> Void) -> Bool {
		if backgroundActionIdentifiers.contains(response.actionIdentifier) {
			ParaNotifyBackgroundHold.shared.begin()
		}
		return false
	}
}

/// 起動の時点で見張りを付ける。通知のボタンで止まっていたアプリが起こされたとき、応答は起動の直後に届き、JS の
/// モジュールができるより前なので、モジュールの OnCreate では間に合わない。
public class ParaNotifyActionsAppDelegate: ExpoAppDelegateSubscriber {
	public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
		NotificationCenterManager.shared.addDelegate(ParaNotifyResponseObserver.shared)
		return true
	}
}

/// JS 側（`modules/para-notify-actions/index.ts`）。送り終えたら `endHold`、さらに時間が要るときは `beginHold`。
public class ParaNotifyActionsModule: Module {
	public func definition() -> ModuleDefinition {
		Name("ParaNotifyActions")

		Function("beginHold") { (timeoutMs: Double) in
			ParaNotifyBackgroundHold.shared.begin(timeout: max(1, timeoutMs / 1000))
		}

		Function("endHold") {
			ParaNotifyBackgroundHold.shared.end()
		}

		/// 今の実行時間を頼んだ時刻（UNIX 時刻のミリ秒）。持っていなければ null。
		Function("heldSince") { () -> Double? in
			ParaNotifyBackgroundHold.shared.startedAtMs
		}
	}
}
