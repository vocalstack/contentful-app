/**
 * The VocalStack API calls the app needs, made through the VocalStack JS SDK
 * (`@vocalstack/js-sdk`). Only the App Function imports this: the frontend never talks
 * to VocalStack, and its bundle carries no SDK. This adapter keeps the app's own shapes
 * and one error type (`VocalStackAPIError`).
 * Contract: https://api.vocalstack.com/v1/openapi.json
 */

import { VocalStack, VocalStackError } from '@vocalstack/js-sdk'

import { type Job, type Transcript, type Transcription, DEFAULT_API_URL, VocalStackAPIError } from '../src/api.js'
import { VERSION } from '../src/version.js'

/** Lets VocalStack record transcriptions made here as origin `contentful`. */
export const USER_AGENT = `VocalStack-Contentful/${VERSION}`

type CreateOptions = { idempotencyKey: string; name: string; spokenLanguage?: string }

/** The answer of `POST /v1/connect/token`, as far as the app reads it. */
export type ConnectToken = { access_token?: string; account?: { name?: string }; workspace?: unknown }

const client = (baseURL: string, apiKey?: string) =>
  new VocalStack({
    apiKey,
    baseUrl: baseURL,
    // The function answers within Contentful's time limit: the editor's poll asks again instead.
    maxRetries: 0,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
      headers.set('user-agent', USER_AGENT)
      return fetch(input, { ...init, headers })
    },
  })

/** The SDK's "could not reach the API": the error fetch itself threw, for the function's own message. */
const unreachable = (err: VocalStackError) => (err.cause instanceof Error ? err.cause : err)

/** An API refusal as the app's error; anything else (VocalStack not reached) as it was thrown. */
function toAPIError(err: unknown): unknown {
  if (!(err instanceof VocalStackError)) return err
  if (err.status === undefined) return unreachable(err)
  // An answer that is not VocalStack's error body (a proxy's page, an empty 500).
  if (err.code === 'internal' && /^unexpected error \(status \d+\)$/.test(err.message)) return new VocalStackAPIError(err.status, 'http_error', `VocalStack answered ${err.status}`)
  return new VocalStackAPIError(err.status, err.code, err.message)
}

const call = async <T>(run: () => Promise<unknown>): Promise<T> => {
  try {
    return (await run()) as T
  } catch (err) {
    throw toAPIError(err)
  }
}

const createSettings = (opts: CreateOptions) => ({ summary: true, title: true, summaryTranslations: true, ...(opts.spokenLanguage ? { spokenLanguage: opts.spokenLanguage } : {}) })

export class VocalStackAPI {
  readonly sdk: VocalStack

  constructor(apiKey: string, baseURL = DEFAULT_API_URL) {
    this.sdk = client(baseURL, apiKey)
  }

  me() {
    return call<Record<string, unknown>>(() => this.sdk.me.get())
  }

  transcribeURL(url: string, opts: CreateOptions) {
    return call<Transcription>(() =>
      this.sdk.transcriptions.create({ name: opts.name, settings: createSettings(opts), url } as never, { idempotencyKey: opts.idempotencyKey }),
    )
  }

  transcribeFile(file: Blob, fileName: string, opts: CreateOptions) {
    return call<Transcription>(() =>
      this.sdk.transcriptions.create({ file, fileName, name: opts.name, settings: createSettings(opts) } as never, { idempotencyKey: opts.idempotencyKey }),
    )
  }

  job(transcriptionId: string) {
    return call<Job>(() => this.sdk.transcriptions.job(transcriptionId))
  }

  /** Stop a job before it is done. Its job ends `stopped`; what was transcribed so far stays in VocalStack. */
  stop(transcriptionId: string, reason?: string) {
    return call<unknown>(() => this.sdk.transcriptions.stop(transcriptionId, reason))
  }

  transcript(transcriptionId: string) {
    return call<Transcript>(() => this.sdk.transcriptions.transcript(transcriptionId))
  }
}

/**
 * Redeem a connect code for an API key (`POST /v1/connect/token`, no key sent). No Origin
 * and no Sec-Fetch-Site from here: the token endpoint answers servers only.
 */
export async function redeemCode(baseURL: string, input: { code: string; codeVerifier: string; redirectUri: string }): Promise<ConnectToken> {
  const refused = (status: number, code: string, why: number | string) => new VocalStackAPIError(status, code, `VocalStack did not issue a key: ${why}`)
  let token: ConnectToken | undefined
  try {
    token = (await client(baseURL).connect.token(input)) as ConnectToken | undefined
  } catch (err) {
    if (!(err instanceof VocalStackError)) throw err
    if (err.status === undefined) throw unreachable(err)
    // OAuth's own answer (400 with `error`), else whatever refused it.
    const oauth = err.status === 400 && err.code !== 'internal'
    throw refused(err.status, oauth ? err.code : 'invalid_grant', oauth && err.message !== err.code ? err.message : err.status)
  }
  if (!token?.access_token) throw refused(200, 'invalid_grant', 200)
  return token
}
