# @vocalstack/contentful

VocalStack for [Contentful](https://www.contentful.com): a **Transcribe** button on every entry with audio. The transcript is saved in a JSON Object field as text plus timed sentences, so the Content Delivery API and GraphQL return it with the entry.

Read more about the [VocalStack transcription app for Contentful](https://vocalstack.com/contentful-transcription-app/) on the [VocalStack website](https://vocalstack.com/).

Every VocalStack call runs server-side in the app's [App Function](https://www.contentful.com/developers/docs/extensibility/app-framework/functions/), on Contentful. The browser never sends the API key to VocalStack; it calls the function through app actions. No server of your own is needed.

## Install

A custom app ([App Framework](https://www.contentful.com/developers/docs/extensibility/app-framework/)) in your Contentful organization, hosted by Contentful (Functions run only on Contentful-hosted apps). Not in the Marketplace. `build/` (the frontend and `build/functions/vocalstack.js`) is committed, so it uploads without building (run `npm run build` and commit `build/` with every change).

1. **Create the app.** Organization settings → **Apps** → **Create app**, named VocalStack. Turn on these locations:
   - **App configuration screen**
   - **Entry field**, for the **JSON object** field type
   - **Entry sidebar**

   Under **Installation parameters**, add `apiKey` of type **Secret** (display name "API key"). Under **Instance parameters**, add `audioField` (Short text, optional, display name "Audio field"). Save.
2. **Upload the bundle and its function, then create the app actions:**

   ```sh
   npm install && npm run build && npm run deploy
   ```

   `npm run deploy` is `npm run upload` (the frontend and the `vocalstack` function from `contentful-app-manifest.json`, which may call only `api.vocalstack.com`) followed by `npm run upsert-actions` (the five app actions `vocalstackTranscribe`, `vocalstackStatus`, `vocalstackStop`, `vocalstackDetails` and `vocalstackConnect`, all invoking that function; an app upgraded from 0.4 needs this run again for `vocalstackDetails` and the transcribe action's new parameters). Both ask for the organization, the app and a management token; `upload-ci` and `upsert-actions-ci` take them from `CONTENTFUL_ORG_ID`, `CONTENTFUL_APP_DEF_ID` and `CONTENTFUL_ACCESS_TOKEN`. Without building, `npm run deploy` uploads the committed `build/`.
3. **Add a Transcript field** to each content type with audio: a **JSON object** field next to its Media field.
4. **Install it in a space**: the app's page → **Install to space**. On the configuration screen, pick the content types and paste a key, then click **Install**. Or install first and then click **Connect VocalStack** and pick the VocalStack workspace on the consent screen: the function redeems the one-click code, so it needs the app installed. Saving checks the key through the function (**Check connection** does it again) and shows the workspace the key belongs to.

For development, `npm start` serves the frontend on `http://localhost:5173`; set that as the Frontend URL and open the app from a space it is installed in. The app actions still run the uploaded function.

Tests: `npm test` (unit), and `npm run e2e`, which runs the built app and function in a real browser inside a local stand-in for Contentful, with no Contentful account: against a fake VocalStack, or with `VOCALSTACK_API_KEY=vs_key_…` against a real one (see [e2e/README.md](e2e/README.md)). GitHub runs the first on every push and pull request, and the second on main when the repository has the key as a secret (`.github/workflows/test.yml`). The function makes its VocalStack calls through the VocalStack SDK (`@vocalstack/js-sdk`, `functions/client.ts`).

## What it adds

- **For each content type picked on the configuration screen:**
  - the Transcript field's editor: **Transcribe**, the transcript as VocalStack hears it while the job runs, then the text, which an editor can **Edit** (or **Write transcript** without audio, or **Delete transcript**).
  - the same **Transcribe** button in the entry sidebar. Both show progress and survive a reload mid-job, and **Stop** ends a job you no longer want: the field goes back to how it was (an earlier transcript stays), and VocalStack keeps what it transcribed before the stop.
  - the Transcript field's value:
    - `transcript`: text you can edit; paragraphs break on a speaker change or a pause.
    - `sentences`: `[{ start, end, speaker, text }]` in seconds.
    - `status`, `language`, `error`, `transcriptionId` and `transcribedAt`.
    - `metadata` and `tags`: the transcription's metadata and tag names as VocalStack held them after the app last sent them, and `detailsSent` (`{ hash, tags }`, what the app sent, so it sends again only when the entry changed). See [Metadata and tags](#metadata-and-tags). A value saved before 0.3.0 may also carry a `recordingId`; the app no longer reads it, and drops it the next time the entry is transcribed.

    ```json
    {
      "transcript": "Welcome to the show.\n\nThanks for having me.",
      "sentences": [
        { "start": 0.48, "end": 2.1, "speaker": 0, "text": "Welcome to the show." },
        { "start": 2.6, "end": 4.02, "speaker": 1, "text": "Thanks for having me." }
      ],
      "status": "done",
      "language": "en",
      "error": null,
      "transcriptionId": "…",
      "transcribedAt": "2026-10-21T09:30:00.000Z"
    }
    ```

    The field is an ordinary JSON field: it is saved with the entry's draft, published with the entry, and read like any other field (`fields.transcript` in the Content Delivery API, `transcript` as JSON in GraphQL).
- **The app configuration screen**, where an admin connects a VocalStack workspace, sets the spoken language, picks the content types and maps their fields to VocalStack metadata and tags.

## Metadata and tags

Each transcription carries the entry's metadata and tags in VocalStack, so it can be found, filtered and listed there by them (the VocalStack dashboard, `GET /v1/transcriptions?metadata[key]=value&tag=…`). Under each content type on the configuration screen, **Metadata and tags** sets where they come from:

- **The eight VocalStack fields**: External id, External URL, Recorded at, Location, Event, Description, Episode, License, each from an entry field or none. **External id** is the entry's id by default (pick **None** to send none, or a field such as a slug). VocalStack keeps one transcription per external id in a workspace: when an entry is transcribed again its external id moves to the new transcription; when another transcription already has it, the field says so and nothing is sent until it changes.
- **Custom fields**: a VocalStack key (letters, digits and `_`, starting with a letter) and the entry field it comes from. A key the workspace has no field for yet makes one, typed by its value.
- **Tags**: a Short text field (comma separated) or a list of Short texts, and/or the entry's own Contentful tags (by name). A tag the workspace does not have yet is made.

Text, numbers, booleans, dates, lists of text and Rich Text (as plain text) are sent; a Location goes as `lat,lon`; links to entries and assets are not sent. Episode must be a number.

They are sent with the transcription when it is made, and again, from the field editor or the sidebar, a moment after the entry changes (a field edit, a save, a tag change) whenever what the mapping gives differs from what was sent: changed keys, `null` for a mapped field emptied, new tags added, and tags the app sent before that the entry dropped taken off. Tags added in VocalStack itself are left alone. The field editor and the sidebar show the metadata and tags as VocalStack holds them, below the transcript.

**Which workspace.** A VocalStack API key belongs to one workspace: every transcription from the space lands there and uses its credit. Once connected, the configuration screen shows **Workspace**, its name and its mark as the VocalStack dashboard draws it (its own icon; a person for the personal workspace; else its initials on its colour). The name and icon are read again from `GET /v1/me`, through the function, when the screen opens and on **Check connection**, so a rename or a new icon shows up, and a pasted key shows its workspace too once saved. Against a VocalStack API older than workspaces the screen reads "Connected to VocalStack as …" as before.

A key never moves to another workspace. **Change** runs one-click connect again: pick another workspace on the consent screen and click **Authenticate**, which makes a new key for that workspace; save the configuration to keep it. Cancelling, closing the tab or a failed connect leaves the current connection as it was. Revoke the old key under **Developers → API keys** in the VocalStack dashboard afterwards. Transcripts already saved in entries stay as they are. A job still running under the old key cannot be read with the new one (VocalStack answers 404): its field says the transcription is not in the connected workspace, and **Transcribe** starts it again in the new one.

**Where the key is kept.** In the `apiKey` installation parameter, of type Secret. Contentful hands a Secret's raw value only to the app's Function, and redacts it in the App SDK and in the Content Management API read with a personal token; the configuration screen and the entry editor never read it back. The key passes through the browser once, before it is saved: when pasted, or as the one-click connect function's answer to the configuration screen. A non-secret `connected` flag tells the editor a key is saved. On later saves the configuration screen sends the key back as Contentful redacted it, which should keep the stored value; this was not tried in a live space, so if a save ever loses the key, connect again. Revoke the key under **Developers → API keys** in the VocalStack dashboard when you uninstall the app.

## Options

Installation parameters, set on the configuration screen:

| Parameter | Default | |
|---|---|---|
| `apiKey` | none | Secret. A `vs_key_…` key with Read and Write, pasted or made by **Connect VocalStack**. Read only by the function. |
| `workspace` | none | `{ id, name, personal }`: the workspace the key belongs to, as VocalStack answered when the key was made or last checked. Not secret. `account` holds its name (or, from an older API, the name it gave), and `connected` says a key is saved. |
| `spokenLanguage` | auto-detect | A Whisper language code (`en`, `ro`, …). |
| `contentTypes` | none | Which content types get the app: `{ [contentTypeId]: { transcriptField, audioField?, metadata?, externalIdFromEntry?, tagsField?, entryTags? } }`. `transcriptField` is a JSON Object field; it defaults to one called Transcript. `metadata` maps a VocalStack metadata key (`externalId`, `recordedAt`, …, or `custom.<key>`) to the entry field it comes from; `externalIdFromEntry: false` sends no entry id; `tagsField` and `entryTags` say where tags come from. |
| `apiURL` / `dashboardURL` | `https://api.vocalstack.com` / `https://app.vocalstack.com` | Under **Advanced**. Another API host must also be in the function's `allowNetworks`. |

Instance parameter of the Transcript field (Content model → the field → **Appearance**):

| Parameter | Default | |
|---|---|---|
| `audioField` | the configuration screen's Audio field, else the first Media field linking an `audio/*` asset | The id of the Media field whose asset is transcribed. A many-files Media field gives its first audio asset. |

The entry's locale picks the asset's file and the transcript's locale: the field editor works in its own locale, the sidebar in the space's default locale.

**How the audio reaches VocalStack.** Contentful serves asset files from public addresses (`//assets.ctfassets.net/…` and `//downloads.ctfassets.net/…`), so the app passes that address, made https, to its function, which asks VocalStack to fetch it (`POST /v1/transcriptions { url }`); the function accepts `*.ctfassets.net` addresses only. Nothing is uploaded from the browser. The job runs on VocalStack, and the entry editor calls the status action every 3 s (only one open editor polls at a time), saving `transcriptionId` and `status` in the field; once done it saves the transcript the function returns. The workspace is billed per second, with a 5-minute minimum per transcription.

Spaces with embargoed assets serve files only with a signed address, which VocalStack cannot fetch; the app does not support them yet.

## One-click connect (protocol)

The alternative to pasting a key: **Connect VocalStack** opens the dashboard in a new tab, the person picks the workspace and clicks **Authenticate**, and the tab closes. **Change** on a connected screen runs the same flow for another workspace. This is OAuth 2.0 authorization code + PKCE (RFC 7636) with an API key as the access token, as in the Payload plugin, with the app's Function as the server. There is no client registration: the consent screen shows the `redirect_uri` host instead.

```
Configuration screen (iframe)        Callback tab (the app's own page)    app.vocalstack.com / api.vocalstack.com
─────────────────────────────        ─────────────────────────────────    ───────────────────────────────────────
click Connect: state, verifier (memory only)
new tab ─▶ GET app/connect?response_type=code&client_name=<space> (Contentful)&redirect_uri=<app URL>?vocalstack-connect=1
           &state=…&code_challenge=…&code_challenge_method=S256&scope=read write
           (&workspace=<id> when a workspace is connected already: the consent screen starts on it)
           (sign in if needed; pick the workspace; "<app host> wants to transcribe with VocalStack")
           click Authenticate ─▶ API stores a single-use grant (code hash, challenge, redirect, scopes, principal; 2 min)
                                     ◀── 302 redirect_uri&code=…&state=…
◀── postMessage { code, state } ──── (window.opener, same origin only)
check state
app action vocalstackConnect { code, codeVerifier, redirectUri }
  ─▶ App Function (on Contentful, no Origin) ─ POST api/v1/connect/token (form) ─▶ grant_type=authorization_code, code,
                                                                                   code_verifier, redirect_uri
                                                                                   verify, burn the code, create the key
                                             ◀── { access_token: "vs_key_…", token_type: "api_key", key_id, account: { name },
                                                   workspace: { id, name, personal, iconUrl } }
◀── { apiKey, account, workspace }
── postMessage { ok, message } ────▶ "Connected", tab closes
Save the configuration: the key becomes the Secret apiKey installation parameter
```

Cancel redirects with `?error=access_denied&state=…`. If the tab lost track of the configuration screen, it shows its address to paste there instead. The key appears in the dashboard's API keys list as `<space name> (Contentful)`, where it can be revoked.
