# 日本語の専門用語と日英混在の音声認識をどう改善するか

## 文頭の pnpm が別の文字になるとき

**まず、文字起こしの原文で先頭の文字を確認する。** `P N P M` は `pnpm` と同じ4文字なので、辞書で綴りをそろえられる。`BNPM` の最初の文字を機械的に変えると、別の略語まで書き換えてしまう。

Mac の音声入力で用語のヒントを有効にすると、開始時のウィンドウ名から最大3語を[端末内の Apple Speech](../../../src/native/macos/transcribe-audio.swift) に渡せる。事前の登録は不要。初期設定はオフ。

[音声入力の辞書](../../../src/shared/formatDictation.ts) は文字起こしの後で表記を置換する。たとえば、日本語の履歴で `PNPM` を選び、[Add to dictionary](../../../src/mainview/components/SelectableText.tsx) の Write に `pnpm` と入れる。空白で区切られた `P N P M` や「ピーエヌピーエム」も同じ綴りにするには、Also match で必要なものだけを選ぶ。Save を押すと次の音声入力から適用され、履歴の原文は残る。追加した表記は設定で一つずつ削除できる。

### 略語だけでも、ほかの言葉が変わらないかを見る

「ピーエヌピーエム」を文頭と文中に置いた各2文を通常速度と1.25倍で合成した。別に `npm`、`PM`、`TNPM` を含む対照8件を用意した。以下は Linux CPU での[合成音声16件の出力](initials.jsonl)。Apple Speech と実際の話者の音声は未検証。全文は大小文字、空白、句読記号の違いを無視して比較した。

| 認識の設定 | 文頭で `pnpm` /4 | 文中で `pnpm` /4 | 空白・大小文字を除き4文字一致 /8 | 全文一致 /8 | 対照の全文一致 /8 |
|---|---:|---:|---:|---:|---:|
| Qwen3-ASR 0.6B 日本語 | 0 | 0 | 8 | 8 | 8 |
| 同じ設定で `pnpm` を提示 | 0 | 1 | 8 | 8 | 7 |
| さらに `npm`、`PM` も提示 | 1 | 3 | 8 | 7 | 8 |
| Cohere Transcribe 2 Nano 自動 | 0 | 0 | 4 | 4 | 6 |

**下の追加比較を含む15設定すべてで、文頭の綴りと文全体が両方合った例は0/4件だった（`start_correct`）。** 3語を提示したときに文頭の綴りが合った1件は、「pnpmのバージョンを確認します」が「pnpm npm PM 版本を確認します」になった。3語を提示した同じ条件で、文中は3/4件で綴りも文全体も合った（`middle_correct`）。上の4条件で対照が `pnpm` に化けた例はなかった。

Cohere は文頭で4件とも `BNPM`、文中では4件とも `PNPM` と出した。録音開始処理のない合成データでも先頭を誤ることがある。実録では最初の音が残っているかを再生で確認し、同じ音源を再認識させて切り分ける。

### いま開いているウィンドウから語を拾う場合

**画面の語は、発話と関係があるとは限らない。** 同じ16件に対して Qwen3-ASR 0.6B の日本語指定で候補だけを変えた。候補はすべて合成したタイトルを想定した固定の語列で、画面を読んだ結果ではない。全件に同じ候補を渡した。最初の2行は再実行して既存の出力と一致した。`pnpm` の8件は文頭で発音する4件と文中の4件。`P N P M` は大小文字・空白・句読記号を無視する全文採点では正解になるが、綴りの採点では不正解になる。対照8件では `npm`、`PM`、`TNPM` を発音した。

| 出力キー | 認識器に渡した候補（順序どおり） | `pnpm` の綴りと全文が両方一致 /8 | 表記ゆれを許す全文一致 /8 | 対照の全文一致 /8 |
|---|---|---:|---:|---:|
| `qwen-ja` | なし | 0 | 8 | 8 |
| `qwen-1-ja` | `pnpm` | 1 | 8 | 7 |
| `qwen-site-ja` | `pnpm,GitHub` | 2 | 8 | 7 |
| `qwen-editor-ja` | `pnpm,README,Visual,Studio,Code` | 2 | 5 | 7 |
| `qwen-near-ja` | `npm` | 0 | 7 | 8 |
| `qwen-other-ja` | `GitHub,TypeScript` | 0 | 7 | 8 |

5語を渡すと文頭の4件中3件で綴りが合ったが、3件とも文が変わった。無関係な2語を渡すと「pnpmのバージョンを確認します」が「GitHub TypeScript」だけになった例もある。候補の数と内容が一緒に変わるため、語数の影響だけを切り分けることはできない。実際の Mac で Apple Speech の候補あり・なしを比較するときも、数字、前後の文、似た略語を含めて確認する。ここで測ったのは Qwen であり、Apple Speech での改善率はまだ分からない。

### 公開情報から分かる範囲

- [Aqua Voice の Deep Context](https://aquavoice.com/guide/deep-context) は、既定でオフ。デスクトップで画面上の名前や用語を認識に使う。[Avalon 2 の開発記事](https://aquavoice.com/blog/building-avalon-2) によると、音声とテキストを一緒に扱うモデルを調整し、辞書や画面の情報なども渡して認識と整文を一度に行う。主話者の音声入力を想定している。[現在のガイド](https://aquavoice.com/guide/how-to-use-avalon) では、全ユーザーに Avalon 2 が有効で、通常の設定でモデルを選ぶ必要はない。過去の選択肢は確認できなかった。
- [Typeless の Personalization](https://www.typeless.com/help/quickstart/personalization) は言い回しや文体の好みを反映する機能で、利用者が無効にできる。[辞書](https://www.typeless.com/help/quickstart/history-and-dictionary) もある。[Data Controls](https://www.typeless.com/data-controls) は大規模言語モデルの提供元の例に Microsoft と Google を挙げている。どの音声認識モデルをどの順番で使うかは、これらの資料から判断できない。
- [Superwhisper](https://superwhisper.com/models) は音声認識と任意の言語モデルによる整文を分けている。[音声モデルの資料](https://superwhisper.com/docs/models/voice) は端末内の Whisper に whisper.cpp を使うと明記している。多言語版の Tiny は公称75 MB、Base は150 MB、Small は500 MB。以下の実測は別の配布形式で、数字をそのまま比較できない。
- Superwhisper の [Vocabulary](https://superwhisper.com/docs/get-started/interface-vocabulary) では認識時の候補と認識後の置換を分け、多すぎる候補や他言語の単語が認識に影響すると説明している。[文脈の利用](https://superwhisper.com/docs/get-started/introduction) は選択中の文章やクリップボードも対象にする。Cross Recorder では候補の取得先をウィンドウ名に絞り、録音中のコピー操作に干渉しない。
- Cross Recorder でまず試すのは用語を認識前に伝える方法。Apple Speech の [contextualStrings](https://developer.apple.com/documentation/speech/sfspeechrecognitionrequest/contextualstrings) は候補を示すための仕組みで、特定の綴りを保証しない。候補を使って認識後の本文を置換したり、文体を書き換えたりする処理は加えない。

## 専門用語・漢字・日英混在で変わる結果

**Qwen で日本語を指定すると、日英混在の全文一致は2件から8件に増えた。一方、英語だけの文で英語の語列を保てた件数は6件から1件に減った。** いずれも同じ英語の8フレーズを使い、用語のヒントを与えずに比べた。

[合成音声72件を9モデル・18条件で認識した結果](cases.jsonl) から代表例を抜粋した。容量は推論用ファイルの合計。用語は[辞書](terms.json)の12語を2文ずつ、未登録は別の12語を1文ずつ使った。「用語＋文」は指定の綴りと全文の両方が合った件数。「置換後」は同じ出力にアプリの辞書16件を適用した結果。漢字は同音語6組の目的の表記、混在は日英が交互に出る文の全文、英語は英語だけの発話で指定の語列が残った件数を示す。

| 設定 | 容量 MB | 用語＋文 /24 | 置換後 /24 | 未登録の綴り /12 | 漢字 /12 | 混在 /8 | 英語 /8 |
|---|---:|---:|---:|---:|---:|---:|---:|
| ReazonSpeech Zipformer | 73 | 0 | 7 | 1 | 9 | 0 | 3 |
| Whisper base 自動 | 161 | 2 | 6 | 1 | 4 | 0 | 6 |
| SenseVoice 自動 | 240 | 0 | 6 | 0 | 10 | 3 | 6 |
| Whisper small 自動 | 375 | 4 | 11 | 2 | 7 | 0 | 7 |
| Parakeet 日本語 CTC | 656 | 0 | 4 | 0 | 9 | 0 | 0 |
| Haas 日本語 v1.0 | 659 | 0 | 8 | 0 | 11 | 0 | 0 |
| Cohere Transcribe 2 Nano 自動 | 955 | 10 | 19 | 4 | 9 | 3 | 7 |
| Qwen3-ASR 0.6B 自動 | 987 | 4 | 8 | 4 | 8 | 2 | 6 |
| 同・自動＋16語提示 | 987 | 8 | 11 | 6 | 9 | 5 | 7 |
| 同・日本語 | 987 | 4 | 11 | 4 | 9 | 8 | 1 |
| 同・日本語＋16語提示 | 987 | 7 | 11 | 4 | 9 | 8 | 4 |
| Whisper turbo 自動 | 1,037 | 8 | 18 | 3 | 9 | 1 | 6 |

- **認識前のヒント**で Qwen 自動の `ポストグレスケル` は `PostgreSQL` になった。一方で `TypeScriptクリプト` や、「仕様」を「使用」とする `APIの使用` も出た。用語の綴りだけで採点すると11/24件が合うが、文も合うのは8件。
- **認識後の置換**で Cohere の成功は10件から19件に増えた。用語を含まない対照8文では、18設定とも置換前後の誤挿入は0件だった。
  辞書の「スラック」を `Slack` に置き換えても、「新しいスラックスを買いました」のように前後のカタカナとつながる場合はそのまま残す。
  「スラックアプリ」も変換するには、続くカタカナを含めた語を登録する。

話者を替えて日本語と英語の音声をつないだ短文で、同じ人が自然に言語を切り替える発話は未検証。Whisper は実行環境の出力上限で打ち切られた例も含む。話者、モデルの量子化方法、認識の設定が変われば結果も変わる。

## 実録で試す順序

**最初に、同じ Mac の同じ音声で、用語のヒントだけを変える。** モデルを入れ替える前に、録音・認識・表記のどこで直るかを確認できる。

1. **Mac の標準認識**。指定した[言語](https://developer.apple.com/documentation/speech/sfspeechrecognizer/init%28locale%3A%29)が実際に選ばれ、[端末内認識](https://developer.apple.com/documentation/speech/sfspeechrecognitionrequest/requiresondevicerecognition)が使えると確認した上で、[contextualStrings](https://developer.apple.com/documentation/speech/sfspeechrecognitionrequest/contextualstrings) にウィンドウ名の短い候補を渡す。Apple の目安は1項目1〜2語、合計100件以内。長い置換先やクリップボードの中身は渡さない。効かなければ日本語の音素対応を確認して[語句の頻度と発音の指定](https://developer.apple.com/videos/play/wwdc2023/10101/)を試す。
2. **容量を抑えた日本語用**。[chibi-tts](https://github.com/simulacra-inc/chibi-tts) は音声合成。同じ開発元の [chibi-asr](https://nyosegawa.com/posts/chibi-asr/) は読みと漢字かな交じり文を出す。ブラウザ用モデルは公称18 MB（int4）または30 MB（int8）。[Haas-ja-v1.5](https://github.com/third-intelligence/Haas-ASR/blob/main/ondevice/gguf/README.md) は公称344 MB（GGUF Q4_K）で、逐語モードと `--word "pnpm=ピーエヌピーエム"` のような表記と読みの指定ができる。どちらも未測定で、表の Haas v1.0 とは別に評価する。
3. **複数の OS と言語**。[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) は macOS・Windows・Linux に対応する。日英混在は [Qwen3-ASR 0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B)（30言語）、逐語の議事録は [Cohere Transcribe 2 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)（14言語）を優先して試す。発言の時刻は Cohere の単語ごとの時刻、または Qwen の別モデルで求める方法を検証する。各言語の精度や、実行環境が時刻を返せるかは個別に確かめる。

毎回同じ表記にしたい語には既存の辞書も使える。クラウドの[専門語指定](https://docs.soniox.com/stt/concepts/context)は、音声と語彙の送信を本人が選んだ場合だけ比較する。

### 採用の条件

- 同じ話者が開始キー直後と録音開始音の後に、同じ語を文頭・文中で話す。録音を固定して、ヒントなし、用語あり、読みありを比較する。複数話者で試し、調整に使わなかった文章でも、用語と全文の両方が合う件数が増えるかを見る。
- 同音語、似た略語、一般語、否定、数値、URL、コード、引用を含む対照で、新しい誤変換があれば自動適用を見送る。原文を残し、要約や推測による補完はしない。
- 音声入力は停止から貼り付けまでの中央値と遅い側の値（95パーセンタイル）、モデル初回起動とメモリ使用量を測る。会議は長い録音の境界で発言の抜け、重複や時刻のずれがないかも確認する。

## 採点と音声の再現

保存済みの出力はリポジトリのルートで[再採点](verify.ts)できる。モデルも音声ファイルも不要。置換後の列だけは、実行時点の `formatDictation` に `cleanup: false` と [16件の辞書](terms.json) を渡して計算する。

```sh
bun docs/research/ja-en-asr/verify.ts
bun docs/research/ja-en-asr/verify.ts --initials
```

- 綴りは全角と半角などの違いをそろえ（Unicode NFKC）、前後に半角英数字・下線がないことを確認する。大文字・小文字と語中の空白を区別する。略語の4文字一致と対照への誤挿入の判定では、大小文字と文字間の空白も無視する。
- 全文は NFKC、小文字化、空白と句読記号の除去後に比較する。英語は単語の並び、漢字は該当表記の有無を調べる。用語や漢字の一致だけでは文の正しさを保証できない。

<details>
<summary>同じ短文の音声を作る手順と認識の設定</summary>

[音声生成スクリプト](synthesize.py) は JSONL の `spoken` を読み、16 kHz モノラルの PCM16 WAV を新規ディレクトリに作る。日本語は Open JTalk、`[en]` 内は [Piper の英語モデル](https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_US-ljspeech-medium.tar.bz2) で合成し、言語の切り替わりに100ミリ秒、両端に各160ミリ秒の無音を加える。略語の追試には英語モデルは不要。

Python 3.12 と FFmpeg 7.1.5 を使った。以下の `/path/to/vits-piper-en_US-ljspeech-medium` は展開先に置き換える。

```sh
work=$(mktemp -d)
python3 -m venv "$work/venv"
"$work/venv/bin/python" -m pip install numpy==2.3.5 soundfile==0.14.0 \
  pyopenjtalk-plus==0.4.1.post11 sudachidict-core==20261015 \
  piper-tts==1.4.1 sherpa-onnx==2.0.4
script=docs/research/ja-en-asr/synthesize.py
"$work/venv/bin/python" "$script" --initials "$work/initials"
"$work/venv/bin/python" "$script" /path/to/vits-piper-en_US-ljspeech-medium "$work/main"
```

macOS 14 以降で音声認識が許可済みなら、上で作った同じ WAV を Apple Speech で比較できる。リポジトリのルートでネイティブヘルパーをビルドし、候補なし、関連語、別の略語、無関係な語の順で試す。実際のウィンドウは読まない。

```sh
bash scripts/build-native.sh
for terms in '[]' '["pnpm"]' '["npm"]' '["GitHub","TypeScript"]'
do
  printf '%s\n' "$terms"
  printf '%s' "$terms" | build/native/transcribe-audio \
    "--local-only=$work/initials/start1_normal.wav" --language ja-JP --window-terms-stdin
  printf '\n'
done
```

まず標準エラーの `started` で `windowTermsApplied` が1回目だけ `false`、残りの3回では `true` になっていることを確かめる。`true` は候補を設定できたことを表す。端末内認識が使えない場合は処理が失敗し、認識器が別の言語を選んだ場合は候補を使わない。その場合は比較から外す。

次に標準出力の全文を比べる。文頭の1件で違いがあっても、残る15件で前後の語や別の略語が変わらないかを確かめる。

### macOS 26 で発話の欠落と候補選択を切り分ける

同じ WAV を [SpeechTranscriber](https://developer.apple.com/documentation/speech/speechtranscriber/preset) に渡し、確定した区間ごとの原文と別候補を調べる。[比較用 CLI](apple.swift) はアプリに同梱しない。Xcode 26 以上と端末にインストール済みの対象言語の音声認識モデルが必要。追加のダウンロードやクリップボード操作は行わない。

```sh
swiftc -parse-as-library docs/research/ja-en-asr/apple.swift -o "$work/apple"
"$work/apple" --self-test
"$work/apple" "$work/initials/start1_normal.wav" ja-JP
"$work/apple" "$work/initials/start1_normal.wav" ja-JP --rank pnpm npm
```

1. 無音を挟む WAV でも、前後の発言が `phrases` の `raw` に残るかを聴き比べる。`start` と `end` は録音先頭からの秒数。時刻の空白だけで発言の欠落とは判定できない。
2. 綴りが違うときや原文が空のときは `alternatives` に正解があるかを見る。`--rank` の後の語（最大3つ）は認識後に端末内の [Foundation Models](https://developer.apple.com/documentation/foundationmodels) だけに渡す。正解が候補にない場合は認識側の課題として数える。
3. 各区間の候補順をずらしても同じ文が選ばれた場合だけ `rank.status` が `agreed` になり、`index` が付く。0 が原文、1 が最初の別候補。順序を変えて選択が安定しても、正解とは限らない。`npm` などの対照例も確認する。

`asrMs` はモデルの利用可否の確認から認識終了まで、`rankMs` は2通りの順序での選択を含む追加時間。候補なし、モデル利用不可、不一致、選択失敗も区別して原文を残す。標準出力には認識内容を含むため、公開する結果には合成音声を使う。

認識には [sherpa-onnx の配布モデル](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) と Python 版 2.0.4 を使った。Cohere のみ C++ nightly `a6201488`。各 WAV は独立に処理し、指定がなければ `greedy_search` で各段階の最有力候補を選んだ。以下は Linux で再推論する場合の設定。Apple Speech の比較とは別に実行する。

| 出力キー | 配布名の `sherpa-onnx-` に続く部分と指定 |
|---|---|
| `qwen` | `qwen3-asr-0.6B-int8-2026-03-25`。言語は自動、`-ja` は `language=Japanese`。主試験の `-hints` は辞書の `to` を順にカンマで連結して `hotwords` に渡す。追試の `-site`、`-editor`、`-near`、`-other` は追加比較表の「認識器に渡した候補」を `hotwords` に渡す。`-auto` は自動、`-1` は `pnpm`、`-3` は `pnpm,npm,PM`。生成上限128トークン、入力との合計上限512、温度0.000001、乱数シード42。 |
| `cohere-auto`、`cohere-ja` | `cohere-transcribe-2.0-nano-int8`。言語は `auto` または `ja`、`transcript_mode=verbatim`。 |
| `zip`、`sense`、`para` | 順に `zipformer-ja-en-reazonspeech-2025-01-17` の int8、`sense-voice-zh-en-ja-ko-yue-int8-2024-07-17` の言語自動・数字などの表記変換（ITN）有効、`nemo-parakeet-tdt_ctc-0.6b-ja-35000-int8` の CTC。 |
| `haas` | `nemo-haas-ja-v1.0-int8`。`-beam` と `-kana` は `modified_beam_search`、4候補、BPE。`-kana` は辞書の `from`（追試は3語の読み）を1行1件で指定し、重み1.5。 |
| `base`、`small`、`turbo` | `whisper-base`、`whisper-small`、`whisper-turbo` の int8。文字起こしモード、日本語指定、`-auto` のみ言語自動。既定の秒あたり6トークンの制限を使用。 |

容量は推論に使ったモデルと語彙ファイルの合計（100万バイト単位）。Linux の共有 CPU（AMD EPYC 9V74、2スレッド）で、主試験の全72件を各1回測定した。モデルを読み込んで1件試走した後、波形を読み終えてから結果が返るまでの中央値は Zipformer が89ミリ秒、Cohere 自動が378ミリ秒、Qwen 日本語が1,314ミリ秒。プロセスの最大常駐メモリは順に約243、1,460、1,780 MB だった。ほかの処理も動く環境での参考値で、録音や貼り付けの時間は含まない。

</details>
