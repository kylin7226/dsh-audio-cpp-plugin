/**
 * Client half of dsh-audio-cpp-plugin: the plugin settings page shown on the
 * bundle's card in the Plugins page (`plugins.bundle.config`).
 *
 * Model-agnostic by design: the main form holds only fields that mean the same
 * thing for every audio.cpp model family (server, model ids, voice, language).
 * Model-specific request options live under Advanced as raw key = value lines,
 * so they work for any family without the UI knowing its parameters.
 *
 * Plain-JS React component; styles use only `--dsw-alias-*` theme tokens so
 * appearance follows the host in both light and dark themes.
 */
window.__ModuleLoader__.load({
  id: 'dsh-audio-cpp-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'audio-cpp-plugin'

    const zh = {
      serverUrl: '服务器地址',
      serverUrlHint: 'audio.cpp 服务的 HTTP 地址',
      state_ok: '已连接',
      state_degraded: '部分可用（模型列表读取失败）',
      state_unreachable: '无法连接',
      capAsr: 'ASR 模型',
      capTts: 'TTS 模型',
      capStreaming: '支持实时',
      capLoaded: '已加载',
      missingModels: '以下配置的模型已不在服务端列表中：',
      healthStatus: '服务状态',
      version: '版本',
      commit: '提交',
      healthModels: '服务端已配置模型数',
      capabilitySummary: '能力汇总',
      modelsTitle: '服务端模型',
      nativeTitle: '原生语音服务',
      nativeHint: 'DSH 0.2.3+ 的麦克风语音输入与回答朗读直接走下面的提供方',
      sttProvider: '语音输入（识别）',
      ttsProvider: '回答朗读（合成）',
      providerAuto: '自动',
      providerNone: '未注册',
      ttsVoiceMenu: '朗读音色菜单',
      ttsSampleRate: '朗读采样率 (Hz)',
      ttsSampleRateAuto: '自动探测输出采样率',
      ttsSampleRateAutoHint: '从每次合成的 WAV 头读取真实采样率并自动更新朗读注册，换模型无需改配置',
      asrInputSampleRate: '识别输入采样率 (Hz)',
      asrInputSampleRateHint: '非 WAV 文件经 ffmpeg 转换到此采样率；须匹配 ASR 模型要求（多数为 16000）',
      ttsSampleRateHint: '自动探测开启时以实际合成输出的 WAV 头为准；此值仅作探测前的初始值',
      ttsMaxCharacters: '朗读单次字数上限',
      defaultSpeed: '默认语速',
      defaultSpeedHint: '0.25–4 的倍率；1 为原速。仅声明支持 speed 的模型生效，也用于原生朗读',
      readAloudVoices: '额外朗读音色',
      readAloudVoicesHint: '逗号分隔；内置音色 ID 服务端不枚举，在此补充后出现在朗读菜单',
      modelsUnavailable: '无法读取模型列表',
      noModels: '服务端未返回任何模型',
      colModel: '模型 ID',
      colFamily: '模型家族',
      colTask: '任务',
      colMode: '模式',
      colDevice: '设备',
      colConfigured: '已配置',
      colLoaded: '已加载',
      colCapabilities: '能力',
      capStreamingBadge: '流式',
      capSpeedBadge: '语速',
      capSeedBadge: '种子',
      capInstructBadge: '指令',
      capTimestampsBadge: '时间戳',
      expandParams: '参数',
      collapseParams: '收起',
      paramsTitle: '声明的请求参数',
      paramName: '参数名',
      paramType: '类型',
      paramDefault: '默认值',
      paramValues: '可选值',
      paramDesc: '说明',
      sessionOptionsTitle: '服务端会话选项',
      deviceLabel: '设备',
      configuredLabel: '已配置',
      chipSelected: '已选',
      chipAuto: '自动选中',
      yes: '是',
      no: '否',
      unknown: '未知',
      status: '连接状态',
      online: '已连接',
      offline: '无法连接',
      backend: '后端',
      asrModel: '语音识别模型（ASR）',
      ttsModel: '语音合成模型（TTS）',
      auto: '自动（第一个同类模型）',
      defaultVoice: '默认音色',
      serverDefaultVoice: '留空则由服务端决定',
      voiceHint: '填参考音色库名称，或模型自带的内置音色 ID（是否支持取决于所选模型）',
      referenceVoices: '参考音色库',
      noReferenceVoices: '本模型未提供参考音色；零样本克隆类模型必须有参考音色才能合成',
      builtInNote: '内置音色（如 Kokoro 的 af_heart）打包在模型权重里，服务端不列出，需按该模型文档填写其 ID',
      voiceKindLibrary: '参考音色',
      voiceKindCustom: '自定义 / 内置 ID',
      voiceEffective: '当前将发送 voice = {voice}',
      voiceServerDefault: '当前不发送音色，由服务端选择；若模型要求参考音频且未配置默认音色，将自动使用参考音色库第一个',
      language: '识别语言',
      asrMode: '识别方式',
      asrModeHint: '实时：服务端边解码边返回转写事件（需模型支持 streaming）；非实时：整段解码后一次返回',
      asrModeAuto: '自动（改为非实时；实时由 GUI 语音输入使用）',
      asrModeOffline: '非实时（整段解码）',
      asrModeStream: '实时（流式转写）',
      refresh: '刷新',
      refreshing: '刷新中…',
      save: '保存',
      saving: '保存中…',
      saved: '已保存，配置正在重新加载',
      saveFailed: '保存失败',
      advanced: '高级设置',
      advancedHint: '以下选项对所有 audio.cpp 模型通用，按需填写',
      asrOptions: '识别请求参数（options）',
      ttsOptions: '合成请求参数（options）',
      optionsHint: '每行一个 key = value，值原样传给服务端模型（只有 true/false 会按布尔发送）；留空表示用模型默认值',
      optionsPlaceholder: 'text_chunk_size = 400\nenable_itn = true\nseed = 1234',
      stripTags: '清理识别结果中的模型标签',
      stripTagsHint: '移除 <|zh|>、<|HAPPY|> 这类内联标签（不同模型标签形式不同）',
      requestTimeoutMs: '请求超时（毫秒）',
      ffmpegPath: 'ffmpeg 路径',
      ffmpegPathHint: '仅转写非 WAV 文件时使用',
      asrLanguages: '识别语言列表',
      asrLanguagesHint: '逗号分隔，会显示在 GUI 语音输入的语言选择里；auto 表示自动检测。按你实际 ASR 模型支持的语言填写',
      allowOutputOutsideWorkspace: '允许合成到工作区之外',
      allowOutputOutsideWorkspaceHint: '默认只能把音频写到当前会话工作区内；勾选后 speech_synthesize 可写到任意路径',
      showAdvanced: '展开',
      hideAdvanced: '收起',
      parseError: '参数格式有误，请写成 key = value',
      errorLines: '问题行：'
    }

    const en = {
      serverUrl: 'Server URL',
      serverUrlHint: 'HTTP address of the audio.cpp server',
      state_ok: 'Connected',
      state_degraded: 'Partly available (model list failed)',
      state_unreachable: 'Unreachable',
      capAsr: 'ASR models',
      capTts: 'TTS models',
      capStreaming: 'streaming',
      capLoaded: 'loaded',
      missingModels: 'Configured models no longer present on the server:',
      healthStatus: 'Service status',
      version: 'Version',
      commit: 'Commit',
      healthModels: 'Models configured',
      capabilitySummary: 'Capabilities',
      modelsTitle: 'Server models',
      nativeTitle: 'Native speech services',
      nativeHint: 'On DSH 0.2.3+, the GUI microphone and answer read-aloud run through the providers below',
      sttProvider: 'Voice input (recognition)',
      ttsProvider: 'Read aloud (synthesis)',
      providerAuto: 'Automatic',
      providerNone: 'not registered',
      ttsVoiceMenu: 'Read-aloud voice menu',
      ttsSampleRate: 'Read-aloud sample rate (Hz)',
      ttsSampleRateAuto: 'Auto-detect output sample rate',
      ttsSampleRateAutoHint: 'Reads the real rate from each synthesized WAV header and updates the read-aloud registration; model swaps need no config change',
      asrInputSampleRate: 'ASR input sample rate (Hz)',
      asrInputSampleRateHint: 'Non-WAV files are converted to this rate by ffmpeg; must match the ASR model requirement (usually 16000)',
      ttsSampleRateHint: 'With auto-detect on, the actual synthesized WAV header wins; this is only the initial value',
      ttsMaxCharacters: 'Read-aloud characters per call',
      defaultSpeed: 'Default speaking rate',
      defaultSpeedHint: 'Multiplier 0.25-4; 1 is normal. Only models declaring speed support honor it; also applies to native read aloud',
      readAloudVoices: 'Extra read-aloud voices',
      readAloudVoicesHint: 'Comma-separated; built-in voice ids are not enumerated by the server — add them here to appear in the read-aloud menu',
      modelsUnavailable: 'The model list could not be read',
      noModels: 'The server advertises no models',
      colModel: 'Model id',
      colFamily: 'Family',
      colTask: 'Task',
      colMode: 'Mode',
      colDevice: 'Device',
      colConfigured: 'Configured',
      colLoaded: 'Loaded',
      colCapabilities: 'Capabilities',
      capStreamingBadge: 'stream',
      capSpeedBadge: 'speed',
      capSeedBadge: 'seed',
      capInstructBadge: 'instruct',
      capTimestampsBadge: 'timestamps',
      expandParams: 'Params',
      collapseParams: 'Hide',
      paramsTitle: 'Declared request options',
      paramName: 'Name',
      paramType: 'Type',
      paramDefault: 'Default',
      paramValues: 'Values',
      paramDesc: 'Description',
      sessionOptionsTitle: 'Server session options',
      deviceLabel: 'Device',
      configuredLabel: 'Configured',
      chipSelected: 'selected',
      chipAuto: 'auto',
      yes: 'yes',
      no: 'no',
      unknown: 'unknown',
      status: 'Status',
      online: 'Connected',
      offline: 'Unreachable',
      backend: 'Backend',
      asrModel: 'Speech recognition model (ASR)',
      ttsModel: 'Speech synthesis model (TTS)',
      auto: 'Automatic (first of this task)',
      defaultVoice: 'Default voice',
      serverDefaultVoice: 'Empty: the server decides',
      voiceHint: 'A reference-library name, or a built-in voice id the selected model packages',
      referenceVoices: 'Reference library',
      noReferenceVoices: 'This model exposes no reference voices; zero-shot cloning models cannot synthesize without one',
      builtInNote: 'Built-in voices (e.g. af_heart for Kokoro) are packaged in the model weights and are not listed by the server; enter the id its documentation specifies',
      voiceKindLibrary: 'reference voice',
      voiceKindCustom: 'custom / built-in id',
      voiceEffective: 'Requests will send voice = {voice}',
      voiceServerDefault: 'No voice is sent; the server decides, falling back to the first reference voice when the model requires reference audio',
      language: 'Recognition language',
      asrMode: 'Recognition mode',
      asrModeHint: 'Stream: the server returns transcript events while decoding (requires a streaming-capable model). Offline: decode the whole recording, then answer once.',
      asrModeAuto: 'Automatic (offline; GUI voice input streams)',
      asrModeOffline: 'Offline (whole recording)',
      asrModeStream: 'Stream (incremental transcript)',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved; the configuration is reloading',
      saveFailed: 'Save failed',
      advanced: 'Advanced settings',
      advancedHint: 'These options are model-agnostic and are passed through as given',
      asrOptions: 'Transcription request options',
      ttsOptions: 'Synthesis request options',
      optionsHint: 'One key = value per line; values are forwarded as given (only true/false become booleans). Empty means the model default',
      optionsPlaceholder: 'text_chunk_size = 400\nenable_itn = true\nseed = 1234',
      stripTags: 'Strip model tags from transcripts',
      stripTagsHint: 'Removes inline tags such as <|zh|> or <|HAPPY|>; tag shapes differ per model family',
      requestTimeoutMs: 'Request timeout (ms)',
      ffmpegPath: 'ffmpeg path',
      ffmpegPathHint: 'Used only to convert non-WAV files',
      asrLanguages: 'Recognition languages',
      asrLanguagesHint: 'Comma-separated; shown in the GUI voice-input language picker. auto means detect. List what your ASR model actually supports.',
      allowOutputOutsideWorkspace: 'Allow synthesis outside workspace',
      allowOutputOutsideWorkspaceHint: 'By default speech_synthesize can only write inside the current session workspace; enable to write anywhere',
      showAdvanced: 'Show',
      hideAdvanced: 'Hide',
      parseError: 'Invalid option line, expected key = value',
      errorLines: 'Lines: '
    }

    const LANGUAGES = ['auto', 'zh', 'en', 'yue', 'ja', 'ko']

    /** Parse `key = value` lines into a typed options object. */
    function parseOptions(text) {
      const options = {}
      const errors = []
      const lines = String(text ?? '').split('\n')
      lines.forEach((raw, index) => {
        const line = raw.trim()
        if (line === '' || line.startsWith('#') || line.startsWith('//')) return
        const at = line.indexOf('=')
        if (at <= 0) {
          errors.push({ line: index + 1, text: raw })
          return
        }
        const key = line.slice(0, at).trim()
        const rawValue = line.slice(at + 1).trim()
        if (key === '') {
          errors.push({ line: index + 1, text: raw })
          return
        }
        if (rawValue === 'true') options[key] = true
        else if (rawValue === 'false') options[key] = false
        else if ((rawValue.startsWith('"') && rawValue.endsWith('"')) || (rawValue.startsWith("'") && rawValue.endsWith("'"))) {
          options[key] = rawValue.slice(1, -1).replaceAll('\\"', '"')
        } else options[key] = rawValue
      })
      return { options, errors }
    }

    /** Render an options object back into editable text. */
    function formatOptions(options) {
      if (options === null || typeof options !== 'object') return ''
      return Object.entries(options).map(([key, value]) => {
        if (typeof value === 'boolean') return `${key} = ${value}`
        const text = String(value)
        // Quote only values a reader could not retype unambiguously.
        if (text === '' || text.trim() !== text || text.includes('\n') ||
            /^["']/.test(text) || /^true$|^false$/.test(text)) {
          return `${key} = "${text.replaceAll('"', '\\"')}"`
        }
        return `${key} = ${text}`
      }).join('\n')
    }

    const css = `
.aac-root { display: flex; flex-direction: column; gap: 16px; font-size: 13px; color: var(--dsw-alias-label-primary); }
.aac-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.aac-title { font-weight: 600; }
.aac-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
.aac-dot.on { background: var(--dsw-alias-state-success-primary); }
.aac-dot.off { background: var(--dsw-alias-state-error-primary); }
.aac-dot.warn { background: var(--dsw-alias-state-warn-primary); }
.aac-muted { color: var(--dsw-alias-label-secondary); }
.aac-grid { display: grid; grid-template-columns: minmax(120px, 180px) minmax(0, 1fr); gap: 10px 14px; align-items: center; }
.aac-label { color: var(--dsw-alias-label-secondary); }
.aac-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.aac-control { box-sizing: border-box; width: 100%; padding: 6px 9px; border-radius: 7px; font: inherit;
  color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1); outline: none; }
.aac-control:focus { border-color: var(--dsw-alias-brand-primary); }
.aac-control:disabled { opacity: .6; }
.aac-textarea { min-height: 84px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.6; }
.aac-hint { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.aac-error { font-size: 12px; color: var(--dsw-alias-state-error-primary); }
.aac-row { display: flex; align-items: center; gap: 8px; }
.aac-chip { flex: none; padding: 2px 7px; border-radius: 999px; font-size: 11px; white-space: nowrap;
  color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); }
.aac-check { width: 14px; height: 14px; accent-color: var(--dsw-alias-brand-primary); }
.aac-section { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 12px; display: flex; flex-direction: column; gap: 10px; }
.aac-section-title { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-weight: 600; }
.aac-actions { display: flex; align-items: center; gap: 10px; }
.aac-btn { padding: 6px 14px; border-radius: 7px; font: inherit; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.aac-btn:hover { border-color: var(--dsw-alias-border-l2); }
.aac-btn.primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: #fff; }
.aac-btn:disabled { opacity: .55; cursor: default; }
.aac-msg.ok { color: var(--dsw-alias-state-success-primary); }
.aac-msg.err { color: var(--dsw-alias-state-error-primary); }
.aac-panel { display: flex; flex-direction: column; gap: 10px; padding: 12px; border-radius: 9px;
  background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); }
.aac-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.aac-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 14px; margin: 0; font-size: 12px; }
.aac-kv dt { color: var(--dsw-alias-label-secondary); }
.aac-kv dd { margin: 0; color: var(--dsw-alias-label-primary); word-break: break-word; }
.aac-table-wrap { overflow-x: auto; }
.aac-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.aac-table th { text-align: left; font-weight: 500; white-space: nowrap; padding: 6px 10px 6px 0;
  color: var(--dsw-alias-label-secondary); border-bottom: 1px solid var(--dsw-alias-border-l1); }
.aac-table td { padding: 6px 10px 6px 0; border-bottom: 1px solid var(--dsw-alias-border-l1); vertical-align: middle; }
.aac-table tr:last-child td { border-bottom: none; }
.aac-table tr.aac-selected td { background: var(--dsw-alias-bg-layer-1); }
.aac-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.aac-table td .aac-chip { margin-left: 8px; }
.aac-ok { color: var(--dsw-alias-state-success-primary); }
.aac-caps { display: inline-flex; gap: 4px; flex-wrap: wrap; }
.aac-expand { padding: 2px 8px; font-size: 11px; }
.aac-param-row td { background: var(--dsw-alias-bg-layer-1); }
.aac-param-box { display: flex; flex-direction: column; gap: 8px; padding: 6px 0; }
.aac-param-table { font-size: 11px; }
.aac-session { white-space: pre-wrap; font-size: 11px; word-break: break-all; }
`

    function api(path) {
      const relative = path.replace(/^\/+/, '')
      return typeof document === 'undefined' ? `/${relative}` : new URL(relative, document.baseURI).pathname
    }

    /** One labelled control row. */
    function Row({ label, hint, children }) {
      return h(React.Fragment, null,
        h('div', { className: 'aac-label' }, label),
        h('div', { className: 'aac-field' }, children, hint ? h('div', { className: 'aac-hint' }, hint) : null)
      )
    }

    /** A free-form `key = value` editor for one options object. */
    function OptionEditor({ label, hint, placeholder, text, errors, disabled, onChange, t }) {
      return h('div', { className: 'aac-field' },
        h('div', { className: 'aac-label' }, label),
        h('textarea', {
          className: 'aac-control aac-textarea',
          value: text,
          placeholder,
          disabled,
          spellCheck: false,
          'aria-label': label,
          onChange: event => onChange(event.target.value)
        }),
        h('div', { className: 'aac-hint' }, hint),
        errors.length > 0
          ? h('div', { className: 'aac-error' },
            `${t('parseError')} — ${t('errorLines')}${errors.map(error => error.line).join(', ')}`)
          : null
      )
    }

    function Settings({ t }) {
      const [config, setConfig] = useState(null)
      const [server, setServer] = useState({ health: null, models: [], voices: [], capabilities: null })
      const [speech, setSpeech] = useState(null)
      const [status, setStatus] = useState(null)
      const [texts, setTexts] = useState({ asrOptions: '', ttsOptions: '' })
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState(false)
      const [message, setMessage] = useState(null)
      const [showAdvanced, setShowAdvanced] = useState(false)
      const [expandedModel, setExpandedModel] = useState(null)

      const apply = useCallback(body => {
        setConfig(body.config)
        setServer(body.server ?? { health: null, models: [], voices: [] })
        setSpeech(body.speech ?? null)
        setTexts({
          asrOptions: formatOptions(body.config?.asrOptions),
          ttsOptions: formatOptions(body.config?.ttsOptions)
        })
      }, [])

      const reload = useCallback(async (modelOverride) => {
        setLoading(true)
        try {
          const query = modelOverride ? `?model=${encodeURIComponent(modelOverride)}` : ''
          const res = await fetch(api(`/audio-cpp-plugin/config${query}`), { cache: 'no-store' })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const body = await res.json()
          if (modelOverride) {
            // Only refresh the server side (voices for the newly picked model);
            // keep unsaved edits in the form.
            setServer(body.server ?? { health: null, models: [], voices: [] })
            setSpeech(body.speech ?? null)
            setStatus(body.status ?? null)
            setMessage(null)
          } else {
            apply(body)
            setStatus(body.status ?? null)
            setMessage(null)
          }
        } catch (error) {
          setMessage({ kind: 'err', text: `${t('offline')}: ${error.message}` })
        } finally {
          setLoading(false)
        }
      }, [apply, t])

      // Load once on mount. A ref keeps the latest reload (and its locale) without
      // re-triggering the fetch whenever the translate function's identity changes.
      const reloadRef = useRef(reload)
      reloadRef.current = reload
      useEffect(() => { void reloadRef.current() }, [])

      const patch = useCallback((key, value) => {
        setConfig(current => current === null ? current : { ...current, [key]: value })
        setMessage(null)
      }, [])

      const asrParsed = useMemo(() => parseOptions(texts.asrOptions), [texts.asrOptions])
      const ttsParsed = useMemo(() => parseOptions(texts.ttsOptions), [texts.ttsOptions])
      const hasErrors = asrParsed.errors.length > 0 || ttsParsed.errors.length > 0

      const models = Array.isArray(server.models) ? server.models : []
      const list = models
      const asrModels = models.filter(model => model.task === 'asr')
      const ttsModels = models.filter(model => model.task === 'tts')
      // The TTS model the form is showing, used so a voice refresh follows it.
      const currentTtsModel = config?.ttsModel || ''
      const voices = Array.isArray(server.voices) ? server.voices : []
      const capabilities = server.capabilities ?? null
      const state = status?.state ?? (server.health ? 'ok' : 'unreachable')
      const online = state === 'ok'

      const save = useCallback(async () => {
        if (config === null || hasErrors) return
        setBusy(true)
        setMessage(null)
        try {
          const payload = {
            ...config,
            asrOptions: asrParsed.options,
            ttsOptions: ttsParsed.options
          }
          const res = await fetch(api('/audio-cpp-plugin/config/save'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ config: payload })
          })
          const body = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
          setMessage({ kind: 'ok', text: t('saved') })
          window.setTimeout(() => { void reload() }, 1200)
        } catch (error) {
          setMessage({ kind: 'err', text: `${t('saveFailed')}: ${error.message}` })
        } finally {
          setBusy(false)
        }
      }, [asrParsed, config, hasErrors, reload, t, ttsParsed])

      if (loading && config === null) {
        return h('div', { className: 'aac-root' }, h('div', { className: 'aac-hint' }, t('refreshing')))
      }
      if (config === null) {
        return h('div', { className: 'aac-root' },
          h('div', { className: `aac-msg ${message?.kind ?? 'err'}` }, message?.text ?? t('offline')),
          h('div', { className: 'aac-actions' }, h('button', { className: 'aac-btn', onClick: () => void reload() }, t('refresh')))
        )
      }

      // config is non-null from here; derive the language picker options now so
      // they never read a property of the initial null state.
      const languageChoices = Array.isArray(config.asrLanguages) && config.asrLanguages.length > 0
        ? config.asrLanguages
        : LANGUAGES
      const languageValue = languageChoices.includes(config.language) ? config.language : 'auto'

      // Placeholder examples built from the selected model's declared options,
      // so the advanced editors show real names and defaults, not generic ones.
      const optionsExample = (task, configuredId) => {
        const entry = models.find(m => m.id === configuredId) ?? models.find(m => m.task === task)
        const params = (entry?.params ?? []).filter(p => p.default !== undefined && p.name !== 'language')
        if (params.length === 0) return t('optionsPlaceholder')
        return params.slice(0, 4).map(p => `${p.name} = ${typeof p.default === 'string' && /\s/.test(p.default) ? `"${p.default}"` : p.default}`).join('\n')
      }

      return h('div', { className: 'aac-root' },
        h('style', null, css),

        // Service state, reported straight from the server's own API.
        h('section', { className: 'aac-panel' },
          h('div', { className: 'aac-panel-head' },
            h('div', { className: 'aac-head' },
              h('span', { className: `aac-dot ${online ? 'on' : state === 'degraded' ? 'warn' : 'off'}` }),
              h('span', { className: 'aac-title' }, t('status')),
              h('span', { className: 'aac-muted' }, t(`state_${state}`)),
              online && server.health?.backend
                ? h('span', { className: 'aac-muted' },
                  `· ${t('backend')} ${server.health.backend}${server.health.version ? ` · ${server.health.version}` : ''}`)
                : null
            ),
            h('button', {
              className: 'aac-btn',
              disabled: loading || busy,
              onClick: () => void reload(currentTtsModel)
            }, loading ? t('refreshing') : t('refresh'))
          ),

          state !== 'ok'
            ? h('div', { className: 'aac-error' }, `${t(`state_${state}`)}${status?.detail ? `: ${status.detail}` : ''}`)
            : null,

          online
            ? h('dl', { className: 'aac-kv' },
              h('dt', null, t('healthStatus')),
              h('dd', null, server.health?.status ?? t('unknown')),
              h('dt', null, t('backend')),
              h('dd', null, server.health?.backend ?? t('unknown')),
              h('dt', null, t('version')),
              h('dd', null, server.health?.version ?? t('unknown')),
              server.health?.git ? [h('dt', null, t('commit')), h('dd', null, server.health.git)] : null,
              h('dt', null, t('healthModels')),
              h('dd', null, String(server.health?.models ?? list.length)),
              capabilities
                ? [h('dt', null, t('capabilitySummary')),
                  h('dd', null, [
                    `${t('capAsr')} ${capabilities.asr}`,
                    `${t('capTts')} ${capabilities.tts}`,
                    `${t('capStreaming')} ${capabilities.streamingAsr}`,
                    `${t('capLoaded')} ${capabilities.loaded}`
                  ].join(' · '))]
                : null
            )
            : null,

          capabilities && capabilities.missing?.length > 0
            ? h('div', { className: 'aac-error' }, `${t('missingModels')} ${capabilities.missing.join(', ')}`)
            : null
        ),

        // Every model the server advertises, with the facts it reports per model.
        h('section', { className: 'aac-panel' },
          h('div', { className: 'aac-panel-head' },
            h('span', { className: 'aac-title' }, t('modelsTitle')),
            models.length > 0 ? h('span', { className: 'aac-muted' }, String(models.length)) : null
          ),
          models.length === 0
            ? h('div', { className: 'aac-hint' }, online ? t('noModels') : t('modelsUnavailable'))
            : h('div', { className: 'aac-table-wrap' },
              h('table', { className: 'aac-table' },
                h('thead', null, h('tr', null,
                  h('th', null, t('colModel')),
                  h('th', null, t('colFamily')),
                  h('th', null, t('colTask')),
                  h('th', null, t('colMode')),
                  h('th', null, t('colCapabilities')),
                  h('th', null, t('colLoaded')),
                  h('th', null, '')
                )),
                h('tbody', null, models.map(model => {
                  const isSelected = model.id === config.asrModel || model.id === config.ttsModel
                  const isEffective = (!config.asrModel && model.task === 'asr' && model.id === asrModels[0]?.id) ||
                    (!config.ttsModel && model.task === 'tts' && model.id === ttsModels[0]?.id)
                  const caps = model.capabilities ?? {}
                  const badges = [
                    caps.streaming && t('capStreamingBadge'),
                    caps.speed && t('capSpeedBadge'),
                    caps.seed && t('capSeedBadge'),
                    caps.instruct && t('capInstructBadge'),
                    caps.timestamps && t('capTimestampsBadge')
                  ].filter(Boolean)
                  const expanded = expandedModel === model.id
                  const rows = [h('tr', {
                    key: model.id,
                    className: isSelected || isEffective ? 'aac-selected' : undefined
                  },
                    h('td', null,
                      h('span', { className: 'aac-mono' }, model.id),
                      isSelected
                        ? h('span', { className: 'aac-chip' }, t('chipSelected'))
                        : isEffective
                          ? h('span', { className: 'aac-chip' }, t('chipAuto'))
                          : null
                    ),
                    h('td', null, h('span', { className: 'aac-mono' }, model.family ?? '—')),
                    h('td', null, model.task ?? '—'),
                    h('td', null, model.mode ?? '—'),
                    h('td', null, badges.length > 0
                      ? h('span', { className: 'aac-caps' }, badges.map(label => h('span', { key: label, className: 'aac-chip' }, label)))
                      : h('span', { className: 'aac-muted' }, '—')),
                    h('td', null, model.loaded === true
                      ? h('span', { className: 'aac-ok' }, t('yes'))
                      : h('span', { className: 'aac-muted' }, t('no'))),
                    h('td', null, (model.params?.length > 0 || model.session_options)
                      ? h('button', {
                          className: 'aac-btn aac-expand',
                          'aria-expanded': expanded,
                          onClick: () => setExpandedModel(expanded ? null : model.id)
                        }, expanded ? t('collapseParams') : t('expandParams'))
                      : null)
                  )]
                  if (expanded) {
                    rows.push(h('tr', { key: model.id + ':params', className: 'aac-param-row' },
                      h('td', { colSpan: 7 },
                        h('div', { className: 'aac-param-box' },
                          h('div', { className: 'aac-hint' }, `${t('paramsTitle')} (${model.params?.length ?? 0})`),
                          h('table', { className: 'aac-table aac-param-table' },
                            h('thead', null, h('tr', null,
                              h('th', null, t('paramName')),
                              h('th', null, t('paramType')),
                              h('th', null, t('paramDefault')),
                              h('th', null, t('paramValues')),
                              h('th', null, t('paramDesc'))
                            )),
                            h('tbody', null, (model.params ?? []).map(param => h('tr', { key: param.name },
                              h('td', null, h('span', { className: 'aac-mono' }, param.name)),
                              h('td', null, param.type ?? '—'),
                              h('td', null, param.default === undefined ? '—' : String(param.default)),
                              h('td', null, Array.isArray(param.values) ? param.values.join(', ') : '—'),
                              h('td', { className: 'aac-muted' }, param.description ?? '')
                            )))
                          ),
                          model.session_options && Object.keys(model.session_options).length > 0
                            ? h(React.Fragment, null,
                              h('div', { className: 'aac-hint' }, t('sessionOptionsTitle')),
                              h('div', { className: 'aac-mono aac-session' },
                                Object.entries(model.session_options).map(([k, v]) => `${k} = ${String(v)}`).join('\n')))
                            : null,
                          h('div', { className: 'aac-hint' },
                            `${t('deviceLabel')}: ${model.device ?? '—'} · ${t('configuredLabel')}: ${model.configured === true ? t('yes') : t('no')}`)
                        )
                      )
                    ))
                  }
                  return rows
                }))
              )
            )
        ),

        // Native speech services (DSH >= 0.2.3): which provider the GUI
        // microphone and read-aloud actually resolve to right now.
        speech
          ? h('section', { className: 'aac-panel' },
            h('div', { className: 'aac-panel-head' },
              h('span', { className: 'aac-title' }, t('nativeTitle'))
            ),
            h('div', { className: 'aac-hint' }, t('nativeHint')),
            h('dl', { className: 'aac-kv' },
              h('dt', null, t('sttProvider')),
              h('dd', null, (() => {
                const sel = speech.stt?.selection
                if (!sel) return t('providerNone')
                const view = speech.stt.providers.find(p => p.id === sel.providerId)
                const label = view ? `${view.name} (${view.id})` : sel.providerId
                return sel.mode === 'auto' ? `${t('providerAuto')} → ${label}` : label
              })()),
              h('dt', null, t('ttsProvider')),
              h('dd', null, (() => {
                const sel = speech.tts?.selected
                if (!sel) return t('providerNone')
                const view = speech.tts.providers.find(p => p.id === sel)
                if (!view) return `${sel} (${t('providerNone')})`
                const phase = view.availability?.phase ?? 'ready'
                return `${view.name} (${view.id}) · ${phase} · ${view.audio?.sampleRate ?? '?'} Hz`
              })()),
              speech.tts?.providers?.find(p => p.id === speech.tts.selected)
                ? [h('dt', null, t('ttsVoiceMenu')),
                  h('dd', null, speech.tts.providers.find(p => p.id === speech.tts.selected).voices.join(', '))]
                : null
            )
          )
          : null,

        // Model-agnostic fields only: these mean the same thing for every family.
        h('div', { className: 'aac-grid' },
          h(Row, { label: t('serverUrl'), hint: t('serverUrlHint') },
            h('div', { className: 'aac-row' },
              h('input', {
                className: 'aac-control',
                type: 'text',
                value: config.serverUrl,
                disabled: busy,
                onChange: event => patch('serverUrl', event.target.value)
              })
            )
          ),

          h(Row, { label: t('asrModel'), hint: models.length === 0 ? t('noModels') : null },
            h('select', {
              className: 'aac-control',
              value: config.asrModel,
              disabled: busy,
              onChange: event => patch('asrModel', event.target.value)
            },
              h('option', { value: '' }, `${t('auto')}${asrModels.length ? ` — ${asrModels[0].id}` : ''}`),
              asrModels.map(model => h('option', { key: model.id, value: model.id }, model.id))
            )
          ),

          h(Row, { label: t('ttsModel') },
            h('select', {
              className: 'aac-control',
              value: config.ttsModel,
              disabled: busy,
              onChange: event => {
                patch('ttsModel', event.target.value)
                void reload(event.target.value)
              }
            },
              h('option', { value: '' }, `${t('auto')}${ttsModels.length ? ` — ${ttsModels[0].id}` : ''}`),
              ttsModels.map(model => h('option', { key: model.id, value: model.id }, model.id))
            )
          ),

          h(Row, { label: t('defaultVoice'), hint: t('voiceHint') },
            h('div', { className: 'aac-row' },
              h('input', {
                className: 'aac-control',
                type: 'text',
                list: 'aac-voices',
                value: config.defaultVoice,
                placeholder: voices.length > 0 ? voices[0] : t('serverDefaultVoice'),
                disabled: busy,
                onChange: event => patch('defaultVoice', event.target.value)
              }),
              config.defaultVoice && voices.includes(config.defaultVoice)
                ? h('span', { className: 'aac-chip' }, t('voiceKindLibrary'))
                : null,
              config.defaultVoice && !voices.includes(config.defaultVoice)
                ? h('span', { className: 'aac-chip' }, t('voiceKindCustom'))
                : null
            ),
            // Reference-library names are enumerable; built-in voices are
            // packaged in the model weights and are not advertised by the server.
            voices.length > 0
              ? h('datalist', { id: 'aac-voices' }, voices.map(voice => h('option', { key: voice, value: voice })))
              : null,
            h('div', { className: 'aac-hint' },
              voices.length > 0
                ? `${t('referenceVoices')} (${voices.length}): ${voices.join(', ')}`
                : t('noReferenceVoices')),
            h('div', { className: 'aac-hint' }, t('builtInNote')),
            config.defaultVoice
              ? h('div', { className: 'aac-hint' }, t('voiceEffective').replace('{voice}', config.defaultVoice))
              : h('div', { className: 'aac-hint' }, t('voiceServerDefault'))
          ),

          h(Row, { label: t('language') },
            h('select', {
              className: 'aac-control',
              value: languageValue,
              disabled: busy,
              onChange: event => patch('language', event.target.value)
            }, languageChoices.map(code => h('option', { key: code, value: code }, code)))
          ),

          h(Row, { label: t('asrMode'), hint: t('asrModeHint') },
            h('select', {
              className: 'aac-control',
              value: config.asrMode ?? 'auto',
              disabled: busy,
              onChange: event => patch('asrMode', event.target.value)
            },
              h('option', { value: 'auto' }, t('asrModeAuto')),
              h('option', { value: 'offline' }, t('asrModeOffline')),
              h('option', { value: 'stream' }, t('asrModeStream'))
            )
          )
        ),

        // Everything model-specific lives here, as raw values.
        h('section', { className: 'aac-section' },
          h('div', { className: 'aac-section-title' },
            h('span', null, t('advanced')),
            h('button', {
              className: 'aac-btn',
              onClick: () => setShowAdvanced(value => !value)
            }, showAdvanced ? t('hideAdvanced') : t('showAdvanced'))
          ),
          h('div', { className: 'aac-hint' }, t('advancedHint')),
          showAdvanced
            ? h(React.Fragment, null,
              h(OptionEditor, {
                label: t('asrOptions'),
                hint: t('optionsHint'),
                placeholder: optionsExample('asr', config.asrModel),
                text: texts.asrOptions,
                errors: asrParsed.errors,
                disabled: busy,
                onChange: value => {
                  setTexts(current => ({ ...current, asrOptions: value }))
                  setMessage(null)
                },
                t
              }),
              h(OptionEditor, {
                label: t('ttsOptions'),
                hint: t('optionsHint'),
                placeholder: optionsExample('tts', config.ttsModel),
                text: texts.ttsOptions,
                errors: ttsParsed.errors,
                disabled: busy,
                onChange: value => {
                  setTexts(current => ({ ...current, ttsOptions: value }))
                  setMessage(null)
                },
                t
              }),
              h('div', { className: 'aac-grid' },
                h(Row, { label: t('stripTags'), hint: t('stripTagsHint') },
                  h('input', {
                    type: 'checkbox',
                    className: 'aac-check',
                    checked: config.stripTags,
                    disabled: busy,
                    onChange: event => patch('stripTags', event.target.checked)
                  })
                ),
                h(Row, { label: t('requestTimeoutMs') },
                  h('input', {
                    className: 'aac-control',
                    type: 'number',
                    min: 1000,
                    value: String(config.requestTimeoutMs),
                    disabled: busy,
                    onChange: event => {
                      const parsed = Number(event.target.value)
                      patch('requestTimeoutMs', Number.isFinite(parsed) ? parsed : config.requestTimeoutMs)
                    }
                  })
                ),
                h(Row, { label: t('ffmpegPath'), hint: t('ffmpegPathHint') },
                  h('input', {
                    className: 'aac-control',
                    type: 'text',
                    value: config.ffmpegPath,
                    disabled: busy,
                    onChange: event => patch('ffmpegPath', event.target.value)
                  })
                ),
                h(Row, { label: t('asrLanguages'), hint: t('asrLanguagesHint') },
                  h('input', {
                    className: 'aac-control',
                    type: 'text',
                    value: (Array.isArray(config.asrLanguages) ? config.asrLanguages : []).join(', '),
                    placeholder: 'auto, zh, en, yue, ja, ko',
                    disabled: busy,
                    onChange: event => patch('asrLanguages', event.target.value.split(',').map(s => s.trim()).filter(s => s !== ''))
                  })
                ),
                h(Row, { label: t('allowOutputOutsideWorkspace'), hint: t('allowOutputOutsideWorkspaceHint') },
                  h('input', {
                    type: 'checkbox',
                    className: 'aac-check',
                    checked: config.allowOutputOutsideWorkspace === true,
                    disabled: busy,
                    onChange: event => patch('allowOutputOutsideWorkspace', event.target.checked)
                  })
                ),
                h(Row, { label: t('ttsSampleRate'), hint: t('ttsSampleRateHint') },
                  h('input', {
                    className: 'aac-control',
                    type: 'number',
                    min: 8000,
                    max: 96000,
                    value: String(config.ttsSampleRate ?? 24000),
                    disabled: busy,
                    onChange: event => {
                      const parsed = Number(event.target.value)
                      if (Number.isFinite(parsed)) patch('ttsSampleRate', parsed)
                    }
                  })
                ),
                h(Row, { label: t('ttsSampleRateAuto'), hint: t('ttsSampleRateAutoHint') },
                  h('input', {
                    type: 'checkbox',
                    className: 'aac-check',
                    checked: config.ttsSampleRateAuto !== false,
                    disabled: busy,
                    onChange: event => patch('ttsSampleRateAuto', event.target.checked)
                  })
                ),
                h(Row, { label: t('asrInputSampleRate'), hint: t('asrInputSampleRateHint') },
                  h('input', {
                    className: 'aac-control',
                    type: 'number',
                    min: 8000,
                    max: 96000,
                    value: String(config.asrInputSampleRate ?? 16000),
                    disabled: busy,
                    onChange: event => {
                      const parsed = Number(event.target.value)
                      if (Number.isFinite(parsed)) patch('asrInputSampleRate', parsed)
                    }
                  })
                ),
                h(Row, { label: t('ttsMaxCharacters') },
                  h('input', {
                    className: 'aac-control',
                    type: 'number',
                    min: 100,
                    value: String(config.ttsMaxCharacters ?? 5000),
                    disabled: busy,
                    onChange: event => {
                      const parsed = Number(event.target.value)
                      if (Number.isFinite(parsed)) patch('ttsMaxCharacters', parsed)
                    }
                  })
                ),
                h(Row, { label: t('defaultSpeed'), hint: t('defaultSpeedHint') },
                  h('input', {
                    className: 'aac-control',
                    type: 'number',
                    min: 0.25,
                    max: 4,
                    step: 0.05,
                    value: String(config.defaultSpeed ?? 1),
                    disabled: busy,
                    onChange: event => {
                      const parsed = Number(event.target.value)
                      if (Number.isFinite(parsed)) patch('defaultSpeed', parsed)
                    }
                  })
                ),
                h(Row, { label: t('readAloudVoices'), hint: t('readAloudVoicesHint') },
                  h('input', {
                    className: 'aac-control',
                    type: 'text',
                    value: (Array.isArray(config.readAloudVoices) ? config.readAloudVoices : []).join(', '),
                    placeholder: 'af_heart, zf_xiaoxiao',
                    disabled: busy,
                    onChange: event => patch('readAloudVoices', event.target.value.split(',').map(s => s.trim()).filter(s => s !== ''))
                  })
                )
              )
            )
            : null
        ),

        h('div', { className: 'aac-actions' },
          h('button', {
            className: 'aac-btn primary',
            disabled: busy || hasErrors,
            onClick: () => void save()
          }, busy ? t('saving') : t('save')),
          message ? h('span', { className: `aac-msg ${message.kind}` }, message.text) : null
        )
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // Defensive: if the slots service is unavailable, surface a visible
        // diagnostic on the bundle card instead of throwing (which would drop
        // the whole client half silently and leave no settings UI at all).
        if (!ctx.slots || typeof ctx.slots.inject !== 'function') {
          const reason = ctx.slots ? 'ctx.slots.inject is not a function' : 'ctx.slots is unavailable'
          // No slots service means we cannot mount the settings card at all.
          // Log loudly so the cause is visible in the browser console instead
          // of the client half failing silently with no UI.
          console.error(`[dsh-audio-cpp-plugin] settings UI could not be registered: ${reason}. Refresh the page or restart dsh web, then retry.`)
          return
        }
        ctx.effect(() => ctx.locale.register(NS, { zh, en }))
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: 'dsh-audio-cpp-plugin',
          locale: NS
        }, Settings))
      }
    }
  }
})
