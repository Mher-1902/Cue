<img src="assets/cue-icon.png" width="96" alt="Cue app icon">

# Cue

Cue is a macOS desktop assistant for asking about your screen, taking meeting notes, and working through code. It runs Gemma 4 through Ollama and transcribes audio with whisper.cpp on your Mac.

## Get started

The default model needs about **16 GB of disk space**. This baseline was tested on an Apple M5 with **24 GiB of unified memory**. Building the app requires macOS and Node.js 22.12 or newer.

1. Install [Ollama](https://ollama.com/download) and open it. If you installed the CLI only, run `ollama serve` in a separate terminal.
2. Download the default model.

   ```sh
   ollama pull gemma4:26b-nvfp4
   ```

3. If you want microphone and meeting transcription, install whisper.cpp and download its multilingual speech model.

   ```sh
   brew install whisper-cpp
   mkdir -p ~/.cache/whisper.cpp
   curl -fL https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin \
     -o ~/.cache/whisper.cpp/ggml-base.bin
   ```

4. Clone and build Cue.

   ```sh
   git clone https://github.com/Mher-1902/Cue.git
   cd Cue
   npm ci
   npm run pack
   ```

On Apple silicon, the build creates `dist/mac-arm64/Cue.app`. Move it to Applications, Documents, or your Desktop and open it from Finder. Its Dock icon shows when Cue is running and expands the panel when clicked. For development, run `npm start` from the repository. Run `npm run dist` to also create a ZIP of the app.

## Grant macOS access

- **Ask and Assist** use a screenshot when the selected model supports vision. Enable Cue in **System Settings → Privacy & Security → Screen & System Audio Recording**.
- **Listen** uses your microphone and the Mac’s system audio. Allow Cue’s prompts for **Microphone** and **System Audio Recording** when they appear. If a rebuilt app shows **System audio unavailable**, use **Open settings** to refresh Cue’s entry in **Screen & System Audio Recording**, then reopen Cue.
- Choose **Quit & Reopen** when macOS asks. If capture fails after replacing an ad-hoc signed build, remove the old Cue entry from Screen & System Audio Recording and add the current `Cue.app`. Start listening again to refresh any audio prompts.

When launching from an editor or terminal, check the app name macOS shows in the permission prompt. The packaged build uses the Cue app entry.

For permissions to carry across packaged updates, sign each release with the same Apple signing identity and keep the bundle identifier `com.cue.overlay`. With a Developer ID Application certificate installed in Keychain, set `CUE_MAC_SIGNING_IDENTITY` to the certificate name when running `npm run dist`. macOS may ask for permission when you first switch from an ad-hoc build to a certificate-signed build.

## Use Cue

| Action | Shortcut or control | Inputs |
| --- | --- | --- |
| Ask about the screen or conversation | Type a question and press `Return` | Screenshot and recent transcript |
| Reply to the latest exchange while listening | `⌘ Return` or **What should I say?** | Latest **Them** turn and preceding **You** turn |
| Assist | **Assist** or `⌘ Return` outside a call | Screenshot and recent transcript |
| Work through a coding problem | `⌘ H` | Screenshot |
| Start or stop listening | **Listen** or **Stop** in the top bar | Microphone and system audio |
| Draft a reply, suggest follow-ups, or recap | Action buttons below the response | Transcript |
| Collapse or reopen | **Hide** or the Cue Dock icon | |
| Move or resize Cue | Drag the top bar, a window edge, or the lower-right resize grip | |
| Quit | `⌘ ⇧ X` | |

During an online call, the transcript labels your microphone as **You** and audio playing through your Mac as **Them**. **Stop** finishes the remaining audio and saves the transcript. Open **History** to read, copy, or delete saved calls. The labels follow the audio source, so **Them** represents the remote side of a call.

Open **Reply instructions** before or during a call to set a default tone or format for meeting replies. **⌘ Return** answers the latest exchange, with a short grace period for speech already in progress. Cue uses both speakers and relevant earlier remarks from that session. Typed questions can also use those earlier remarks. Press **Listen** again to start a fresh session.

Cue uses a 12,288-token context per request. A long meeting can exceed that window for **Recap**. The complete transcript remains available in **History** after you stop.

Cue typesets inline and display LaTeX locally when a reply finishes. Code snippets and literal dollar amounts retain their original formatting.

Turn on **Smart** for harder typed or screen questions. It gives the model more output room and enables reasoning on supported models. Live meeting replies stream directly. To switch models, open **Settings** from the panel or press `⌘ ,`, then enter a tag from `ollama list`. Screenshot features require vision support.

## How it works

```mermaid
flowchart LR
    Screen[Screen] -->|On-demand screenshot| Context[Prompt context]
    Mic[Microphone] --> Speech[whisper.cpp]
    Audio[System audio] --> Speech
    Speech -->|Speaker-labeled transcript| Context
    Speech -->|After Stop| History[Local transcript history]
    Question[Question or action] --> Context
    Context --> Ollama[Ollama at 127.0.0.1:11434]
    Ollama -->|Streamed answer| Panel[Cue panel]
```

Cue starts a local-only Ollama server when needed and loads the reply model when you press **Listen**. Whisper.cpp transcribes microphone and system audio separately at speech pauses. On Apple silicon it uses Metal with a CPU fallback. Cue sends the latest meeting exchange to Ollama for a live reply. Open **History** after stopping to read the full transcript. Completed transcripts are stored in the `transcripts/` directory inside Cue’s local app data until you delete them. Cue streams raw audio to Whisper through a local process pipe and removes temporary transcription output after reading it. App preferences, including reply instructions and window placement, are stored in `cue-data.json`.

The overlay requests macOS content protection. Whether a recording or screen share includes the panel depends on the capture app and macOS version.

### Baseline performance

On a 24 GiB Apple M5 with Gemma already loaded in Ollama’s MLX backend, a 160-token text reply took about **4 seconds** and generated at **44 tokens per second**. The same length with a 1400 × 1200 screenshot took about **9 seconds**. These measurements used a 4K context and Smart off.

### Source layout

| Path | Role |
| --- | --- |
| [`main.js`](main.js) and [`preload.js`](preload.js) | Electron window, permissions, shortcuts, and IPC |
| [`renderer/`](renderer/) | Overlay, controls, and audio capture |
| [`src/llm.js`](src/llm.js) and [`src/prompts.js`](src/prompts.js) | Local Ollama requests and prompt assembly |
| [`src/screen.js`](src/screen.js) and [`src/stt.js`](src/stt.js) | Screenshot capture and local transcription |
| [`scripts/package-mac.mjs`](scripts/package-mac.mjs) | Apple silicon and Intel Mac bundles, app icon, and ZIP packaging |

If the model is missing, verify the tag with `ollama list`. For silent transcription, check `whisper-cli`, the speech model file, and Cue’s audio permissions. To use a different local Whisper model when launching from a shell, set `CUE_WHISPER_MODEL` to its path.

Run `npm test` to check the meeting pipeline and transcript storage.

Based on the original [cue project](https://github.com/Blueturboguy07/cue) and its open-source inspiration from [glass](https://github.com/pickle-com/glass) and [cheating-daddy](https://github.com/sohzm/cheating-daddy). Licensed under the [GPL-3.0-or-later](LICENSE).
