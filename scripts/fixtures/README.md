# 日本語の長文を最後まで認識できるか確認する

[2分間の音声](./long-ja.m4a) と [読み上げ原稿](./long-ja.txt) を使う。先頭は「東京駅」、中盤に「図書館」があり、最後は「青い空です」で終わる。

macOS 14 以降で日本語のオンデバイス音声認識を利用できる環境と、Xcode Command Line Tools、Bun が必要。リポジトリのルートで次を実行する。

```sh
bash scripts/build-native.sh
bun scripts/check-long-speech.ts --pauses
bun scripts/check-long-speech.ts
```

初回は音声認識を許可する。スクリプトは macOS の afconvert で音声を録音と同じ形式の WAV に変換する。マイクや入力先アプリは使わない。終了時に一時ファイルを削除する。

- `--pauses` は冒頭3行を使い、各行の後に2秒ずつ無音を追加する。末尾の無音も含めて36.21秒のファイルを Swift の音声認識ヘルパーに一度だけ渡す。アプリによる再分割や再試行を介さず、「東京駅」「バス」「芝生」がすべて残るか確認する。
- 引数なしでは、2分間の音声全体をアプリの NativeTranscription 経由で文字起こしする。分割や再試行を含めて原稿12行を確認する。

どちらも結果の全文を表示し、原稿の各行から選んだ目印が順番に1回ずつ現れることと、句読点と空白を除いた文字数が原稿の ±10% 以内であることを確認する。最後の一行しか返らない場合や途中の行が抜けた場合は失敗する。表記の揺れで失敗することや、短い脱落を見逃すこともあるため、表示された文と原稿も見比べる。

アプリで同じ音声を録音した場合は、ライブラリから最新の文字起こしをコピーし、UTF-8 のテキストファイルに保存すると同じ判定を試せる。2分版は transcript.txt、冒頭3行の版は three-lines.txt に保存する。この場合は音声認識を実行しない。

```sh
bun scripts/check-long-speech.ts transcript.txt
bun scripts/check-long-speech.ts --pauses three-lines.txt
```

## 書き出した録音を Mac 上で文字起こしする

macOS 14 以降で `bash scripts/build-native.sh` を実行し、音声認識の許可と対象言語のオンデバイス認識を確認しておく。
次のコマンドは MP3、M4A、16 ビット PCM の WAV に対応し、言語を省略すると日本語を使う。

```sh
bun scripts/transcribe-local.ts "$HOME/Downloads/recording.mp3" ja-JP
```

音声は Mac 内で処理し、原音を変更せずに文字起こし本文だけを標準出力に書き出す。
ライブラリへの保存や権限の要求は行わない。
終了コードは未認識区間がなければ `0`、本文に未認識区間の時刻が残れば `2`、失敗時は `1`。

### 長い間を挟んだ MP3 を File メニューで試す

Mac のアプリでは、先に **File → Transcribe Audio File…** を選び、日本語と端末内の音声認識を使って試す。テスト用の MP3 は FFmpeg（libmp3lame を含む）で作れる。リポジトリのルートから次を実行すると、3行目と4行目の間に100秒間の小さな雑音が入る。声を含まない区間を無音として飛ばせず、音声認識が発話なしと判定する場面を想定した素材。

```sh
work=$(mktemp -d)
ffmpeg -nostdin -hide_banner -loglevel error -i scripts/fixtures/long-ja.m4a \
  -f lavfi -i "anoisesrc=color=pink:sample_rate=16000:duration=100:amplitude=0.02:seed=42" \
  -filter_complex "[0:a]asplit[begin][end];[begin]atrim=end=30.21,asetpts=PTS-STARTPTS[before];[end]atrim=start=30.21,asetpts=PTS-STARTPTS[after];[before][1:a][after]concat=n=3:v=0:a=1[out]" \
  -map "[out]" -ar 16000 -ac 1 -c:a libmp3lame -b:a 64k "$work/pause-test.mp3"
printf '%s\n' "$work/pause-test.mp3"
```

**Choose audio…** で表示されたファイルを選ぶ。**Show in Finder** で開いたテキストの「東京駅」「芝生」「売店」「青い空」が順に一度ずつあるか、間に話していない言葉が入っていないかを確認する。音声認識が間を未認識とした場合はその時刻が残る。同じファイルをもう一度選んでも先のテキストを上書きしないこと、別のアプリに貼り付けないことも確認する。

## 合成音声の出典

原稿を pyopenjtalk-plus 0.4.1.post11 で1行ずつ音声合成し、連結して末尾に無音を加えた。音声は AAC、モノラル、16 kHz、120秒。合成時の設定は `speed=0.7933`。音声モデル自体は含まない。

[HTS Voice “Mei”](http://www.mmdagent.jp/) (mei_normal), released by the MMDAgent Project Team.
Copyright © 2009–2013 Nagoya Institute of Technology, Department of Computer Science.
[Creative Commons Attribution 3.0](https://creativecommons.org/licenses/by/3.0/).
