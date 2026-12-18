# YouTube Hindi Voice Assistant

A Manifest V3 browser extension for desktop Chrome or Edge. It reads English YouTube caption tracks, translates them to Hindi, and speaks the Hindi text while YouTube is muted.

## Install

If you downloaded the ZIP file, extract it first so the folder contains `manifest.json`.

1. Open `chrome://extensions` in Chrome or Edge.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this `youtube-hindi-assistant` folder (the folder containing `manifest.json`).
4. Open a YouTube video and turn on **English subtitles (CC)**.
5. Click the red **हिंदी सहायक चालू करें** button near the bottom-right of the YouTube player, or use the extension popup and choose **Start Hindi narration**.

The extension mutes YouTube by default. Click **हिंदी सहायक रोकें** or **Stop Hindi narration** to stop and restore YouTube audio.

## Controls

- **Speech rate**: multiplies the narration rate. The assistant also follows YouTube's playback rate.
- **Narration volume**: controls the speech voice; use your operating system volume for overall loudness.
- **Mute YouTube audio**: on by default.
- **Briefly pause if a Hindi translation is still loading**: on by default. This prevents a translated cue from being spoken late. If you turn it off, cues that are not ready are skipped instead.
- **Test Hindi voice**: speaks a short Hindi sample.

## Sync behavior

The assistant checks the video clock every 100 ms. It speaks each cue at its caption start time, cancels the previous utterance when the next cue begins, and skips cues that are already beyond the sync tolerance. Seeking resets the cue position. If translation is not ready and the pause option is enabled, the video pauses briefly and resumes with that cue.

Perfect lip-sync is not possible with every speech engine because Hindi speech duration varies. The extension is designed to avoid delayed or overlapping narration rather than to guarantee word-for-word lip synchronization.

## Hindi voice requirement

Speech uses the browser's **Web Speech API** and the voices installed on your computer. Install a Hindi (`hi-IN`) voice if one is not already available:

- **Windows**: Settings → Time & language → Speech → Add voices.
- **macOS**: System Settings → Accessibility → Spoken Content → System Voice / Voices.

If no Hindi voice is installed, the browser may use a different voice or pronunciation. Use **Test Hindi voice** to check.

## Translation and privacy

The basic version uses the public Google Translate endpoint first and MyMemory as a fallback, so no API key is required. Caption text is sent to those services for translation. Public services can rate-limit requests or change their behavior. For regular heavy use, a private translation API can be substituted in `background.js`.

## Files

- `manifest.json` — extension permissions and registration
- `background.js` — caption downloads, translation, and translation cache
- `page-bridge.js` — reads YouTube's caption track list in the page context
- `content.js` — caption parsing, Hindi narration, synchronization, and in-page controls
- `popup.html` / `popup.js` — extension controls

## Troubleshooting

- If you see a subtitle error, turn English subtitles off and on in YouTube, then start the assistant again. The extension now captures YouTube's caption responses early and can fall back to YouTube's transcript panel when timed-text responses are empty.
- If narration is late, keep **Briefly pause if a Hindi translation is still loading** enabled and wait for the first few cues to be translated.
- If you hear no narration, use **Test Hindi voice** and check that your system volume is not muted.

## Limitations

- Desktop Chrome/Edge only; this is not a mobile app.
- YouTube must provide an English caption track. Auto-generated captions are supported when no manual track is available.
- YouTube or browser changes can affect caption URLs or speech behavior.
- The extension cannot make a device without a Hindi speech voice sound like a native Hindi speaker.
