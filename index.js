/**
 * dsh-audio-cpp-plugin: native audio capabilities for DeepSeek Harness,
 * backed by an audio.cpp server (OpenAI-compatible HTTP API).
 *
 * Native integrations (DSH >= 0.2.3):
 * - A `speechToText` provider so the GUI voice input (microphone) transcribes
 *   through the server's ASR model; participates in `auto` provider selection.
 * - A `textToSpeech` provider so the native read-aloud feature speaks assistant
 *   answers through the server's TTS model as a 16-bit mono PCM stream.
 * - `speech_transcribe` (audio file -> text) and `speech_synthesize`
 *   (text -> WAV file) agent tools.
 *
 * The server process, models, and voice library are owned externally; this
 * plugin is a stateless client and downloads nothing. Model ids are taken
 * from configuration or discovered from the server's /v1/models roster.
 */
import { dirname, extname } from 'node:path'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech'

/** Stable Loader identity. */
export const name = 'audio-cpp-plugin'

/** Services this plugin consumes; activation waits for them. */
export const inject = ['tools', 'speechToText', 'textToSpeech', 'fs', 'workingDirectory', 'timer']

/** Validated client configuration. */
export const Config = z.object({
  serverUrl: z.string().default('http://127.0.0.1:8080'),
  asrModel: z.string().default(''),
  ttsModel: z.string().default(''),
  defaultVoice: z.string().default(''),
  language: z.string().default('auto'),
  asrMode: z.union([z.const('auto'), z.const('offline'), z.const('stream')]).default('auto'),
  asrLanguages: z.array(z.string()).default(['auto', 'zh', 'en', 'yue', 'ja', 'ko']),
  stripTags: z.boolean().default(true),
  requestTimeoutMs: z.number().min(1000).default(300000),
  ffmpegPath: z.string().default('ffmpeg'),
  allowOutputOutsideWorkspace: z.boolean().default(false),
  ttsSampleRate: z.number().min(8000).max(96000).default(24000),
  ttsSampleRateAuto: z.boolean().default(true),
  ttsMaxCharacters: z.number().min(100).default(5000),
  defaultSpeed: z.number().min(0.25).max(4).default(1),
  asrInputSampleRate: z.number().min(8000).max(96000).default(16000),
  readAloudVoices: z.array(z.string()).default([]),
  asrOptions: z.dict(z.union([z.string(), z.number(), z.boolean()])).default({}),
  ttsOptions: z.dict(z.union([z.string(), z.number(), z.boolean()])).default({})
})

/** Language hints advertised to the GUI picker when none are configured. */
const DEFAULT_ASR_LANGUAGES = ['auto', 'zh', 'en', 'yue', 'ja', 'ko']

/** How long a discovered model roster stays fresh for tool calls. */
const MODELS_CACHE_TTL_MS = 30000

/** Upper bound on a single transcription input, to keep the Host out of OOM. */
const MAX_TRANSCRIBE_BYTES = 512 * 1024 * 1024

/** Remove inline model tags such as SenseVoice's <|zh|><|HAPPY|><|withitn|>. */
function stripModelTags(text) {
  return text.replace(/<\|[^|]*\|>/g, '').trim()
}

/** Round seconds for bounded tool output. */
function round3(value) {
  return Math.round(value * 1000) / 1000
}

/** Parse a PCM WAV buffer's duration in seconds; undefined when not WAV. */
function wavSeconds(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return undefined
  // Walk the RIFF chunks: the byte rate lives in the `fmt ` chunk, not at a
  // fixed offset, so files with a leading JUNK/fact chunk still parse.
  let byteRate = 0
  let off = 12
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    const body = off + 8
    if (id === 'fmt ' && size >= 16 && body + 12 <= buf.length) {
      byteRate = buf.readUInt32LE(body + 8)
    } else if (id === 'data') {
      if (byteRate <= 0) return undefined
      // A declared data size may exceed the bytes actually present; clamp.
      const available = Math.max(0, buf.length - body)
      return Math.min(size, available) / byteRate
    }
    off = body + size + (size & 1)
  }
  return undefined
}

/**
 * Read the server's transcription SSE stream into one final transcript.
 * Emits `transcript.text.delta` events and ends with `transcript.text.done`
 * (or `[DONE]`); returns undefined when the stream carried no usable result.
 * The body is consumed here, so the caller must not re-read it as JSON.
 */
async function readTranscriptionStream(body, signal) {
  if (body === null) return undefined
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finalText
  let firstDeltaAt
  let ttftMs
  const started = Date.now()
  let done = false

  const handleLine = line => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return
    const payload = trimmed.slice(5).trim()
    if (payload === '[DONE]') { done = true; return }
    if (payload === '') return
    let chunk
    try { chunk = JSON.parse(payload) } catch { return }
    const type = chunk?.type
    if (typeof type !== 'string') return
    if (type === 'transcript.text.delta' && firstDeltaAt === undefined) firstDeltaAt = Date.now()
    if (type === 'transcript.text.done') {
      finalText = String(chunk.text ?? '')
      ttftMs = chunk.timing?.ttft_ms
      done = true
    }
    // A streamed failure ends without a done event; surface it instead of
    // silently returning partial text.
    if (type === 'error') {
      throw new Error(`audio.cpp streaming transcription failed: ${chunk.error?.message ?? 'unknown error'}`)
    }
  }

  try {
    while (!done) {
      signal?.throwIfAborted()
      const { value, done: streamDone } = await reader.read()
      if (streamDone) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n')
      while (boundary !== -1) {
        handleLine(buffer.slice(0, boundary))
        buffer = buffer.slice(boundary + 1)
        if (done) break
        boundary = buffer.indexOf('\n')
      }
    }
    // Flush a trailing line that arrived without a final newline.
    if (!done && buffer.trim() !== '') handleLine(buffer)
  } finally {
    // Release the connection whether we finished early, errored, or aborted.
    try { await reader.cancel() } catch { /* already closed */ }
  }

  if (finalText === undefined) return undefined
  const elapsedMs = ttftMs ?? (firstDeltaAt === undefined ? undefined : firstDeltaAt - started)
  return {
    text: finalText,
    audioSeconds: 0,
    inferenceSeconds: 0,
    timeToFirstTextSeconds: elapsedMs === undefined ? undefined : elapsedMs / 1000
  }
}

/** Collect candidate error codes from fetch's single and aggregate causes. */
function failureCodes(error) {
  const codes = new Set()
  const visit = cause => {
    if (cause === null || typeof cause !== 'object' || codes.size > 16) return
    if (typeof cause.code === 'string') codes.add(cause.code)
    if (typeof cause.errno === 'string') codes.add(cause.errno)
    if (Array.isArray(cause.errors)) for (const nested of cause.errors) visit(nested)
    if (cause.cause !== undefined && cause.cause !== cause) visit(cause.cause)
  }
  visit(error)
  visit(error?.cause)
  return codes
}

function describeFailure(error, serverUrl) {
  const codes = failureCodes(error)
  const has = (...names) => names.some(name => codes.has(name))
  if (error?.name === 'AbortError') return 'Cancelled.'
  if (error?.name === 'TimeoutError' || has('UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT')) {
    return `The audio.cpp server at ${serverUrl} timed out.`
  }
  if (has('ECONNREFUSED')) {
    return `Cannot reach the audio.cpp server at ${serverUrl} (connection refused). Check that audiocpp_server is running and the port is right.`
  }
  if (has('ENOTFOUND', 'EAI_AGAIN')) return `Cannot resolve the audio.cpp server host in ${serverUrl}.`
  if (has('CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT')) {
    return `TLS certificate verification failed for ${serverUrl}.`
  }
  if (has('ERR_INVALID_URL')) return `Malformed server URL: ${serverUrl}`
  const cause = error?.cause?.message
  const detail = cause && cause !== 'fetch failed' ? cause : error?.message
  return `audio.cpp request failed for ${serverUrl}: ${detail ?? 'unknown error'}`
}

/** Build the shared HTTP client bound to one validated config. */
function createClient(config, { onRate } = {}) {
  const base = config.serverUrl.replace(/\/+$/, '')
  let modelsCache
  let modelsCachedAt = 0
  // Last sample rate observed in a synthesized WAV header (auto-detection).
  let observedRate
  // Voice libraries differ per model, so cache each model's list separately.
  const voicesCache = new Map()

  async function request(path, init, signal) {
    const timeout = AbortSignal.timeout(config.requestTimeoutMs)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    let res
    try {
      res = await fetch(base + path, { ...init, signal: combined })
    } catch (error) {
      // A failed call may mean the roster changed; drop it so the next
      // auto-discovery re-reads the server instead of trusting a stale list.
      modelsCache = undefined
      if (signal?.aborted) throw new Error('Cancelled.')
      throw new Error(describeFailure(error, config.serverUrl))
    }
    if (!res.ok) {
      modelsCache = undefined
      let detail = ''
      try { detail = (await res.text()).slice(0, 400) } catch { /* body unreadable */ }
      throw new Error(`audio.cpp server returned HTTP ${res.status} for ${path}${detail ? `: ${detail}` : ''}`)
    }
    return res
  }

  /** The server's model roster, cached briefly so discovery stays cheap. */
  async function listModels(signal) {
    if (modelsCache && Date.now() - modelsCachedAt < MODELS_CACHE_TTL_MS) return modelsCache
    // include_params so capability detection (speed/seed/instruct/...) works
    // from the same cached roster the auto-discovery uses.
    const res = await request('/v1/models?include_params=true', {}, signal)
    const json = await res.json()
    modelsCache = Array.isArray(json.data) ? json.data : []
    modelsCachedAt = Date.now()
    return modelsCache
  }

  /** The server's voice library for one TTS model, cached briefly per model. */
  async function listVoices(model, signal) {
    const cached = voicesCache.get(model)
    if (cached && Date.now() - cached.at < 60000) return cached.voices
    const res = await request(`/v1/audio/voices?model=${encodeURIComponent(model)}`, {}, signal)
    const json = await res.json()
    const voices = Array.isArray(json.voices) ? json.voices : []
    if (voicesCache.size >= 16) voicesCache.delete(voicesCache.keys().next().value)
    voicesCache.set(model, { voices, at: Date.now() })
    return voices
  }

  /** Configured model id, or the first server model registered for the task. */
  async function resolveModel(task, configured, signal) {
    if (configured) return configured
    const models = await listModels(signal)
    const found = models.find(model => model.task === task)
    if (!found) {
      throw new Error(`No ${task} model is registered on the audio.cpp server at ${config.serverUrl}. Register one in the server config, or set ${task === 'asr' ? 'asrModel' : 'ttsModel'} in the plugin configuration.`)
    }
    return found.id
  }

  /** Declared request-option names of one model, from the cached roster. */
  async function modelParamNames(modelId, signal) {
    const models = await listModels(signal)
    const entry = models.find(model => model.id === modelId)
    return new Set((entry?.params ?? []).map(param => param.name))
  }

  /** Transcribe complete WAV bytes; returns text plus measured durations. */
  async function transcribe(wavBytes, { language, context, model, signal, filename = 'audio.wav', stream } = {}) {
    const modelId = model ?? await resolveModel('asr', config.asrModel, signal)
    const form = new FormData()
    form.append('model', modelId)
    form.append('file', new Blob([wavBytes], { type: 'audio/wav' }), filename)
    const hint = language ?? config.language
    if (hint && hint !== 'auto') form.append('language', hint)
    // Recognition context (hotwords, spellings) biases the decoder toward the
    // given terms; audio.cpp >= 0.9.6 accepts it as the multipart `text` field.
    if (context && context.trim() !== '') form.append('text', context.trim())
    if (config.asrOptions && Object.keys(config.asrOptions).length > 0) {
      form.append('options', JSON.stringify(config.asrOptions))
    }
    // Streaming asks the server to emit transcript deltas while it decodes the
    // already-uploaded recording; it shortens time-to-first-text but never
    // changes the final transcript.
    const wantStream = stream ?? config.asrMode === 'stream'
    // The details route answers the same text plus the detected language and
    // any timestamps the model produced; it rejects stream=true, so streaming
    // stays on the plain route.
    const useDetails = !wantStream
    if (wantStream) form.append('stream', 'true')

    const res = await request(useDetails ? '/v1/audio/transcriptions/details' : '/v1/audio/transcriptions', { method: 'POST', body: form }, signal)
    const isSse = (res.headers.get('content-type') ?? '').includes('text/event-stream')
    if (isSse) {
      // The body is an event stream; it cannot be re-read as JSON afterwards.
      const streamed = await readTranscriptionStream(res.body, signal)
      if (streamed === undefined) {
        throw new Error('audio.cpp streaming transcription ended without a final transcript.')
      }
      const text = config.stripTags ? stripModelTags(streamed.text) : streamed.text
      return {
        text,
        audioSeconds: streamed.audioSeconds || wavSeconds(wavBytes) || 0,
        inferenceSeconds: streamed.inferenceSeconds,
        timeToFirstTextSeconds: streamed.timeToFirstTextSeconds,
        mode: 'stream'
      }
    }

    const json = await res.json()
    const raw = String(json.text ?? '')
    const text = config.stripTags ? stripModelTags(raw) : raw
    const timing = json.timing ?? {}
    return {
      text,
      audioSeconds: (timing.audio_duration_ms ?? 0) / 1000 || wavSeconds(wavBytes) || 0,
      inferenceSeconds: (timing.wall_ms ?? 0) / 1000,
      detectedLanguage: typeof json.language === 'string' ? json.language : undefined,
      mode: 'offline'
    }
  }

  /** Synthesize text to WAV bytes. */
  async function synthesize({ text, voice, instruct, voiceRef, referenceText, speed, seed, model, signal }) {
    const modelId = model ?? await resolveModel('tts', config.ttsModel, signal)
    const body = {
      model: modelId,
      input: text,
      response_format: 'wav'
    }
    let selectedVoice = voice ?? config.defaultVoice
    let voiceSource = selectedVoice ? 'configured' : undefined
    if (!selectedVoice && !voiceRef) {
      // Zero-shot models (e.g. CosyVoice3) require reference audio; when the
      // server has no default preset, fall back to its first library voice.
      const voices = await listVoices(modelId, signal)
      if (voices.length > 0) {
        selectedVoice = voices[0]
        voiceSource = 'library'
      }
    }
    if (selectedVoice) body.voice = selectedVoice
    if (instruct) body.instruct = instruct
    // Speaking-rate multiplier and deterministic seed are top-level speech
    // fields on audio.cpp >= 0.9.6; seed -1 asks for a fresh random seed.
    // Only send what the selected model declares: an explicit request value
    // is passed through (the server validates it), but the configured default
    // speed is applied only to speed-capable models so a model swap never
    // turns a working synthesis into a rejection.
    const declared = await modelParamNames(modelId, signal)
    const rate = speed ?? (declared.has('speed') ? config.defaultSpeed : undefined)
    if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && rate !== 1) body.speed = rate
    if (seed !== undefined && seed !== null) body.seed = seed
    if (config.ttsOptions && Object.keys(config.ttsOptions).length > 0) {
      body.options = { ...config.ttsOptions }
    }
    if (voiceRef) {
      body.voice_ref = voiceRef
      if (referenceText) body.reference_text = referenceText
    }
    const res = await request('/v1/audio/speech', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }, signal)
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') {
      throw new Error(`audio.cpp returned non-WAV data: ${buf.subarray(0, 200).toString('utf8')}`)
    }
    return { buf, voice: selectedVoice, voiceSource }
  }

  async function health(signal) {
    const res = await request('/health', {}, signal)
    return res.json()
  }

  /**
   * Synthesize text and yield its audio as headerless signed 16-bit mono PCM
   * chunks, the one encoding `ctx.textToSpeech` providers stream. The server
   * answers offline models with a complete WAV; its data chunk is already
   * pcm-s16le, so slicing it into playback-sized pieces needs no conversion.
   */
  async function* synthesizePcm({ text, voice, signal }) {
    const { buf } = await synthesize({ text, voice, signal })
    const parsed = wavPcmPayload(buf)
    if (parsed === undefined) {
      throw new SpeechSynthesisError('service-error', 'audio.cpp returned WAV without a readable PCM data chunk')
    }
    // The WAV header is the ground truth for the model's output rate; report
    // it to the registry so a model swap never plays at the wrong speed.
    const actualRate = parsed.sampleRate
    if (actualRate && config.ttsSampleRateAuto !== false && actualRate !== observedRate) {
      observedRate = actualRate
      onRate?.(actualRate)
    }
    const rate = (config.ttsSampleRateAuto !== false && actualRate) ? actualRate : (config.ttsSampleRate ?? 24000)
    // ~100 ms of audio per pull at the configured rate keeps playback responsive.
    const chunkBytes = Math.max(2, Math.round(rate / 10) * 2)
    for (let off = 0; off < parsed.pcm.length; off += chunkBytes) {
      signal?.throwIfAborted()
      yield parsed.pcm.subarray(off, Math.min(off + chunkBytes, parsed.pcm.length))
    }
  }

  return { base, transcribe, synthesize, synthesizePcm, health, listModels, listVoices }
}

/** Read the sample rate from a WAV fmt chunk; undefined when not parseable. */
function wavSampleRate(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return undefined
  let off = 12
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    const body = off + 8
    if (id === 'fmt ' && size >= 16 && body + 8 <= buf.length) return buf.readUInt32LE(body + 4)
    off = body + size + (size & 1)
  }
  return undefined
}

/** Extract the pcm-s16le payload and its rate from a mono 16-bit WAV buffer. */
function wavPcmPayload(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return undefined
  let off = 12
  let rate
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    const body = off + 8
    if (id === 'fmt ' && size >= 16 && body + 16 <= buf.length) {
      const channels = buf.readUInt16LE(body + 2)
      const bits = buf.readUInt16LE(body + 14)
      if (channels !== 1 || bits !== 16) return undefined
      rate = buf.readUInt32LE(body + 4)
    } else if (id === 'data') {
      const available = Math.max(0, buf.length - body)
      return { pcm: buf.subarray(body, body + Math.min(size, available)), sampleRate: rate }
    }
    off = body + size + (size & 1)
  }
  return undefined
}

/** Convert any non-WAV audio to mono PCM16 WAV at the ASR model's input rate. */
async function convertToWav(config, inputPath, signal) {
  const dir = await mkdtemp(`${tmpdir()}/audio-cpp-plugin-`)
  const out = `${dir}/input-16k.wav`
  const cleanup = () => rm(dir, { recursive: true, force: true })
  try {
    await new Promise((resolve, reject) => {
      const proc = spawn(config.ffmpegPath, [
        '-nostdin', '-y', '-i', inputPath,
        '-ar', String(config.asrInputSampleRate ?? 16000), '-ac', '1', '-c:a', 'pcm_s16le', out
      ], { stdio: ['ignore', 'ignore', 'pipe'] })
      let err = ''
      let settled = false
      proc.stderr.on('data', chunk => {
        err += chunk.toString()
        if (err.length > 4000) err = err.slice(-4000)
      })
      const onAbort = () => proc.kill('SIGKILL')
      signal?.addEventListener('abort', onAbort, { once: true })
      const settle = (fn, arg) => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        fn(arg)
      }
      proc.on('error', error => settle(reject, new Error(`ffmpeg is unavailable (${error.message}). Install ffmpeg or pass a WAV file.`)))
      proc.on('close', code => {
        if (signal?.aborted) settle(reject, new Error('Cancelled.'))
        else if (code === 0) settle(resolve, undefined)
        else settle(reject, new Error(`ffmpeg conversion failed (exit ${code}): ${err.slice(-400)}`))
      })
    })
  } catch (error) {
    // Do not leave a partial conversion behind when ffmpeg fails or is killed.
    await cleanup().catch(() => {})
    throw error
  }
  return { path: out, cleanup }
}

/** Last path segment, for short card titles (pure; no node:path needed). */
function baseName(path) {
  const text = String(path ?? '')
  const cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  return cut >= 0 ? text.slice(cut + 1) : text
}

/** Send one JSON response on a raw carrier socket. */
function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  })
  res.end(body)
}

/** Read a bounded JSON request body. */
function readJsonBody(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch { reject(new Error('invalid JSON body')) }
    })
    req.on('error', reject)
  })
}

/** Keep only known configuration fields with sane types; reject bad URLs. */
function sanitizeConfig(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('config must be an object')
  }
  const out = {}
  if (input.serverUrl !== undefined) {
    if (typeof input.serverUrl !== 'string') throw new Error('serverUrl must be a string')
    let url
    try { url = new URL(input.serverUrl) } catch { throw new Error('serverUrl is not a valid URL') }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('serverUrl must be http(s)')
    out.serverUrl = input.serverUrl
  }
  for (const key of ['asrModel', 'ttsModel', 'defaultVoice', 'language', 'ffmpegPath']) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'string') throw new Error(`${key} must be a string`)
      out[key] = input[key]
    }
  }
  if (input.asrMode !== undefined) {
    if (!['auto', 'offline', 'stream'].includes(input.asrMode)) {
      throw new Error('asrMode must be auto, offline, or stream')
    }
    out.asrMode = input.asrMode
  }
  if (input.asrLanguages !== undefined) {
    if (!Array.isArray(input.asrLanguages) || input.asrLanguages.some(item => typeof item !== 'string')) {
      throw new Error('asrLanguages must be an array of strings')
    }
    const cleaned = [...new Set(input.asrLanguages.map(item => item.trim()).filter(item => item !== ''))]
    const withAuto = cleaned.includes('auto') ? cleaned : ['auto', ...cleaned]
    out.asrLanguages = withAuto.length > 1 ? withAuto : DEFAULT_ASR_LANGUAGES
  }
  if (input.allowOutputOutsideWorkspace !== undefined) {
    if (typeof input.allowOutputOutsideWorkspace !== 'boolean') throw new Error('allowOutputOutsideWorkspace must be a boolean')
    out.allowOutputOutsideWorkspace = input.allowOutputOutsideWorkspace
  }
  if (input.ttsSampleRate !== undefined) {
    if (typeof input.ttsSampleRate !== 'number' || !Number.isFinite(input.ttsSampleRate) || input.ttsSampleRate < 8000 || input.ttsSampleRate > 96000) {
      throw new Error('ttsSampleRate must be a number between 8000 and 96000')
    }
    out.ttsSampleRate = Math.round(input.ttsSampleRate)
  }
  if (input.ttsSampleRateAuto !== undefined) {
    if (typeof input.ttsSampleRateAuto !== 'boolean') throw new Error('ttsSampleRateAuto must be a boolean')
    out.ttsSampleRateAuto = input.ttsSampleRateAuto
  }
  if (input.asrInputSampleRate !== undefined) {
    if (typeof input.asrInputSampleRate !== 'number' || !Number.isFinite(input.asrInputSampleRate) || input.asrInputSampleRate < 8000 || input.asrInputSampleRate > 96000) {
      throw new Error('asrInputSampleRate must be a number between 8000 and 96000')
    }
    out.asrInputSampleRate = Math.round(input.asrInputSampleRate)
  }
  if (input.ttsMaxCharacters !== undefined) {
    if (typeof input.ttsMaxCharacters !== 'number' || !Number.isFinite(input.ttsMaxCharacters) || input.ttsMaxCharacters < 100) {
      throw new Error('ttsMaxCharacters must be a number >= 100')
    }
    out.ttsMaxCharacters = Math.round(input.ttsMaxCharacters)
  }
  if (input.defaultSpeed !== undefined) {
    if (typeof input.defaultSpeed !== 'number' || !Number.isFinite(input.defaultSpeed) || input.defaultSpeed < 0.25 || input.defaultSpeed > 4) {
      throw new Error('defaultSpeed must be a number between 0.25 and 4')
    }
    out.defaultSpeed = input.defaultSpeed
  }
  if (input.readAloudVoices !== undefined) {
    if (!Array.isArray(input.readAloudVoices) || input.readAloudVoices.some(item => typeof item !== 'string')) {
      throw new Error('readAloudVoices must be an array of strings')
    }
    out.readAloudVoices = [...new Set(input.readAloudVoices.map(item => item.trim()).filter(item => item !== ''))]
  }
  if (input.stripTags !== undefined) {
    if (typeof input.stripTags !== 'boolean') throw new Error('stripTags must be a boolean')
    out.stripTags = input.stripTags
  }
  if (input.requestTimeoutMs !== undefined) {
    if (typeof input.requestTimeoutMs !== 'number' || !Number.isFinite(input.requestTimeoutMs) || input.requestTimeoutMs < 1000) {
      throw new Error('requestTimeoutMs must be a number >= 1000')
    }
    out.requestTimeoutMs = Math.round(input.requestTimeoutMs)
  }
  for (const key of ['asrOptions', 'ttsOptions']) {
    if (input[key] !== undefined) {
      if (input[key] === null || typeof input[key] !== 'object' || Array.isArray(input[key])) {
        throw new Error(`${key} must be an object`)
      }
      const options = {}
      for (const [name, value] of Object.entries(input[key])) {
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
          throw new Error(`${key}.${name} must be a string, number, or boolean`)
        }
        options[name] = value
      }
      out[key] = options
    }
  }
  return out
}

/** The configuration fields the settings page reads and writes. */
function configView(config) {
  return {
    serverUrl: config.serverUrl,
    asrModel: config.asrModel,
    ttsModel: config.ttsModel,
    defaultVoice: config.defaultVoice,
    language: config.language,
    asrMode: config.asrMode,
    asrLanguages: Array.isArray(config.asrLanguages) ? config.asrLanguages : DEFAULT_ASR_LANGUAGES,
    stripTags: config.stripTags,
    requestTimeoutMs: config.requestTimeoutMs,
    ffmpegPath: config.ffmpegPath,
    allowOutputOutsideWorkspace: config.allowOutputOutsideWorkspace === true,
    ttsSampleRate: config.ttsSampleRate ?? 24000,
    ttsSampleRateAuto: config.ttsSampleRateAuto !== false,
    asrInputSampleRate: config.asrInputSampleRate ?? 16000,
    ttsMaxCharacters: config.ttsMaxCharacters ?? 5000,
    defaultSpeed: config.defaultSpeed ?? 1,
    readAloudVoices: Array.isArray(config.readAloudVoices) ? config.readAloudVoices : [],
    asrOptions: config.asrOptions ?? {},
    ttsOptions: config.ttsOptions ?? {}
  }
}

/**
 * Register the same-origin configuration routes when the carrier and the
 * config editor are present (web profiles). The settings page reads the
 * effective config plus live server discovery, and writes through the
 * official config editor so the profile patch stays the source of truth.
 */
function registerConfigRoutes(ctx, config) {
  ctx.inject(['webServer', 'configEditor'], child => {
    const base = config.serverUrl.replace(/\/+$/, '')

    /** Best-effort short-timeout probe of the audio.cpp server for the UI. */
    async function probe(path) {
      try {
        const res = await fetch(base + path, { signal: AbortSignal.timeout(8000) })
        if (!res.ok) return { ok: false, status: res.status }
        return { ok: true, body: await res.json() }
      } catch (error) {
        return { ok: false, error: describeFailure(error, config.serverUrl) }
      }
    }

    child.effect(() => {
      const disposeRead = child.webServer.register({
        kind: 'exact',
        path: '/audio-cpp-plugin/config',
        // DSH >= 0.2.2-rc.2 authenticates routes natively; `required` admits
        // only a live Peer and applies the host's own origin checks.
        auth: 'required',
        handler: async (req, res, peer) => {
          if (peer === undefined) return sendJson(res, 403, { error: 'authentication required' })
          if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' })

          // Everything below is read live from the server on every request:
          // nothing about models, capabilities, voices, or readiness is cached.
          // Health and the model roster are independent, so probe them together.
          const [healthProbe, modelsProbe] = await Promise.all([
            probe('/health'),
            probe('/v1/models?include_params=true&include_session_options=true')
          ])
          const list = modelsProbe.ok && Array.isArray(modelsProbe.body?.data) ? modelsProbe.body.data : []

          // Per-model capabilities derived from the declared request options
          // and session mode — what the UI badges and the tools rely on.
          for (const model of list) {
            const names = new Set((model.params ?? []).map(param => param.name))
            model.capabilities = {
              speed: names.has('speed') || names.has('speaking_rate'),
              seed: names.has('seed'),
              instruct: names.has('instruct') || names.has('instruction'),
              voiceRef: names.has('reference_text') || model.task === 'tts',
              streaming: model.mode === 'streaming',
              timestamps: names.has('return_timestamps'),
              context: model.task === 'asr',
              languages: names.has('language')
            }
          }

          // Voice discovery must follow the model the page is showing right now, so an
      // unsaved pick in the model selector still lists that model's voices.
      // `?model=` overrides the stored configuration for this read only.
      const requestedTts = typeof req.url === 'string' ? new URL(req.url, 'http://localhost').searchParams.get('model') : null
      const ttsId = requestedTts || config.ttsModel || list.find(m => m.task === 'tts')?.id
          const voicesProbe = ttsId ? await probe(`/v1/audio/voices?model=${encodeURIComponent(ttsId)}`) : undefined

          let status
          if (!healthProbe.ok) {
            status = { state: 'unreachable', detail: healthProbe.error ?? (healthProbe.status ? `HTTP ${healthProbe.status}` : 'no response') }
          } else if (!modelsProbe.ok) {
            status = { state: 'degraded', detail: modelsProbe.error ?? `HTTP ${modelsProbe.status}` }
          } else {
            status = { state: 'ok', detail: undefined }
          }

          const asrModels = list.filter(m => m.task === 'asr')
          const ttsModels = list.filter(m => m.task === 'tts')
          // Model ids configured on the server but absent from its advertise
          // list mean the stored config no longer matches what is running.
          const missing = []
          if (config.asrModel && !list.some(m => m.id === config.asrModel)) missing.push(config.asrModel)
          if (config.ttsModel && !list.some(m => m.id === config.ttsModel)) missing.push(config.ttsModel)

          // Native speech-service selections, so the page can show which
          // provider the GUI microphone and read-aloud actually use.
          let speech = null
          try {
            const stt = child.get('speechToText')
            const tts = child.get('textToSpeech')
            speech = {
              stt: stt ? stt.snapshot() : null,
              tts: tts ? tts.snapshot() : null
            }
          } catch { /* services not composed in this profile */ }

          sendJson(res, 200, {
            status,
            config: configView(config),
            speech,
            server: {
              health: healthProbe.ok ? healthProbe.body : null,
              models: list,
              capabilities: {
                asr: asrModels.length,
                tts: ttsModels.length,
                streamingAsr: asrModels.filter(m => m.mode === 'streaming').length,
                loaded: list.filter(m => m.loaded === true).length,
                missing
              },
              voiceModel: ttsId ?? null,
              voicesAvailable: voicesProbe !== undefined && voicesProbe.ok,
              // Only the shared reference library is enumerable; built-in
              // voices are packaged inside model weights and never listed.
              voices: voicesProbe?.ok && Array.isArray(voicesProbe.body?.voices) ? voicesProbe.body.voices : [],
              voiceKinds: {
                library: voicesProbe?.ok && Array.isArray(voicesProbe.body?.voices) ? voicesProbe.body.voices : [],
                builtIn: 'not-enumerable'
              }
            }
          })
        }
      })
      const disposeWrite = child.webServer.register({
        kind: 'exact',
        path: '/audio-cpp-plugin/config/save',
        auth: 'required',
        handler: async (req, res, peer) => {
          if (peer === undefined) return sendJson(res, 403, { error: 'authentication required' })
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
          const entry = child.fiber.entry
          const editor = child.get('configEditor')
          if (entry === undefined || editor === undefined) {
            return sendJson(res, 503, { error: 'Configuration cannot be saved in this profile' })
          }
          let sanitized
          try {
            const body = await readJsonBody(req)
            sanitized = sanitizeConfig(body.config)
          } catch (error) {
            return sendJson(res, 400, { error: error.message })
          }
          try {
            await editor.edit(entry, current => ({ ...current, ...sanitized }))
          } catch (error) {
            return sendJson(res, 409, { error: `Configuration write rejected: ${error.message}` })
          }
          sendJson(res, 200, { ok: true })
        }
      })
      return () => {
        disposeRead()
        disposeWrite()
      }
    })
  })
}

/**
 * Register the speech providers and the two agent tools.
 * @param ctx - Host context with tools, speechToText, textToSpeech, fs, workingDirectory.
 * @param config - validated client configuration.
 */

/** Map a transport/server failure onto the classified synthesis failure codes. */
function synthesisFailure(error) {
  if (error instanceof SpeechSynthesisError) return error
  const message = error?.message ?? String(error)
  if (/Cancelled|aborted/i.test(message)) return new SpeechSynthesisError('service-error', message, { cause: error })
  if (/timed out|timeout/i.test(message)) return new SpeechSynthesisError('timeout', message, { cause: error })
  if (/Cannot reach|Cannot resolve|connection refused|fetch failed/i.test(message)) {
    return new SpeechSynthesisError('service-unavailable', message, { cause: error })
  }
  if (/HTTP 429/.test(message)) return new SpeechSynthesisError('rate-limited', message, { cause: error })
  if (/HTTP 4\d\d/.test(message)) return new SpeechSynthesisError('text-rejected', message, { cause: error })
  return new SpeechSynthesisError('service-error', message, { cause: error })
}

/**
 * Register the audio.cpp synthesizer with `ctx.textToSpeech`. Voice ids are
 * discovered asynchronously from the server's reference library; the provider
 * re-registers when the roster changes so the read-aloud voice menu follows
 * the server without a restart.
 */
function registerTtsProvider(ctx, config, client, log, rateRef) {
  ctx.effect(() => {
    let disposed = false
    let unregister
    let currentVoices = []
    let lastRegisteredRate
    // Availability tracks the last probe so the GUI can explain a refusal.
    let availability = { phase: 'ready' }
    const listeners = new Set()
    const notify = () => { for (const listener of listeners) listener() }

    // Auto-detection: the last WAV header rate wins over the configured value
    // so swapping the server's TTS model never plays audio at the wrong speed.
    const effectiveRate = () =>
      (config.ttsSampleRateAuto !== false && rateRef?.rate) ? rateRef.rate : (config.ttsSampleRate ?? 24000)

    const voiceMenu = () => {
      const configured = Array.isArray(config.readAloudVoices)
        ? config.readAloudVoices.filter(v => typeof v === 'string' && v.trim() !== '')
        : []
      const ordered = [...new Set([
        ...(config.defaultVoice ? [config.defaultVoice] : []),
        ...configured,
        ...currentVoices
      ])]
      // The contract requires a non-empty menu; `default` asks the server to
      // apply its own configured preset when nothing else is known yet.
      return ordered.length > 0 ? ordered : ['default']
    }

    const makeProvider = voices => ({
      info: {
        id: 'audio-cpp',
        name: 'audio.cpp TTS',
        location: 'host-local',
        audio: { encoding: 'pcm-s16le', sampleRate: effectiveRate() },
        maxCharacters: config.ttsMaxCharacters ?? 5000,
        voices
      },
      availability: {
        snapshot: () => availability,
        subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) }
      },
      synthesize: async function* (input, signal) {
        try {
          // `default` is our placeholder: omit the voice so the server applies
          // its configured preset or the plugin's own library fallback.
          const voice = input.voice === 'default' ? undefined : input.voice
          yield* client.synthesizePcm({ text: input.text, voice, signal })
          if (availability.phase !== 'ready') { availability = { phase: 'ready' }; notify() }
        } catch (error) {
          const failure = synthesisFailure(error)
          if (failure.code === 'service-unavailable') {
            availability = { phase: 'failed', message: failure.message }
            notify()
          }
          throw failure
        }
      }
    })

    // Serialize installs: a duplicate id throws, so the previous registration
    // must be fully withdrawn before the replacement registers.
    let installing = Promise.resolve()
    const install = voices => {
      installing = installing.then(async () => {
        if (disposed) return
        const previous = unregister
        unregister = undefined
        if (previous) await previous()
        if (disposed) return
        unregister = ctx.textToSpeech.register(makeProvider(voices))
      }).catch(error => {
        if (!disposed) log.warn(`audio.cpp TTS provider install failed: ${error?.message ?? error}`)
      })
      return installing
    }

    void install(voiceMenu())

    // Refresh the voice roster from the server; re-register only on change.
    const refresh = async () => {
      try {
        const models = await client.listModels()
        const ttsId = config.ttsModel || models.find(m => m.task === 'tts')?.id
        const library = ttsId ? await client.listVoices(ttsId) : []
        if (disposed) return
        availability = { phase: 'ready' }
        notify()
        const next = [...new Set(library)]
        const rateChanged = lastRegisteredRate !== effectiveRate()
        if (next.join('\u0000') !== currentVoices.join('\u0000') || rateChanged) {
          currentVoices = next
          lastRegisteredRate = effectiveRate()
          await install(voiceMenu())
        }
      } catch (error) {
        if (disposed) return
        availability = { phase: 'failed', message: describeFailure(error, config.serverUrl) }
        notify()
        log.warn(`audio.cpp TTS provider: ${availability.message}`)
      }
    }
    void refresh()
    const timer = ctx.interval(refresh, 60000)
    // A synthesis that observed a new WAV-header rate triggers an immediate
    // re-register so the registry advertises the model's true output rate.
    if (rateRef) rateRef.onObserved = () => { if (!disposed) void refresh() }

    return async () => {
      disposed = true
      timer()
      await installing
      const pending = unregister
      unregister = undefined
      if (pending) await pending()
    }
  })
}

export function apply(ctx, config) {
  const url = new URL(config.serverUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`dsh-audio-cpp-plugin serverUrl must be http(s): ${config.serverUrl}`)
  }
  // Shared rate observation: synthesizePcm reports the WAV-header rate here,
  // and the TTS provider re-registers with the true rate when it changes.
  const rateRef = { rate: undefined, onObserved: undefined }
  const client = createClient(config, {
    onRate: rate => { rateRef.rate = rate; rateRef.onObserved?.() }
  })
  const log = ctx.logger('audio-cpp-plugin')

  // Language hints the GUI picker offers; match them to the ASR model in use.
  // An empty configured list falls back to the defaults so the picker is never
  // left with only `auto`.
  const configuredLanguages = Array.isArray(config.asrLanguages)
    ? config.asrLanguages.filter(item => typeof item === 'string' && item.trim() !== '')
    : DEFAULT_ASR_LANGUAGES
  const languages = [...new Set(['auto', ...(configuredLanguages.length > 0 ? configuredLanguages : DEFAULT_ASR_LANGUAGES)])]

  // GUI settings page backend; inactive in profiles without a web carrier.
  registerConfigRoutes(ctx, config)

  // Native read-aloud (DSH >= 0.2.3): a textToSpeech provider streams the
  // server's synthesis as pcm-s16le. The voice menu must be non-empty and its
  // first entry is the default; configured readAloudVoices win, then the
  // configured defaultVoice, then the server's reference library, and finally
  // a placeholder id that lets the server apply its own default preset.
  registerTtsProvider(ctx, config, client, log, rateRef)

  ctx.effect(() => {
    // Native GUI voice input: the browser records 16 kHz mono WAV and the
    // api layer validates it before this provider sees the bytes.
    const unregister = ctx.speechToText.register({
      info: {
        id: 'audio-cpp',
        name: 'audio.cpp ASR',
        location: 'host-local',
        languages
      },
      transcribe: async (input, signal) => {
        const result = await client.transcribe(input.audio, { language: input.language, signal })
        return {
          text: result.text,
          audioSeconds: result.audioSeconds,
          inferenceSeconds: result.inferenceSeconds
        }
      }
    })

    const disposeTranscribe = ctx.tools.register(defineTool({
      name: 'speech_transcribe',
      description: 'Transcribe speech from a local audio file to text with an audio.cpp ASR server. WAV is sent directly; other formats (mp3, flac, m4a, ogg, ...) are converted with ffmpeg. Returns the recognized text.',
      parameters: {
        path: {
          type: 'string',
          required: true,
          description: 'Audio file path; relative paths resolve against the session working directory.'
        },
        language: {
          type: 'string',
          description: 'Optional language hint in the form the configured ASR model accepts (codes like zh/en for SenseVoice, names like Chinese/English for Qwen3-ASR). Omit to let the server decide.'
        },
        context: {
          type: 'string',
          description: 'Optional recognition context: hotwords, names, or spellings the audio likely contains (e.g. "audio.cpp DeepSeek"). Biases the decoder toward these terms. Requires audio.cpp >= 0.9.6.'
        }
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', required: true, description: 'Recognized text; empty when no speech was found.' },
            audioSeconds: { type: 'number', required: true, description: 'Input audio duration.' },
            inferenceSeconds: { type: 'number', required: true, description: 'Server inference wall time.' },
            mode: { type: 'string', required: true, description: 'Recognition path used: stream (incremental transcript events) or offline.' },
            timeToFirstTextSeconds: { type: 'number', description: 'Stream mode only: time until the first transcript event.' },
            detectedLanguage: { type: 'string', description: 'Language the model detected or was configured with, when reported.' }
          }
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.text || '(no speech recognized)'
        }],
        presentationMeta: (args, value) => ({
          path: args.path,
          audioSeconds: value.audioSeconds,
          mode: value.mode,
          chars: value.text.length
        })
      },
      presentCall: args => ({
        card: 'generic',
        kind: 'read',
        title: `Transcribe ${baseName(args.path)}`,
        locations: [{ path: args.path }]
      }),
      presentResult: (args, result) => {
        if (result.isError) return undefined
        const meta = result.meta ?? {}
        const duration = typeof meta.audioSeconds === 'number' ? ` · ${meta.audioSeconds}s` : ''
        return {
          card: 'generic',
          title: `Transcribed ${baseName(args.path)}${duration}`,
          content: result.content
        }
      },
      guidance: {
        section: 'tool:audio-cpp-speech',
        order: 'TOOLS_SDK',
        text: 'speech_transcribe and speech_synthesize talk to the user\'s audio.cpp server. Pass recognition context (hotwords/spellings) for technical audio; clone any voice with voiceRef plus referenceText; speed and seed only apply to capable models. Load the audio-cpp-speech skill for the full recipes and failure playbook.'
      },
      timeoutMs: 600000,
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const cwd = exec.agent
          ? await ctx.workingDirectory.ensure(exec.agent, exec.signal)
          : process.cwd()
        const target = await ctx.fs.resolve(args.path, { cwd, signal: exec.signal })
        const info = await ctx.fs.stat(target, exec.signal)
        if (info === undefined || info.type !== 'file') {
          throw new Error(`Audio file not found: ${args.path}`)
        }
        const hostPath = ctx.fs.processPath(target)
        const fileSize = (await stat(hostPath)).size
        if (fileSize > MAX_TRANSCRIBE_BYTES) {
          throw new Error(`Audio file is too large (${(fileSize / 1048576).toFixed(0)} MB); the limit is ${MAX_TRANSCRIBE_BYTES / 1048576} MB. Split it into shorter segments first.`)
        }
        let wavBytes
        let cleanup = async () => {}
        if (extname(hostPath).toLowerCase() === '.wav') {
          wavBytes = await readFile(hostPath)
        } else {
          const converted = await convertToWav(config, hostPath, exec.signal)
          cleanup = converted.cleanup
          wavBytes = await readFile(converted.path)
        }
        try {
          exec.signal.throwIfAborted()
          const result = await client.transcribe(wavBytes, { language: args.language, context: args.context, signal: exec.signal })
          const value = {
            text: result.text,
            audioSeconds: round3(result.audioSeconds),
            inferenceSeconds: round3(result.inferenceSeconds),
            mode: result.mode
          }
          if (result.timeToFirstTextSeconds !== undefined) {
            value.timeToFirstTextSeconds = round3(result.timeToFirstTextSeconds)
          }
          if (result.detectedLanguage !== undefined) value.detectedLanguage = result.detectedLanguage
          return value
        } finally {
          await cleanup()
        }
      }
    }))

    const disposeSynthesize = ctx.tools.register(defineTool({
      name: 'speech_synthesize',
      description: 'Synthesize speech from text to a local WAV file with an audio.cpp TTS server. Voice accepts a reference-library name, a built-in voice id, or voiceRef (a local WAV to clone any voice from). Supports speed and seed on capable models. Returns the written file path; deliver the audio to the user with present.',
      parameters: {
        text: {
          type: 'string',
          required: true,
          description: 'Text to speak. Long text is chunked by the server automatically.'
        },
        output: {
          type: 'string',
          description: 'Output WAV path; relative paths resolve against the session working directory. Default tts-<id>.wav there.'
        },
        voice: {
          type: 'string',
          description: 'Either a reference-library name (for cloning models) or a built-in voice id packaged in the model weights (e.g. af_heart for Kokoro, Vivian for Qwen3-TTS CustomVoice). Built-in voices are not listed by the server, so pass the id the model documents. Omit for the configured default, the server default, or the first reference voice when the model requires a reference.'
        },
        instruct: {
          type: 'string',
          description: 'Optional speaking-style instruction, e.g. "用温柔平静的语气说". Only honored by instruct-capable models.'
        },
        voiceRef: {
          type: 'string',
          description: 'Local WAV file to clone the voice from (zero-shot models such as CosyVoice3). Sent inline to the server; overrides voice. Requires audio.cpp >= 0.9.6 and a reference of at most 5 MiB. Pair with referenceText for best quality.'
        },
        referenceText: {
          type: 'string',
          description: 'Transcript of the voiceRef audio; improves cloning accuracy when provided.'
        },
        speed: {
          type: 'number',
          description: 'Speaking-rate multiplier, e.g. 1.25 for faster speech. Only honored by models that declare speed support. Omit for the configured default.'
        },
        seed: {
          type: 'integer',
          description: 'Deterministic generation seed; -1 selects a fresh random seed. Omit to let the server choose.'
        }
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true, description: 'Absolute path of the written WAV file.' },
            bytes: { type: 'integer', required: true, description: 'File size in bytes.' },
            audioSeconds: { type: 'number', required: true, description: 'Generated speech duration.' },
            voice: { type: 'string', required: true, description: 'Voice used for synthesis; empty when the server default applied.' }
          }
        },
        render: (_args, value) => [{
          type: 'text',
          text: `Speech saved to ${value.path} (${value.audioSeconds}s${value.voice ? `, voice ${value.voice}` : ''})`
        }],
        presentationMeta: (_args, value) => ({
          path: value.path,
          audioSeconds: value.audioSeconds,
          voice: value.voice,
          bytes: value.bytes
        })
      },
      presentCall: args => ({
        card: 'generic',
        kind: 'edit',
        title: 'Synthesize speech',
        rawInput: {
          text: args.text.length > 120 ? `${args.text.slice(0, 120)}…` : args.text,
          ...(args.voice ? { voice: args.voice } : {}),
          ...(args.voiceRef ? { voiceRef: baseName(args.voiceRef) } : {}),
          ...(args.speed !== undefined ? { speed: args.speed } : {})
        },
        ...(args.output ? { locations: [{ path: args.output }] } : {})
      }),
      presentResult: (_args, result) => {
        if (result.isError) return undefined
        const meta = result.meta ?? {}
        const parts = []
        if (typeof meta.audioSeconds === 'number') parts.push(`${meta.audioSeconds}s`)
        if (meta.voice) parts.push(meta.voice)
        const suffix = parts.length ? ` · ${parts.join(' · ')}` : ''
        return {
          card: 'generic',
          title: `Speech saved ${baseName(meta.path)}${suffix}`,
          content: result.content
        }
      },
      guidance: {
        section: 'tool:audio-cpp-speech',
        order: 'TOOLS_SDK',
        text: 'speech_transcribe and speech_synthesize talk to the user\'s audio.cpp server. Pass recognition context (hotwords/spellings) for technical audio; clone any voice with voiceRef plus referenceText; speed and seed only apply to capable models. Load the audio-cpp-speech skill for the full recipes and failure playbook.'
      },
      timeoutMs: 600000,
      async execute(args, exec) {
        if (args.text.trim().length === 0) throw new Error('speech_synthesize requires non-empty text')
        const cwd = exec.agent
          ? await ctx.workingDirectory.ensure(exec.agent, exec.signal)
          : process.cwd()
        const outPath = args.output ?? `tts-${randomUUID().slice(0, 8)}.wav`
        const target = await ctx.fs.resolve(outPath, { cwd, signal: exec.signal })
        const hostPath = ctx.fs.processPath(target)
        // Confine output to the session workspace unless explicitly allowed, so
        // a synthesis cannot silently write anywhere on the host filesystem.
        if (!config.allowOutputOutsideWorkspace) {
          const cwdTarget = await ctx.fs.resolve(cwd, { signal: exec.signal })
          if (!ctx.fs.contains(cwdTarget, target)) {
            throw new Error(`Output path is outside the session working directory: ${outPath}. Write inside it, or set allowOutputOutsideWorkspace to true.`)
          }
        }
        // Inline reference audio: read the local WAV and send it as base64 so
        // the server needs no pre-staged file (audio.cpp >= 0.9.6, 5 MiB cap).
        let voiceRef
        if (args.voiceRef) {
          const refTarget = await ctx.fs.resolve(args.voiceRef, { cwd, signal: exec.signal })
          const refInfo = await ctx.fs.stat(refTarget, exec.signal)
          if (refInfo === undefined || refInfo.type !== 'file') {
            throw new Error(`Reference audio not found: ${args.voiceRef}`)
          }
          const refPath = ctx.fs.processPath(refTarget)
          const refBytes = await readFile(refPath)
          if (refBytes.length > 5 * 1024 * 1024) {
            throw new Error(`Reference audio exceeds the 5 MiB inline limit (${(refBytes.length / 1048576).toFixed(1)} MB). Use a shorter clip.`)
          }
          if (refBytes.length < 44 || refBytes.toString('ascii', 0, 4) !== 'RIFF') {
            throw new Error(`Reference audio must be a WAV file: ${args.voiceRef}`)
          }
          voiceRef = { type: 'base64', data: refBytes.toString('base64') }
        }
        const { buf, voice } = await client.synthesize({
          text: args.text,
          voice: args.voiceRef ? undefined : args.voice,
          instruct: args.instruct,
          voiceRef,
          referenceText: args.referenceText,
          speed: args.speed,
          seed: args.seed,
          signal: exec.signal
        })
        exec.signal.throwIfAborted()
        await mkdir(dirname(hostPath), { recursive: true })
        await writeFile(hostPath, buf)
        return {
          path: hostPath,
          bytes: buf.length,
          audioSeconds: round3(wavSeconds(buf) ?? 0),
          voice: args.voiceRef ? `clone:${baseName(args.voiceRef)}` : voice
        }
      }
    }))

    // Non-blocking activation probe: surfaces a wrong URL early in the log
    // and reports which models discovery will use. Bounded so a down server
    // does not hold the probe for the full request timeout.
    void (async () => {
      const probeSignal = AbortSignal.timeout(8000)
      try {
        const health = await client.health(probeSignal)
        const models = await client.listModels(probeSignal)
        const asr = config.asrModel || models.find(m => m.task === 'asr')?.id || '(none)'
        const tts = config.ttsModel || models.find(m => m.task === 'tts')?.id || '(none)'
        log.info(`connected to audio.cpp ${health.version ?? ''} (${health.backend ?? 'unknown backend'}), ASR model ${asr}, TTS model ${tts}`)
      } catch (error) {
        log.warn(`${describeFailure(error, config.serverUrl)} Speech tools and voice input will retry on first use.`)
      }
    })()

    return async () => {
      disposeTranscribe()
      disposeSynthesize()
      await unregister()
    }
  })
}
