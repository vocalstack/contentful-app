import type { FunctionEventHandler, FunctionTypeEnum } from '@contentful/node-apps-toolkit'

import type { AppInstallationParameters } from '../src/types.js'

import { type ActionError, type ActionParams, type CompactTranscript, type Details, type DetailsResult, LIVE_SENTENCES } from '../src/actions.js'
import { type Transcript, type Transcription, accountLabel, DEFAULT_API_URL, VocalStackAPIError } from '../src/api.js'
import { forCreate, uniqueNames } from '../src/metadata.js'
import { readWorkspace } from '../src/workspace.js'
import { redeemCode, VocalStackAPI } from './client.js'

/**
 * Every VocalStack call the app makes, server-side on Contentful, through the VocalStack
 * JS SDK (client.ts). The API key is the `apiKey` installation parameter, of type Secret:
 * Contentful hands its raw value to Functions only, and the frontend never sees it.
 */

const refused = (status: number, code: string, message: string): ActionError => ({ error: { code, message, status } })

/** Contentful's own asset hosts: the function fetches nothing else on the account's credit. */
export function isContentfulAssetURL(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && (u.hostname === 'ctfassets.net' || u.hostname.endsWith('.ctfassets.net'))
  } catch {
    return false
  }
}

/**
 * Test only (e2e/): extra asset hosts, as `host:port`, from VOCALSTACK_TEST_ASSET_HOSTS.
 * Read from the process environment, which Contentful's Functions runtime does not set,
 * so a deployed function accepts ctfassets.net only. (`globalThis.process`, not
 * `process`: the build's Node globals polyfill would read an empty env.)
 */
export function testAssetHosts(): string[] {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  return (env?.VOCALSTACK_TEST_ASSET_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
}

/** The asset's address on a test host, over http (the frontend writes https), else undefined. */
function testAssetURL(url: string): undefined | URL {
  const hosts = testAssetHosts()
  if (!hosts.length) return undefined
  try {
    const u = new URL(url)
    if (!hosts.includes(u.host.toLowerCase())) return undefined
    u.protocol = 'http:'
    return u
  } catch {
    return undefined
  }
}

const compact = (t: Transcript, latest?: number): CompactTranscript => {
  const sentences = t.sentences.filter((s) => !s.suppressed && s.text.trim())
  return { lang: t.lang, sentences: latest ? sentences.slice(-latest) : sentences }
}

/** The `details` parameter, or undefined when it is missing or not what the frontend sends. */
export function readDetails(raw: unknown): Details | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  try {
    const d = JSON.parse(raw) as Details
    if (!d || typeof d !== 'object' || typeof d.metadata !== 'object' || !Array.isArray(d.tags)) return undefined
    const names = (l: unknown) => (Array.isArray(l) ? uniqueNames(l.filter((n): n is string => typeof n === 'string' && Boolean(n.trim())).map((n) => n.trim())) : [])
    return { metadata: d.metadata ?? {}, removeTags: names(d.removeTags), tags: names(d.tags) }
  } catch {
    return undefined
  }
}

/**
 * Put the tags on the transcription by name (a tag the workspace does not have yet is
 * made) and take the removed ones off. A removed name the workspace has no tag for is
 * nothing to do.
 */
async function applyTags(api: VocalStackAPI, transcriptionId: string, add: string[], remove: string[]) {
  if (!add.length && !remove.length) return
  const tags = await api.tags()
  const find = (name: string) => tags.find((t) => t.name.toLowerCase() === name.toLowerCase())
  for (const name of add) {
    let tag = find(name)
    if (!tag) {
      tag = await api.createTag(name)
      tags.push(tag)
    }
    await api.tagTranscription(tag.id, { add: [transcriptionId] })
  }
  const keep = new Set(add.map((n) => n.toLowerCase()))
  for (const name of remove) {
    const tag = !keep.has(name.toLowerCase()) && find(name)
    if (tag) await api.tagTranscription(tag.id, { remove: [transcriptionId] })
  }
}

const detailsOf = (tx: Transcription): DetailsResult => ({ metadata: tx.metadata ?? {}, tags: (tx.tags ?? []).map((t) => t.name) })

/** An `externalId` clash in plain words; other refusals as VocalStack worded them. */
function clash(err: unknown, details: Details | undefined): unknown {
  if (!(err instanceof VocalStackAPIError) || err.status !== 409 || err.code !== 'conflict') return err
  const id = details?.metadata.externalId
  return new VocalStackAPIError(409, 'conflict', `Another transcription in this VocalStack workspace already has the external id ${id ? `"${id}"` : 'this entry sends'}. Map External id to another field in the app configuration, or change it on that transcription.`)
}

export async function run(params: ActionParams, install: AppInstallationParameters, ctx: { spaceId: string }): Promise<object> {
  const apiURL = (install.apiURL || DEFAULT_API_URL).replace(/\/+$/, '')
  try {
    if (params.op === 'connect') {
      const token = await redeemCode(apiURL, { code: params.code ?? '', codeVerifier: params.codeVerifier ?? '', redirectUri: params.redirectUri ?? '' })
      // The workspace picked on the consent screen; an older API leaves it out.
      const workspace = readWorkspace(token.workspace)
      return { account: workspace?.name ?? token.account?.name, apiKey: token.access_token, ...(workspace ? { workspace } : {}) }
    }

    if (!install.apiKey) return refused(401, 'not_connected', 'Connect VocalStack first.')
    const api = new VocalStackAPI(install.apiKey, apiURL)

    switch (params.op) {
      case 'status': {
        if (!params.transcriptionId) {
          const me = await api.me()
          const workspace = readWorkspace(me.workspace)
          return { account: workspace?.name ?? accountLabel(me), connected: true, ...(workspace ? { workspace } : {}) }
        }
        const job = await api.job(params.transcriptionId)
        if (job.state === 'transcribing') {
          const transcript = await api.transcript(params.transcriptionId).then((t) => compact(t, LIVE_SENTENCES), () => undefined)
          return { job, transcript }
        }
        if (job.state === 'done') return { job, transcript: compact(await api.transcript(params.transcriptionId)) }
        return { job }
      }
      case 'stop':
        try {
          await api.stop(params.transcriptionId, 'Stopped from Contentful')
          return { ended: false }
        } catch (err) {
          // Too late to stop: the job ended meanwhile.
          if (err instanceof VocalStackAPIError && err.status === 409) return { ended: true }
          throw err
        }
      case 'details': {
        const details = readDetails(params.details)
        if (!details) return refused(400, 'invalid_details', 'The metadata to send was not readable.')
        try {
          await applyTags(api, params.transcriptionId, details.tags, details.removeTags ?? [])
          const tx = Object.keys(details.metadata).length ? await api.updateMetadata(params.transcriptionId, details.metadata) : await api.get(params.transcriptionId)
          return detailsOf(tx)
        } catch (err) {
          throw clash(err, details)
        }
      }
      case 'transcribe': {
        const details = readDetails(params.details)
        const opts = {
          idempotencyKey: `contentful:${ctx.spaceId}:${params.idempotencyKey}`,
          metadata: details ? forCreate(details.metadata) : undefined,
          name: params.name || 'Contentful audio',
          spokenLanguage: install.spokenLanguage || undefined,
        }
        const local = testAssetURL(params.url)
        if (!local && !isContentfulAssetURL(params.url)) return refused(400, 'invalid_url', 'Only Contentful asset files (ctfassets.net) can be transcribed.')
        const create = async (key = opts.idempotencyKey): Promise<Transcription> => {
          const opts2 = { ...opts, idempotencyKey: key }
          if (!local) return api.transcribeURL(params.url, opts2)
          // VocalStack does not fetch private addresses, so a test host's file is uploaded.
          const file = await fetch(local)
          if (!file.ok) throw new VocalStackAPIError(502, 'asset_unreachable', `The asset file answered ${file.status}.`)
          return api.transcribeFile(await file.blob(), decodeURIComponent(local.pathname.split('/').pop() || 'audio'), opts2)
        }
        let tx: Transcription
        try {
          tx = await create()
        } catch (err) {
          // Transcribed again: the entry's external id moves from its earlier transcription to this one.
          const moves = err instanceof VocalStackAPIError && err.status === 409 && err.code === 'conflict' && params.replaces && opts.metadata?.externalId
          if (!moves) throw clash(err, details)
          await api.updateMetadata(params.replaces!, { externalId: null }).catch(() => undefined)
          // A fresh key: the refused call's answer may be kept under the first one.
          tx = await create(`${opts.idempotencyKey}:moved`).catch((again) => {
            throw clash(again, details)
          })
        }
        if (!tx.job) return refused(502, 'no_job', 'VocalStack did not start a job for this file.')
        if (!details) return { state: tx.job.state, transcriptionId: tx.id }
        // The job runs whatever happens to the tags: a failed tag call is tried again on the next save.
        const tagged = details.tags.length ? await applyTags(api, tx.id, details.tags, []).then(() => api.get(tx.id), () => undefined) : tx
        return { state: tx.job.state, transcriptionId: tx.id, ...(tagged ? detailsOf(tagged) : {}) }
      }
      default:
        return refused(400, 'unknown_op', 'Unknown VocalStack action.')
    }
  } catch (err) {
    if (err instanceof VocalStackAPIError) return refused(err.status, err.code, err.message)
    return refused(502, 'unreachable', `Could not reach VocalStack: ${(err as Error).message}`)
  }
}

export const handler: FunctionEventHandler<FunctionTypeEnum.AppActionCall, AppInstallationParameters> = async (event, context) =>
  (await run(event.body as unknown as ActionParams, context.appInstallationParameters, context)) as Record<string, unknown>
