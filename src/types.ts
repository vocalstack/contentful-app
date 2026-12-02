import type { TranscriptionMetadata } from './metadata.js'

/** Where the app looks for a content type's audio and writes its transcript. */
export type ContentTypeSetting = {
  /** The JSON Object field that holds the transcript (the field editor is this app). */
  transcriptField: string
  /** The Media field with the audio. Left out: the first Media field linking an `audio/*` asset. */
  audioField?: string
  /**
   * VocalStack metadata from the entry: metadata key (`externalId`, `recordedAt`, …, or
   * `custom.<key>` for the workspace's own fields) → the id of the entry field it comes from.
   */
  metadata?: Record<string, string>
  /** The entry's own id as `externalId` when no field is mapped to it. Default true. */
  externalIdFromEntry?: boolean
  /** A Short text field (comma separated) or a list of them whose values become VocalStack tags. */
  tagsField?: string
  /** The entry's Contentful tags become VocalStack tags too, by name. */
  entryTags?: boolean
}

/** The VocalStack workspace the key belongs to, as kept in the installation parameters. */
export type SavedWorkspace = {
  id: string
  /** As the VocalStack dashboard shows it ("Personal workspace" for an unnamed personal one). */
  name: string
  personal: boolean
}

/** Installation parameters, set on the app configuration screen. */
export type AppInstallationParameters = {
  /**
   * A VocalStack API key (`vs_key_…`, Read + Write). Defined as a Secret parameter on
   * the app definition: Contentful hands its raw value to the App Function only, and
   * redacts it everywhere else (the App SDK, the CMA with a personal token).
   */
  apiKey?: string
  /** Set when a key was saved, so the editor knows without reading the key. */
  connected?: boolean
  /** The name the key acts under: its workspace's name, or what an older API named. */
  account?: string
  /** The workspace the key belongs to, as VocalStack answered when it was made or last checked. */
  workspace?: SavedWorkspace
  /** A Whisper language code (`en`, `ro`, …). Leave out to auto-detect. */
  spokenLanguage?: string
  /** Content type id → its transcript field and audio field. */
  contentTypes?: Record<string, ContentTypeSetting>
  /** Default https://api.vocalstack.com (the function's allowNetworks must list its host). */
  apiURL?: string
  /** Default https://app.vocalstack.com */
  dashboardURL?: string
}

/** Instance parameters of the Transcript field (Content model → field → Appearance). */
export type AppInstanceParameters = {
  /** The id of the Media field whose asset is transcribed. Wins over the configuration screen's choice. */
  audioField?: string
}

export type TranscriptStatus = 'done' | 'failed' | 'idle' | 'processing'

/** One sentence as saved in the field: seconds, and VocalStack's speaker number. */
export type SavedSentence = {
  end: number
  speaker: number
  start: number
  text: string
}

/** What the app last sent VocalStack from the entry's mapped fields. */
export type DetailsSent = {
  /** A fingerprint of the metadata and tags sent (`detailsHash`). */
  hash: string
  /** The tag names it sent: only these are taken off again when the entry drops them. */
  tags: string[]
}

/** The Transcript field's JSON value, as the Content Delivery API and GraphQL return it. */
export type VocalStackFieldData = {
  detailsSent?: DetailsSent | null
  error?: null | string
  language?: null | string
  /** The transcription's metadata as VocalStack answered after the last send. */
  metadata?: null | TranscriptionMetadata
  sentences?: null | SavedSentence[]
  status?: null | TranscriptStatus
  /** The transcription's tags in VocalStack, by name, after the last send. */
  tags?: null | string[]
  transcript?: null | string
  transcriptionId?: null | string
  transcribedAt?: null | string
}

/** [start, end, text], seconds. */
export type TranscriptWord = [number, number, string]

/** A sentence as text.ts works with it (shared with the Payload plugin). */
export type TranscriptSentence = {
  /** Live only: words heard after the last settled sentence. */
  draft?: boolean
  end: number
  /** VocalStack's sentenceId. */
  id?: number
  speaker: number
  start: number
  text: string
  words?: TranscriptWord[]
}

/** Where a running job stands, for the Transcribe controls. */
export type JobProgress = {
  /** Seconds of audio transcribed so far, and in all (while transcribing). */
  audio?: { processedS: number; totalS?: number }
  /** The sentences so far, while the job runs. Not saved. */
  partial?: TranscriptSentence[]
  phase?: string
  progress?: number
}
