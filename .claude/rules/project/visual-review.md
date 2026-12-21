# UI の変更を Storybook と画像差分で確認する

UI を変更するときは [ビジュアルレビュー手順](../../../docs/visual-review.md) に従う。

1. [component-docs](../../../.agents/skills/component-docs/SKILL.md) と [write-stories](../../../.agents/skills/write-stories/SKILL.md) を読み、`visual/` で `pnpm exec storybook skills <名前>` を実行する。既存のコンポーネントと Story を確認してから編集する。
2. 変更した状態を Story に追加し、必要な操作と結果を `play` で確かめる。画像比較に含める状態には `visual` タグを付ける。
3. `pnpm --dir visual test:stories` を実行してから画像差分を確認する。PR の GitHub Actions 成果物を参照し、意図した差分と確認した状態を本文に記載する。
4. UI の確認を依頼されたら [ui-review](../../../.agents/skills/ui-review/SKILL.md) を使う。外部共有や公開の操作はユーザーが指定した範囲で行う。

サンプルには合成した状態とテキストだけを使う。実際の音声、履歴、認証情報、クリップボードは参照しない。
