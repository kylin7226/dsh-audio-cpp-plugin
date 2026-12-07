---
name: audio-cpp-speech
description: Use the audio.cpp speech tools well — transcribe audio files (speech_transcribe) and synthesize speech (speech_synthesize) with voice cloning, speaking rate, seeds, and recognition context. Load when a task involves audio transcription, text-to-speech, voice cloning, or choosing voices/models on the audio.cpp server.
whenToUse: Audio file to text, text to audio file, cloning a voice from a reference recording, adjusting speaking rate, or diagnosing an audio.cpp speech failure.
---

# audio.cpp speech

Two agent tools talk to an external audio.cpp server (the user owns it; this
plugin downloads nothing and manages no processes):

- `speech_transcribe` — local audio file → text
- `speech_synthesize` — text → local WAV file

The GUI microphone (voice input) and answer read-aloud use the same server
through native DSH services; they are user-facing, not tools you call.

## Choosing parameters

### speech_transcribe
- `path`: WAV is sent as-is; mp3/flac/m4a/ogg/... are converted by ffmpeg.
  Relative paths resolve against the session working directory. 512 MB cap.
- `language`: pass the form the configured ASR model accepts — codes
  (`zh`, `en`, `yue`, `ja`, `ko`) for SenseVoice-style models, names
  (`Chinese`, `English`, `Arabic`) for Qwen3-ASR-style models. Omit for auto.
- `context`: hotwords, proper nouns, spellings the audio likely contains
  (e.g. `"audio.cpp DeepSeek CosyVoice"`). Strongly recommended for technical
  content — it measurably improves term accuracy.
- Result fields: `text`, `audioSeconds`, `inferenceSeconds`, `mode`
  (`stream`/`offline`), `detectedLanguage` (offline), `timeToFirstTextSeconds`
  (stream). Empty `text` means no speech was found — say so, do not invent.

### speech_synthesize
- `text`: required; the server chunks long text automatically.
- `output`: WAV path inside the session workspace (default `tts-<id>.wav`).
  Writing outside the workspace fails unless the user enabled
  `allowOutputOutsideWorkspace` in plugin settings.
- Voice selection, in order of preference:
  1. `voiceRef` — clone ANY voice from a local WAV (≤5 MiB). Pair with
     `referenceText` (the transcript of that clip) for best similarity.
     This overrides `voice`. Zero-shot models (CosyVoice3 etc.) need either
     this or a library voice.
  2. `voice` — a server reference-library name (e.g. `demo_3_woman`) or a
     built-in voice id packaged in the model (Kokoro `af_heart`, Qwen3-TTS
     CustomVoice `Vivian`). Built-in ids are NOT listed by the server; use
     the id the model's documentation specifies.
  3. Omit both — configured default → server preset → first library voice.
- `speed`: rate multiplier (e.g. 1.25). Only speed-capable models honor it;
  the plugin gates the configured default automatically.
- `seed`: integer for reproducible output; `-1` = fresh random. Same seed +
  same text + same voice ⇒ byte-identical audio.
- `instruct`: speaking-style instruction ("用温柔平静的语气说") — only
  instruct-capable models honor it.
- Deliver the file to the user with `present` after synthesis.

## Discovering what the server offers

Do not guess model ids or voices. The plugin settings page (Plugins →
audio.cpp speech) shows live: model roster with capability badges
(stream/speed/seed/instruct/timestamps), expandable per-model parameter
tables (names, types, defaults, allowed values), session options, and the
reference voice library. Model ids left empty in config auto-discover by
task; the TTS output sample rate is auto-detected from synthesized WAV
headers, so model swaps need no config change.

## Failure playbook

| Symptom | Meaning | Action |
|---|---|---|
| `requires reference audio` | zero-shot model, no voice given | pass `voice` (library) or `voiceRef` |
| `connection refused` / `Cannot resolve` | server down / wrong URL | tell the user; check plugin settings serverUrl |
| HTTP 503 `server_busy` | model busy past timeout | retry later; do not hammer |
| HTTP 4xx on an option | model rejects that option/value | drop or fix the option; check the model's declared params |
| `Reference audio exceeds 5 MiB` | inline clone limit | use a shorter clip |
| empty transcript | silence / non-speech | report honestly |

## Etiquette

- Audio stays on the user's infrastructure; never upload it elsewhere.
- Synthesis writes files — keep them in the workspace, name them meaningfully.
- For long narration, one call is fine (server chunks); do not split manually
  unless the user asks for per-segment files.