/**
 * Bundled AI skill for dsh-audio-cpp-plugin: registers `audio-cpp-speech`
 * with the Host skill registry so the agent can load usage recipes for the
 * speech tools, and adds a short system-prompt section pointing at it.
 *
 * Mounted as the subpath plugin row `dsh-audio-cpp-plugin/skill`.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const SKILL_NAME = 'audio-cpp-speech'
const SKILL_PROVIDER_NAME = 'audio-cpp-speech-bundled-skill'
const SKILL_URL = new URL('../skills/audio-cpp-speech/SKILL.md', import.meta.url)
const SKILL_RESOURCE_BASE = {
  kind: 'directory',
  path: fileURLToPath(new URL('../skills/audio-cpp-speech/', import.meta.url))
}
/** Bundled skills use rank 600 so a user-authored skill of the same name wins. */
const BUNDLED_SKILL_RANK = 600
const SKILL_INVOCATION = { modelInvocable: true, userInvocable: true }
const FALLBACK_DESCRIPTION = 'Recipes for the audio.cpp speech tools: transcription with context, synthesis with voice cloning, speed, and seeds.'

/** Split flat `key: value` frontmatter; tolerate CRLF checkouts. */
function parseSkillDocument(source) {
  const newline = source.startsWith('---\r\n') ? '\r\n' : '\n'
  const opening = `---${newline}`
  if (!source.startsWith(opening)) return { fields: {}, body: source }
  const closing = `${newline}---${newline}`
  const end = source.indexOf(closing, opening.length)
  if (end === -1) return { fields: {}, body: source }
  const fields = {}
  for (const line of source.slice(opening.length, end).split(newline)) {
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/u.exec(line)
    if (match === null) continue
    const value = match[2].trim().replace(/^(['"])([\s\S]*)\1$/u, '$2')
    if (value !== '') fields[match[1]] = value
  }
  return { fields, body: source.slice(end + closing.length) }
}

/** Read from disk on every discovery so edits apply without reinstalling. */
async function loadSkillDocument(signal) {
  const { fields, body } = parseSkillDocument(await readFile(SKILL_URL, {
    encoding: 'utf8',
    ...(signal ? { signal } : {})
  }))
  return {
    candidate: {
      name: SKILL_NAME,
      description: fields.description ?? FALLBACK_DESCRIPTION,
      ...(fields.whenToUse !== undefined ? { whenToUse: fields.whenToUse } : {}),
      invocation: SKILL_INVOCATION,
      provider: SKILL_PROVIDER_NAME,
      source: 'bundled',
      resourceBase: SKILL_RESOURCE_BASE,
      rank: BUNDLED_SKILL_RANK,
      locator: SKILL_URL,
      path: fileURLToPath(SKILL_URL),
      metadata: fields
    },
    content: body
  }
}

const skillProvider = {
  name: SKILL_PROVIDER_NAME,
  async list(options = {}) {
    const { candidate } = await loadSkillDocument(options.signal)
    return [candidate]
  },
  async get(selected, options = {}) {
    if (selected.name !== SKILL_NAME) return undefined
    const { candidate, content } = await loadSkillDocument(options.signal)
    return { ...candidate, content }
  }
}

const PROMPT_SECTION = [
  'Local speech capabilities are available through speech_transcribe and speech_synthesize, backed by the user\'s audio.cpp server.',
  'Load the `audio-cpp-speech` skill before non-trivial audio work (voice cloning, speaking rate, recognition context, or diagnosing a speech failure).'
].join(' ')

export const name = 'audio-cpp-speech-skill'
export const inject = []

export function apply(ctx) {
  ctx.inject(['skills'], skillCtx => {
    skillCtx.skills.registerProvider(() => skillProvider)
  })
  ctx.inject(['systemPrompt'], promptCtx => {
    promptCtx.systemPrompt.section({
      name: 'audio-cpp-speech',
      order: 150,
      text: PROMPT_SECTION
    })
  })
}