import type { AppState } from '@contentful/app-sdk'

import type { ContentTypeSetting } from './types.js'

import { type FieldDef, isObjectField } from './audio.js'

/** The JSON Object field to suggest: one called Transcript, else the first. */
export function defaultTranscriptField(fields: FieldDef[]): string | undefined {
  const objects = fields.filter(isObjectField)
  return (objects.find((f) => /^transcript$/i.test(f.id) || /^transcript$/i.test(f.name.trim())) ?? objects[0])?.id
}

/**
 * Where Contentful shows the app: the field editor of each Transcript field, and the
 * sidebar of its content type. Content types left out lose both.
 */
export function buildTargetState(selected: Record<string, ContentTypeSetting>): AppState {
  const EditorInterface: AppState['EditorInterface'] = {}
  for (const [id, setting] of Object.entries(selected)) {
    EditorInterface[id] = { controls: [{ fieldId: setting.transcriptField }], sidebar: { position: 1 } }
  }
  return { EditorInterface }
}

/** Fields whose value can be a metadata value: text, numbers, dates, booleans, Rich Text, a Location, a list of text. */
export const isMetaSourceField = (f: FieldDef) =>
  ['Boolean', 'Date', 'Integer', 'Location', 'Number', 'RichText', 'Symbol', 'Text'].includes(f.type) || (f.type === 'Array' && f.items?.type === 'Symbol')

/** Fields that can hold tag names: a Short text (comma separated) or a list of them. */
export const isTagSourceField = (f: FieldDef) => f.type === 'Symbol' || (f.type === 'Array' && f.items?.type === 'Symbol')

/**
 * A content type's setting as saved: the transcript and audio fields, and only the
 * metadata mapping that says something (empty rows and the default external id left out).
 */
export function cleanSetting(c: ContentTypeSetting): ContentTypeSetting {
  const out = (c.audioField ? { audioField: c.audioField, transcriptField: c.transcriptField } : { transcriptField: c.transcriptField }) as ContentTypeSetting
  const metadata = Object.fromEntries(Object.entries(c.metadata ?? {}).filter(([k, v]) => k && v && (!k.startsWith('custom.') || /^custom\.[A-Za-z][A-Za-z0-9_]{0,39}$/.test(k))))
  if (Object.keys(metadata).length) out.metadata = metadata
  if (c.externalIdFromEntry === false && !metadata.externalId) out.externalIdFromEntry = false
  if (c.tagsField) out.tagsField = c.tagsField
  if (c.entryTags) out.entryTags = true
  return out
}
