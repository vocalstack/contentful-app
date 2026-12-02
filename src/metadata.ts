/**
 * An entry's fields as VocalStack metadata and tags: which field goes where is set per
 * content type on the configuration screen (`ContentTypeSetting.metadata`, `tagsField`,
 * `entryTags`, `externalIdFromEntry`). Pure, so the frontend, the function and the tests
 * share it.
 */

import type { ContentTypeSetting } from './types.js'

/** VocalStack's system metadata fields, in the order the configuration screen lists them. */
export const SYSTEM_KEYS = ['externalId', 'externalUrl', 'recordedAt', 'location', 'event', 'description', 'episode', 'license'] as const
export type SystemKey = (typeof SYSTEM_KEYS)[number]

export const SYSTEM_LABELS: Record<SystemKey, string> = {
  description: 'Description',
  episode: 'Episode',
  event: 'Event',
  externalId: 'External id',
  externalUrl: 'External URL',
  license: 'License',
  location: 'Location',
  recordedAt: 'Recorded at',
}

/** Where a custom field goes: `custom.<key>` in `ContentTypeSetting.metadata`. */
export const CUSTOM_PREFIX = 'custom.'

/** Letters, digits and `_`, starting with a letter, up to 40 (VocalStack's rule for a field key). */
export const isCustomKey = (key: string) => /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)

export type MetaValue = boolean | number | string | string[]

/** What VocalStack is sent: system fields at the top, the workspace's own under `custom`; `null` clears one. */
export type MetadataPatch = Partial<Record<SystemKey, null | number | string>> & { custom?: Record<string, MetaValue | null> }

/** A transcription's metadata as VocalStack answers it. */
export type TranscriptionMetadata = Partial<Record<SystemKey, null | number | string>> & { custom?: Record<string, MetaValue> }

/** What the entry says VocalStack should hold: every mapped key (`null` when the field is empty) and the tag names. */
export type EntryDetails = { metadata: MetadataPatch; tags: string[] }

/** The plain text of a Rich Text document. */
function richText(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const n = node as { content?: unknown[]; nodeType?: string; value?: unknown }
  if (n.nodeType === 'text') return typeof n.value === 'string' ? n.value : ''
  const inner = (n.content ?? []).map(richText)
  const block = typeof n.nodeType === 'string' && /^(paragraph|heading-\d|list-item|blockquote)$/.test(n.nodeType)
  return block ? inner.join('').trim() : inner.filter(Boolean).join('\n\n')
}

/**
 * A Contentful field value as a metadata value, or undefined when it has none. Text,
 * numbers, booleans, dates, lists of text and Rich Text go through; a Location becomes
 * "lat,lon"; links to other entries and assets are left out.
 */
export function toMetaValue(value: unknown): MetaValue | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'string') return value.trim() || undefined
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    const list = value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean)
    return list.length ? list : undefined
  }
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>
    if (o.nodeType === 'document') return richText(o).trim() || undefined
    if (typeof o.lat === 'number' && typeof o.lon === 'number') return `${o.lat},${o.lon}`
  }
  return undefined
}

/** A value for one system field: text for all but `episode`, which is a number. */
function systemValue(key: SystemKey, value: MetaValue | undefined): null | number | string {
  if (value === undefined) return null
  if (key === 'episode') {
    const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
    return Number.isFinite(n) ? n : null
  }
  if (Array.isArray(value)) return value.join(', ') || null
  return String(value)
}

/** Tag names from a field: a Short text (comma separated) or a list of them. */
export function tagNames(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  return list.filter((v): v is string => typeof v === 'string').map((v) => v.trim().slice(0, 40)).filter(Boolean)
}

/** Names once each, regardless of case, in their first spelling. */
export function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>()
  return names.filter((n) => {
    const k = n.toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** Whether a content type sends anything beyond nothing (the entry id as externalId counts). */
export const sendsDetails = (s: undefined | ContentTypeSetting) =>
  Boolean(s && (s.externalIdFromEntry !== false || Object.keys(s.metadata ?? {}).length || s.tagsField || s.entryTags))

/**
 * What the entry says VocalStack should hold, from the content type's mapping.
 * `read(fieldId)` gives a field's value in the locale at hand; `entryTags` are the
 * names of the entry's Contentful tags (used only when the mapping asks for them).
 */
export function collectDetails(setting: ContentTypeSetting, read: (fieldId: string) => unknown, entry: { id: string; tags?: string[] }): EntryDetails {
  const metadata: MetadataPatch = {}
  const custom: Record<string, MetaValue | null> = {}
  for (const [key, fieldId] of Object.entries(setting.metadata ?? {})) {
    if (!fieldId) continue
    const value = toMetaValue(read(fieldId))
    if (key.startsWith(CUSTOM_PREFIX)) {
      const k = key.slice(CUSTOM_PREFIX.length)
      if (isCustomKey(k)) custom[k] = value ?? null
    } else if ((SYSTEM_KEYS as readonly string[]).includes(key)) metadata[key as SystemKey] = systemValue(key as SystemKey, value)
  }
  if (!setting.metadata?.externalId && setting.externalIdFromEntry !== false) metadata.externalId = entry.id
  if (Object.keys(custom).length) metadata.custom = custom
  const tags = uniqueNames([...(setting.tagsField ? tagNames(read(setting.tagsField)) : []), ...(setting.entryTags ? (entry.tags ?? []) : [])])
  return { metadata, tags }
}

/** For a new transcription: the cleared keys left out. */
export function forCreate(metadata: MetadataPatch): MetadataPatch {
  const out: MetadataPatch = {}
  for (const [k, v] of Object.entries(metadata)) {
    if (k === 'custom') {
      const custom = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, c]) => c !== null)) as Record<string, MetaValue>
      if (Object.keys(custom).length) out.custom = custom
    } else if (v !== null) (out as Record<string, unknown>)[k] = v
  }
  return out
}

/** The tags the app sent before that the entry no longer has. Tags added in VocalStack itself stay. */
export function tagsToRemove(sentBefore: string[] | undefined, now: string[]): string[] {
  const keep = new Set(now.map((n) => n.toLowerCase()))
  return uniqueNames((sentBefore ?? []).filter((n) => !keep.has(n.toLowerCase())))
}

/** A short fingerprint of what was sent, to tell whether the entry changed since (FNV-1a, keys sorted). */
export function detailsHash(d: EntryDetails): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v
  const text = JSON.stringify(sorted({ metadata: d.metadata, tags: d.tags.map((t) => t.toLowerCase()).sort() }))
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** A transcription's metadata as label/value rows, for showing it. */
export function metadataRows(m: null | TranscriptionMetadata | undefined): { label: string; value: string }[] {
  if (!m) return []
  const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') : String(v))
  const rows = SYSTEM_KEYS.filter((k) => m[k] !== null && m[k] !== undefined && m[k] !== '').map((k) => ({ label: SYSTEM_LABELS[k], value: show(m[k]) }))
  for (const [k, v] of Object.entries(m.custom ?? {})) if (v !== null && v !== undefined && v !== '') rows.push({ label: k, value: show(v) })
  return rows
}
