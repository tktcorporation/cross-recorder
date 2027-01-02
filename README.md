<div align="center">

# 🎙️ Cross Recorder

**A cross-platform desktop audio recorder with multi-track support**

Record microphone and system audio simultaneously on separate tracks.
Built with [Electrobun](https://electrobun.dev), React, and native audio APIs.

[![CI](https://github.com/tktcorporation/cross-recorder/actions/workflows/ci.yml/badge.svg)](https://github.com/tktcorporation/cross-recorder/actions/workflows/ci.yml)
[![Release](https://github.com/tktcorporation/cross-recorder/actions/workflows/release.yml/badge.svg)](https://github.com/tktcorporation/cross-recorder/actions/workflows/release.yml)
[![Latest Release](https://img.shields.io/github/v/release/tktcorporation/cross-recorder?label=download&color=blue)](https://github.com/tktcorporation/cross-recorder/releases/latest)

<br />
<img src="docs/screenshots/app-overview.png" alt="Cross Recorder — Recording view with library sidebar" width="720" />

</div>

---

## ✨ Features

- 🎤 **Multi-track recording** — Capture mic (mono) and system audio (stereo) simultaneously on separate tracks
- 🖥️ **Native system audio** — macOS uses ScreenCaptureKit for direct system bus capture, no screen sharing dialog
- 🎚️ **Real-time level meters** — Pulsing visual feedback synchronized to mic and system audio levels
- 📊 **Live waveform** — Horizontal scrolling waveform during recording and meeting playback
- 🔀 **Multi-track playback** — Mix and scrub through recorded tracks with Web Audio API
- 📁 **Recording library** — Find recordings by transcript or meeting note, listen back, and copy text
- 🔄 **Auto-updater** — Built-in update system with manual check support
- 💾 **Crash-resilient** — Periodic WAV header updates protect recordings from unexpected crashes

## Recording while you work

- The app opens in **Library**. Choose **Recorder** to open the recording controls above your history. Select **Voice** or **Meeting**, then press **Space** with the recorder focused to start or stop. Open a saved recording in the library to listen back.
- A small floating bar shows the live audio level and elapsed time. Drag it to move it. Stop with the same shortcut or use **Recorder**. During dictation, a soft rising tone marks the start of recording. After you stop, a small spinner replaces the waveform while the app prepares your text. A falling tone means the app inserted the text, sent the paste shortcut, or copied the text. On macOS the tone plays when the paste shortcut is sent, before clipboard restoration. Check the destination after a paste request. If you need to paste manually, a brief message appears on the bar.
- In **Settings** (top right), enable **Global shortcut** to start or stop from another app. On macOS with dictation on, look for this shortcut under **Hands-free**. The default is **Cmd+Shift+R** on macOS or **Ctrl+Shift+R** on Windows and Linux. This shortcut is off by default. When enabled, it can override another app’s shortcut.
- Expand a saved recording and choose **Transcribe**. For a meeting, select **Both sources** to transcribe the microphone and system audio together. The app processes each track separately and combines timed turns into one conversation. Choose **Copy minutes** or **Export minutes** to save the notes and conversation. Export writes a UTF-8 text file to Downloads. Labels identify the audio source, not individual participants. If earlier transcripts lack timing, transcribe both tracks again with Apple Speech or whisper-1 while audio is still available. If only one succeeds, the missing track is selected for retry. You can close the card while recognition runs. When API transcription is selected, the app sends each requested track to the configured service.

With Apple Speech selected and already authorized on macOS, Cross Recorder can recognize completed sections locally while you record a meeting. This also works when you switch from shortcut dictation to Meeting. It never uploads audio for this step. Request transcription in Library within ten minutes of stopping to reuse matching sections. The original WAV may stay on disk during that window before compression. The temporary results are kept in memory and lost on quit. You can still transcribe the saved audio later.

The Vite browser preview keeps recordings in memory until reload. The floating bar, global shortcuts and transcription require the desktop app.

## Choose inputs and keep recording in the background

**Voice** uses only the microphone. In **Meeting**, choose the microphone, system audio, or both. Each mode remembers its own microphone and enabled inputs. Upgrading removes system audio from Voice and leaves a muted microphone off.

- In **Recorder**, pick **Voice** or **Meeting**, then select the microphone name. Choose **System default** to follow the OS or choose a specific input. Use **Refresh microphones** after connecting a device. If you see **Allow access to list microphones**, choose it to reveal available inputs.
- When **Dictation** is on, the Voice shortcut uses only the selected microphone. If the microphone is off, enable it in Voice before dictating.
- Select **Meeting** before starting to use its saved sources. Stopping a meeting returns to Voice.

Closing the desktop window keeps Cross Recorder running. Enabled shortcuts keep working while the window is closed. On macOS, shortcut recording uses a native microphone helper, so the main window can stay hidden. The OS may ask for microphone permission on first use. On macOS, each listed microphone has a stable identifier. A short code distinguishes identical names. If a saved device is disconnected, reconnect it or choose a different input. If system audio needs a screen picker, start from the recorder and select a source there.

On macOS, **⌘Q** now keeps Cross Recorder running in the background, just like closing the window. Click the menu bar icon to see the version and current status. Right-click or Control-click the icon to open the app, show your history or paste your last dictation. **Paste Last Dictation** requires the optional shortcut and a result from the last five minutes. Keep the intended app in front while choosing it.

From the same menu, choose **Voice Microphone** or **Meeting Microphone** for the current mode. **System Default** follows your Mac. **Language** changes the speech language for both modes. These choices are available while the recorder is idle in Library or Recorder, even with the window hidden.

To exit on Mac, finish recording, saving or transcribing and choose **Quit Cross Recorder Completely** from the menu bar or **Quit Cross Recorder** in Settings. **Restart** reopens the installed copy. If the menu bar icon is unavailable, reopen from the Dock.

On Windows and Linux, reopen from the tray menu. If no tray is available, closing minimizes to the taskbar. Use **Quit Cross Recorder** to exit. Closing a window does not enable launch at login.

## Customize shortcuts

On macOS, choose how to dictate in **Settings**. Click a key combination to edit it.

- **Hold** uses Fn (Globe) by default. Hold it while speaking and release to finish.
- **Hands-free** uses your global recording shortcut when Hold is off. Press once to dictate and again to finish. With Hold on, use Fn+Space to start or to continue a hold after releasing the keys. Press Fn to finish. With custom bindings, press the hands-free shortcut again to finish.

Enabling Hold also enables its paired hands-free shortcut. Assign each key separately, including Fn for Hold or Fn+Space for either action. Open **…** beside **Hands-free** to edit your additional global shortcut. Press it during a hold to keep recording after you release the keys, then press it again to finish. With Hold off, the same menu lets you edit the paired shortcut under **With Hold**. When Dictation is off, look for **…** beside **Hold**. Meeting and Paste last dictation shortcuts require the global shortcut to be enabled. When Dictation is off, **Global shortcut** controls ordinary recording.

If the Globe key also opens emoji, changes input sources or starts Apple Dictation, set **System Settings → Keyboard → Press 🌐 key to** to **Do Nothing**. Avoid assigning the same key to another dictation app.

In the desktop app, open **Settings**. Select the key combination for recording or meetings, then press and release the new combination. Press **Esc** to cancel or **Reset** to restore that action’s default. Changes are saved across restarts, even if you turn a shortcut off.

Open **Settings → Permissions & shortcut help** to check shortcut registration and access for each feature. On macOS the app checks microphone, Accessibility, speech recognition and screen recording permissions without starting a recording. Use the gear beside a blocked permission to open its settings, then return to the app or choose **Check again**. Unknown means the app could not verify the status. On macOS, standard key combinations require neither Input Monitoring nor Accessibility. Hold, its paired hands-free shortcut and automatic text insertion use Accessibility. On Linux, global shortcuts use X11 and may be limited under Wayland.

If macOS already shows access as enabled, open **Permissions & shortcut help**.

- **Text insertion · Not active** means the insertion helper currently lacks Accessibility access. Expand **Already enabled?** and choose **Show in Finder** to locate the running copy. Finish recording, quit Cross Recorder completely and reopen the intended copy from Applications. Choose **Request access** and check **System Settings → Privacy & Security → Accessibility**. If access is still inactive after an update, remove only the stale Cross Recorder entry and add the current app again. Restart and try dictating in an empty note.
- **System audio · Not verified** means the screen recording check was inconclusive. If system audio records successfully, leave its settings alone. **Verify system audio** checks access with ScreenCaptureKit and may prompt for permission. It does not record or test audio quality.

Use a different shortcut for each action. If the operating system rejects a replacement for an active shortcut, the previous one stays active. Some systems allow multiple apps to respond to the same keys, so avoid combinations you use elsewhere.

## Dictate into another app

1. Follow the suggested action in **Library**, **Recorder** or at the top of **Settings**. Setup opens at the first missing step. You can revisit a completed step to change macOS Speech Recognition or your Whisper-compatible service settings. API mode sends microphone audio to that service. With macOS Speech selected, neither dictation nor Library retries fall back to the configured API.
2. During setup, enable a shortcut and choose **Enable dictation**. Changes take effect immediately. On Mac, the **Test** step shows one missing permission at a time. Grant microphone access to record, Speech Recognition if you use Apple Speech, and Accessibility to paste into another app. Return from System Settings to check again. You can practice without granting Accessibility.
3. Try the shortcut in the practice field. On macOS, if the system cannot confirm the field before writing, Cross Recorder tries to copy the text first. It can then insert the same result locally if the practice field and caret stayed active and unchanged. This can replace your clipboard even when the practice text appears. Test in another app to confirm external insertion. Clearing the field leaves the test recording in Library. Dictation uses just the microphone. The recorder button and Space still use the selected recording sources.
4. Use your selected shortcut to dictate. **On macOS, Cross Recorder checks the focused field after recognition and any local cleanup.** You can move to another app while speaking. Place the caret where you want the text, with no text selected. On Windows and Linux, focus the destination before starting and keep the caret there.
5. Keep the destination active until insertion finishes. On macOS, Cross Recorder sends **⌘V** once to the external app in front. It never presses Enter. **Paste sent** means the shortcut was sent. Check the destination before pasting again.

On macOS, **⌘V** is reserved for Paste. If you previously assigned it to recording or meeting mode, choose another shortcut in **Settings** and enable it again.

If a modifier key is held when Cross Recorder is ready to paste, it waits up to about 0.75 seconds for release. If you keep holding the key or copy something during that wait, the app skips the paste and preserves the clipboard. Your text is available in **Library**.

The receiving app handles ⌘V like a manual paste. If macOS cannot identify the field, the app may replace selected text, paste outside a text field or ignore the command.

Standard text fields and editable web controls can receive ⌘V even when macOS does not expose a writable selection or a cursor position. In Terminal and Ghostty, leave the prompt focused. Cross Recorder never presses Return. It skips automatic paste in external apps when macOS reports Secure Keyboard Entry. Some password prompts do not signal secure input, so avoid dictating secrets.

Cross Recorder temporarily puts the transcript on the clipboard. After a clipboard read, it restores the previous contents unless you copied something else. A clipboard manager can also trigger a read. If no read is detected in time, the transcript stays available for manual paste. If Cross Recorder cannot safely save the original clipboard, it skips the shortcut and leaves the clipboard alone. You can recover the transcript from **Library**.

If Cross Recorder detects a change of app or window, a protected field or a selection, it skips automatic input and copies the text. If copying fails, use **Copy text** or **Copy all**. **Cancel insertion** stops pending input. Recognition may still finish. Original transcripts remain in Library until you delete the recording. See [audio retention on macOS](#on-disk-audio-size-macos).

If recognition takes two minutes or longer, Cross Recorder saves the transcript in **Library** when it arrives without pasting or copying it automatically. This limit starts when recognition begins, so time spent speaking does not count.

On macOS, enable **Paste last dictation** in Settings with the global shortcut enabled under **Hands-free**. Check the destination first to avoid a duplicate. Focus the field you want and press **⌘⌥⇧P** (customizable) to paste again without reopening Library or transcribing again. This shortcut is off by default. Only dictations started and completed with this shortcut continuously enabled are available for reuse. Turning it on does not recover earlier text. The app keeps the result in memory for up to five minutes after completion. If recognition times out, you can use the shortcut once the transcript appears in Library, until five minutes after the original timeout. Disabling either shortcut, starting another recording, deleting the recording or quitting clears the temporary copy. Library history is unchanged by the shortcut settings.

If the native macOS microphone stops delivering data for at least two seconds during shortcut recording, the app warns you and saves the captured audio without inserting text, even if the microphone reconnects. Quiet audio still counts as incoming data.

Windows supports standard Edit and RichEdit controls. Linux requires an AT-SPI accessible text field and system Python with PyGObject and AT-SPI bindings (Debian packages `python3-gi` and `gir1.2-atspi-2.0`). Some custom editors and desktop environments do not support these features.

For a Linux integration check, run `/usr/bin/python3 -B src/native/linux/test_dictation_gtk.py --run` with the AT-SPI bindings above, `xvfb`, `xauth`, `dbus-run-session`, `at-spi2-core` and `gir1.2-gtk-3.0`. The test uses an isolated display and session bus.

### Measure paste time on Mac

Dictate into another app with **Hold** or **Hands-free** as usual. Option-click the Cross Recorder menu bar icon after your first automatic paste to see timings. No extra setup, test window or practice runs are needed.

- **Stop → ⌘V sent** ends when Cross Recorder sends the paste shortcut.
- **Stop → field change** ends when macOS Accessibility reports a matching change in the same field. The character count and caret position must both advance by the paste length. If the app can’t report a match, this time is unavailable. Cross Recorder reads no field text for timing and cannot verify the exact words or whether they appeared on screen.

When macOS supplies the physical Fn release time, Cross Recorder measures from that event to the moment its Mac helper sends ⌘V. Otherwise, it estimates this interval from accepting the stop request to processing the helper’s ⌘V notification. This excludes the time to send one message between processes when recording ends. A busy app can process the notification late and overestimate both times. The second row adds the delay the helper observed between sending ⌘V and the field change.

Each row shows its count, latest time and median. **P95** (95th percentile) appears when that row reaches 20 samples through normal use.

Timings stay on your Mac in `~/Library/Caches/dev.crossrecorder.app/dictation-timing.json`. The cache holds up to 100 samples for this app version. Samples contain only durations, with no app or field names, audio or transcripts.

Choose **Reset Dictation Timings** while idle to clear them. If Cross Recorder can’t delete the file, the next Option-click shows the retained timings and **Reset Failed — Try Again**.

**Optional Fn test.** With **Hold** set to **Fn**, Option-click the icon while idle and choose **Measure Paste Time…**. Keep the timer focused, hold Fn while saying a non-sensitive phrase, then release it. Normal dictation and Library settings apply.

This separate timer measures from Fn release to the first text change in its own field and clears the text immediately. It excludes hands-free dictation, manual retries and attempts that lose focus. Closing the window clears only the test results.

### Choose a dictation model on Mac

In **Settings → Speech recognition**, enable **Use Apple speech recognition**. Choose a language, select **SpeechTranscriber** under **Dictation model** and click **Save**. **Standard** remains the default. You can switch back at any time.

SpeechTranscriber requires macOS 26 or later, a supported Mac and a model for the chosen language. Click **Download** if prompted to get the model from Apple. Changing the setting alone does not start a download. If the model is unavailable or cannot finish a section, Cross Recorder tries Standard on the Mac. This choice never sends your dictation to an API.

The choice applies to microphone dictation and its retries in Library. Meetings and **File → Transcribe Audio File…** keep their existing recognition methods.

On Windows and Linux, save your API settings to select the transcription service. If you already have a key and see **Use Whisper API**, check the destination and click the button to use it for retries. If you moved a SpeechTranscriber configuration from a Mac, choose **Set up Whisper API** first.

### Technical names in dictation

If the spelling differs only in capitalization, add the exact result and your preferred spelling to the [personal dictionary](#personal-dictionary). For example, use `PNPM` → `pnpm` and `NPM` → `npm`. These rules leave `PM` and `TNPM` intact.

On macOS, select Apple Speech in **Settings**, turn on **Use window title hints** and save. This option is off by default. With Accessibility access, Cross Recorder checks the active window title once when you start dictating. It picks up to three short terms, such as `pnpm` or `TypeScript`, for on-device recognition. A hint can influence spelling, including when the title is unrelated to what you say. Turn it off if names in the title distract the recognizer.

For example, a window named `pnpm-lock.yaml` can suggest `pnpm` without a dictionary entry. Names containing digits or symbols must match a short list that includes `C++`, `C#`, `k8s` and `OAuth2`. Cross Recorder skips titles with recognizable paths, addresses or credential labels, but cannot tell whether every name is private. It takes no screenshot and reads no field text for hints. It never saves the title or the list of hints or sends them to a transcription API. If a hint is unavailable, dictation continues. Meetings, Library retries and the fallback from SpeechTranscriber to Standard use no window hints.

### Longer dictations

With Apple Speech selected and already authorized on macOS, shortcut dictation can start recognizing completed sections on-device once 44 seconds of audio are available. This step never uploads audio or touches the clipboard. After you stop, Cross Recorder reuses matching sections, checks the rest and attempts to paste the complete text once. Switching to Meeting cancels automatic paste. Only matching sections recognized without window hints can be reused in Library.

On macOS, Apple Speech processes long recordings in order, in sections of up to 45 seconds. The app looks for quiet places to split the audio and keeps separate utterances returned for each section. The app uses available word timings to check for missed speech at the beginning or end of each section.

For dictation, the app also checks for gaps of at least eight seconds between words with valid timings. Both checks look for sustained audio comparable in volume to the recognized speech. Brief volume spikes in the recognized speech carry less weight in this comparison, making quieter omissions easier to detect. Brief, isolated sounds such as keystrokes during a pause are less likely to trigger a retry. Prolonged noise can still trigger one, and some omissions may go undetected.

If the app suspects missed speech within a dictation section, it splits that section in two and retries each part once. A gap that only becomes apparent across two sections is marked for retry in Library. When Apple Speech reports no speech, only on-device recognition retries sections of at least 16 seconds.

For both dictation and meetings, an automatic retry must recover speech in the gap and keep the earlier words at matching times. If the app can't verify this, it keeps the first result. If on-device recognition fails for one section, the app marks the gap for retry and continues with the rest of the recording.

If a gap remains, Cross Recorder keeps reading to the end. In **Library**, you can read, search and copy the recognized words as a single transcript. Only unrecognized intervals start a new line. Ordinary pauses stay within the text. Expand the recording to see gap times, such as `00:40–01:20`, separately. The original audio stays available. The app never pastes, copies or queues an incomplete transcript for **Paste Last** automatically. If no section returned text, Library shows an error.

If your Mac stops receiving microphone audio during dictation, finish with your usual shortcut or the stop button in Recorder. With Apple Speech selected, Cross Recorder tries to transcribe the saved audio on your Mac and puts the result in **Library**. It cannot recover sound the microphone never delivered. Check the partial recording before copying the text. This recovery never sends audio to a cloud service or changes your clipboard. Choose **Save audio only** to skip transcription.

Choose **Transcribe again** to retry just the marked audio with the same language and Apple Speech. For dictation, both models check the language on your Mac before filling a gap. If your Mac cannot recognize that language on-device or finds no new speech, the previous transcript remains available. The [Japanese recording and reference text](scripts/fixtures/README.md) let you check for missing sections.

If you edit `mic-transcription.txt` outside the app, Cross Recorder keeps your changes when you retry a dictation. If the file differs from both Library and the new result, rename the file to keep a copy and try again.

For **meetings**, Apple Speech handles the microphone and system audio separately. When it reports no speech in a section of at least 16 seconds, on-device recognition retries that section once in two shorter parts. If some speech was recognized, the transcript marks unresolved sections with approximate time ranges, such as `[00:40–01:20 Unrecognized]`. These ranges identify what to replay. They do not prove that the audio was silent. A partial result never replaces an existing transcript for that source. The original audio stays available for retry. If nothing was recognized on a track, the app still reports an error for that track.

## Personal dictionary

In **Settings → Personal dictionary**, pair a phrase as recognized with your preferred spelling. For example, set **Spoken** to ぎっとはぶ and **Written** to GitHub. Enter a phrase in **Sample text** to preview saved rules without recording or sending audio. To save a correction as you go, select a phrase in the dictation result or its original transcript, choose **Add to dictionary**, enter the spelling, check the preview and save. You can also select text in the latest transcript in **Library**. Saving a rule leaves that transcript unchanged. Changes apply to future dictations.

Rules apply locally after recognition, before insertion or copying from the dictation result. Matching is case-sensitive. The longest matching phrase wins, and replacements are never applied recursively. Store up to 50 pairs of 80 characters per field. Rules are stored on this device in the app’s local storage. Avoid adding secrets.

### Dictation cleanup

Under **Settings → Personal dictionary → Dictation cleanup**, **Standard** (the default) uses rules to remove common fillers and fix spacing. **Off** keeps fillers and spacing. Dictionary rules apply in every mode.

Choose English or Japanese under **Speech recognition** to remove fillers. With other languages or automatic detection, words such as the Portuguese article “um” are left intact. Standard still fixes spacing.

Cleanup uses a local model only if you choose one of these options. **Sample text** then previews dictionary rules only.

- **Apple Intelligence** requires a Mac with Apple silicon running macOS 26 or later. Turn on Apple Intelligence and wait for the on-device model to be ready. Japanese fillers require Japanese language support in the model.
- **Local Qwen3 (Ollama)** uses the Ollama server at `127.0.0.1:11434` on macOS, Windows or Linux. [Install Ollama](https://ollama.com/download), start it, then run `ollama pull qwen3:0.6b` in a terminal. Cross Recorder does not download the model. If you see **Unavailable**, choose **Check again** after setup.

With Local Qwen3 selected, Cross Recorder asks Ollama to load the model once dictation starts. That request contains no audio or text. Filler selection runs only after transcription and adds at most four seconds of waiting. Short dictations may finish before the model is ready.

The model sees up to eight possible English or Japanese fillers per dictation, with up to 14 characters on each side. These excerpts can contain sensitive information or an entire short dictation. Use an Ollama server you trust. Cleanup leaves your choice of audio transcription service unchanged.

Cross Recorder removes only the fillers the model selects and adjacent spaces or commas. The model cannot rewrite or summarize your text. If the model is unavailable, returns an invalid answer or times out, only dictionary rules apply.

Keep the destination focused until insertion finishes. Cross Recorder checks the field after cleanup, which can take up to four seconds. If a word disappears by mistake, check the original transcript in **Library**.

## Finding a recording

While dictating, choose **Save audio only** in the recorder to stop without transcribing or inserting text. The audio stays in **Library**. Once transcription starts, **Cancel insertion** can still prevent the paste.

In **Library**, press **Cmd+F** on macOS or **Ctrl+F** on Windows or Linux to search filenames, meeting notes, current transcripts and formatted text. Combine words with **today**, **yesterday** or a local date such as **2026-01-15**. Press **↓** from the search field to reach the first match and **Esc** to clear filters. When several types are available, filter by **Dictations**, **Meetings** or **Recordings**. Select a matching note’s timestamp to jump to it, then press Play to listen.

Open a dictation to read the full text. Choose **Copy** to reuse it, **Transcribe again** to retry recognition or **Play** to check the audio. After a successful retry, the latest transcript appears first. Earlier wording is available when it differs.

In a meeting transcript, select the timestamp beside a passage or an unrecognized section to start listening there. Select another timestamp to continue from that point. Use the player to skip five seconds in either direction or change playback speed. Faster playback raises the pitch without changing the recording or note timestamps.

If Apple Speech marks a meeting passage as **Unrecognized**, select the affected source (**Microphone** or **System audio**) and choose **Transcribe again**. For new transcripts, the app retries only the marked passages and keeps the surrounding text and timestamps. It transcribes the entire selected track if the saved positions are missing or no longer match the recording, transcript or language.

Choose **… → Download MP3** to save a compressed copy. This mixes the available tracks into one file and leaves the original tracks in the library.

On macOS, the app saves formatted dictations with the recording. Session-only results are held in memory for up to 50 recent dictations and cleared on reload or quit. Deleting a recording also clears its result.


### Transcribe a saved audio file on Mac

On macOS, choose **File → Transcribe Audio File…**. Confirm the language, then click **Choose audio…** and select an MP3, M4A or 16-bit PCM WAV file. You need Speech Recognition permission and an on-device Apple Speech model for the selected language. This command uses local recognition even when your dictation settings use an API.

The app saves a UTF-8 text file in **Downloads**. Choose **Show in Finder** to locate it. If a section could not be recognized, the file lists gap times after the transcript. Your audio, existing files, Library, clipboard and dictation settings stay unchanged. For an existing Library recording, retry from its row to update that recording instead.

## Switch from dictation to meeting notes

Choose **Switch to meeting** in Recorder or use the meeting shortcut. The current microphone and clock continue, notes start at the switch, and automatic text insertion is cancelled for the entire dictation.

To use different sources, choose **Save audio only** in Recorder during dictation, then select **Meeting** and start a new recording. If the app needs permission to share system audio, select the source in Recorder.

Enable **Meeting shortcut** in Settings to switch without leaving your app. The default is **Cmd+Option+Shift+M** on macOS or **Ctrl+Alt+Shift+M** on Windows and Linux. The shortcut only acts during dictation.

- In **Recorder**, choose **Add bookmark** to mark the current time without interrupting a draft.
- Press **Enter** or select the arrow next to the note to save it. Its timestamp marks when you started typing, even if you add a bookmark before finishing. Clear the draft to reset the timestamp. Stopping saves the current draft and restores the usual shortcut behavior for the next recording.
- Choose **Open minutes** after stopping or expand the meeting in **Library**. Click a timestamp to listen, or use the copy icon on a meeting row for notes and available transcripts. Select **Both sources** or a single track before you transcribe. When you kept one recording, this includes audio from before the switch. Switching and stopping do not automatically upload meeting audio.
- If saving fails, use **Copy notes** before closing the app. Unsaved notes, bookmarks and drafts stay in memory until dismissed or the app closes. This cannot restore missing audio.

## 🖥️ Supported Platforms

| Platform | System Audio | Status |
|----------|-------------|--------|
| **macOS** (Apple Silicon) | ScreenCaptureKit (native) | ✅ Primary |
| **Windows** (x64) | getDisplayMedia (Web API) | ✅ Supported |

## 📦 Installation

| Platform | Download | Requirements |
|----------|----------|--------------|
| **macOS** | [macos-arm64-CrossRecorder.dmg](https://github.com/tktcorporation/cross-recorder/releases/latest/download/macos-arm64-CrossRecorder.dmg) | macOS 14 (Sonoma) or later, Apple Silicon |
| **Windows** | [win-x64-CrossRecorder-Setup.zip](https://github.com/tktcorporation/cross-recorder/releases/latest/download/win-x64-CrossRecorder-Setup.zip) | Windows 11, x64 |

- **macOS**: Open the disk image and drag **Cross Recorder** to **Applications**. Open it from there.
- **Windows**: Extract the whole zip, then run **Cross Recorder-Setup.exe**. The installer is not code-signed yet, so Windows may show **Windows protected your PC**. Choose **More info → Run anyway** only if you downloaded it from this repository.

Older versions and release notes are on [Releases](https://github.com/tktcorporation/cross-recorder/releases). The other files there are for the in-app updater, plus archives of the app without an installer.

### Update

Cross Recorder checks GitHub Releases for a new version when it starts. Open **Settings** and use the version number at the bottom to check again, download the update and restart.

### Uninstall

- **macOS**: Choose **Quit Cross Recorder Completely** from the menu bar icon, then move **Cross Recorder** from **Applications** to the Trash.
- **Windows**: Quit the app, then remove it in **Settings → Apps → Installed apps**. The uninstaller asks whether to remove **App** or **App and Data**. Neither choice removes the `cross-recorder` folder described below. If you ran a copy extracted from `CrossRecorder-<version>-windows-x64.zip`, quit it and delete that extracted folder instead.

Removing the app keeps the `cross-recorder` folder in your home directory. It holds your recordings, transcripts and transcription settings, including any API key in plain text. Delete it too if you no longer need them. Microphone choices, shortcuts for dictation and the personal dictionary are kept in the app’s web view storage and can remain on your computer.

## 🔒 Data and privacy

- Recordings and transcripts are stored on your computer, in the `cross-recorder` folder in your home directory.
- Apple Speech transcribes on your Mac. Audio leaves your computer only when you select a transcription API, and goes to the service you configure there.
- The app contacts GitHub to check for updates. It includes no usage analytics.

## 🛠️ Development

### Prerequisites

- [Bun](https://bun.sh) (latest)
- [pnpm](https://pnpm.io) v10 (see `packageManager` in `package.json`)
- Node.js 22 (22.13 or later), 24, or 26+
- Xcode Command Line Tools (macOS, for native build)

### Setup

```bash
# Clone and install
git clone https://github.com/tktcorporation/cross-recorder.git
cd cross-recorder
pnpm install --frozen-lockfile
pnpm sdk:sync   # Fetch the pinned Electrobun 2 SDK for this platform

# Start development
pnpm dev        # Electrobun dev with watch mode
pnpm dev:hmr    # Vite HMR + Electrobun (concurrent)

# Build
pnpm build      # Full production build

# Quality
pnpm test       # Run tests (Vitest)
pnpm lint       # Lint (oxlint)
pnpm typecheck  # TypeScript check
```

Electrobun 2.0.8 uses Hutch to download its matching SDK and runtime. No global Hutch installation is needed. Run `pnpm sdk:sync` after changing the Electrobun version or deleting `.hutch/`, before using TypeScript, Vitest or Vite directly. The desktop development and production build scripts run this step automatically. The first run needs access to GitHub Releases.

## 🏗️ Architecture

```
src/
├── bun/          # Main process (Bun runtime)
│   ├── services/ #   RecordingManager, FileService, UpdateService
│   └── rpc.ts    #   Typed RPC handlers (bun ↔ webview)
├── mainview/     # Renderer (system WebView / React)
│   ├── audio/    #   AudioCaptureManager, PlaybackController, WavEncoder
│   ├── views/    #   RecordingView, LibrarySidebar
│   ├── stores/   #   Zustand state management
│   └── components/
├── shared/       # Types, RPC schema, errors, constants
└── native/       # Platform-specific code
    └── macos/    #   ScreenCaptureKit Swift binary
```

### Tech Stack

| Layer | Technology |
|-------|-----------|
| Desktop framework | [Electrobun](https://electrobun.dev) 2 (Bun + system WebView) |
| UI | React 19 · Tailwind CSS 4 · shadcn/ui · Framer Motion |
| State | Zustand 5 |
| Audio | Web Audio API · AudioWorklet · ScreenCaptureKit (macOS) |
| Error handling | [Effect.ts](https://effect.website) |
| Build | Vite 8 · pnpm · GitHub Actions |

### How Recording Works

1. **Capture** — `getUserMedia` (mic) + `getDisplayMedia` or ScreenCaptureKit (system audio)
2. **Process** — AudioWorklet extracts PCM samples in real-time
3. **Encode** — PCM → base64 → RPC → ChunkWriter appends to WAV files
4. **Protect** — WAV headers are periodically updated for crash resilience
5. **Store** — Recordings saved to `~/cross-recorder/recordings/` with JSON metadata

## 📄 License

This project is currently private. See the repository for details.

---

<div align="center">

Built with ❤️ using [Electrobun](https://electrobun.dev)

</div>

### On-disk audio size (macOS)

New completed recordings are compressed in the background to AAC-LC (.m4a), separately for microphone and system audio. Cross Recorder keeps the WAV while recording and until it has checked that the compact file preserves the track duration and channels. If conversion fails or the recording is incomplete, the original WAV is kept. Earlier recordings and recordings made on Windows or Linux are unchanged. Compact recordings can still be played, exported and transcribed again; the chosen transcription provider’s upload limit still applies. Apple Speech temporarily decodes the compact file on-device and removes the temporary WAV on completion or ordinary failure. If the process is killed, macOS’s temporary files may remain until system cleanup.

New compact Mac recordings with a saved transcript for every source are eligible to have their audio removed 30 days after the recording was made. Cleanup runs while the app is open and never removes a recording with a failed, interrupted, missing or active transcription, or one with unsaved original formatted dictation text. Cleanup waits while the Library audio player is open. Audio accessed by a newly finished transcription is given at least another hour before cleanup. Expired recordings are labeled in the Library; their transcripts, formatted dictation, meeting notes, date and duration stay available. Export the audio first if you need to keep it longer. Existing recordings are not enrolled.
