// A stand-in for VocalStack's API, for the e2e test when there is no key: only the
// operations the app's function and the spec call, answering in the shapes of the API
// contract (https://api.vocalstack.com/v1/openapi.json: `Transcription`,
// `TranscriptionJob`, `TranscriptSnapshot`, `ApiErrorBody`, `GET /v1/me`). It hears
// nothing: every upload gets the same transcript. Metadata and tags are kept as the API
// keeps them (a partial merge, null clears, a taken externalId is 409). A job moves one step each time its
// job is read: queued, then transcribing with rising progress and the sentences so far,
// then done. Node built-ins only.
//
//   node e2e/fake-vocalstack.mjs               (port from E2E_VOCALSTACK_PORT, default 5183)
//   node e2e/fake-vocalstack.mjs --silence f   write one second of silent mp3 to f and exit
//
//   E2E_FAKE_KEY        the one API key it accepts (default below; not a real key)
//   E2E_FAKE_JOB_READS  how many job reads a job takes to be done (default 8)

import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'

export const FAKE_KEY = 'vs_key_e2e_fake_not_a_real_key'

if (process.argv[2] === '--silence') {
  // MPEG-1 Layer III, 128 kbit/s, 44.1 kHz, mono: 417-byte frames with nothing in them.
  const frame = Buffer.alloc(417)
  frame.set([0xff, 0xfb, 0x90, 0xc4])
  writeFileSync(process.argv[3], Buffer.concat(Array.from({ length: 38 }, () => frame)))
  process.exit(0)
}

const PORT = Number(process.env.E2E_VOCALSTACK_PORT || 5183)
const KEY = process.env.E2E_FAKE_KEY || FAKE_KEY
const READS = Math.max(3, Number(process.env.E2E_FAKE_JOB_READS || 8))

const LINES = [
  [0, 0.4, 4.1, 'Welcome back to the show, this is episode forty-two.'],
  [0, 4.5, 8.9, 'Today we are talking about how a newsroom puts its interviews into words.'],
  [1, 9.4, 13.2, 'Thanks for having me, I have been looking forward to this one.'],
  [0, 13.8, 17.6, 'Let us start with the recordings that nobody has time to listen to twice.'],
  [1, 18.1, 23.4, 'Most of them sit in a folder until somebody needs a single quote from the middle.'],
]
const TOTAL_S = 24

const WORKSPACE = { iconUrl: null, id: '6f0c1d7e-2b1a-4c57-9d53-0a1e5c2b7f10', name: 'E2E workspace', personal: true }
const PRINCIPAL = WORKSPACE.id
const KEY_ID = '9a4b2c1d-7e6f-4a3b-8c2d-1e0f9a8b7c6d'

/** id → { createdAt, job reads so far, name, source, stoppedAt } */
const transcriptions = new Map()
/** id → { color, createdAt, id, name, on: Set of transcription ids } */
const tags = new Map()

/** Idempotency-Key → the transcription it made. */
const idempotent = new Map()

const now = () => new Date().toISOString()

const SYSTEM = ['recordedAt', 'location', 'event', 'description', 'externalId', 'externalUrl', 'episode', 'license']

/** A metadata change on `into`, as PATCH /v1/transcriptions/{id} makes it: only the keys given, null or empty clears. */
function mergeMetadata(into, patch, self) {
  if (patch === undefined || patch === null) return into
  if (typeof patch !== 'object' || Array.isArray(patch)) throw new Refused(400, 'invalid_options', 'metadata must be an object')
  const out = { ...into, custom: { ...(into.custom ?? {}) } }
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'custom') {
      for (const [ck, cv] of Object.entries(v ?? {})) cv === null || cv === '' ? delete out.custom[ck] : (out.custom[ck] = cv)
    } else if (!SYSTEM.includes(k)) throw new Refused(400, 'invalid_options', `unknown metadata field ${k}`)
    else if (v === null || v === '') delete out[k]
    else if (k === 'episode' && typeof v !== 'number') throw new Refused(400, 'invalid_options', 'episode must be a number')
    else out[k] = v
  }
  if (out.externalId && [...transcriptions].some(([id, t]) => id !== self && t.metadata?.externalId === out.externalId)) throw new Refused(409, 'conflict', 'another transcription of this workspace has this externalId')
  if (!Object.keys(out.custom).length) delete out.custom
  return out
}

const readJSON = async (req) => {
  const raw = (await body(req)).toString()
  return raw ? JSON.parse(raw) : {}
}

function words(text, start, end) {
  const list = text.split(' ')
  const step = (end - start) / list.length
  return list.map((w, i) => ({ end: Math.round((start + step * (i + 1)) * 100) / 100, prob: 0.97, start: Math.round((start + step * i) * 100) / 100, text: w }))
}

/** Where a job stands after `reads` reads of it. */
function jobOf(id) {
  const t = transcriptions.get(id)
  const base = { attempts: 1, createdAt: t.createdAt, error: null, errorCode: null, finishedAt: null, hasAudio: false, hasVideo: false, source: t.source, startedAt: null, transcriptionId: id, videoNotKept: false }
  const progress = (processedS, pct) => ({ pct, phase: null, phasePct: null, processedS, segmentsDone: LINES.filter((l) => l[2] <= processedS).length, segmentsTotal: null, totalS: processedS || pct ? TOTAL_S : null })
  if (t.reads <= 1 && !t.stoppedAt) return { ...base, progress: progress(0, 0), state: 'queued' }
  const share = Math.max(0, Math.min(1, (t.reads - 1) / (READS - 1)))
  const processedS = Math.round(TOTAL_S * share * 10) / 10
  const running = { ...base, progress: progress(processedS, Math.round(share * 100)), startedAt: t.startedAt }
  if (t.stoppedAt) return { ...running, errorCode: 'stopped', finishedAt: t.stoppedAt, state: 'stopped' }
  if (share >= 1) return { ...running, finishedAt: t.finishedAt, hasAudio: true, state: 'done' }
  return { ...running, state: 'transcribing' }
}

function transcriptionOf(id) {
  const t = transcriptions.get(id)
  const job = jobOf(id)
  const over = job.state === 'done' || job.state === 'stopped'
  return {
    code: t.code,
    createdAt: t.createdAt,
    durationS: over ? job.progress.processedS : null,
    endedAt: job.finishedAt,
    finalizedAt: job.state === 'done' ? job.finishedAt : null,
    id,
    job,
    kind: 'transcription',
    lifecycle: 'active',
    live: false,
    locked: false,
    name: t.name,
    origin: t.origin,
    ownerPrincipalId: PRINCIPAL,
    settings: t.settings,
    shareUrl: `http://127.0.0.1:${PORT}/t/${t.code}`,
    source: { kind: 'mic' },
    startedAt: job.startedAt,
    state: job.state === 'done' ? 'finalized' : job.state === 'stopped' ? 'ended' : 'processing',
    metadata: t.metadata,
    tags: [...tags.values()].filter((g) => g.on.has(id)).map(({ color, id: tagId, name }) => ({ color, id: tagId, name })),
    updatedAt: now(),
  }
}

function transcriptOf(id) {
  const job = jobOf(id)
  const heard = LINES.filter((l) => l[2] <= job.progress.processedS)
  return {
    lang: null,
    lastSeq: heard.length,
    segments: heard.map(([speaker, start, end, text], i) => ({ catchup: false, confidence: 0.94, corrected: false, end, language: 'en', seq: i + 1, settled: true, speaker, start, text, translations: {}, wallStart: start, words: words(text, start, end) })),
    sentences: heard.map(([speaker, start, end, text], i) => ({ end, language: 'en', sentenceId: i + 1, seqs: [i + 1], settled: true, speaker, start, status: 'closed', text, translations: {}, wallStart: start })),
    spans: [],
    speakerLabels: 'auto',
    speakers: [...new Set(heard.map((l) => l[0]))].map((speaker) => ({ name: '', number: speaker + 1, speaker })),
    state: job.state === 'done' ? 'finalized' : job.state === 'stopped' ? 'ended' : 'processing',
    transcriptionId: id,
  }
}

const body = (req) =>
  new Promise((ok, fail) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => ok(Buffer.concat(chunks)))
    req.on('error', fail)
  })

class Refused extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function create(req) {
  const type = req.headers['content-type'] ?? ''
  const raw = await body(req)
  let options
  let source
  if (type.startsWith('multipart/form-data')) {
    const form = await new Response(raw, { headers: { 'content-type': type } }).formData().catch(() => undefined)
    const file = form?.get('file')
    if (!file || typeof file === 'string') throw new Refused(400, 'invalid_body', 'the file part is missing')
    if (!file.size) throw new Refused(400, 'invalid_audio', 'the file is empty')
    const part = form.get('options')
    options = typeof part === 'string' ? JSON.parse(part) : {}
    source = { bytes: file.size, durationS: TOTAL_S, format: 'MP3', kind: 'file', mime: file.type || null, name: file.name }
  } else if (type.startsWith('application/json')) {
    options = JSON.parse(raw.toString() || '{}')
    if (typeof options.url !== 'string' || !/^https?:\/\//.test(options.url)) throw new Refused(400, 'invalid_options', 'input.url is not a URL')
    source = { durationS: TOTAL_S, kind: 'url', name: options.url.replace(/^https?:\/\//, ''), url: options.url }
  } else throw new Refused(415, 'unsupported_media_type', 'send multipart/form-data with a file part, or JSON with url')

  const key = req.headers['idempotency-key']
  const replayed = key && idempotent.get(key)
  if (replayed) return { headers: { 'Idempotent-Replayed': 'true' }, status: 201, value: transcriptionOf(replayed) }
  const id = randomUUID()
  const origin = /^VocalStack-Contentful\//.test(req.headers['user-agent'] ?? '') ? 'contentful' : 'api'
  const spokenLanguage = options.settings?.spokenLanguage
  const metadata = mergeMetadata({}, options.metadata, id)
  transcriptions.set(id, { metadata, code: id.slice(0, 8), createdAt: now(), name: options.name || source.name, origin, reads: 0, settings: spokenLanguage ? { spokenLanguage } : {}, source })
  if (key) idempotent.set(key, id)
  return { status: 201, value: transcriptionOf(id) }
}

async function route(req, url) {
  const path = url.pathname
  // No connect code is ever issued here, so none can be redeemed (OAuth's own error shape).
  if (req.method === 'POST' && path === '/v1/connect/token') return { status: 400, value: { error: 'invalid_grant', error_description: 'unknown or expired code' } }
  const auth = req.headers.authorization ?? ''
  if (!auth.startsWith('Bearer ')) throw new Refused(401, 'invalid_token', 'missing API key')
  if (auth.slice(7) !== KEY) throw new Refused(401, 'invalid_token', 'invalid API key')

  if (req.method === 'GET' && path === '/v1/me') {
    return { value: { apiKeyId: KEY_ID, displayName: WORKSPACE.name, principalId: PRINCIPAL, principals: [PRINCIPAL], reach: 'account', scopes: ['read', 'write'], staff: false, userId: null, workspace: WORKSPACE } }
  }
  if (req.method === 'POST' && path === '/v1/transcriptions') return create(req)

  if (path === '/v1/tags' && req.method === 'GET') return { value: { tags: [...tags.values()].map(({ on, ...t }) => t) } }
  if (path === '/v1/tags' && req.method === 'POST') {
    const { name } = await readJSON(req)
    if (typeof name !== 'string' || !name.trim() || name.length > 40) throw new Refused(400, 'invalid_options', 'name must be 1 to 40 characters')
    if ([...tags.values()].some((t) => t.name.toLowerCase() === name.trim().toLowerCase())) throw new Refused(409, 'conflict', 'a tag with this name exists')
    const tag = { color: 'teal', createdAt: now(), id: randomUUID(), name: name.trim(), on: new Set() }
    tags.set(tag.id, tag)
    const { on, ...out } = tag
    return { status: 201, value: out }
  }
  const tagging = /^\/v1\/tags\/([^/]+)\/transcriptions$/.exec(path)
  if (tagging && req.method === 'POST') {
    const tag = tags.get(decodeURIComponent(tagging[1]))
    if (!tag) throw new Refused(404, 'not_found', 'tag not found')
    const { add = [], remove = [] } = await readJSON(req)
    if ([...add, ...remove].some((id) => !transcriptions.has(id))) throw new Refused(404, 'not_found', 'transcription not found')
    add.forEach((id) => tag.on.add(id))
    remove.forEach((id) => tag.on.delete(id))
    const { on, ...out } = tag
    return { value: out }
  }

  const one = /^\/v1\/transcriptions\/([^/]+)$/.exec(path)
  if (one) {
    const id = decodeURIComponent(one[1])
    const t = transcriptions.get(id)
    if (!t) throw new Refused(404, 'not_found', 'transcription not found')
    if (req.method === 'GET') return { value: transcriptionOf(id) }
    if (req.method === 'PATCH') {
      const patch = await readJSON(req)
      t.metadata = mergeMetadata(t.metadata, patch.metadata, id)
      if (typeof patch.name === 'string') t.name = patch.name
      return { value: transcriptionOf(id) }
    }
  }

  const m = /^\/v1\/transcriptions\/([^/]+)\/(job|stop|transcript)$/.exec(path)
  if (!m) throw new Refused(404, 'not_found', `no such operation: ${req.method} ${path}`)
  const [, id, what] = m
  const t = transcriptions.get(decodeURIComponent(id))
  if (!t) throw new Refused(404, 'not_found', 'transcription not found')

  if (req.method === 'GET' && what === 'job') {
    if (!t.stoppedAt && t.reads < READS) {
      t.reads++
      if (t.reads === 2) t.startedAt = now()
      if (t.reads === READS) t.finishedAt = now()
    }
    return { value: jobOf(id) }
  }
  if (req.method === 'GET' && what === 'transcript') return { value: transcriptOf(id) }
  if (req.method === 'POST' && what === 'stop') {
    const raw = (await body(req)).toString()
    const given = raw ? JSON.parse(raw) : {}
    const unknown = Object.keys(given).filter((k) => k !== 'reason')
    if (unknown.length || (given.reason != null && typeof given.reason !== 'string')) throw new Refused(400, 'invalid_body', 'stop takes only a reason')
    const state = jobOf(id).state
    if (state === 'done' || state === 'stopped') throw new Refused(409, 'invalid_state', `the job is already ${state}`)
    t.stoppedAt = now()
    return { value: transcriptionOf(id) }
  }
  throw new Refused(405, 'method_not_allowed', `${req.method} is not allowed here`)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const requestId = req.headers['x-request-id'] || randomUUID()
  let status = 200
  let value
  let headers = {}
  try {
    ;({ headers = {}, status = 200, value } = await route(req, url))
  } catch (err) {
    const known = err instanceof Refused
    status = known ? err.status : err instanceof SyntaxError ? 400 : 500
    const code = known ? err.code : status === 400 ? 'invalid_body' : 'internal'
    value = { code, data: { retryable: status >= 500 }, defined: true, message: known || status === 400 ? err.message : 'internal error', requestId, status }
    if (status === 500) console.error(err)
  }
  console.log(`${req.method} ${url.pathname} ${status}${value?.state ? ` ${value.state}` : ''}${value?.progress ? ` ${value.progress.pct}%` : ''}${value?.origin ? ` origin ${value.origin}` : ''}`)
  res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json', 'x-request-id': requestId, ...headers })
  res.end(JSON.stringify(value))
})

server.listen(PORT, '127.0.0.1', () => console.log(`fake VocalStack on http://127.0.0.1:${PORT}`))
