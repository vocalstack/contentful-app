import type { JobProgress, SavedSentence, TranscriptSentence, VocalStackFieldData } from './types.js'

import type { CompactTranscript, DetailsResult } from './actions.js'

import { VocalStackAPIError } from './api.js'
import { type Backend, ActionCallError } from './backend.js'
import { type EntryDetails, detailsHash, tagsToRemove } from './metadata.js'
import { transcriptText } from './text.js'

/** The Transcript field, in one locale: what the Field and Sidebar locations read and write. */
export type FieldTarget = {
  get: () => undefined | VocalStackFieldData
  set: (value: VocalStackFieldData) => Promise<unknown>
}

export type Outcome =
  | { data: VocalStackFieldData; kind: 'done' | 'failed' | 'stopped' }
  /** The field moved on meanwhile (another tab finished or stopped this job, or a new one started). */
  | { data: undefined | VocalStackFieldData; kind: 'superseded' }
  | { kind: 'processing'; progress: JobProgress }

const round = (n: number) => Math.round(n * 100) / 100

/** A transcript's sentences, without the suppressed ones. */
export function toSentences(t: Pick<CompactTranscript, 'sentences'>): TranscriptSentence[] {
  return t.sentences
    .filter((s) => !s.suppressed && s.text.trim())
    .map(({ end, sentenceId, speaker, start, text }) => ({ id: sentenceId, end, speaker, start, text: text.trim() }))
}

/** As saved in the field: `{ start, end, speaker, text }` in seconds. */
export const toSaved = (sentences: TranscriptSentence[]): SavedSentence[] =>
  sentences.map(({ end, speaker, start, text }) => ({ start: round(start), end: round(end), speaker, text }))

/** A job has started. The earlier transcript stays until this one is done. */
export function startedState(prev: undefined | VocalStackFieldData, transcriptionId: string): VocalStackFieldData {
  // Versions before 0.3.0 also saved a `recordingId`, which VocalStack no longer answers to.
  const { recordingId: _legacy, ...kept } = (prev ?? {}) as VocalStackFieldData & { recordingId?: unknown }
  return { ...kept, error: null, status: 'processing', transcriptionId }
}

export function doneState(prev: undefined | VocalStackFieldData, transcript: CompactTranscript, now = new Date()): VocalStackFieldData {
  const sentences = toSentences(transcript)
  return {
    ...prev,
    error: null,
    language: transcript.lang ?? transcript.sentences.find((s) => s.language)?.language ?? null,
    sentences: toSaved(sentences),
    status: 'done',
    transcribedAt: now.toISOString(),
    transcript: transcriptText(sentences),
  }
}

export const failedState = (prev: undefined | VocalStackFieldData, error: string): VocalStackFieldData => ({ ...prev, error, status: 'failed' })

/**
 * A stopped job leaves the field as it was before Transcribe: the earlier transcript, if
 * there was one, or none. The job's partial transcript stays in VocalStack.
 */
export const stoppedState = (prev: undefined | VocalStackFieldData): VocalStackFieldData => ({ ...prev, error: null, status: prev?.transcript ? 'done' : 'idle' })

/** Whether the field still waits on this job. */
const waitsOn = (data: undefined | VocalStackFieldData, transcriptionId: string) => data?.status === 'processing' && data.transcriptionId === transcriptionId

/** Write `next(current)`, unless the field has moved on from this job. */
async function settle(target: FieldTarget, transcriptionId: string, kind: 'done' | 'failed' | 'stopped', next: (prev: undefined | VocalStackFieldData) => VocalStackFieldData): Promise<Outcome> {
  const current = target.get()
  if (!waitsOn(current, transcriptionId)) return { data: current, kind: 'superseded' }
  const data = next(current)
  await target.set(data)
  return { data, kind }
}

/** The field after VocalStack took the entry's metadata and tags: what it holds now, and what was sent. */
export const sentState = (prev: undefined | VocalStackFieldData, details: EntryDetails, result: DetailsResult): VocalStackFieldData => ({
  ...prev,
  detailsSent: { hash: detailsHash(details), tags: details.tags },
  metadata: result.metadata,
  tags: result.tags,
})

/**
 * Start transcribing the audio at `url`, with the entry's metadata and tags, and mark the
 * field as processing. A transcription made before keeps its tags; the entry's external
 * id moves to the new one.
 */
export async function startTranscription(
  backend: Backend,
  target: FieldTarget,
  call: { details?: EntryDetails; idempotencyKey: string; name: string; url: string },
): Promise<VocalStackFieldData> {
  const prev = target.get()
  const { details, ...rest } = call
  const tx = await backend.transcribe({ ...rest, ...(details ? { details } : {}), ...(prev?.transcriptionId ? { replaces: prev.transcriptionId } : {}) })
  let data = startedState(prev, tx.transcriptionId)
  // A new transcription: what the earlier one was sent says nothing about it.
  data = { ...data, detailsSent: null, metadata: null, tags: null }
  if (details && tx.metadata && tx.tags) data = sentState(data, details, { metadata: tx.metadata, tags: tx.tags })
  await target.set(data)
  return data
}

/** Whether the entry's metadata and tags differ from what was last sent for this transcription. */
export const detailsChanged = (data: undefined | VocalStackFieldData, details: EntryDetails) => data?.detailsSent?.hash !== detailsHash(details)

/**
 * Send VocalStack the entry's metadata and tags when they changed since the last send:
 * changed keys (`null` for emptied ones), new tags on, and tags the app sent before that
 * the entry dropped off. Answers whether it sent anything.
 */
export async function syncDetails(backend: Backend, target: FieldTarget, details: EntryDetails): Promise<boolean> {
  const current = target.get()
  const transcriptionId = current?.transcriptionId
  if (!transcriptionId || !detailsChanged(current, details)) return false
  const result = await backend.details(transcriptionId, { ...details, removeTags: tagsToRemove(current?.detailsSent?.tags, details.tags) })
  const now = target.get()
  // Transcribed again meanwhile: the new transcription gets its own send.
  if (now?.transcriptionId !== transcriptionId) return false
  await target.set(sentState(now, details, result))
  return true
}

/**
 * Where a job stands, saving the outcome in the field once it is over: the whole
 * transcript when done, the reason when it failed.
 */
export async function checkJob(backend: Backend, target: FieldTarget, transcriptionId: string): Promise<Outcome> {
  const { job, transcript } = await backend.status(transcriptionId)
  // `stopped` is its own state; older answers said `failed` with errorCode `stopped`.
  if (job.state === 'stopped' || (job.state === 'failed' && job.errorCode === 'stopped')) return settle(target, transcriptionId, 'stopped', stoppedState)
  if (job.state === 'failed' || job.state === 'cropping') {
    const error = job.state === 'cropping' ? 'VocalStack is waiting for a crop window; open the transcription in VocalStack.' : (job.error ?? 'The transcription failed.')
    return settle(target, transcriptionId, 'failed', (prev) => failedState(prev, error))
  }
  if (job.state !== 'done') {
    const progress = job.state === 'fetching' ? (job.progress.phasePct ?? 0) : job.progress.pct
    if (job.state !== 'transcribing') return { kind: 'processing', progress: { phase: job.progress.phase ?? job.state, progress } }
    // Sentences are readable while the job runs; show what is there so far.
    const partial = transcript && toSentences(transcript)
    return {
      kind: 'processing',
      progress: { audio: { processedS: job.progress.processedS ?? 0, totalS: job.progress.totalS ?? undefined }, partial, phase: 'transcribing', progress },
    }
  }
  if (!transcript) throw new ActionCallError('VocalStack finished, but the transcript did not come back. Trying again.')
  return settle(target, transcriptionId, 'done', (prev) => doneState(prev, transcript))
}

/** Stop the job. The field goes back to how it was; VocalStack keeps what it heard so far. */
export async function stopTranscription(backend: Backend, target: FieldTarget): Promise<Outcome> {
  const current = target.get()
  const transcriptionId = current?.transcriptionId
  if (current?.status !== 'processing' || !transcriptionId) return { data: current, kind: 'superseded' }
  // Too late to stop: the job ended meanwhile, so take its outcome instead.
  if ((await backend.stop(transcriptionId)).ended) return checkJob(backend, target, transcriptionId)
  return settle(target, transcriptionId, 'stopped', stoppedState)
}

/** A message for the editor, and whether trying again later could help. */
export function describeError(err: unknown): { message: string; retryable: boolean } {
  if (err instanceof VocalStackAPIError) {
    if (err.status === 401) return { message: err.code === 'not_connected' ? 'Connect VocalStack in the app configuration first.' : 'The VocalStack API key was refused. Reconnect VocalStack in the app configuration.', retryable: false }
    // A job made with an earlier key, in the workspace this space was connected to before.
    if (err.status === 404) return { message: 'VocalStack cannot find this transcription in the connected workspace. It was made in another workspace, or deleted there. Transcribe the audio again to make it in this one.', retryable: false }
    if (err.status === 429 || err.status >= 500) return { message: err.message, retryable: true }
    return { message: err.message, retryable: false }
  }
  if (err instanceof ActionCallError) return { message: err.message, retryable: true }
  return { message: err instanceof Error ? err.message : String(err), retryable: false }
}
