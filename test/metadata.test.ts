import { describe, expect, it } from 'vitest'

import type { ContentTypeSetting, VocalStackFieldData } from '../src/types.js'

import { cleanSetting } from '../src/config.js'
import { collectDetails, detailsHash, forCreate, metadataRows, tagNames, tagsToRemove, toMetaValue } from '../src/metadata.js'
import { startTranscription, syncDetails } from '../src/transcription.js'
import { mockEntryField, mockSDK } from './harness.js'

const install = { apiKey: 'vs_key_secret', connected: true }
const setting: ContentTypeSetting = {
  metadata: { 'custom.series': 'series', description: 'summary', episode: 'number', 'custom.bad key': 'title', recordedAt: 'date' },
  tagsField: 'topics',
  entryTags: true,
  transcriptField: 'transcript',
}
const entry = (values: Record<string, unknown>) => (id: string) => values[id]
const values = { date: '2026-11-30', number: '42', series: 'Faith', summary: 'Opening night.', topics: ['Sermon', ' sermon ', 'Live'] }
const richText = { content: [{ content: [{ nodeType: 'text', value: 'First.' }], nodeType: 'paragraph' }, { content: [{ nodeType: 'text', value: 'Second.' }], nodeType: 'paragraph' }], nodeType: 'document' }

describe('collectDetails', () => {
  it('maps the fields, the entry id as externalId, and the tags once each', () => {
    expect(collectDetails(setting, entry(values), { id: 'entry1', tags: ['Live', 'Featured'] })).toEqual({
      metadata: { custom: { series: 'Faith' }, description: 'Opening night.', episode: 42, externalId: 'entry1', recordedAt: '2026-11-30' },
      tags: ['Sermon', 'Live', 'Featured'],
    })
  })

  it('sends null for a mapped field left empty, and no externalId when it is off', () => {
    const d = collectDetails({ ...setting, entryTags: false, externalIdFromEntry: false }, entry({ number: 'x' }), { id: 'entry1', tags: ['Live'] })
    expect(d).toEqual({ metadata: { custom: { series: null }, description: null, episode: null, recordedAt: null }, tags: [] })
    expect(forCreate(d.metadata)).toEqual({})
  })

  it('takes externalId from a mapped field over the entry id', () => {
    expect(collectDetails({ metadata: { externalId: 'slug' }, transcriptField: 't' }, entry({ slug: 'ep-42' }), { id: 'entry1' }).metadata).toEqual({ externalId: 'ep-42' })
  })

  it('reads Rich Text, Locations, lists and comma separated tags', () => {
    expect(toMetaValue(richText)).toBe('First.\n\nSecond.')
    expect(toMetaValue({ lat: 44.4, lon: 26.1 })).toBe('44.4,26.1')
    expect(toMetaValue(['a', ' ', 'b'])).toEqual(['a', 'b'])
    expect(toMetaValue({ sys: { id: 'x', linkType: 'Entry', type: 'Link' } })).toBeUndefined()
    expect(tagNames('one, two ,,three')).toEqual(['one', 'two', 'three'])
  })
})

describe('the sent fingerprint and the tags to take off', () => {
  it('ignores key order and tag case', () => {
    expect(detailsHash({ metadata: { event: 'a', location: 'b' }, tags: ['X', 'y'] })).toBe(detailsHash({ metadata: { location: 'b', event: 'a' }, tags: ['Y', 'x'] }))
    expect(detailsHash({ metadata: { event: 'a' }, tags: [] })).not.toBe(detailsHash({ metadata: { event: 'b' }, tags: [] }))
  })
  it('takes off only what the app sent before', () => {
    expect(tagsToRemove(['Sermon', 'Live'], ['live'])).toEqual(['Sermon'])
    expect(tagsToRemove(undefined, ['live'])).toEqual([])
  })
})

describe('cleanSetting', () => {
  it('keeps what the mapping says and nothing empty', () => {
    expect(cleanSetting({ entryTags: false, externalIdFromEntry: true, metadata: { 'custom.': 'a', 'custom.ok': 'b', 'custom.1x': 'c', event: '', location: 'loc' }, transcriptField: 't' })).toEqual({
      metadata: { 'custom.ok': 'b', location: 'loc' },
      transcriptField: 't',
    })
    expect(cleanSetting({ externalIdFromEntry: false, transcriptField: 't' })).toEqual({ externalIdFromEntry: false, transcriptField: 't' })
  })
})

describe('metadataRows', () => {
  it('lists system fields in order, then custom ones', () => {
    expect(metadataRows({ custom: { series: 'Faith', topics: ['a', 'b'] }, episode: 42, externalId: 'entry1' })).toEqual([
      { label: 'External id', value: 'entry1' },
      { label: 'Episode', value: '42' },
      { label: 'series', value: 'Faith' },
      { label: 'topics', value: 'a, b' },
    ])
  })
})

describe('metadata and tags through the function', () => {
  const details = collectDetails(setting, entry(values), { id: 'entry1', tags: [] })

  it('sends them with a new transcription, makes the missing tags and saves what VocalStack holds', async () => {
    const f = mockEntryField()
    const { backend, vs } = mockSDK(install)
    vs.state.tags.push({ color: 'amber', createdAt: '2026-01-01T00:00:00Z', id: 'tag_old', name: 'sermon' })
    await startTranscription(backend, f.target, { details, idempotencyKey: 'k', name: 'Episode 1', url: 'https://assets.ctfassets.net/x.mp3' })

    const create = vs.calls.find((c) => c.method === 'POST' && c.path === '/v1/transcriptions')!
    expect(JSON.parse(create.body!).metadata).toEqual({ custom: { series: 'Faith' }, description: 'Opening night.', episode: 42, externalId: 'entry1', recordedAt: '2026-11-30' })
    expect(vs.calls.filter((c) => c.method === 'POST' && c.path === '/v1/tags')).toHaveLength(1)
    expect(vs.state.tagged).toEqual({ tag_2: ['tx_1'], tag_old: ['tx_1'] })
    expect(f.value()).toMatchObject({ detailsSent: { hash: detailsHash(details), tags: ['Sermon', 'Live'] }, metadata: { externalId: 'entry1' }, status: 'processing', tags: ['sermon', 'Live'] })
  })

  it('sends nothing again until the entry changes, then clears emptied keys and takes off dropped tags', async () => {
    const f = mockEntryField()
    const { backend, vs } = mockSDK(install)
    await startTranscription(backend, f.target, { details, idempotencyKey: 'k', name: 'Episode 1', url: 'https://assets.ctfassets.net/x.mp3' })
    vs.calls.length = 0
    expect(await syncDetails(backend, f.target, details)).toBe(false)
    expect(vs.calls).toHaveLength(0)

    const changed = collectDetails(setting, entry({ ...values, summary: '', topics: ['Live'] }), { id: 'entry1', tags: [] })
    expect(await syncDetails(backend, f.target, changed)).toBe(true)
    const patch = vs.calls.find((c) => c.method === 'PATCH')!
    expect(JSON.parse(patch.body!)).toEqual({ metadata: { custom: { series: 'Faith' }, description: null, episode: 42, externalId: 'entry1', recordedAt: '2026-11-30' } })
    expect(vs.state.metadata).not.toHaveProperty('description')
    expect(f.value()?.tags).toEqual(['Live'])
    expect(f.value()?.detailsSent?.tags).toEqual(['Live'])
  })

  it('moves the external id from the entry\'s earlier transcription when it is transcribed again', async () => {
    const f = mockEntryField({ status: 'done', transcript: 'Old.', transcriptionId: 'tx_0' } as VocalStackFieldData)
    const { backend, vs } = mockSDK(install)
    vs.state.createConflicts = 1
    await startTranscription(backend, f.target, { details, idempotencyKey: 'k', name: 'Episode 1', url: 'https://assets.ctfassets.net/x.mp3' })
    const cleared = vs.calls.find((c) => c.method === 'PATCH' && c.path === '/v1/transcriptions/tx_0')!
    expect(JSON.parse(cleared.body!)).toEqual({ metadata: { externalId: null } })
    const creates = vs.calls.filter((c) => c.path === '/v1/transcriptions')
    expect(creates.map((c) => c.headers['idempotency-key'])).toEqual(['contentful:space1:k', 'contentful:space1:k:moved'])
    expect(f.value()).toMatchObject({ status: 'processing', transcriptionId: 'tx_1' })
  })

  it('says in plain words when another transcription has the external id', async () => {
    const f = mockEntryField({ status: 'done', transcriptionId: 'tx_1' })
    const { backend, vs } = mockSDK(install)
    vs.state.updateStatus = 409
    await expect(syncDetails(backend, f.target, details)).rejects.toThrow('Another transcription in this VocalStack workspace already has the external id "entry1"')
    expect(f.value()).not.toHaveProperty('detailsSent')

    vs.state.createConflicts = 1
    await expect(startTranscription(backend, mockEntryField().target, { details, idempotencyKey: 'k', name: 'x', url: 'https://assets.ctfassets.net/x.mp3' })).rejects.toThrow(/already has the external id/)
  })
})
