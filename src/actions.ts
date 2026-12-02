/**
 * The app actions the frontend calls, all served by one App Function
 * (functions/vocalstack.ts), which alone holds the VocalStack API key. Ids and
 * parameters match contentful-app-manifest.json.
 */

import type { Job, Transcript } from './api.js'
import type { MetadataPatch, TranscriptionMetadata } from './metadata.js'
import type { Workspace } from './workspace.js'

export const ACTION_IDS = {
  connect: 'vocalstackConnect',
  details: 'vocalstackDetails',
  status: 'vocalstackStatus',
  stop: 'vocalstackStop',
  transcribe: 'vocalstackTranscribe',
} as const

export type ActionParams =
  | { code: string; codeVerifier: string; op: 'connect'; redirectUri: string }
  /** Without `transcriptionId`: whether the saved key works, and in which workspace. */
  | { op: 'status'; transcriptionId?: string }
  | { op: 'stop'; transcriptionId: string }
  /** `details`: `Details` as JSON (app action parameters are text). */
  /** `replaces`: the entry's earlier transcription, whose external id moves to the new one. */
  | { details?: string; idempotencyKey: string; name: string; op: 'transcribe'; replaces?: string; url: string }
  | { details: string; op: 'details'; transcriptionId: string }

/** Metadata and tags for a transcription: `removeTags` are names the app sent before and the entry dropped. */
export type Details = { metadata: MetadataPatch; removeTags?: string[]; tags: string[] }

/** A transcript's sentences as the function returns them: no segments, no words. */
export type CompactTranscript = Pick<Transcript, 'lang' | 'sentences'>

/** `workspace` is left out by an API older than workspaces; `account` is then the name it gave. */
export type ConnectResult = { account?: string; apiKey: string; workspace?: Workspace }
export type CheckResult = { account?: string; connected: boolean; workspace?: Workspace }
/** The job, plus its sentences while it transcribes (the latest ones) or once done (all of them). */
export type StatusResult = { job: Job; transcript?: CompactTranscript }
export type StopResult = { ended: boolean }
/** The transcription's metadata and tag names as VocalStack holds them afterwards. */
export type DetailsResult = { metadata: TranscriptionMetadata; tags: string[] }
export type TranscribeResult = Partial<DetailsResult> & { state: string; transcriptionId: string }

/** Every answer is either the result or what VocalStack refused, so the frontend can tell them apart. */
export type ActionError = { error: { code: string; message: string; status: number } }

/** How many sentences a status answer carries while the job runs: enough for the live view. */
export const LIVE_SENTENCES = 40
