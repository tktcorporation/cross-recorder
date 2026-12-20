# macOS の正式署名・公証

Developer ID Application で署名し、公証とステープルに成功した macOS 配布物だけを GitHub Releases に公開する。PR ビルドに鍵は不要。Windows のビルドと配布名は変更しない。

## 初回の設定

1. [OpenTofu 構成](../ops/macos-release)で `macos-release` Environment、`main` 限定ルール、非秘密の `APPLE_TEAM_ID` を管理する。GitHub 管理用の認証と保護された永続 state を用意し、`TF_VAR_apple_team_id` を指定して `tofu -chdir=ops/macos-release init`、`plan`、承認を得て `apply`。既存の同名リソースがあれば対応を確認して import する。公開リポジトリに state や plan をコミットしない。
2. GitHub Settings → Environments で `main` しか利用できないことを確認する。同じ Team の有効な **Developer ID Application** と対応する秘密鍵があれば .p12 に書き出して再利用する。なければ Account Holder が [Apple Developer で発行](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)する。Developer ID Installer や Apple Development は代用しない。
3. App Store Connect で公証に必要な権限の [Team API Key](https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api) を用意する。Individual Key は notarytool で利用できない。
4. 次の値を `macos-release` の Environment Secrets に登録する。リポジトリ全体の Secrets、OpenTofu state、ログ、PR、チャットには置かない。

| Environment Secret | 入れる値 |
| --- | --- |
| `APPLE_CERTIFICATE_P12_BASE64` | パスワード付き .p12 の Base64 |
| `APPLE_CERTIFICATE_PASSWORD` | .p12 のパスワード |
| `APPLE_API_KEY_ID` | Team API Key の Key ID |
| `APPLE_API_ISSUER_ID` | Team の Issuer ID |
| `APPLE_API_PRIVATE_KEY` | .p8 のファイル内容 |

### 鍵の復旧・登録を再現する

リリースのたびに鍵を操作する必要はない。OpenTofu が署名ジョブの入口を定義し、GitHub が実行時の値を保持する。鍵のバックアップが必要なら、非公開のインフラ管理リポジトリに Cross Recorder 専用の SOPS 暗号化ファイルを置く。この公開リポジトリには暗号化した鍵も追加しない。GitHub Actions に infra 全体の復号権限を渡さない。

バックアップは表にある5項目の JSON オブジェクトとする。`.p12` は改行なしの Base64、`.p8` は PEM の文字列として保持する。暗号化ファイルの編集・復号と GitHub への登録は、管理者の端末で行う。復号結果をファイルに書き出さず、`set -x` は使わない。

```bash
set -o pipefail
# まず形式だけ検査する。GitHub への通信・変更なし。
sops decrypt --output-type json "$CROSS_RECORDER_SOPS_FILE" | node scripts/sync-macos-release-secrets.mjs
# 専用 Environment を OpenTofu で適用・確認した後に、初回登録または更新。
sops decrypt --output-type json "$CROSS_RECORDER_SOPS_FILE" | node scripts/sync-macos-release-secrets.mjs --apply
```

登録コマンドは、管理者による保護ルールのバイパスが無効で、`main` だけに限定した専用 Environment と一致する場合だけ書き込む。値は `gh` の標準入力に渡し、コマンド引数やログには出さない。登録は一括トランザクションではないため、公開処理のない時間に行う。途中で失敗したら別の鍵を混ぜず、同じ一式で登録をやり直し、公開なしの署名検証を通す。

SOPS を使わない場合は GitHub の Environment UI に直接登録してもよい。署名鍵・公証用の値を OpenTofu の変数、plan、state に入れない。GitHub の保護設定とリリースワークフローを変更できる人は引き続き信頼境界に含まれる。

署名ジョブは [Apple公式の Developer ID G2 中間証明書](https://www.apple.com/certificateauthority/) を一時キーチェーンに取り込みます。これは公開の証明書で、署名用の秘密鍵とは別です。macOSの信頼設定は変更しません。

## 公開前の確認・鍵の更新

- コードを main に取り込んだら、Actions → Release → Run workflow を main で手動実行する。**タグ作成・アップロード・公開なし**で署名と配布物検査まで実行できる。この実行と、管理下のMacで同じ署名工程を通したビルドの実機確認が済むまでは Changesets のリリースPRをマージしない。公開リポジトリの Actions 成果物は公開前の受け渡しに使わない。
- 通常リリースでは Changesets が版を判定するだけで、公開 Release やリモートタグは作らない。macOS・Windows の両方が完了して必要ファイルを検査してから、最後のジョブがビルド対象コミットに版のタグを作り、下書きを公開する。公開前に失敗した場合は成功済みの旧版を維持し、同じ Actions 実行の失敗ジョブを再試行する。
- 通常配布は既存の Changesets リリースPRをマージすると開始する。いずれかのビルド・検査が失敗すると公開ジョブは立ち上がらない。認証を修正したあと、失敗ジョブを再実行する。タグを付け直さない。
- macOS・Windows のインストーラー、アプリ内更新用ファイル、従来のダウンロード形式を、まず非公開の GitHub Release 下書きにそろえる。タグが実際にビルドしたコミットを指し、全ファイルのサイズと SHA-256 が一致することを GitHub API で確認してから公開する。それまではアプリ内更新の `latest` は切り替わらない。公開リポジトリの Actions 成果物は Release 下書きとは別で、閲覧権限がある利用者は取得できる。
- 公開ジョブの再実行では、同じ下書きに不足分だけを追加する。一致しない既存ファイルを自動で上書きしないため、異なるビルドに置き換える必要がある場合は未公開の下書きだけを確認して整理する。タグや公開済みの配布物は変更しない。
- 証明書は期限前に同じ Team で更新し、.p12 とパスワードを差し替える。手動実行で新署名と公証を確認し、`codesign -d -r-` で旧正式署名版との Designated Requirement を照合してから配布する。通常の更新だけを理由に旧証明書をすぐ失効させない。紛失・漏えい時は Apple の失効手順に従う。
- 公証キーの更新も同じ手動実行を通したあと、他用途がないことを確かめて旧キーを無効化する。

## 署名と権限は別に検証する

[Electrobun 2.0.8](https://docs.electrobun.dev/electrobun/guides/changelog/v2-0-8/) の [Hutch 0.31.0](https://github.com/blackboardsh/hutch/blob/v0.31.0/src/electrobun.zig#L1321-L1378) が Mach-O とネストしたコードを内側から署名し、最後にアプリ本体を署名する。`--deep` は検証にだけ使う。更新アーカイブは公証・ステープル後の実体から生成する。展開型DMGにして、自己展開ラッパーと実体の切替をなくす。

固定版 Hutch は実行ファイル別の entitlement 設定を持たず、同じ設定を Launcher・Bun・Swift実行ファイルに付ける。Bun のJIT用既定値を維持し、ライブラリ検証を無効にしない。音声入力 entitlement は真偽値、権限の説明は Info.plist に置く。アプリID `dev.crossrecorder.app` は維持する。

マイクとシステム音声は `capture-system-audio`、Apple Speechは `transcribe-audio`、他アプリへの入力は `dictation-target` が担当する。macOSは実行ファイル名だけでなく、起動元のアプリも見て権限を帰属させる（[Apple DTS](https://developer.apple.com/forums/thread/702907)）。安定した[署名要件](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements/)は更新に有効だが、今回の録音・自動入力の原因が署名だけとは確定していない。

### 許可済みなのに使えないとき

古いコピーを完全終了し、Finderで `/Applications/Cross Recorder.app` を直接起動する。ダウンロードフォルダ等に古いコピーがないか確かめ、必要な機能を使うときにだけ該当の許可を求める。許可を変更したら完全終了して起動し直す。旧アドホック版からの初回更新では再許可が必要な場合がある。TCCを直接変更・自動リセットしない。

### 実機での受け入れ確認

検証用macOSユーザーで、新規インストール、旧アドホック版からのアプリ内更新、正式署名版同士のアプリ内更新を別々に試す。それぞれ Spotlight で起動先を確認し、マイクのみ・システム音声のみの録音と再生、Apple Speech、Option+I、ウィンドウを閉じてからの録音、別アプリへの自動入力、再起動後の権限維持を確認する。どの署名からどの署名へ更新したか、再許可を求められた項目も記録する。

CIはビルド出力・DMG内・更新アーカイブ展開後・互換 tar.gz の署名と公証を検証し、署名済みBunも起動する。アプリ本体の起動は実機で別に確認する。権限の帰属や実際の録音・入力は、この検査の合格だけでは保証しない。
