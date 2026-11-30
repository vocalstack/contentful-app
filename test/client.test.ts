import { afterEach, describe, expect, it, vi } from 'vitest'

import { USER_AGENT } from '../functions/client.js'
import { run } from '../functions/vocalstack.js'

const install = { apiKey: 'vs_key_secret', apiURL: 'https://api.example.test/', connected: true }
const ctx = { spaceId: 'space1' }
const connect = { code: 'c', codeVerifier: 'v'.repeat(43), op: 'connect' as const, redirectUri: 'https://x.ctfcloud.net/?vocalstack-connect=1' }

/** One answer for every call, and what was asked. */
function answer(make: () => Promise<Response> | Response) {
  const calls: { headers: Record<string, string>; method: string; url: string }[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ headers: Object.fromEntries(new Headers(init.headers)), method: init.method ?? 'GET', url: String(input) })
    return make()
  })
  return calls
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', ...headers }, status })

afterEach(() => vi.unstubAllGlobals())

describe('the function, through the VocalStack SDK', () => {
  it('calls the configured API address, with the key and as VocalStack-Contentful', async () => {
    const calls = answer(() => json(200, { displayName: 'Acme', workspace: { iconUrl: null, id: 'ws_1', name: 'Acme', personal: false } }))
    expect(await run({ op: 'status' }, install, ctx)).toMatchObject({ account: 'Acme', connected: true })
    expect(calls).toEqual([{ headers: expect.objectContaining({ authorization: 'Bearer vs_key_secret', 'user-agent': USER_AGENT }), method: 'GET', url: 'https://api.example.test/v1/me' }])
  })

  it("answers VocalStack's own refusal: its status, code and message", async () => {
    answer(() => json(402, { code: 'insufficient_credit', data: { retryable: false }, defined: true, message: 'Not enough credit.', status: 402 }))
    expect(await run({ idempotencyKey: 'e:k', name: 'Episode', op: 'transcribe', url: 'https://assets.ctfassets.net/a.mp3' }, install, ctx)).toEqual({
      error: { code: 'insufficient_credit', message: 'Not enough credit.', status: 402 },
    })
  })

  it('says which status came back when the answer is not VocalStack\'s', async () => {
    answer(() => new Response('<html>Bad gateway</html>', { status: 502 }))
    expect(await run({ op: 'status', transcriptionId: 'tx_1' }, install, ctx)).toEqual({ error: { code: 'http_error', message: 'VocalStack answered 502', status: 502 } })
  })

  it('does not wait and ask again inside the function when VocalStack says slow down', async () => {
    const calls = answer(() => json(429, { code: 'rate_limited', data: { retryable: true }, defined: true, message: 'Too many requests.', status: 429 }, { 'retry-after': '1' }))
    expect(await run({ op: 'status', transcriptionId: 'tx_1' }, install, ctx)).toEqual({ error: { code: 'rate_limited', message: 'Too many requests.', status: 429 } })
    expect(calls).toHaveLength(1)
  })

  it('says VocalStack could not be reached, with why', async () => {
    answer(() => Promise.reject(new TypeError('fetch failed')))
    const unreachable = { error: { code: 'unreachable', message: 'Could not reach VocalStack: fetch failed', status: 502 } }
    expect(await run({ op: 'status' }, install, ctx)).toEqual(unreachable)
    expect(await run(connect, {}, ctx)).toEqual(unreachable)
  })

  it('redeems a code with no key, and says why VocalStack issued none', async () => {
    const calls = answer(() => json(400, { error: 'invalid_grant', error_description: 'The code has expired.' }))
    expect(await run(connect, install, ctx)).toEqual({ error: { code: 'invalid_grant', message: 'VocalStack did not issue a key: The code has expired.', status: 400 } })
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://api.example.test/v1/connect/token' })
    expect(calls[0].headers).not.toHaveProperty('authorization')
    expect(calls[0].headers['user-agent']).toBe(USER_AGENT)

    answer(() => json(400, { error: 'invalid_request' }))
    expect(await run(connect, {}, ctx)).toEqual({ error: { code: 'invalid_request', message: 'VocalStack did not issue a key: 400', status: 400 } })
    answer(() => new Response('', { status: 503 }))
    expect(await run(connect, {}, ctx)).toEqual({ error: { code: 'invalid_grant', message: 'VocalStack did not issue a key: 503', status: 503 } })
    answer(() => json(200, {}))
    expect(await run(connect, {}, ctx)).toEqual({ error: { code: 'invalid_grant', message: 'VocalStack did not issue a key: 200', status: 200 } })
  })
})
