# Vinxa — the meeting fits in your pocket

Record a meeting on your phone, watch the transcript appear live with speakers and timestamps, and share the notes before you reach the car.

```
vinxa/
├── app/       React Native (Expo SDK 58, expo-router) — iOS + Android (+ web for demos)
└── backend/   Express API — ElevenLabs Scribe (speech-to-text + speakers), ElevenLabs voice, Claude Opus 5.5 notes
```

Two ways to transcribe, switchable in **Me → Private mode**:

* **Cloud (default):** 5 s audio chunks go to the backend → ffmpeg clean-up → ElevenLabs Scribe v2 (falls back to whisper.cpp on the server) → voiceprints (sherpa-onnx) for speaker labels.
* **Private mode:** the phone transcribes itself with **whisper.rn** (whisper.cpp on the device). Raw mic audio goes from expo-audio's `AudioStream` straight into whisper in memory and is never saved or uploaded. Only the text lines are sent, Claude works out the speakers from the conversation, then writes the notes. The server refuses audio for private sessions.

## Download the Android app

**[⬇ Download Vinxa for Android (APK)](https://drive.google.com/file/d/1G9n051aRjogeyciZPIRtoydeBHhqB6dL/view?usp=sharing)** (Google Drive)

1. Open the link on an Android phone and tap **Download** (about 110 MB; Drive may warn that it can't scan a file this large, tap **Download anyway**).
2. Tap it and allow **Install unknown apps** for your browser when Android asks.
3. Open Vinxa → **Me → Server** and enter the address of a running Vinxa backend, e.g. `http://192.168.1.20:4000` on the same Wi-Fi (see *Run it* below).

What's in it: live transcript with speakers, notes in English, Hindi, Hinglish, German and Spanish, private on-device mode, compliance checklists with proof lines, personal-data masking (Aadhaar, card, OTP…), the **Vinxa assistant** (ask about any meeting by date, person or topic, by text or voice), spoken recaps, and announcements to Slack, Discord, Teams and email with tracking. Meeting data on the server is encrypted at rest (AES-256-GCM).

## How it works

```
 phone mic ──5 s chunks──▶ /chunks ──ffmpeg clean-up──▶ ElevenLabs Scribe ──▶ live transcript on screen
                                                                  │
 Stop ─────────────────▶ /finalize: stitch all chunks ─▶ Scribe (diarized, full meeting) ─▶ Claude Opus 5.5
                                                                                             │
           Recap · Top moments · Decisions · Action items · Q&A · Risks · Sentiment · Follow-up email
                                                                                             │
                     Share: link (/s/:id) · PDF · message · email · Send to Vinxa CRM · 🔊 spoken recap
```

## Run it (about 5 minutes)

### 1. Backend

```bash
cd backend
cp .env.example .env        # add ANTHROPIC_API_KEY and ELEVENLABS_API_KEY
npm install
npm start                   # → http://localhost:4000
```

No keys yet? Set `DEMO_MODE=1` in `.env`. You get a canned transcript and notes so you can click through the whole UI.

### 2. App

```bash
cd app
npm install
npx expo start              # scan the QR with Expo Go (same Wi-Fi as your laptop)
```

The app finds the backend on its own: it uses the same machine as the Expo dev server, on port 4000. To point it somewhere else, set `EXPO_PUBLIC_API_URL=https://…`, or change it in the app under **Me → Server**.

### Install on an Android phone over USB (adb)

Plug the phone in with USB debugging on, then run this from the `vinxa` folder on your Mac:

```bash
./install-android.sh
```

The script:

* finds the phone with `adb`
* bakes your Mac's Wi-Fi IP in as the backend URL
* builds a standalone release APK, so Metro doesn't need to be running
* installs and opens it, and leaves a copy in `vinxa-release.apk`

You need Android Studio, or the Android SDK plus JDK 17. To use a public backend instead, run `API_URL=https://your-url ./install-android.sh`.

### 3. For the stage demo

* **Shared links must open on other phones**, so expose the backend with a public URL. Run `npx ngrok http 4000` (or deploy `backend/` to Render or Railway). Put that URL in `PUBLIC_BASE_URL` and in **Me → Server**.
* **Recording with the screen locked** needs a dev build, because Expo Go ignores background-audio config: `npx expo run:ios` / `npx expo run:android`, or `eas build --profile development`.

## Brief checklist

| Requirement | Where |
|---|---|
| Installs and runs on iOS / Android | Expo app (`app/`) |
| Records from the phone mic, with a visible recording indicator | `record.tsx`: pulsing REC pill, timer, live waveform, pulse rings on Stop |
| Live transcript while people talk | 5 s chunks → `/chunks` → Scribe → lines appear as you talk |
| Speaker labels and timestamps on every line | Live: per chunk. Final: the whole meeting diarized in one pass, so labels stay consistent. Claude picks up names from introductions, and you can rename speakers yourself |
| Summary, decisions, action items when recording stops | `/finalize` → Claude Opus 5.5 (structured outputs, JSON schema) |
| Share as link, PDF or message | Share sheet: link, copy, PDF (expo-print), message, email follow-up |
| ⭐ On-device transcription, audio never leaves the phone | **Private mode**: `onDevice.ts` + `usePrivateRecorder.ts` (whisper.rn, `ggml-base-q5_1` 60 MB or `ggml-small-q5_1` 190 MB, downloaded once in the app) → `POST /api/sessions/:id/text-chunks` |
| ⭐ Keep recording when the screen locks | `UIBackgroundModes: audio` and the Android foreground service (dev build) |
| ⭐ Work offline, then sync | The unsent queue is saved after **every chunk** (survives a crash or closed app). `useAutoSync.ts` syncs by itself when the network returns (expo-network), when the app comes back to the foreground, and every 30 s while anything waits. Stop while offline → **draft notes are made on the phone** (`draftNotes.ts`: commitments, deadlines incl. Hindi/Hinglish, decisions, Q&A, risks) and open offline; when the recording syncs, Claude's full notes replace the draft and a "Full notes are ready" banner appears |
| ⭐ Send the summary to Vinxa | "Send to Vinxa CRM" → `POST /api/sessions/:id/crm` → `VINXA_CRM_WEBHOOK` (with `Authorization: Bearer $VINXA_CRM_TOKEN` and an `Idempotency-Key`, 3 tries, 10 s timeout). Without a webhook the summary is only stored and the app says so. Tapped while offline → queued on the phone and sent when the network returns |
| ➕ Accounts | Email + password sign-in (`app/src/app/auth.tsx`, `backend/src/auth.js`). Every meeting and project is stamped with the owner's user ID (`usr_…`) and every API route checks it: another account gets 404, no token gets 401. Passwords hashed with scrypt; tokens are random 256-bit. Share links (`/s/:id`) stay public on purpose. The first account on a server adopts meetings made before accounts existed. Demo-grade: no email verification, reset or rate limiting yet |
| ➕ Personal notes | Name + role in **Me** are sent with each meeting. Claude adds a **For you** section: your own to-dos, what changed since your last related meeting (same project, or same meeting type in the last 30 days) and whether earlier follow-ups got done, what to prepare next, one tip. It also puts your name on your transcript lines and signs the follow-up email |
| ➕ Extras | Spoken recap (ElevenLabs voice), Ask Vinxa (chat about the meeting, with spoken answers), top moments, Q&A pairs, risks, sentiment, flag-a-moment button, an Actions tab across all meetings, templates |

## Audio quality

* **Capture:** mono, 48 kHz, AAC at 128 kbps. On iOS the encoder runs at max quality. On Android the default source is `VOICE_RECOGNITION`, which is tuned for speech and doesn't pump the gain. Turning on **Me → Noise suppression** switches to `VOICE_COMMUNICATION`, which adds hardware echo cancelling and a noise filter for loud rooms.
* **Best mic wins:** if AirPods, a Bluetooth headset or a USB/lapel mic is connected, the app picks it automatically. Tap the mic chip to switch.
* **"Too quiet" hint:** if the input level stays low, the app suggests putting the phone between the speakers.
* **Server clean-up before Scribe:** an ffmpeg chain of `highpass 80 Hz → lowpass 8 kHz → afftdn` (noise reduction) and `dynaudnorm` (levels loud and quiet voices). Set `AUDIO_CLEANUP=0` to turn it off.

## API

| Method | Path | |
|---|---|---|
| GET | `/api/health` | which services are configured (no sign-in needed) |
| POST | `/api/auth/register` · `/api/auth/login` | `{ email, password, name? }` → `{ token, user }` (no sign-in needed) |
| GET · POST | `/api/auth/me` · `/api/auth/logout` | account + how many meetings/projects it owns · end this token |
| POST | `/api/sessions` | start a session `{ template, context }` |
| POST | `/api/sessions/:id/chunks` | multipart `audio`, `index`, `offsetMs`, `durationMs` → live segments |
| POST | `/api/sessions/:id/text-chunks` | Private mode: `{ index, offsetMs, durationMs, lines }` (text only) → current speaker labels |
| POST | `/api/sessions/:id/finalize` | `{ durationMs, markers }` → full transcript and notes |
| POST | `/api/sessions/:id/ask` | `{ question, history }` → answer |
| POST | `/api/sessions/:id/recap-audio` | ElevenLabs mp3 of the recap → `{ url }` |
| POST | `/api/tts` | `{ text }` → `{ url }` |
| PATCH | `/api/sessions/:id` | rename speakers, tick off action items |
| POST | `/api/sessions/:id/crm` | `{ customer }` → forwarded to `VINXA_CRM_WEBHOOK` |
| GET | `/api/actions` | all action items across meetings |
| GET | `/s/:id` | public shared-notes page |

## Tech

* **Look:** black & white, X-style – pure black, grey surfaces, white pill buttons, outlined secondary buttons, one blue for links; red only for recording.
* All `/api` routes except health/register/login need `Authorization: Bearer <token>`.
* **App:** Expo SDK 58, expo-router, expo-audio (recorder + `AudioStream` PCM), whisper.rn (on-device whisper.cpp), Reanimated 4 (springs, staggered entrances, pulse rings, count-ups), expo-print / expo-sharing, AsyncStorage, Inter.
* **Backend:** Express 5, `@anthropic-ai/sdk` (`claude-opus-5-5` with adaptive thinking; change with `ANTHROPIC_MODEL`, tune with `ANTHROPIC_EFFORT_NOTES` / `ANTHROPIC_EFFORT_ASK`), ElevenLabs REST (`scribe_v2`, `eleven_flash_v2_5`), ffmpeg-static, JSON-file storage under `backend/data/`.
