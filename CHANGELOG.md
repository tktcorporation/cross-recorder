# cross-recorder

## 0.25.0

### Minor Changes

- [#248](https://github.com/tktcorporation/cross-recorder/pull/248) [`24fe531`](https://github.com/tktcorporation/cross-recorder/commit/24fe531d4b37a358f4d85b5708eb0052dc11beaf) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Require macOS 26 or later. The bundled helpers for system audio, dictation, transcription and the menu bar already needed it, and the app now says so.

### Patch Changes

- [#248](https://github.com/tktcorporation/cross-recorder/pull/248) [`35c9b7d`](https://github.com/tktcorporation/cross-recorder/commit/35c9b7d1588c865943a84568e322a2cc0a5dc76e) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Give the app and installers their own icon on macOS and Windows.

- [#248](https://github.com/tktcorporation/cross-recorder/pull/248) [`7fddc3f`](https://github.com/tktcorporation/cross-recorder/commit/7fddc3f733759ac8e542aad376170a3e19624fa3) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Mark the Settings button when an update is waiting, so you can find it without opening Settings first.

## 0.24.0

### Minor Changes

- [#234](https://github.com/tktcorporation/cross-recorder/pull/234) [`c9d908f`](https://github.com/tktcorporation/cross-recorder/commit/c9d908fe521d9d1ac96f3ac8ff469e5d1f955b47) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 履歴から略語を音声入力の表記辞書に登録するとき、同じ略語の別の表記も選んで保存できます。
  たとえば、日本語の文字起こしで `PNPM` を `pnpm` に直すとき、`P N P M` と `ピーエヌピーエム` も選べます。追加した表記は設定から個別に削除できます。

- [#231](https://github.com/tktcorporation/cross-recorder/pull/231) [`a3d26c7`](https://github.com/tktcorporation/cross-recorder/commit/a3d26c7af3d016b907b260d63f84f0a9af0235c2) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Mac の音声入力で、設定の「Speech recognition」から SpeechTranscriber を選べます。macOS 26 以降で対応する言語のモデルを使い、認識できない区間は従来の方式で端末内で再試行します。既定の設定と会議の認識方式は変わりません。

- [#245](https://github.com/tktcorporation/cross-recorder/pull/245) [`b9d9dd1`](https://github.com/tktcorporation/cross-recorder/commit/b9d9dd1e84243fa4666f71780cf5508582bcb54c) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Mac で Fn を離してから文字が入力されるまでの時間を測れます。録音していないときにメニューバーのアイコンを Option＋クリックし、「Measure Paste Time…」を選んでください。

- [#247](https://github.com/tktcorporation/cross-recorder/pull/247) [`d9877c8`](https://github.com/tktcorporation/cross-recorder/commit/d9877c889a30430f4ed601fa2bbe970358c4c003) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Mac で別のアプリに音声入力すると、停止から ⌘V の送信までの時間を自動で測ります。
  メニューバーのアイコンを Option＋クリックすると、初回から結果を確認できます。
  対応する入力欄では、文字数とカーソル位置の変化を検知するまでの時間も表示します。

### Patch Changes

- [#226](https://github.com/tktcorporation/cross-recorder/pull/226) [`fb9f69e`](https://github.com/tktcorporation/cross-recorder/commit/fb9f69edb073c6d84153d1f39764c4f46a6dc712) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音中に Apple Speech の端末内認識が一部の区間で失敗しても、その後の音声の処理を続けます。録音後の文字起こしで、失敗した区間の認識を再試行します。

- [#244](https://github.com/tktcorporation/cross-recorder/pull/244) [`6b059bf`](https://github.com/tktcorporation/cross-recorder/commit/6b059bff7d508b5a23f792ca21b59ee097637244) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Mac の Apple Speech で長い音声入力や会議を文字起こしするとき、録音済みの区間を早めに認識し、停止後に処理する音声を減らします。

- [#236](https://github.com/tktcorporation/cross-recorder/pull/236) [`fadf1a8`](https://github.com/tktcorporation/cross-recorder/commit/fadf1a8dd3326af0164834afcdb57f6c04deb906) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力や会議の再認識で一部の発話だけが戻ったとき、未認識の表示が消える問題を修正しました。認識できた言葉を残し、音声が残っている区間を履歴から再試行できます。

- [#238](https://github.com/tktcorporation/cross-recorder/pull/238) [`6c10818`](https://github.com/tktcorporation/cross-recorder/commit/6c10818d8a6800524050c54dec907a0d4ed2a4ec) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力で「えっと、と2回言いました。」のように、言葉そのものを話題にしたときに「えっと」が消える問題を修正しました。

- [#237](https://github.com/tktcorporation/cross-recorder/pull/237) [`f768f82`](https://github.com/tktcorporation/cross-recorder/commit/f768f820d6910c8eb7f7de479308406d7f8d9f96) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Linux で音声入力の準備に時間がかかると、文字が入力欄に挿入されず手動で貼り付ける必要があった問題を改善しました。

- [#230](https://github.com/tktcorporation/cross-recorder/pull/230) [`bcfcb76`](https://github.com/tktcorporation/cross-recorder/commit/bcfcb760e3645c55ec36a444a9fd266ca1e8c55b) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS 26 以降で、音声認識ツールが SpeechTranscriber の確定した発言を録音順につなぎ、時刻とともに返せるようになりました。アプリの既定の認識方式は変わりません。

- [#227](https://github.com/tktcorporation/cross-recorder/pull/227) [`34da050`](https://github.com/tktcorporation/cross-recorder/commit/34da0506cc3644e4ec3337a604d888bb069a4f6e) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力で英大文字が1文字ずつ空白で区切られているとき、表記辞書が略語の一部だけを置き換える問題を修正しました。
  たとえば、`N P M` を `npm` に変換するよう登録しても、`T N P M` はそのまま残ります。

- [#239](https://github.com/tktcorporation/cross-recorder/pull/239) [`112bf7d`](https://github.com/tktcorporation/cross-recorder/commit/112bf7db7d08ba5bd7ed407bbdd6f4a2ac4d287d) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力の表記辞書で、略語の一部だけが置き換わる問題を修正しました。
  たとえば、`P M` を `PM` に変換するよう登録しても、`BN P M` はそのまま残ります。全角と半角が混ざった `ＴNPM` の中の `NPM` も書き換えません。

- [#233](https://github.com/tktcorporation/cross-recorder/pull/233) [`1dd86ef`](https://github.com/tktcorporation/cross-recorder/commit/1dd86efc0bc31f5faaad15d250acd5fb0f5ff48e) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力の表記辞書がカタカナ語の一部だけを置き換える問題を修正しました。
  たとえば、`スラック` を `Slack` に変換するよう登録しても、`スラックス` はそのまま残ります。

- [#242](https://github.com/tktcorporation/cross-recorder/pull/242) [`ec57f7e`](https://github.com/tktcorporation/cross-recorder/commit/ec57f7e1b9e31eaa38ea96c8014c81124581d796) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音履歴が多いとき、マイクでの音声入力を止めてから認識を開始し、原文を保存するまでの待ち時間を短縮しました。

- [#233](https://github.com/tktcorporation/cross-recorder/pull/233) [`3e3e3fa`](https://github.com/tktcorporation/cross-recorder/commit/3e3e3fad47672b2f01c897c1e2d2c471e1e62284) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 設定画面のバージョン番号と更新状況を、フェードなしですぐに表示します。

- [#240](https://github.com/tktcorporation/cross-recorder/pull/240) [`1555a9c`](https://github.com/tktcorporation/cross-recorder/commit/1555a9c15ece6da104059dcbdecc0c0a982187df) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力の前に、設定の表記辞書で略語の綴りをまとめて登録できます。
  たとえば、日本語の音声認識を選び、Written に `pnpm` と入力すると、`PNPM`、`P N P M`、`ピーエヌピーエム` から変換したい表記だけを選んで保存できます。

- [#243](https://github.com/tktcorporation/cross-recorder/pull/243) [`e4a0e78`](https://github.com/tktcorporation/cross-recorder/commit/e4a0e78dd97a3e3c0a2c2a6b9911fb4c290af7ad) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 長い日本語・中国語の音声入力や会議で、録音を分けて認識したときに、長い間を挟んだ数字や大文字の略語がつながる問題を修正しました。たとえば「15」と「0」の発話が2秒以上離れていれば「15 0」と区切ります。

## 0.23.0

### Minor Changes

- [#220](https://github.com/tktcorporation/cross-recorder/pull/220) [`01a0f4c`](https://github.com/tktcorporation/cross-recorder/commit/01a0f4c1b3ebb1acbda96aabc14734473b64e6de) Thanks [@tktcorporation](https://github.com/tktcorporation)! - In Settings → Personal dictionary, you can choose Apple Intelligence on a compatible Mac or local Qwen3 via Ollama to remove English and Japanese fillers from dictation. Standard cleanup remains the default. The original transcript stays in Library.

- [#212](https://github.com/tktcorporation/cross-recorder/pull/212) [`cc5d0a6`](https://github.com/tktcorporation/cross-recorder/commit/cc5d0a67e99b9597e6c6176e5ef672f363449c65) Thanks [@tktcorporation](https://github.com/tktcorporation)! - On Mac, dictation setup now shows one missing permission at a time. You can request access from the practice step and check it again when you return from System Settings.

- [#214](https://github.com/tktcorporation/cross-recorder/pull/214) [`ba2959b`](https://github.com/tktcorporation/cross-recorder/commit/ba2959b8556a11347c9cc2a770474acae7286d8f) Thanks [@tktcorporation](https://github.com/tktcorporation)! - On Mac, ⌘Q now keeps Cross Recorder running in the background. Click its menu bar icon to check the recording status, or right-click to open history, paste your last dictation, restart or quit completely.

- [#213](https://github.com/tktcorporation/cross-recorder/pull/213) [`a67fadf`](https://github.com/tktcorporation/cross-recorder/commit/a67fadfb027252306c0633cbf114b15e49db6d2d) Thanks [@tktcorporation](https://github.com/tktcorporation)! - On Mac, choose File → Transcribe Audio File… to turn a saved MP3, M4A or WAV into a text file in Downloads. On-device Apple Speech keeps your audio local. If recognition misses a section, the text shows its time range.

- [#216](https://github.com/tktcorporation/cross-recorder/pull/216) [`4251f6f`](https://github.com/tktcorporation/cross-recorder/commit/4251f6f6d373f65e59ee2f4be94f1f46b3f717db) Thanks [@tktcorporation](https://github.com/tktcorporation)! - On Mac, right-click the menu bar icon to change the microphone for Voice or Meeting and the speech language for both.

- [#211](https://github.com/tktcorporation/cross-recorder/pull/211) [`7e1eb6f`](https://github.com/tktcorporation/cross-recorder/commit/7e1eb6f12ece7b12c970f65118c0ed8060241617) Thanks [@tktcorporation](https://github.com/tktcorporation)! - On macOS, you can let Apple Speech use up to three terms from the active window title to help recognize technical names during on-device dictation. This option is off by default.

### Patch Changes

- [#219](https://github.com/tktcorporation/cross-recorder/pull/219) [`2eb2285`](https://github.com/tktcorporation/cross-recorder/commit/2eb22857750485b478292643ba410efec23ddbbb) Thanks [@tktcorporation](https://github.com/tktcorporation)! - On macOS, optional window title hints for on-device dictation now include terms such as `C++`, `C#`, `k8s` and `OAuth2`. When the title contains `pnpm-lock.yaml`, Apple Speech can receive `pnpm` as a spelling hint.

- [#206](https://github.com/tktcorporation/cross-recorder/pull/206) [`75ed245`](https://github.com/tktcorporation/cross-recorder/commit/75ed2459eda25e868f08f35e1059f0f37409a0f3) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep late transcripts in the Library without automatically pasting or copying them when the computer wakes after the recognition timeout.

- [#222](https://github.com/tktcorporation/cross-recorder/pull/222) [`0fa45e3`](https://github.com/tktcorporation/cross-recorder/commit/0fa45e3caf7c09a516f00154cc6b35777b085829) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep consecutive phrases and the words before a correction in Apple Speech transcripts. Dictation and meetings also check for missed speech at the eight-second boundary and preserve the original text if a local retry fails.

- [#217](https://github.com/tktcorporation/cross-recorder/pull/217) [`0f40b96`](https://github.com/tktcorporation/cross-recorder/commit/0f40b961067b86414c4e607dc7e6fcab3877dc24) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Read, search and copy microphone transcripts in Library as one text with a line break wherever Apple Speech missed a section. You can check gap times beside the transcript or at the end of a text file saved with Transcribe Audio File.

- [#221](https://github.com/tktcorporation/cross-recorder/pull/221) [`364693b`](https://github.com/tktcorporation/cross-recorder/commit/364693bb408fbed4366cdc6128c416ed1954dcee) Thanks [@tktcorporation](https://github.com/tktcorporation)! - When the microphone cuts out during Mac dictation, Apple Speech can now transcribe the saved audio from both sides of the interruption as one passage in Library. The original audio stays available, and the app never automatically pastes or copies the partial result.

- [#209](https://github.com/tktcorporation/cross-recorder/pull/209) [`6f724e5`](https://github.com/tktcorporation/cross-recorder/commit/6f724e5d7bb13c294d90f321b4af12f060ab2584) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep the words before and after a long pause in Library when Apple Speech misses part of a dictation. Retry the marked sections without automatically pasting an incomplete transcript.

## 0.22.0

### Minor Changes

- [#201](https://github.com/tktcorporation/cross-recorder/pull/201) [`cef34af`](https://github.com/tktcorporation/cross-recorder/commit/cef34afef20345df06064d7acd0fb996b69cff9f) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Choose separate macOS shortcuts for hold-to-talk and hands-free dictation. Existing Fn and Fn+Space bindings continue to work.

### Patch Changes

- [#195](https://github.com/tktcorporation/cross-recorder/pull/195) [`29b6f7a`](https://github.com/tktcorporation/cross-recorder/commit/29b6f7abf7a4e9c9ed83de33fa98fd8207d93782) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Defer the macOS audio maintenance triggered by dictation until the paste attempt finishes.

- [#194](https://github.com/tktcorporation/cross-recorder/pull/194) [`cf9bc88`](https://github.com/tktcorporation/cross-recorder/commit/cf9bc88dbd4199afe008a37d08c91aaaa41eaa30) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Give automatic dictation priority over audio compression when a recording is saved on macOS.

- [#205](https://github.com/tktcorporation/cross-recorder/pull/205) [`892c496`](https://github.com/tktcorporation/cross-recorder/commit/892c496c98a16546bf000cdd696c5b5f78d44a37) Thanks [@tktcorporation](https://github.com/tktcorporation)! - On macOS, pressing the additional hands-free shortcut while holding the dictation key now keeps recording when you release the keys, even while the microphone is starting.

- [#198](https://github.com/tktcorporation/cross-recorder/pull/198) [`72c64ca`](https://github.com/tktcorporation/cross-recorder/commit/72c64ca38eafa3cc4a2f68142a5e52eec591ae41) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep the previous transcript file intact if saving a new transcription fails partway through.

- [#197](https://github.com/tktcorporation/cross-recorder/pull/197) [`9584f81`](https://github.com/tktcorporation/cross-recorder/commit/9584f810cdef33b1750740114d3bb016b8533007) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep updated transcripts, notes and audio when a recording changes during background cleanup on macOS.

- [#199](https://github.com/tktcorporation/cross-recorder/pull/199) [`692bf6b`](https://github.com/tktcorporation/cross-recorder/commit/692bf6bf726720caa1754dff3de1ae0840531156) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Retry a failed transcript history write once without repeating speech recognition or rewriting the saved text file.

- [#200](https://github.com/tktcorporation/cross-recorder/pull/200) [`e5c1eae`](https://github.com/tktcorporation/cross-recorder/commit/e5c1eae2527b28e925b85bfb82353ea10aaa8aab) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Retry a failed history write once before starting transcription so a temporary file lock does not force a manual retry.

- [#203](https://github.com/tktcorporation/cross-recorder/pull/203) [`e34fb06`](https://github.com/tktcorporation/cross-recorder/commit/e34fb065397d3eb001d03619836cb4313f096941) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Show Hold and Hands-free as the two ways to dictate on macOS and keep the global shortcut available under Hands-free.

- [#202](https://github.com/tktcorporation/cross-recorder/pull/202) [`704f68b`](https://github.com/tktcorporation/cross-recorder/commit/704f68b8d459bdf0d510146503c93b1cead5636d) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Group macOS dictation shortcuts together in Settings and show how hands-free recording extends hold to talk.

## 0.21.1

### Patch Changes

- [#180](https://github.com/tktcorporation/cross-recorder/pull/180) [`cbd2f20`](https://github.com/tktcorporation/cross-recorder/commit/cbd2f203d62457182c4eb44f061e6ad4d202de5f) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Release partially opened tracks when recording setup fails so retries do not exhaust file handles or overwrite existing audio.

- [#186](https://github.com/tktcorporation/cross-recorder/pull/186) [`e161c35`](https://github.com/tktcorporation/cross-recorder/commit/e161c35ac87aface95eccd6a2cc28927134fbbcb) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep the previous transcript and timing information when a transcription retry returns empty text.

- [#185](https://github.com/tktcorporation/cross-recorder/pull/185) [`70b4b66`](https://github.com/tktcorporation/cross-recorder/commit/70b4b66c7c5ead638de11a1e7fa3c20a4cdee3fa) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep late dictation replies from overwriting the clipboard after the input target times out.

- [#188](https://github.com/tktcorporation/cross-recorder/pull/188) [`433aced`](https://github.com/tktcorporation/cross-recorder/commit/433aced4ebdfe81387a7394e9f73300b37388809) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep the surrounding meeting transcript and allow retrying suspected missing audio between recognized words.

- [#189](https://github.com/tktcorporation/cross-recorder/pull/189) [`fae768d`](https://github.com/tktcorporation/cross-recorder/commit/fae768d70d3a11132dbfb5f48d69772be1f3c419) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Exclude long pauses between recognized words when checking for missing speech at the start and end of a clip.

- [#187](https://github.com/tktcorporation/cross-recorder/pull/187) [`dc4ff93`](https://github.com/tktcorporation/cross-recorder/commit/dc4ff93fd41b1bc91532fd18c3509ecf820810ec) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Give the final words of a meeting more context when live transcription would leave a clip shorter than eight seconds.

- [#181](https://github.com/tktcorporation/cross-recorder/pull/181) [`bdfb561`](https://github.com/tktcorporation/cross-recorder/commit/bdfb561632a2ab004888a060dc9eb9f92cf79b9d) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Add opt-in macOS diagnostics for the time from a dictation shortcut to the first microphone audio written.

- [#184](https://github.com/tktcorporation/cross-recorder/pull/184) [`dcfa652`](https://github.com/tktcorporation/cross-recorder/commit/dcfa652a96a71137da49d5b825835fd5c2cf5bb3) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep queued microphone and system audio when a native capture error arrives during save. The recording is still marked incomplete.

- [#183](https://github.com/tktcorporation/cross-recorder/pull/183) [`4e0e329`](https://github.com/tktcorporation/cross-recorder/commit/4e0e329fcdde585264e7dd069a558d165e1efec4) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep the original audio and prevent automatic insertion when Web Audio cannot finish saving a recording.

- [#179](https://github.com/tktcorporation/cross-recorder/pull/179) [`635ac98`](https://github.com/tktcorporation/cross-recorder/commit/635ac98e72697241a17bf923bbce26081a824f53) Thanks [@tktcorporation](https://github.com/tktcorporation)! - On macOS, Fn and the global shortcut can start dictation with one fewer round trip to the desktop process when native microphone support is ready.

- [#190](https://github.com/tktcorporation/cross-recorder/pull/190) [`28c736b`](https://github.com/tktcorporation/cross-recorder/commit/28c736bdc2e3ebe02090a6ffa798d061ff0ae35f) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Reuse verified live transcripts when the last 44–45 seconds of a recording end in silence.

- [#191](https://github.com/tktcorporation/cross-recorder/pull/191) [`849bbc3`](https://github.com/tktcorporation/cross-recorder/commit/849bbc3f1ff5b86c4a1c725ed61ace975f405a66) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Skip redundant disk checks for expired audio when maintaining the recording library after dictation.

- [#182](https://github.com/tktcorporation/cross-recorder/pull/182) [`397bfc6`](https://github.com/tktcorporation/cross-recorder/commit/397bfc64076bfe29dd32c3fb25f1d92d6b2a1282) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep recording microphone and system audio if a volume meter update fails.

## 0.21.0

### Minor Changes

- [#174](https://github.com/tktcorporation/cross-recorder/pull/174) [`58339b3`](https://github.com/tktcorporation/cross-recorder/commit/58339b30394d7d520f293a6d82a0c0453282cf1a) Thanks [@tktcorporation](https://github.com/tktcorporation)! - On macOS, hold Fn (Globe) to dictate. Press Space while holding Fn to keep recording hands-free, then press Fn again to stop. Enable this in Settings. The completion tone now plays when Cross Recorder sends Paste, before it restores the clipboard.

### Patch Changes

- [#175](https://github.com/tktcorporation/cross-recorder/pull/175) [`6e1fea7`](https://github.com/tktcorporation/cross-recorder/commit/6e1fea7b4e901c0353342660276ec6385a25e21b) Thanks [@tktcorporation](https://github.com/tktcorporation)! - On macOS, the floating bar briefly says “Hold Fn longer” if you release Fn before the microphone is ready. Wait for the start tone before speaking.

- [#176](https://github.com/tktcorporation/cross-recorder/pull/176) [`5d1b030`](https://github.com/tktcorporation/cross-recorder/commit/5d1b030c17db1baa9427e6d27314185b0aef42f0) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Retry dictation sooner if you release Fn while the app is still preparing to open the microphone. A delayed response from the cancelled attempt cannot attach dictation to a later manual recording.

## 0.20.0

### Minor Changes

- [#157](https://github.com/tktcorporation/cross-recorder/pull/157) [`017136c`](https://github.com/tktcorporation/cross-recorder/commit/017136c866158271cdd4c81a6a215d187e997dce) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 会議の発言を音源と時刻付きで一つの議事録にまとめ、コピーやテキスト保存ができるようにしました。対応するMacでは録音中に端末内で認識した区間を再利用します。音声入力はマイク専用になりました。

### Patch Changes

- [#155](https://github.com/tktcorporation/cross-recorder/pull/155) [`f9c2145`](https://github.com/tktcorporation/cross-recorder/commit/f9c21450bc0cfd035c231dd0368e722ecdefc4ba) Thanks [@tktcorporation](https://github.com/tktcorporation)! - マイクや画面共有の選択待ちでも録音開始を取り消せるようにしました。取り消した後に許可した入力はすぐに解放します。

- [#154](https://github.com/tktcorporation/cross-recorder/pull/154) [`317276f`](https://github.com/tktcorporation/cross-recorder/commit/317276f47438a3f01379ab08ea702f7e2f49e4e1) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 議事録の録音開始時にシステム音声の権限確認が応答しなくても、停止してすぐに録音をやり直せるようにしました。

- [#170](https://github.com/tktcorporation/cross-recorder/pull/170) [`fc461e1`](https://github.com/tktcorporation/cross-recorder/commit/fc461e1d2d7f753e380c1684edcec53f155aaaf6) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音履歴の保存時に JSON のインデントを省き、音声入力の停止から貼り付けまでに読み書きするデータ量を減らしました。

- [#163](https://github.com/tktcorporation/cross-recorder/pull/163) [`27b9e98`](https://github.com/tktcorporation/cross-recorder/commit/27b9e98fc46b40488c3e4c86a03fc7adbae1a6aa) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Apple Speech の音声入力で途中の発言が抜けたと疑われる区間を再認識し、欠落の疑いが残る場合は不完全な文章の自動貼り付けを止めるようにしました。

- [#164](https://github.com/tktcorporation/cross-recorder/pull/164) [`d6de28c`](https://github.com/tktcorporation/cross-recorder/commit/d6de28c9c15b6e31e48e5756424a17bf6aa2aedd) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Apple Speech で音声入力や会議を文字起こしするとき、発話の合間に短い打鍵音が点在しても、不要な再認識が起きにくくなりました。

- [#158](https://github.com/tktcorporation/cross-recorder/pull/158) [`8bfd610`](https://github.com/tktcorporation/cross-recorder/commit/8bfd610095d643ad66a8b29f6a303ab6f631b9e4) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 会議の録音中、マイク側で発話を検出できなくても、同じ時間帯のシステム音声の先行認識を続けるようにしました。

- [#168](https://github.com/tktcorporation/cross-recorder/pull/168) [`5922aa9`](https://github.com/tktcorporation/cross-recorder/commit/5922aa9eb8fc61f7e1e9c5d62df7cc07e15a1366) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS の音声入力と会議で、録音の保存中に完了した Apple Speech の認識結果を再利用し、停止後の重複処理を減らしました。

- [#166](https://github.com/tktcorporation/cross-recorder/pull/166) [`259e572`](https://github.com/tktcorporation/cross-recorder/commit/259e57262dcdf286b3294e25a3e0343965b09d05) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS で「Paste last dictation」を有効にしていると、時間切れのあとに文字起こしが完了しても、時間切れから5分以内ならショートカットで貼り付けられるようになりました。

- [#171](https://github.com/tktcorporation/cross-recorder/pull/171) [`e0c665b`](https://github.com/tktcorporation/cross-recorder/commit/e0c665be87027062e069a4bfd6eb18d71323c6ce) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS の音声入力で、録音の追加と文字起こし待ちの記録を一度の保存にまとめ、貼り付け前に履歴全体を書き直す回数を減らしました。

- [#160](https://github.com/tktcorporation/cross-recorder/pull/160) [`6ada5e0`](https://github.com/tktcorporation/cross-recorder/commit/6ada5e008169b25a8597ff78510045bba22582fb) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 議事録で発言や未認識区間の時刻を選ぶと、その位置からすぐに会議の音声を再生できるようにしました。

- [#161](https://github.com/tktcorporation/cross-recorder/pull/161) [`ff3d57c`](https://github.com/tktcorporation/cross-recorder/commit/ff3d57cf7ff023404c0a0c5a6806bcde14605715) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS のショートカット音声入力でも、録音中に端末内で認識した区間を停止後に再利用できるようにしました。貼り付けは全文の確定後に一度だけ行います。

- [#165](https://github.com/tktcorporation/cross-recorder/pull/165) [`b1db00e`](https://github.com/tktcorporation/cross-recorder/commit/b1db00ea60cac444ec8f83317acbd5aab90b1acb) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Apple Speech で音声入力や会議を文字起こしするとき、発話に一瞬だけ大きな音が混ざっても、小声で話した部分の認識漏れを見つけやすくしました。

- [#159](https://github.com/tktcorporation/cross-recorder/pull/159) [`a454ab3`](https://github.com/tktcorporation/cross-recorder/commit/a454ab30f61819364d0d38fb7579a87d3ab676f3) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Apple Speech で新しく文字起こしした議事録に「未認識」の区間がある場合、再文字起こしでその区間だけを再処理し、前後の発言と時刻を残せるようにしました。

- [#167](https://github.com/tktcorporation/cross-recorder/pull/167) [`6a0c1db`](https://github.com/tktcorporation/cross-recorder/commit/6a0c1db38e7f9d6e30c664efb519e798bc93419b) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS の長い音声入力で、録音中に認識した区間の後に短い無音だけが残る場合、停止後の不要な再認識を減らしました。

- [#169](https://github.com/tktcorporation/cross-recorder/pull/169) [`3bc843e`](https://github.com/tktcorporation/cross-recorder/commit/3bc843e0d20ebbe477ba86a1cf4a9080c262ce7e) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS の音声入力と会議で、Apple Speech が発話の区切りを判定できる44秒分の音声がそろった時点から、録音中の文字起こしを始められるようにしました。

## 0.19.1

### Patch Changes

- [#152](https://github.com/tktcorporation/cross-recorder/pull/152) [`0209fc3`](https://github.com/tktcorporation/cross-recorder/commit/0209fc39d1d5d1f56f9ef7a8ee04a751bb15ca1c) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Web Audio の準備中に停止すると、準備の完了を待たずに録音を取り消して、もう一度開始できるようにしました。

- [#150](https://github.com/tktcorporation/cross-recorder/pull/150) [`8bfa9ee`](https://github.com/tktcorporation/cross-recorder/commit/8bfa9eec276448df663048f60ca7ac9cf38d29af) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力中も普段どおりコピーや貼り付けができます。録音の長さにかかわらず、文字起こしが終わった時点で選んでいる入力欄に文章を届けます。入力できない場合は自動コピーします。

- [#149](https://github.com/tktcorporation/cross-recorder/pull/149) [`31bbe22`](https://github.com/tktcorporation/cross-recorder/commit/31bbe22420ccf4a2431987031b0ed6563ae30fbe) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOSで音声入力の貼り付け先を確認中に新しいコピーを検出した場合や、確認がタイムアウトした場合は、クリップボードを上書きしません。文字起こしは履歴から取得できます。

- [#146](https://github.com/tktcorporation/cross-recorder/pull/146) [`b30fb25`](https://github.com/tktcorporation/cross-recorder/commit/b30fb2555a60a9f86f8a819d5263158a966a454e) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 議事録で一部の発話を認識できなくても、認識できた言葉と未認識部分の時刻を残し、会議の最後まで文字起こしを続けます。長い録音の再生と MP3 保存を分離し、片方の音源が開けない場合も残りの音源を再生できるようにしました。

- [#151](https://github.com/tktcorporation/cross-recorder/pull/151) [`2f9d565`](https://github.com/tktcorporation/cross-recorder/commit/2f9d5654804add52610933023cbc256c62dea46c) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 起動時に録音機能の確認に失敗しても、ショートカットで録音を始めるときに再確認します。macOSで確認に成功すれば、メイン画面を開かずに選択済みのマイクで録音できます。

- [#148](https://github.com/tktcorporation/cross-recorder/pull/148) [`fd5a341`](https://github.com/tktcorporation/cross-recorder/commit/fd5a3417c6c00a2a4ad0cdd5f7b3e56a38d4a1bd) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Macの音声入力で、長い区間が端末内の音声認識で「発話なし」と判定されたとき、その区間を一度だけ二分割して認識をやり直します。履歴からの再文字起こしにも適用されます。

- [#145](https://github.com/tktcorporation/cross-recorder/pull/145) [`7786f8f`](https://github.com/tktcorporation/cross-recorder/commit/7786f8f2d5bf3a026cc5a4bde515def26a3fdea0) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力でも、メイン画面を閉じたままフローティングバーの波形が声に合わせて滑らかに動くようにしました。

## 0.19.0

### Minor Changes

- [#141](https://github.com/tktcorporation/cross-recorder/pull/141) [`e2a2877`](https://github.com/tktcorporation/cross-recorder/commit/e2a28778ec6839952fc425610224bc223b9433df) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力を止めた後も処理中はフローティングバーが残り、録音開始と貼り付け送信・コピー完了を短い音で聞き分けられるようになりました。

### Patch Changes

- [#142](https://github.com/tktcorporation/cross-recorder/pull/142) [`1d6a48d`](https://github.com/tktcorporation/cross-recorder/commit/1d6a48de7570fb7e5692366268765e4cc5b7819c) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS の議事録で Apple Speech が一部の区間で発話を検出できなかった場合も、その前後の文字起こしを残し、未認識の範囲を時刻で示します。

- [#139](https://github.com/tktcorporation/cross-recorder/pull/139) [`b0a4f19`](https://github.com/tktcorporation/cross-recorder/commit/b0a4f190559e6e6192fd50a029d977981bb640a8) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS で録音や議事録のショートカットが ⌘V と競合して貼り付けを妨げないようにしました。

- [#144](https://github.com/tktcorporation/cross-recorder/pull/144) [`84be8e7`](https://github.com/tktcorporation/cross-recorder/commit/84be8e70a225f30d26e3d936d5d23461b9145f87) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 議事録の録音中にメインウィンドウを閉じても、フローティングバーの波形と経過時間が更新されるようにしました。

- [#143](https://github.com/tktcorporation/cross-recorder/pull/143) [`cbb8cb4`](https://github.com/tktcorporation/cross-recorder/commit/cbb8cb4fa23f947dd560ce4924250d18ef1448df) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS の音声入力で、修飾キーを押している間は自動貼り付けを短く待ち、その間にコピーした内容を保護します。

## 0.18.0

### Minor Changes

- [#136](https://github.com/tktcorporation/cross-recorder/pull/136) [`892d0f5`](https://github.com/tktcorporation/cross-recorder/commit/892d0f54636394cc2242c62a051736780fce7b36) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS で、履歴を開かずに直前の音声入力をもう一度貼り付けるショートカットを設定できるようになりました。

- [#135](https://github.com/tktcorporation/cross-recorder/pull/135) [`d4e7ef5`](https://github.com/tktcorporation/cross-recorder/commit/d4e7ef566ea7b41e61d171fa9b66193b055732b0) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 履歴で音声入力の全文を先に表示し、コピーと再文字起こしを近くに配置しました。議事録ではメモと文章を読みながら該当箇所を聞き直せます。音声のダウンロードは「…」から MP3 で行えます。

### Patch Changes

- [#137](https://github.com/tktcorporation/cross-recorder/pull/137) [`1599207`](https://github.com/tktcorporation/cross-recorder/commit/159920727efd699add994d812c6cc9d317241aac) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS で貼り直しをオフにすると、再びオンにしても以前の音声入力を貼り直せないようにしました。

- [#133](https://github.com/tktcorporation/cross-recorder/pull/133) [`7188a52`](https://github.com/tktcorporation/cross-recorder/commit/7188a52ea7cb288140e59fa18125aab61ccc5b83) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS のブラウザやエディタ、ターミナル、Ghostty などで、音声入力の貼り付けが取り消される問題を修正しました。

## 0.17.6

### Patch Changes

- [#131](https://github.com/tktcorporation/cross-recorder/pull/131) [`3c884cb`](https://github.com/tktcorporation/cross-recorder/commit/3c884cb20cb99ad7ba7ed4f389773bd6603cb35f) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS で Chrome などの通常の入力欄を保護欄と誤判定する場合がある問題を修正しました。録音バーの端が欠ける問題に対応し、音量の更新時と再表示時にバー全体を描き直すようにしました。

## 0.17.5

### Patch Changes

- [#128](https://github.com/tktcorporation/cross-recorder/pull/128) [`2f22bc3`](https://github.com/tktcorporation/cross-recorder/commit/2f22bc3e7fe8ca61f7ebacf8cb8c6c9f5b8c37e2) Thanks [@tktcorporation](https://github.com/tktcorporation)! - フローティングバーを波形と経過時間が中心の小さな表示に変更しました。録音はショートカットまたは録音画面で操作でき、停止するとバーが自動で消えます。録音画面とライブラリの重複する説明も減らしました。

- [#126](https://github.com/tktcorporation/cross-recorder/pull/126) [`a38ab3b`](https://github.com/tktcorporation/cross-recorder/commit/a38ab3bb3e58825171677eef33ba137581b63da2) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS の音声入力では、文字起こしが終わった時点で前面にある外部アプリに ⌘V を一度送ります。入力欄を特定できない場合も貼り付けを試みます。クリップボードの読み取りを検知した後、元の内容を復元します。途中で新しくコピーした内容はそのまま残します。

- [#125](https://github.com/tktcorporation/cross-recorder/pull/125) [`6edbc22`](https://github.com/tktcorporation/cross-recorder/commit/6edbc22a36a7419984cb7fe0b4070c1b88006809) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS の音声入力で、入力欄の問い合わせに一時的に応答がない場合も、前面アプリとウィンドウから入力先を確認できれば自動挿入を続けます。確認できない場合は従来どおり自動でコピーします。
  
  ブラウザの入力欄が別プロセスにある場合の確認を修正しました。Mac の練習欄では、OS が書き込み前に入力先を確認できなかった場合も、カーソルが同じ位置にあれば練習欄に直接入力できます。

- [#123](https://github.com/tktcorporation/cross-recorder/pull/123) [`f401607`](https://github.com/tktcorporation/cross-recorder/commit/f4016070ff8f09d5117fcb159e999046a1e1d446) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力の初期設定と練習画面の説明を短くし、権限ごとに設定を開ける歯車を配置しました。ライブラリでは本文の重複を減らし、会議の文字起こし対象を一つのメニューにまとめました。

## 0.17.4

### Patch Changes

- [#121](https://github.com/tktcorporation/cross-recorder/pull/121) [`b49c822`](https://github.com/tktcorporation/cross-recorder/commit/b49c82259f2b4df3c37a8438c281e06a3e43ab92) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS で音声入力を始めると、Electron アプリが入力欄を公開する準備を進めます。文字起こし完了時にフォーカス中の欄へ入力し、入力先を確認できない場合は自動でコピーします。

- [#122](https://github.com/tktcorporation/cross-recorder/pull/122) [`2ae7294`](https://github.com/tktcorporation/cross-recorder/commit/2ae729427db09cd1f111c59171e7b73e32e01ad8) Thanks [@tktcorporation](https://github.com/tktcorporation)! - ライブラリの各行をアイコンとタイトル中心に整理し、録音画面のタイマーを1か所にまとめました。設定では表示中のキーを選んでショートカットを変更できます。

- [#119](https://github.com/tktcorporation/cross-recorder/pull/119) [`87a0c8b`](https://github.com/tktcorporation/cross-recorder/commit/87a0c8b163592666e2d7e757477b65dc0e8911db) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音と文字起こしのエラー処理を Effect 4 に移行し、画面表示や録音セッション ID の生成に使うライブラリを更新しました。

## 0.17.3

### Patch Changes

- [#115](https://github.com/tktcorporation/cross-recorder/pull/115) [`98e711e`](https://github.com/tktcorporation/cross-recorder/commit/98e711e39357ac03d32e5fd89971f2866f156bab) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS の音声入力で、文字起こしが終わったときにカーソルがある欄に文章を挿入します。一部の Electron アプリで直接入力できない場合は、アプリのペースト機能を使います。

- [#110](https://github.com/tktcorporation/cross-recorder/pull/110) [`e0d01d1`](https://github.com/tktcorporation/cross-recorder/commit/e0d01d190a962cd320e1298185632eb33038b470) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Recover the original macOS text field when the system-wide focus query has no result, and copy completed dictation to the clipboard when automatic insertion does not complete.

- [#108](https://github.com/tktcorporation/cross-recorder/pull/108) [`d1978e4`](https://github.com/tktcorporation/cross-recorder/commit/d1978e47e1a6344e0e76592a4593b60400c72254) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Save voice dictation to Library without inserting it when starting a meeting from the floating recorder, then use the meeting audio profile for the new recording.

- [#109](https://github.com/tktcorporation/cross-recorder/pull/109) [`2b55e40`](https://github.com/tktcorporation/cross-recorder/commit/2b55e40715e61e3c884c9d931a339c915271165b) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Transcribe microphone and system audio together from a meeting recording, with separate results and retry options for each source.

- [#113](https://github.com/tktcorporation/cross-recorder/pull/113) [`4744402`](https://github.com/tktcorporation/cross-recorder/commit/474440209edb2d3de082de4960506c5e6ff233f0) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Keep new Mac recordings’ compact audio for 30 days. Only recordings with saved transcripts for every source are eligible for cleanup. Transcripts, formatted dictation, meeting notes, timestamps and duration remain available after audio expires.

- [#112](https://github.com/tktcorporation/cross-recorder/pull/112) [`36c36c8`](https://github.com/tktcorporation/cross-recorder/commit/36c36c82e8ad1db3334168a90bfea4625ac6e23c) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Save new macOS recordings as compact M4A after verifying each recorded source. Playback, audio export and re-transcription still use the separate microphone and system tracks. Existing and incomplete recordings stay unchanged.

## 0.17.2

### Patch Changes

- [#107](https://github.com/tktcorporation/cross-recorder/pull/107) [`74d3483`](https://github.com/tktcorporation/cross-recorder/commit/74d34832f7d9883d8bcade3788416f2ada7a57ed) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Fix macOS dictation into editable native text areas that do not expose an enabled state, while still rejecting disabled, protected, read-only, or unfocused fields.

- [#100](https://github.com/tktcorporation/cross-recorder/pull/100) [`cb69db7`](https://github.com/tktcorporation/cross-recorder/commit/cb69db77a65aa0244108fc17a00c6fce7dd3618c) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS で自動入力とシステム音声の権限を各機能の実行元から確認し、設定から起動中のアプリを Finder で表示できるようにしました。

## 0.17.1

### Patch Changes

- [#101](https://github.com/tktcorporation/cross-recorder/pull/101) [`5d9bbcb`](https://github.com/tktcorporation/cross-recorder/commit/5d9bbcbf0441cc6482c3b98377c1d5630bed7ee7) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Sign and notarize macOS releases with Developer ID, and verify the installer and automatic update payload before publishing. The first update from an ad hoc build may require granting macOS permissions again.

- [#103](https://github.com/tktcorporation/cross-recorder/pull/103) [`3f21f66`](https://github.com/tktcorporation/cross-recorder/commit/3f21f667c91ea9fb3f8bbdbba2845bccb33c0e56) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Fix macOS system audio recordings that sounded high-pitched or doubled because the left and right channels were written in the wrong order.

- [#104](https://github.com/tktcorporation/cross-recorder/pull/104) [`b4bdd85`](https://github.com/tktcorporation/cross-recorder/commit/b4bdd8515a5e6821ce57a5730d95dc93c2288012) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Show where macOS dictation insertion stopped so permission, input field, cursor, and write failures can be told apart.

## 0.17.0

### Minor Changes

- [#98](https://github.com/tktcorporation/cross-recorder/pull/98) [`e7cc302`](https://github.com/tktcorporation/cross-recorder/commit/e7cc302f0b69a9b8db79cf99ba2839f4e4dccdfc) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS の音声入力で長い録音を区切って順番に文字起こしし、元の入力欄の有効期限を 2 分から 5 分に延ばしました。マイクを機器ごとに選んで保存できます。録音開始と波形表示の待ち時間を短縮し、フローティングバーから保存ボタンを外しました。

  文の間に無音があると最後の発話しか残らない問題に対応しました。ライブラリで再文字起こしに成功すると、録音のタイトルとコピーに最新の結果を使います。Mac 標準の認識で冒頭や末尾の欠落が疑われる区間は、さらに短く分けて再試行します。

## 0.16.0

### Minor Changes

- [#95](https://github.com/tktcorporation/cross-recorder/pull/95) [`1eed5ba`](https://github.com/tktcorporation/cross-recorder/commit/1eed5ba6c6588fb2d49087a8cc33b2f21a77116c) Thanks [@tktcorporation](https://github.com/tktcorporation)! - ライブラリを起動画面にし、Voice と Meeting でマイクとシステム音声の設定を別々に保存できるようにしました。macOS ではメイン画面を閉じたままショートカットからマイク録音を開始できます。設定画面に権限の状態と不足時の手順を表示します。

- [#97](https://github.com/tktcorporation/cross-recorder/pull/97) [`91e186a`](https://github.com/tktcorporation/cross-recorder/commit/91e186af97c9f1538876f0179ddf6292efed336d) Thanks [@tktcorporation](https://github.com/tktcorporation)! - ライブラリで検索中でも、入力できなかった文章をその場でコピーできます。文字起こしから辞書に登録し、録音を 5 秒ずつ移動したり、最大 1.5 倍速で聞いたりできます。macOS のショートカット録音では、マイクから音声データが 2 秒以上届かないと警告し、自動入力を止めます。

## 0.15.0

### Minor Changes

- [#92](https://github.com/tktcorporation/cross-recorder/pull/92) [`bfe7fb2`](https://github.com/tktcorporation/cross-recorder/commit/bfe7fb24a327cbbf33c2b5c1d62301e5f2770568) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 選んだマイクと録音する音源を保存し、ウィンドウを閉じた後もショートカットで録音できるようにしました。録音画面と設定画面から、音声入力に必要な未設定の項目へ直接進めます。

- [#94](https://github.com/tktcorporation/cross-recorder/pull/94) [`3635414`](https://github.com/tktcorporation/cross-recorder/commit/3635414b3d335bf180443fb4f4c9c4c0d774ac3b) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力中に文字起こしや貼り付けを行わず、音声だけを保存できるようになりました。起動中は直近 50 件の整形済みの文章をライブラリから検索・コピーできます。議事録のメモには書き始めた時刻が付きます。

## 0.14.0

### Minor Changes

- [#89](https://github.com/tktcorporation/cross-recorder/pull/89) [`5b52435`](https://github.com/tktcorporation/cross-recorder/commit/5b52435abf6a789e06e21a08d452bc2e7181c8a6) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音と議事録をタイトルバーのない小窓で操作できるようにしました。録音を続けたまま会議へ切り替え、時刻を記録できます。設定画面に OS 別の権限とショートカットの案内を追加しました。

- [#91](https://github.com/tktcorporation/cross-recorder/pull/91) [`ccf63d7`](https://github.com/tktcorporation/cross-recorder/commit/ccf63d7e30d9497afebc9c9b4749815b43a0b367) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声入力のセットアップと個人辞書を追加しました。挿入できなかった文章は録音バーからコピーでき、履歴をメモや文字起こしで検索できます。

  カーソル位置が変わった場合の自動挿入を抑止し、マイク録音の冒頭が欠ける問題を修正しました。保存に失敗した会議のメモをコピーでき、検索結果の時刻から聞き直せます。

## 0.13.0

### Minor Changes

- [#59](https://github.com/tktcorporation/cross-recorder/pull/59) [`9591d15`](https://github.com/tktcorporation/cross-recorder/commit/9591d15ad25ae5939df60a8486c98de7824cb67d) Thanks [@tktcorporation](https://github.com/tktcorporation)! - UI をスタジオ風のダークテーマに刷新。elevation を持つカラートークン体系、統一されたアイコンセット、録音中にグローする録音ボタン、状態ラベル付きのヒーロータイマー、接地した音声ソースドック、タイトルバーの LIVE インジケータ、ライブラリの空状態を改善した。

- [#88](https://github.com/tktcorporation/cross-recorder/pull/88) [`8a83e2d`](https://github.com/tktcorporation/cross-recorder/commit/8a83e2d6d3600a56d3574b69b7f022d8379db287) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音中でも最前面の小窓と通常表示を切り替えられます。設定でグローバルショートカットを有効にすると、別のアプリから録音を開始・停止できます。

  録音停止時に最後の音声を保存し、短い録音を続けて保存したときのファイル名の衝突を防ぎます。文字起こしは音源ごとに結果を保存し、ライブラリのカードを閉じても処理を続けます。

  設定で音声入力を有効にすると、ショートカットでマイク録音を停止した後に文字起こしが始まります。言いよどみや空白を端末内で整えて、録音開始時の入力欄に挿入します。入力先が変わった場合は、結果を確認してコピーできます。

  音声入力中にボタンまたは任意のショートカットで議事録モードに切り替えられます。録音を継続したまま自動入力を解除し、時刻付きメモと停止時の下書きを保存します。ライブラリではメモの時刻から再生し、文字起こしと一緒にコピーできます。

  録音の開始・停止と議事録への切り替えに使うキーを、設定画面で個別に変更できます。変更は再起動後も保持され、操作ごとに初期設定へ戻せます。

- [#73](https://github.com/tktcorporation/cross-recorder/pull/73) [`7d74a60`](https://github.com/tktcorporation/cross-recorder/commit/7d74a604edcc12f52d5aa8aaf9656ac6c76a350a) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 再生・削除・設定周りの「押しても反応がない」不具合を修正し、基本的な使い勝手を改善した。

  - 録音データのデコードに失敗した場合、再生ボタンが反応しないまま固まっていた不具合を修正。失敗時はエラーメッセージを表示し、再生ボタンを無効化するようにした
  - ライブラリカードの日時・長さ・サイズがメタデータ不整合時に `NaN` のまま表示されていた不具合を修正し、不明な値は `—` で表示するようにした
  - 削除ボタンが確認なしで即座に録音を削除していたのを、2 段階クリックでの確認に変更。削除に失敗した場合もエラーメッセージを表示するようにした
  - 設定パネルが一部フィールド欠落のレスポンスを受け取ると入力欄が編集不能になりうる不具合を修正
  - スペースキーで録音の開始/停止をトグルできるようにした（入力欄にフォーカスがある場合を除く）
  - `pnpm dev:hmr` のブラウザプレビュー用にファビコンを追加した（配布版アプリのウィンドウアイコンは electrobun のバンドル設定側の別ものなので対象外）

### Patch Changes

- [#73](https://github.com/tktcorporation/cross-recorder/pull/73) [`a82a107`](https://github.com/tktcorporation/cross-recorder/commit/a82a107617f6295fd85ec17622c829eacd2f24d2) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 依存パッケージを更新し、既知の脆弱性を解消した。

  - nanoid・vitest・postcss・autoprefixer・concurrently を、修正版を含むパッチ/マイナー版へ更新（負のサイズ指定時に nanoid の生成が無限ループしうる問題、postcss の低速単体テスト向け脆弱性、shell-quote の ReDoS など）
  - Radix UI・zustand・effect・tailwind-merge 等の依存も安全なマイナー/パッチ更新を反映
  - electrobun の依存チェーン（proxy-agent 経由）が引く `ip-address` の SSRF 境界回避の脆弱性（GHSA-mwp4-54f8-5fhr 他）は、そのチェーンが宣言する semver range 自体は既に修正版を許容しており、lockfile を再解決するだけで解消した（override は不要）

- [#81](https://github.com/tktcorporation/cross-recorder/pull/81) [`5f6d95d`](https://github.com/tktcorporation/cross-recorder/commit/5f6d95d8ab6884bd870517ca54df0a8927c3ffa2) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 依存パッケージを範囲内で更新し、既知の脆弱性を解消した。

  - shell-quote（critical）、js-yaml・postcss・source-map-js 経由の既知脆弱性を、修正版を含む版へ更新して解消
  - Radix UI・framer-motion・effect・vite・vitest・oxlint などを patch / minor の範囲で更新
  - 不要になった picomatch の pnpm override を削除

- [#85](https://github.com/tktcorporation/cross-recorder/pull/85) [`7c65caf`](https://github.com/tktcorporation/cross-recorder/commit/7c65caffda84c2672070a2d914b9c36b08ccfe12) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 依存パッケージを patch / minor の範囲で更新した。

  - zustand を 5.1 へ更新
  - 開発サーバーの脆弱性を修正した vite 8.3.8 を含め、@vitejs/plugin-react・oxlint・postcss・concurrently などのビルド・開発ツールを更新

- [#88](https://github.com/tktcorporation/cross-recorder/pull/88) [`7fdf907`](https://github.com/tktcorporation/cross-recorder/commit/7fdf907b128987c10186320a1e6c7430a8094436) Thanks [@tktcorporation](https://github.com/tktcorporation)! - デスクトップアプリの実行環境を Electrobun 2.0.8 に更新しました。アプリの識別子と更新先を維持し、更新用ファイルに検証用のチェックサムを添付します。

- [#79](https://github.com/tktcorporation/cross-recorder/pull/79) [`bee9360`](https://github.com/tktcorporation/cross-recorder/commit/bee936014d7194cba4ee25aa34a70f7de9d79e97) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Show a system audio receive advisory after a data gap while recording continues, clear it when PCM resumes, and ignore native notifications from older sessions.

- [#61](https://github.com/tktcorporation/cross-recorder/pull/61) [`3921dbf`](https://github.com/tktcorporation/cross-recorder/commit/3921dbf871bd3ce560e84c3f370857f727e36856) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 設定パネルの Language 入力欄のスタイルを他の入力欄と統一し、マイクデバイス選択のドロップダウンにテーマに合わせたシェブロンアイコンを追加。未使用の重複コンポーネント（TranscriptionSettings）を削除。

- [#85](https://github.com/tktcorporation/cross-recorder/pull/85) [`1203895`](https://github.com/tktcorporation/cross-recorder/commit/1203895abd426005a6fc2e37954f82af686118da) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 画面の描画に使う React を 19 へ更新した。画面の見た目と操作は変わらない。

- [#66](https://github.com/tktcorporation/cross-recorder/pull/66) [`4a0caca`](https://github.com/tktcorporation/cross-recorder/commit/4a0cacaecc059e70dfe18bd68ce3b411eabee330) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音処理の安定性を改善。

  - WAV ヘッダーを録音中に定期的にチェックポイントし、クラッシュ・強制終了時もそれまでの録音データを保持するようにした
  - 32bit の WAV データサイズ上限（約 6.2 時間/ステレオ、約 12.4 時間/モノラル）に到達しても録音全体が失われず、そのトラックのみ書き込みを打ち切って安全に継続するようにした
  - 録音チャンクの書き込み位置を明示的に指定するよう修正し、ヘッダーが録音データで上書きされないようにした
  - マイクの切断を検知できるようにした（システム音声トラックのみだった TRACK_LOST 検知をマイクにも追加）
  - マイクデバイス一覧の変更時に、選択中のデバイスを不必要に上書きしていた不具合を修正
  - Linux (PipeWire) のシステム音声キャプチャが無音になっていた不具合と、権限チェックが常に失敗していた不具合を修正
  - ネイティブシステム音声キャプチャで発生したエラーが握りつぶされずに通知されるよう修正

- [#74](https://github.com/tktcorporation/cross-recorder/pull/74) [`db56942`](https://github.com/tktcorporation/cross-recorder/commit/db56942a40f81ded9012a8ba01f1a627bf6ce4cf) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Fix `NativeTranscription.transcribe()` failing with a confusing JSON parse
  error whenever the native speech-recognition binary wrote a non-JSON status
  line, or nothing at all, to stderr on success.

  Fix `capture-system-audio.sh` (Linux system-audio capture) hanging
  indefinitely if invoked with a value-less `--sample-rate`/`--channels`
  flag, and silently accepting a non-numeric value or an unknown option.
  `NativeSystemAudioCapture`'s stderr error reporting also now keeps
  listening for further errors if reporting one itself fails.

- [#85](https://github.com/tktcorporation/cross-recorder/pull/85) [`1914b48`](https://github.com/tktcorporation/cross-recorder/commit/1914b4892442f3b6ee31d8b0b5957ff9108b0e3c) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 画面のスタイルを生成する Tailwind CSS を 4 へ更新した。画面の見た目は変わらない（ブランドマークのグラデーションだけ、色の補間方法の違いで目に見えない程度に変わる）。

  Tailwind CSS 4 が macOS 13.3 以降の WebKit を前提にするので、macOS の最低要件を 13.0 から 13.3 に上げた。

- [#78](https://github.com/tktcorporation/cross-recorder/pull/78) [`610a2a3`](https://github.com/tktcorporation/cross-recorder/commit/610a2a39f0a48851b7c0c3b3ec240158464451c6) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Warn when a recording track reaches the WAV size limit, preserve recorded audio, and continue recording other tracks safely.

## 0.12.0

### Minor Changes

- [#56](https://github.com/tktcorporation/cross-recorder/pull/56) [`17fc813`](https://github.com/tktcorporation/cross-recorder/commit/17fc813ad99ff88fbde0a6df0f9b6c4753aa79d3) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音の音声エクスポート機能を追加。複数トラック（mic / system）を 1 本にミックスダウンし、WAV（無圧縮）または MP3（192kbps）で ~/Downloads に書き出せるようにした。

### Patch Changes

- [#55](https://github.com/tktcorporation/cross-recorder/pull/55) [`7c2b3dc`](https://github.com/tktcorporation/cross-recorder/commit/7c2b3dc7434cbf11477fefa0d3468eaba694c98c) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 依存パッケージを更新。マイナー/パッチ更新（electrobun, effect, framer-motion, oxlint, vitest, zustand, radix-ui 等）に加え、concurrently・@vitejs/plugin-react・vite・typescript をメジャー更新。TypeScript 6 / oxlint 1.70 の仕様変更に追従（deprecated な tsconfig `baseUrl` の削除、CSS side-effect import の型宣言追加、廃止された lint ルールの削除・置き換え）。

- [#50](https://github.com/tktcorporation/cross-recorder/pull/50) [`7a26b7c`](https://github.com/tktcorporation/cross-recorder/commit/7a26b7cd215d9b619bdbaad5e0ae5bacf371ddc6) Thanks [@tktcorporation](https://github.com/tktcorporation)! - ネイティブ文字起こしバイナリ未ビルド時に Whisper API へ自動フォールバックするよう修正。サイドバーの横幅崩れを修正。

## 0.11.2

### Patch Changes

- [#48](https://github.com/tktcorporation/cross-recorder/pull/48) [`c2f6a52`](https://github.com/tktcorporation/cross-recorder/commit/c2f6a52a77a6eb517805fa05875a4f918cdd3b8d) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 文字起こしエラー時に具体的な原因が表示されるよう修正。TranscriptionError の reason が FiberFailure でラップされても失われないようにした。

## 0.11.1

### Patch Changes

- [#46](https://github.com/tktcorporation/cross-recorder/pull/46) [`832aace`](https://github.com/tktcorporation/cross-recorder/commit/832aaced0b8779dd97554f18550eae1fcc6c8069) Thanks [@tktcorporation](https://github.com/tktcorporation)! - サイドバーのレイアウト修正、設定画面の追加、macOS ネイティブ文字起こしの API キー不要化

## 0.11.0

### Minor Changes

- [#44](https://github.com/tktcorporation/cross-recorder/pull/44) [`e25b5f5`](https://github.com/tktcorporation/cross-recorder/commit/e25b5f5e57bf7dfaedf22b1edead51346a642488) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音の文字起こし機能を追加。OpenAI Whisper API（互換サービス対応）を使用して録音をテキストに変換できる。API 設定画面、文字起こしボタン、結果表示を ExpandedPlayer に統合。

## 0.10.0

### Minor Changes

- [#42](https://github.com/tktcorporation/cross-recorder/pull/42) [`66c08b3`](https://github.com/tktcorporation/cross-recorder/commit/66c08b3d440e49766874934b07028e9f05940bbb) Thanks [@tktcorporation](https://github.com/tktcorporation)! - CEF バンドルを削除しシステム WebView に移行。ダウンロードサイズを ~100MB 削減。

  - 全プラットフォームで bundleCEF: true を削除し、システム WebView を使用
    - macOS: WKWebView (WebKit)
    - Windows: WebView2 (Chromium ベース、OS 管理)
    - Linux: WebKitGTK
  - Linux 用ネイティブシステム音声キャプチャを追加 (PipeWire / PulseAudio)
  - NativeSystemAudioCapture にプラットフォーム定義を導入し、プラットフォーム固有の設定を集約
  - RMS レベル計算を TypeScript 側に統一（全プラットフォーム共通）
  - エラーメッセージのプラットフォーム適合をバックエンドに移動

### Patch Changes

- [#40](https://github.com/tktcorporation/cross-recorder/pull/40) [`640f824`](https://github.com/tktcorporation/cross-recorder/commit/640f824ade530d7f39266445320a6a064c923d23) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Windows で録音中に音声がガビガビになり速度が速くなる問題を修正

  - AudioWorklet が空入力を受け取った際に無音フレームを書き込むように変更。フレームスキップによる WAV ファイルの短縮（＝再生速度の加速）を防止
  - getDisplayMedia の audio constraints に sampleRate / channelCount を明示的に指定し、システムデバイスの native レートとの不一致を防止
  - WAV ヘッダのサンプルレートを AudioContext の実際のレートから取得するように変更（ハードコード 48000 Hz からの脱却）

## 0.9.1

### Patch Changes

- [#39](https://github.com/tktcorporation/cross-recorder/pull/39) [`f2aa3c3`](https://github.com/tktcorporation/cross-recorder/commit/f2aa3c3e9619e93a0fe7fce3d239a0f292352c71) Thanks [@tktcorporation](https://github.com/tktcorporation)! - README をモダンなデザインに刷新し、アプリスクリーンショットを追加

- [#37](https://github.com/tktcorporation/cross-recorder/pull/37) [`e8db399`](https://github.com/tktcorporation/cross-recorder/commit/e8db399a8be0f05554584f992b737756780a06f0) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Windows 向け Electrobun 生成インストーラー(Setup.zip)を GitHub Release に含めるよう修正。

## 0.9.0

### Minor Changes

- [#35](https://github.com/tktcorporation/cross-recorder/pull/35) [`ac792ef`](https://github.com/tktcorporation/cross-recorder/commit/ac792ef636d83e945b8c06d07e01da82aeac3d7d) Thanks [@tktcorporation](https://github.com/tktcorporation)! - UI を大幅改善: シングルビュー切替型レイアウト、shadcn/ui 導入、Framer Motion アニメーション、パルスリング付き録音ボタン、横スクロール波形、カード型ライブラリ、録音後シームレス再生

## 0.8.3

### Patch Changes

- [#33](https://github.com/tktcorporation/cross-recorder/pull/33) [`0a22bda`](https://github.com/tktcorporation/cross-recorder/commit/0a22bda0fd464c7b32d84ef5e208a3fa5cd0ccc5) Thanks [@tktcorporation](https://github.com/tktcorporation)! - native バイナリのビルドを CI の既存 macOS ジョブに統合し、不要な別 workflow・download スクリプトを削除

## 0.8.2

### Patch Changes

- [#31](https://github.com/tktcorporation/cross-recorder/pull/31) [`a417426`](https://github.com/tktcorporation/cross-recorder/commit/a4174260a0700c6bf76d9731056b11c5050aa54b) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音・再生の不具合を修正し、設計を改善

  - システムオーディオ録音時のノイキャン問題: getDisplayMedia に audio constraints を直接指定。冗長な applyConstraints を除去
  - ファイルサイズ表示の不正確さ: RPC の `bytesWritten` を `chunkSizeBytes` にリネームして契約を明確化
  - マルチトラック再生失敗 + シーク操作の不具合: PlaybackController を独立モジュールに切り出し、世代管理で onended の誤発火を防止。14 件のユニットテストを追加

## 0.8.1

### Patch Changes

- [#28](https://github.com/tktcorporation/cross-recorder/pull/28) [`679a967`](https://github.com/tktcorporation/cross-recorder/commit/679a967e38f8169e96c3138f1d227145c5ae99eb) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS システム音声キャプチャの信頼性改善: ScreenCaptureKit 権限プリフライトチェック追加、ビルドエラーの適切なハンドリング、macOS でネイティブバイナリが見つからない場合の明確なエラーメッセージ表示

- [#28](https://github.com/tktcorporation/cross-recorder/pull/28) [`0c91e66`](https://github.com/tktcorporation/cross-recorder/commit/0c91e66df13a7378480daeaab14fe233f3d8fd51) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 音声キャプチャ周りのリファクタリング: RecordingState 廃止、NativeSystemAudioCapture クラス化、FileService write インターフェース統一、RPC 型導出、イベント伝搬の型安全化

## 0.8.0

### Minor Changes

- [#26](https://github.com/tktcorporation/cross-recorder/pull/26) [`ac7ca57`](https://github.com/tktcorporation/cross-recorder/commit/ac7ca57f999775fc47cb3dd76b83f78cd510f67b) Thanks [@tktcorporation](https://github.com/tktcorporation)! - macOS でのシステム音声録音を ScreenCaptureKit ベースのネイティブキャプチャに変更。getDisplayMedia ではキャプチャできなかった macOS のシステム全体の音声を、OS の内部オーディオバスから直接取得できるようになった。

## 0.7.1

### Patch Changes

- [#23](https://github.com/tktcorporation/cross-recorder/pull/23) [`0e229b4`](https://github.com/tktcorporation/cross-recorder/commit/0e229b48b157d4fe5a13148c1e4b5a23c881f7ef) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 手動アップデートチェック機能の修正: エラーハンドリング改善と CI ワークフローの updater artifacts 生成を堅牢化

- [#25](https://github.com/tktcorporation/cross-recorder/pull/25) [`67e5d9f`](https://github.com/tktcorporation/cross-recorder/commit/67e5d9fe5a53cf339b534f5ab1a3f84041bbbf91) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Fix system audio recording failures and unresponsive recording button.

  - Allow retry from error state in state machine (button no longer freezes after error)
  - Try audio-only getDisplayMedia before falling back to video (avoids NotReadableError)
  - Restore try-catch around applyConstraints for CEF compatibility (regression from b702209)
  - Fix useEffect dependency on handleStateTransition that could cancel active recordings on re-render

## 0.7.0

### Minor Changes

- [#21](https://github.com/tktcorporation/cross-recorder/pull/21) [`c49167d`](https://github.com/tktcorporation/cross-recorder/commit/c49167d35c3e7c8bf07ddedbc3876d7c69ebf1f9) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 録音システムのステートマシン再設計: 状態管理をステートマシンで再構築し、エラー伝播とリソースクリーンアップを統一

### Patch Changes

- [#21](https://github.com/tktcorporation/cross-recorder/pull/21) [`09495b4`](https://github.com/tktcorporation/cross-recorder/commit/09495b4e512705f17f135aa1baed992734f9ae03) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Fix system audio recording stopping immediately and Command+Q not working

  - Simplify getDisplayMedia audio constraints to avoid OverconstrainedError in CEF
  - Add track ended event listeners to detect when display media session terminates
  - Add error display in RecordPanel so users can see why recording failed
  - Add explicit accelerator keys for Quit and Edit menu items

## 0.6.0

### Minor Changes

- [#19](https://github.com/tktcorporation/cross-recorder/pull/19) [`0d158de`](https://github.com/tktcorporation/cross-recorder/commit/0d158def18808feec4524776160c5caccd5e7a47) Thanks [@tktcorporation](https://github.com/tktcorporation)! - 手動アップデートチェック機能を追加。ヘッダーのバージョン表示をクリックすると最新バージョンの有無を確認でき、更新があればそのままアップデートできるようになった。

## 0.5.3

### Patch Changes

- [#18](https://github.com/tktcorporation/cross-recorder/pull/18) [`f60d294`](https://github.com/tktcorporation/cross-recorder/commit/f60d2947c7808797c123a55aefc3ea93c5c65198) Thanks [@tktcorporation](https://github.com/tktcorporation)! - fix: ApplicationMenu を追加して Cmd+Q でアプリが終了するように修正

  - Electrobun の ApplicationMenu.setApplicationMenu() を設定し、Cmd+Q (Quit) および Edit 系ショートカット (Cmd+C/V/X/Z/A) を有効化

- [#16](https://github.com/tktcorporation/cross-recorder/pull/16) [`fb5867e`](https://github.com/tktcorporation/cross-recorder/commit/fb5867e317d16a91719f5f2fa15d412b90d8bcd3) Thanks [@tktcorporation](https://github.com/tktcorporation)! - fix: 録音開始直後に停止してしまう問題を修正

  - AudioContext が suspended 状態で作成された場合に明示的に resume する
  - useRpc が毎レンダリング新しい request オブジェクトを返していた問題を useMemo で修正
  - startRecording の二重実行を ref ベースのガードで防止
  - getDisplayMedia のビデオトラックを stop() ではなく enabled=false で無効化し、画面共有セッションの連鎖終了を防止

## 0.5.2

### Patch Changes

- [#14](https://github.com/tktcorporation/cross-recorder/pull/14) [`6719881`](https://github.com/tktcorporation/cross-recorder/commit/6719881ae40a8e4de10b1808d0e2ee1b752f8096) Thanks [@tktcorporation](https://github.com/tktcorporation)! - fix: electrobun.config.ts のバージョンを package.json から自動取得するように変更し、changeset による bump 時のバージョン不一致を防止。エラー型のテストカバレッジも拡充。

## 0.5.1

### Patch Changes

- [#12](https://github.com/tktcorporation/cross-recorder/pull/12) [`9dcc3bf`](https://github.com/tktcorporation/cross-recorder/commit/9dcc3bf0ef15664b86f9082d5af2b4510dda080c) Thanks [@tktcorporation](https://github.com/tktcorporation)! - fix: システム音声キャプチャの権限取得問題とバージョン表示の不一致を修正

  - getDisplayMedia を video:true に変更し、プラットフォーム互換性を向上
  - オーディオトラックが取得できなかった場合のバリデーションを追加
  - 録音開始の部分的失敗時にリソースをクリーンアップするように修正
  - electrobun.config.ts のバージョンを package.json と一致させた

## 0.5.0

### Minor Changes

- [#10](https://github.com/tktcorporation/cross-recorder/pull/10) [`2749db6`](https://github.com/tktcorporation/cross-recorder/commit/2749db6cd29ea49e9a24d4492af10770b253fb4f) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Effect.ts + Linter 堅牢化: oxlint ルール拡充、カスタム lint ルール追加、全バックエンドサービスの Effect.ts 化、RPC エラー伝搬ヘルパー導入

## 0.4.0

### Minor Changes

- [#6](https://github.com/tktcorporation/cross-recorder/pull/6) [`8b02c7d`](https://github.com/tktcorporation/cross-recorder/commit/8b02c7d0627b49afe606616d526d1f43b443e85a) Thanks [@tktcorporation](https://github.com/tktcorporation)! - feat: add auto-updater with Electrobun Updater API

- [#8](https://github.com/tktcorporation/cross-recorder/pull/8) [`a9c23a5`](https://github.com/tktcorporation/cross-recorder/commit/a9c23a5477654e70e0b24b44c3ff48a95a181197) Thanks [@tktcorporation](https://github.com/tktcorporation)! - feat: replace AudioPlayer with waveform-based player, fix seek bug

## 0.3.0

### Minor Changes

- [#4](https://github.com/tktcorporation/cross-recorder/pull/4) [`1835173`](https://github.com/tktcorporation/cross-recorder/commit/183517348ad7466d784ba96080760c18994c23b2) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Add multi-track audio recording with separate WAV files for mic (mono) and system audio (stereo), Web Audio API-based playback with track mixing, and real-time audio level meters

### Patch Changes

- [`2083ff2`](https://github.com/tktcorporation/cross-recorder/commit/2083ff2e54df3cccdceb004d3d0db97fadee8fde) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Fix release workflow to detect version bump commits for private packages

## 0.2.0

### Minor Changes

- [`d395be7`](https://github.com/tktcorporation/cross-recorder/commit/d395be73387a87ded2f668ab370937f97b8b074f) Thanks [@tktcorporation](https://github.com/tktcorporation)! - Initial R1 MVP release - cross-platform audio recorder with Electrobun

  - Microphone recording via getUserMedia + AudioWorklet
  - System audio capture via getDisplayMedia (CEF)
  - 2-channel WAV output (mic=left, system=right)
  - Basic UI: source selection, record/stop, timer, recordings list, playback
  - Crash-resistant WAV writing with periodic header updates
