# Storybook と PR の画像差分

変更が `docs/`、`.changeset/`、`src/bun/`、`src/native/`、ルートの `README.md` に収まる場合は、PR と main への push で撮影と Argos への送信を省く。画面、共有コード、設定など対象外のファイルが一つでも含まれる場合は、[スタック](stack-ci.md) の途中でも画像を比較する。

PR の **Checks → Visual review → Summary** を開き、`visual-review` 成果物をダウンロードする。展開した `index.html` で代表状態の Before / After と差分を確認できる。色付きの差分画像を選ぶと原寸が開く。全状態の PNG と機械読取用の `report.json` も同梱する。成果物は 7 日間保管される。ダウンロードには GitHub へのサインインが必要になる場合がある。

Before は PR イベントの base SHA、After は head SHA。main 向け PR では main を使い、積み重ねた PR では直下のブランチを使う。親を更新したら子のブランチも最新の親へ更新し、新しい PR 実行の SHA を確認する。基準コミットにカタログがまだ無い場合は `Uncompared` と表示する。同梱の `comparison-proof/index.html` では、撮影時だけ録音バーの枠線色を変えた Before / After を使い、比較処理を確認できる。新規・削除された Story と寸法変更も個別に表示する。画像が変わった場合はレビューで判断し、ワークフローは差分だけを理由に失敗させたり基準を自動承認したりしない。

## ローカルで確認する

Node.js 24 とリポジトリ指定の pnpm を使う。アプリとカタログは独立した lockfile でインストールする。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --dir visual install --frozen-lockfile --ignore-scripts
pnpm --dir visual exec playwright install chromium
pnpm --dir visual dev
```

ブラウザで `http://localhost:6006` を開く。録音中・エラーのフローティングバー、主ウィンドウの処理中・保存完了、貼り付け送信・挿入確認・コピー失敗、ライブラリの空・履歴・期限切れ、設定を確認できる。設定は既存のブラウザプレビュー表示を使う。Playwright の画面遷移テストは主ウィンドウの画面遷移と `floating.html` の独立したエントリをそれぞれ開く。

```sh
pnpm --dir visual typecheck
pnpm --dir visual test:stories
pnpm --dir visual test:e2e
pnpm --dir visual test:compare
pnpm --dir visual build
mkdir -p visual/visual-output
pnpm --dir visual capture storybook-static visual-output/after
pnpm --dir visual compare - visual-output/after visual-output/report
```

比較するときは第 1 引数 `-` に基準の撮影ディレクトリを指定する。初回以降は出力に新しいディレクトリを指定する。CI は同じ Chromium を使って両コミットの静的ビルドを撮影する。標準は 960×760、フローティングバーは 168×44、挿入結果は 680×240。時刻、UTC、英語ロケール、ダークテーマ、Noto Sans、画素比 1、アニメーションを固定する。フローティングバーは通常表示で波形を撮影し、主ウィンドウは動きを抑えた表示で撮影する。同一ランナーの画像をピクセル単位で比較する。丸い枠の縁に出る微小な描画揺れを除くため、Pixelmatch の色差閾値を 0.015 に固定する。各コミットで visual タグの付いた Story を 1 枚ずつ撮影する。基準にカタログが無い場合の比較実証では、1 枚だけ追加で撮影する。Argos に送る場合は After の画像を再利用する。

Storybook 11 の React ドキュメント生成は専用パッケージの TypeScript 6 を使う。製品の依存関係と lockfile はそのまま利用する。カタログは静的ビルドでも型付きの RPC fixture を使い、未定義の RPC をエラーとして扱う。合成した履歴とテキストのみを表示し、音声デバイスとシステムクリップボードを使わない。既存の設定画面のショートカットボタンでは、表示されたキーとアクセシブル名が異なるため、その Story に限り axe の `label-content-name-mismatch` を除外している。Chromium の結果は WKWebView、マイク、OS の貼り付け、ネイティブウィンドウの動作確認を兼ねない。

## 公式 Storybook スキル

適用順は [プロジェクトルール](../.claude/rules/project/visual-review.md) を参照する。Storybook を更新する際は `visual/` から `pnpm exec storybook automigrate skills` を実行し、生成されたスキルと `skills-lock.json` を更新する。CLI がルートの `AGENTS.md` や `CLAUDE.md` に追記した案内は、プロジェクトルールに反映する。

## 任意の Argos 接続

リポジトリを既存の Argos プロジェクトに接続し、プロジェクト設定の **Authentication → GitHub OIDC** を有効にする。Argos のプロジェクト設定で自動承認を無効にし、基準画像はレビューして承認する。GitHub の **Settings → Secrets and variables → Actions → Variables** に変数 `ARGOS_PROJECT` を追加し、値を Argos の `owner/project` にする。OIDC はアップロード用ジョブでだけ有効で、認証用のシークレット登録は不要。外部 fork の PR は GitHub 成果物でレビューできる。接続後は main と同一リポジトリの PR で撮影した画像を Argos に送り、直下の PR に撮影結果があればそれを比較に使う。PR に表示される Argos のチェックから差分を開く。PR の OIDC 認証は GitHub が発行したマージ SHA に紐づく。Argos SDK は撮影対象の PR head も別のフィールドで送る。

GitHub 成果物には画像リンク付きの HTML を同梱する。PR 本文への画像の直接添付はこのワークフローで行わない。Argos の Media Sharing は個別の共有リンクを発行する別操作として扱う。公開リポジトリでは合成した画像だけを共有する。無料枠の 5,000 枚/月を計算する場合、main や PR で実際に画像を送信した回数に、再実行分も含めて 11 枚を掛ける。利用枠は [Argos の料金ページ](https://argos-ci.com/pricing) で確認する。

- [Storybook 11 移行ガイド](https://storybook.js.org/docs/releases/migration-guide)
- [Storybook AI スキル](https://storybook.js.org/docs/ai/connect)
- [Argos の Storybook 統合](https://argos-ci.com/integrations/storybook)
- [Argos GitHub OIDC](https://argos-ci.com/changelog/2026-05-11-github-oidc-tokenless)
- [Argos の stacked PR 比較](https://argos-ci.com/changelog/2026-11-25-stacked-pull-requests)
