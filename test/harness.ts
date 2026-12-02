import { vi } from 'vitest'

import type { Job, Transcript } from '../src/api.js'
import type { AppInstallationParameters, VocalStackFieldData } from '../src/types.js'

import { run } from '../functions/vocalstack.js'
import { appActionBackend } from '../src/backend.js'
import { type FieldTarget } from '../src/transcription.js'

export const transcript: Transcript = {
  lang: 'en',
  segments: [],
  sentences: [
    { end: 2.004, sentenceId: 1, speaker: 0, start: 0.5, text: 'Hello there.' },
    { end: 3, sentenceId: 2, speaker: 0, start: 2.5, suppressed: true, text: 'uh' },
    { end: 6, sentenceId: 3, speaker: 1, start: 4, text: ' Hi. ' },
  ],
}

export const job = (patch: Partial<Job> = {}): Job => ({ progress: { pct: 0 }, state: 'queued', transcriptionId: 'tx_1', ...patch })

/** VocalStack, as the fetch under the App Function's SDK client sees it. */
export function mockVocalStack() {
  const state: {
    createConflicts: number
    job: Job
    jobStatus: number
    metadata: Record<string, unknown>
    stopStatus: number
    tagged: Record<string, string[]>
    tags: { color: string; createdAt: string; id: string; name: string }[]
    updateStatus: number
    workspace?: unknown
  } = { createConflicts: 0, job: job(), jobStatus: 200, metadata: {}, stopStatus: 200, tagged: {}, tags: [], updateStatus: 200 }
  /** The transcription as the API answers it: its metadata and the tags on it. */
  const tx = (id = 'tx_1') => ({
    id,
    job: state.job,
    metadata: state.metadata,
    name: 'Episode 1',
    tags: state.tags.filter((t) => state.tagged[t.id]?.includes(id)).map(({ color, id: tagId, name }) => ({ color, id: tagId, name })),
  })
  const merge = (patch: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'custom') {
        const custom = { ...((state.metadata.custom as Record<string, unknown>) ?? {}) }
        for (const [ck, cv] of Object.entries(v as Record<string, unknown>)) cv === null ? delete custom[ck] : (custom[ck] = cv)
        state.metadata.custom = custom
      } else if (v === null) delete state.metadata[k]
      else state.metadata[k] = v
    }
  }
  const calls: { body?: string; headers: Record<string, string>; method: string; path: string }[] = []
  /** VocalStack's error body (`ApiErrorBody` in the contract). */
  const refusal = (status: number, code: string, message: string) => reply(status, { code, data: { retryable: false }, defined: true, message, requestId: 'req_1', status })
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, status })
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    calls.push({ body: typeof init.body === 'string' ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : undefined, headers: Object.fromEntries(new Headers(init.headers)), method, path: url.pathname })
    const route = `${method} ${url.pathname}`
    if (route === 'POST /v1/connect/token') return reply(200, { access_token: 'vs_key_new', account: { name: 'Acme' }, token_type: 'api_key', ...(state.workspace ? { workspace: state.workspace } : {}) })
    if (route === 'GET /v1/me') return reply(200, { principal: { name: 'Acme' }, ...(state.workspace ? { workspace: state.workspace } : {}) })
    if (route === 'POST /v1/transcriptions') {
      if (state.createConflicts > 0) {
        state.createConflicts--
        return refusal(409, 'conflict', 'externalId is taken')
      }
      const sent = typeof init.body === 'string' ? JSON.parse(init.body) : {}
      state.metadata = {}
      merge(sent.metadata ?? {})
      return reply(201, tx())
    }
    if (route === 'GET /v1/transcriptions/tx_1') return reply(200, tx())
    if (route === 'PATCH /v1/transcriptions/tx_1' || route === 'PATCH /v1/transcriptions/tx_0') {
      if (state.updateStatus !== 200) return refusal(state.updateStatus, 'conflict', 'externalId is taken')
      if (url.pathname.endsWith('tx_1')) merge(JSON.parse(String(init.body)).metadata ?? {})
      return reply(200, tx())
    }
    if (route === 'GET /v1/tags') return reply(200, { tags: state.tags })
    if (route === 'POST /v1/tags') {
      const tag = { color: 'teal', createdAt: '2026-12-02T00:00:00Z', id: `tag_${state.tags.length + 1}`, name: JSON.parse(String(init.body)).name }
      state.tags.push(tag)
      return reply(201, tag)
    }
    const tagRoute = /^POST \/v1\/tags\/([^/]+)\/transcriptions$/.exec(route)
    if (tagRoute) {
      const change = JSON.parse(String(init.body)) as { add: string[]; remove: string[] }
      const on = new Set(state.tagged[tagRoute[1]] ?? [])
      change.add.forEach((id) => on.add(id))
      change.remove.forEach((id) => on.delete(id))
      state.tagged[tagRoute[1]] = [...on]
      return reply(200, state.tags.find((t) => t.id === tagRoute[1]))
    }
    if (route === 'GET /v1/transcriptions/tx_1/job') return state.jobStatus === 200 ? reply(200, state.job) : refusal(state.jobStatus, 'not_found', 'transcription not found')
    if (route === 'GET /v1/transcriptions/tx_1/transcript') return reply(200, transcript)
    if (route === 'POST /v1/transcriptions/tx_1/stop') return state.stopStatus === 200 ? reply(200, {}) : refusal(409, 'invalid_state', 'Over.')
    return refusal(404, 'not_found', route)
  })
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch, state }
}

/**
 * The App SDK's CMA client, whose app action calls run the real App Function against
 * mocked VocalStack, with the Secret installation parameters only the function sees.
 */
export function mockSDK(install: AppInstallationParameters, vs = mockVocalStack()) {
  // The function's runtime fetch; nothing reaches the real API.
  vi.stubGlobal('fetch', vs.fetchImpl)
  const createWithResult = vi.fn(async (ids: { appActionId: string; appDefinitionId: string }, payload: { parameters: Record<string, unknown> }) => {
    const result = await run(payload.parameters as never, install, { spaceId: 'space1' })
    return { sys: { status: 'succeeded', result } }
  })
  const sdk = { cma: { appActionCall: { createWithResult } }, ids: { app: 'app1' } }
  return { backend: appActionBackend(sdk as never), createWithResult, vs }
}

/** An entry field as the App SDK exposes it, per locale, autosaving like Contentful does. */
export function mockEntryField(initial?: VocalStackFieldData) {
  const values: Record<string, unknown> = { 'en-US': initial }
  const setValue = vi.fn(async (v: unknown, locale = 'en-US') => {
    values[locale] = JSON.parse(JSON.stringify(v))
    return values[locale] as never
  })
  const field = { getValue: (locale = 'en-US') => values[locale], setValue }
  const target: FieldTarget = { get: () => field.getValue('en-US') as undefined | VocalStackFieldData, set: (v) => field.setValue(v, 'en-US') }
  return { setValue, target, value: () => values['en-US'] as undefined | VocalStackFieldData }
}
