# NotifyExtension（iOS Notification Service Extension）

PARA-CODE: fork-owned directory (Para Code).

APNs リモート通知のカスタムペイロード `e`（base64url の AES-256-GCM 暗号文）を復号し、
通知の title/body を実際の内容（エージェントの質問文など）へ差し替える NSE のソース一式。

**`app/mobile/ios/` は `app/.gitignore` で無視されている**（Expo の prebuild 成果物扱い）ため、
実際に Xcode プロジェクトへ組み込まれた実体（`app/mobile/ios/NotifyExtension/` と
`ParaCodeMobile.xcodeproj` のターゲット定義）はリポジトリに残らない。ここに追跡用の
ソースコピーを置き、`ios/` を作り直した場合の復元手順を記す。

## このディレクトリのファイルを変えたとき

`NotificationService.swift` などを変えたら、Mac でビルドする前に、同じ変更を git 管理外の `app/mobile/ios/NotifyExtension/` へ写す。写し忘れると、ビルドに入るのは前の版のままで、プッシュ通知の表示は変わらない。

## `npx expo prebuild --clean` 等で ios/ を作り直した場合の復元手順

1. このディレクトリの3ファイルと `agent-claude.png` / `agent-codex.png`（Resources に入れる）を `app/mobile/ios/NotifyExtension/` へコピー。あわせて
   `native/ParaCodeWidgets/WidgetShared.swift` を NotifyExtension ターゲットの Sources にも入れる
   （ファイルの実体は `ios/ParaCodeWidgets/` に置いたまま、両方のターゲットに属させる）
2. Xcode で `ParaCodeMobile.xcworkspace` を開き、File → New → Target… → **Notification Service Extension** を追加
   - Product Name: `NotifyExtension` / Team: WB4G82C384 / Language: Swift
   - Bundle Identifier が `ltd.paradis.paracode.mobile.NotifyExtension` になることを確認
3. 生成されたテンプレートの `NotificationService.swift` / `Info.plist` を本ディレクトリのもので置き換え、
   ターゲットの Signing & Capabilities で **Keychain Sharing** を追加し
   `ltd.paradis.paracode.mobile.shared` を登録、**App Groups** に `group.ltd.paradis.paracode.mobile` を登録
   （= `NotifyExtension.entitlements`）
4. メインアプリ（ParaCodeMobile）側にも同じ **Keychain Sharing** グループを追加し、
   `Info.plist` に `UIBackgroundModes: [remote-notification]` があることを確認
   （app.json にも設定済みだが、prebuild が反映しない場合は手動で）
5. NSE ターゲットの iOS Deployment Target をメインアプリと揃える
6. 復元後、NSE の `Info.plist` を**ファイル自体を直接編集**してバージョンをメインアプリ
   （app.json の `version`）と揃える。この plist はリテラル値を持つため、Xcode の
   Target → General → Version を書き換えても反映されない（build setting の
   `MARKETING_VERSION` 参照に置き換えるならその限りではない）。対象は
   `CFBundleShortVersionString`（`0.1.0`）と `CFBundleVersion`（`1`）の2つで、
   **どちらもコンテナアプリと一致させること**（不一致は App Store 提出時に ITMS エラーに
   なる）。編集後、このコピーへも同じ値を反映すること

## 鍵の受け渡し（設計）

- メインアプリが接続時に `deriveNotifyKey(モバイル長期秘密鍵, PC長期公開鍵)` で導出した
  32バイト鍵の hex を、expo-secure-store で共有 Keychain へ保存する
  （service `paracode.notify`（実際の kSecAttrService は `paracode.notify:no-auth`）、
  account `notifyKey.<PCのdeviceId>`、access group `WB4G82C384.ltd.paradis.paracode.mobile.shared`、
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY）。実装: `app/mobile/src/platform.ts` の `persistNotifyKey`
- **鍵はペアリング相手のPCごとに1本**（複数PCとペアリングできるため）。APNsのペイロードには
  送信元PCが書かれていないので、NSE は access group 内の `notifyKey*` を**全件読んで順に試す**
  （AES-GCM の認証タグが合うのは1本だけ）。復号できた鍵の account 名から PC の deviceId を取り出し、
  `userInfo["pcId"]` として通知に載せる。アプリはこれを見て、通知タップ時に該当PCへ切り替える
- account が `notifyKey`（サフィックス無し）の項目は単一PCしか扱えなかった頃の名残。アプリは
  複数PC対応版への初回起動で、PCごとの鍵を保存し直したあとにこれを削除する
- ワイヤ形式は `12Bノンス || AES-256-GCM暗号文(tag込み)` = CryptoKit の
  `AES.GCM.SealedBox(combined:)` がそのまま受ける形式
- 復号した JSON は `NotifyPayload`（`app/protocol/src/notify.ts`）

## 通知の中身・カテゴリ・送り主（2026-10-04、`notify.content.v1`）

- 復号した `category`（`done` / `approval` / `question` / `error`）から `categoryIdentifier` を `para.<種類>` にする。
  承認で `approvalKind` が `plan`（計画の確認）なら `para.approval.plan`（ボタンが「承認」「却下」。2026-12-19）。
  ボタンはアプリが登録し、長押しの画面は `native/ParaCodeNotifyContent/`。復号できなければカテゴリを空にする
- `category`・`agent`・`detail`・`interactionId` を userInfo の最上位に書く（`appReadKeys`。復号できなければ剥がす）
- 副題は、`category` があれば PC 2 台以上で「エージェント · タブ名 · PC 名」、1 台でタブ名だけ（`composeSubtitle`。
  アプリの `notifyPayloadSubtitle` と同じ規則）
- 送り主のエージェントを `INSendMessageIntent` にして `content.updating(from:)` で出す（Communication Notification）。
  アイコンは同じディレクトリの `agent-claude.png` / `agent-codex.png` を Resources に入れる。アプリ側の entitlement と
  Info.plist の設定は `native/ParaCodeNotifyContent/README.md`。【要確認】群の会話としての実機での見え方

## ウィジェットの要約の書き換え（2026-09-27）

復号できた通知は、ウィジェットの要約（App Group の `widget-snapshot.json`）の要対応も書き換えて
`WidgetCenter.shared.reloadAllTimelines()` を呼ぶ（`WidgetShared.swift` の `WidgetStore.applyNotification`）。
アプリが閉じている間にウィジェットを新しくできるのはこの経路だけ。要約がまだ無い・App Group が使えない・
リロードが効かない場合も通知の表示には影響しない。質問文はアプリの設定（設定 → ウィジェット →
質問文とコマンドを表示）がオンのときだけ要約に入れる。
【要確認】通知拡張からのリロードが実機で反映されるか・ウィジェットの予算にどう数えられるかは公式に明記が無い。
