# Digen Render

A local batch-rendering studio for the Digen AI `text_to_image` endpoint. Images are
staged, uploaded to a host you pick, rendered two at a time, and saved to a folder you choose.

## Requirements

Node 20+ and a Digen API token.

## Setup

```bash
npm install
copy .env.example .env    # then fill in DIGEN_TOKEN
npm run dev               # http://localhost:3000
```

Or run the production build:

```bash
npm run build
node .output/server/index.mjs
```

## How it works

Everything runs on the server. The token is sent to the browser so the
Credentials panel can display exactly what is stored. That is deliberate for this tool: it runs
only on your own machine, and being able to read the value back is what lets you confirm
`auth.json` loaded correctly.

For each image in a batch, one worker slot does:

1. Read the source dimensions from the file header.
2. Solve the render size: fill the 1K/2K total-pixel budget, shaped by the chosen ratio.
3. Upload the file to the image host selected in the Upload hosting panel.
4. `POST /v2/tools/text_to_image` with that URL as `reference_images[0].image_url`,
   `image_size` as "WxH", and `resolution_model` when the ratio is a preset.
5. Poll `POST /v6/video/get_task_v2` with `{"jobID": id}` once per second.
6. When `resource_urls` fills in, download `imgV1` to the output folder.

A slot is held for the whole sequence and released only when the job reaches a terminal
state. That is what produces the two-at-a-time limit: with 10 images queued and 2 slots,
the first 2 upload, and each completion releases exactly one slot for the next image.

## Upload hosting

Two hosts are available from the **Upload hosting** panel:

| Host | Credential | Notes |
| --- | --- | --- |
| `img402.dev` | none | Free, no account. 10 MB per file. |
| `Digen (built-in)` | Digen token | Uses the same `POST /v1/tools/upload` call as Digen's editor. JPEG/PNG/WebP only. |

The Digen host stores references on Digen's own CDN and returns an unsigned URL, which
the queue records in `status.json` like any other host.

## Cancelling

Each active job card has its own **Cancel** button, and the queue toolbar has **Cancel
all** when work is running. Cancelling a single job aborts its in-flight upload, submit,
poll, or download immediately and releases its slot, so the rest of the batch keeps
rendering instead of waiting for a 300-second timeout. Cancelled jobs can be retried
individually or in bulk.

## Reviewing results

Every finished card gets a **[Fullscreen]** button. It opens the saved file from the
output folder at full resolution, with arrow-key navigation and thumbnails when the job
produced more than one image, so reviewing a batch does not require opening Explorer.

Tick **Comparison** in the queue toolbar to turn that review into a before/after view: the
original source (not the upscaled copy) is laid over the finished render, split by a movable
divider. Move the pointer left or right to reveal either side. Text-to-image jobs have no
original, so they keep the normal full-image review.

## Output size

1K and 2K are **total pixel budgets**, matching Digen's web app: 1K means the output covers
1024x1024 = 1,048,576 pixels, 2K covers 2048x2048 = 4,194,304. Selecting a tier **always fills
that budget**, whatever the source measures — a 640x480 photo comes back at roughly 1184x888 under
1K, scaled up rather than left short. The tier says how much image you want, not how much the
source happens to have. The payload sends `image_size` as the explicit `"WxH"` string, plus a
`resolution_model` tag (`1:1`, `4:3`, `3:2`, `16:9`, `9:16`, `2:3`, `3:4`, `21:9`) only when the
ratio matches a preset — exactly like the web. Both sides snap to multiples of 8.

### Ratio

The ratio decides the **shape** of that budget. Pick one, or leave it on **Auto** to let the web
decide, which is the default: each image keeps its own aspect ratio, so a 3:2 photo renders about
1256x840 at 1K rather than 1024x1024.

| Setting | Effect |
| --- | --- |
| `Auto` | Follow each source image's own ratio, as Digen's web does |
| `1:1` `2:3` `3:4` `9:16` `21:9` `3:2` `4:3` `16:9` | Force that shape on every image in the batch |

Choosing a fixed ratio applies it to the whole batch regardless of what each source measures, and
it earns a `resolution_model` tag because the list is exactly Digen's preset set. The third size
option, **Source**, keeps the source's pixel count instead of filling a budget, but still reshapes
it to the ratio you picked.

## Modes

- **Single** — one image, one render.
- **Batch images** — drop or pick several files; they are staged server-side first.
- **Batch folder** — mount a real path. Paste it and press Mount, or use **Select folder** for
  the native Windows dialog. Tick the images you want and render the selection. Scanning
  recurses up to 6 levels deep, skips hidden folders, and probes image headers in parallel.

### Text to image

The **Text to image** checkbox next to Render turns the next render into a prompt-only job: no
source image, no upload, and `reference_images` is left out of the payload entirely. The
size comes straight from the tier and ratio pickers (Auto resolves to a square), and the result is
saved like any other render.

It persists in `settings.json`, so it is a standing mode rather than a once-per-click switch — tick
it, render a prompt, and it stays on until you untick it. Because there is no image to select, the
selection grid is ignored and Render queues exactly one job. The image modes above still use
`reference_images[0]` exactly as before.

### Upscale

The **Normal / 2x / 4x** radio next to Render picks an upscale pass. Normal is the usual flow
(plain upload → render). With 2x or 4x, the job runs Digen's image-upscale model on its source
first: the result is saved to the **upscale folder**, re-uploaded, and used as the render's
reference image. The upscale folder is configured in the Output panel and defaults to
`<output folder>/upscaled`; it is deliberately separate from the finished renders. Upscaled
source copies are kept, never deleted automatically.

The upscale submission mirrors digen.ai's web tool: `model: "image-upscale"`,
`prompt: "upscale it"`, `upscale_model: "2x"|"4x"`, and `image_size` set to the source's own
size. If the upscale step fails, the job falls back to rendering the original image and the job
card gets a yellow outline with an "Upscale failed" note. The radio is disabled while Text to
image is on, since a prompt-only job has no source image to scale.

Upscale links are reused through the same `status.json` ledger as normal uploads, using the
Upload panel's **reuse link lifetime**. A fresh upscale link is passed straight to Digen. If the
link has expired but the saved upscale file is still on disk, only that file is re-uploaded — the
upscale model is not run again.

### status.json

Mounting a folder writes a `status.json` **into that folder**, one row per image:

```json
[
  { "image_name": "cat.png", "status": "not uploaded", "url": "", "path": "cat.png" },
  { "image_name": "dog.png", "status": "uploaded", "url": "https://i.img402.dev/abc.png", "path": "sub/dog.png" }
]
```

When an upscale pass runs, the affected row also carries the upscaled copy's link and its local
file, so a later render can reuse it without upscaling again:

```json
{
  "image_name": "dog.png",
  "status": "uploaded",
  "url": "https://i.img402.dev/abc.png",
  "path": "sub/dog.png",
  "upscale_url": "https://i.img402.dev/dog_upscale2x.jpg",
  "upscaleUploadedAt": 1740000000000,
  "upscale_path": "D:\\output\\upscaled\\dog_upscale2x.jpg",
  "upscale_factor": "2x"
}
```

Rendering has to upload each image before it can be submitted, so re-rendering a folder blindly
would keep pushing the same bytes to the image host and fill it with duplicates. The ledger fixes
that: on render, an image that already has a `url` reuses it and skips the upload entirely, while
the rest are uploaded and recorded.

- `status` is `uploaded` or `not uploaded`, and is derived from `url` — a row with no link counts
  as not uploaded, whatever the status field says.
- `path` is the image's path relative to the mounted folder, so two files called `cover.png` in
  different subfolders never share a link. It is ignored on read when absent.
- Re-mounting keeps the recorded URLs and drops rows for images you have deleted.
- The file is plain JSON on purpose: edit it by hand to point an image at a different URL, or
  delete it to force a fresh upload. It is re-read on every render, so edits take effect at once.
- A folder that cannot be written (read-only, disconnected drive) is logged and skipped; the
  render still works, it just loses the reuse.

Drag-and-dropped files are staged outside any mounted folder and are unaffected.

## Prompts

Saved prompts live in `data/prompt.json`, so the collection survives a restart. Pick one from
the dropdown, or choose "Manual" and type into the box. Saving stores it under a name so you
never retype a prompt.

A saved prompt is read-only so you cannot drift from it by accident. Press **edit** to unlock
the text and title boxes, change either, then **Save edit** to update that entry in place — or
**Cancel** to drop the changes.

Saving under a title that already exists never overwrites the other prompt: the new one is
renamed `test (1)`, then `test (2)`, and so on. The same rule applies to a rename, but an entry
re-saved under its own title keeps its name. Leaving the title box blank keeps the current name
for edits, or falls back to `Prompt N` for new entries.

## Data files

Everything you configure is written to `data/` as JSON, so it survives a restart. The files are
created on first run and can be edited by hand.

| File | Holds |
| --- | --- |
| `data/auth.json` | Digen token |
| `data/prompt.json` | Prompt collection |
| `data/models.json` | Model collection |
| `data/settings.json` | Output folder, selected model, size, ratio, text-to-image flag, concurrency, and the rest |
| `data/digen_request_header.json` | Extra headers replayed to the Digen API, optional |

Writes go to a temp file and are then renamed, so an interrupted write cannot leave a
truncated file. A malformed file is logged and ignored rather than stopping the server, and
the defaults are used in its place.

`data/auth.json` is in `.gitignore`. If you set a value in the UI, it is stored there and
`.env` is only consulted when `auth.json` has nothing yet, so a saved value is never silently
overwritten on restart.

The server re-reads these files whenever one changes on disk, so editing them by hand takes
effect without a restart, and the client re-syncs every few seconds. Each panel also has its
own **Reload** button. A file that cannot be parsed is reported and left untouched rather than
overwritten with empty values, and a UTF-8 BOM is tolerated.

### Models

`models.json` is seeded with the four known models. Add or remove entries from the Model
panel, or edit the file directly. Deleting the last remaining model is refused, and deleting
the selected one switches the selection automatically.

### Request header replay

`data/digen_request_header.json` is optional. When present, every header in it is sent
verbatim on both Digen calls (submit and task polling), on top of the live `Digen-Token`.
Use it to replay the exact browser header set (`Digen-Appversion`, `Digen-Platform`,
`Sec-Ch-Ua`, `User-Agent`, ...) if the API starts rejecting plain requests. Edits are picked
up without a restart. Two rules apply:

- `Digen-Token` in the file is ignored — the live value from `data/auth.json` always wins, so
  a captured copy can never go stale and break auth.
- Framing headers (`Content-Length`, `Accept-Encoding`, HTTP/2 `:method`/`:path`/`:scheme`/
  `:authority`) are stripped: node's fetch sizes and negotiates those itself. Blank values
  are sent as empty headers, per the HTTP spec.

## Environment

| Variable | Purpose |
| --- | --- |
| `DIGEN_TOKEN` | Seeds `auth.json` when it is empty |
| `OUTPUT_DIR` | Default download folder |
| `SOURCE_DIR` | Pre-fills the folder picker |
| `DIGEN_DATA_DIR` | Override where `data/` lives, used by the tests |
| `DIGEN_API_BASE` | Override the API host, used by the tests |
| `IMG402_API_URL` | Override the img402 endpoint, used by the tests |

Everything is editable in the UI too, except the session `code`, which is a constant in
`server/utils/config.ts`.

## Releasing an update

The packaged app updates itself from this repository's GitHub Releases. To publish a new version:

```bash
npm version 0.1.2 --no-git-tag-version   # any number higher than the current one
git add -A
git commit -m "v0.1.2"
git push
```

GitHub Actions (`.github/workflows/release.yml`) then builds, tests and publishes the release.
A push without a version change publishes nothing, and neither does a failing test.

Installed copies show a green **Update available** button. Pressing it downloads the new program,
restarts the app and reloads the page. `data/` and `output/` are never touched, and if the new
version does not start, the launcher goes back to the previous one.

For a first install, send `Digen-Render-<version>.zip` from the Releases page. Updates replace only
`app/`, the language files and `README.txt`, so a change to `packaging/launch.ps1` or to the bundled
Node needs a new ZIP.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Dev server |
| `npm run build` | Production build |
| `npm run release` | Build and package into `release/` |
| `npm test` | Unit tests plus queue, persistence and update integration tests (build first) |
| `npm run typecheck` | vue-tsc across app and server |

`npm test` runs 163 tests. `tests/update.test.ts` checks the in-app update against a local stand-in
for GitHub Releases. `tests/queue.test.ts` spawns `tests/stub-api.mjs` as a local stand-in
for both upstream APIs (img402 and Digen) and asserts the concurrency limit, slot refill, poll cadence, payload
shape, download path, per-job cancel/retry, and multi-provider uploads. `tests/persistence.test.ts` restarts the server and
checks that prompts, credentials, models, and settings all come back. `tests/prompts.test.ts`
covers duplicate-title renaming and editing, `tests/folderMount.test.ts` covers `status.json`
and proves a second render of the same folder performs zero uploads, and
`tests/mountStatus.test.ts` unit-tests the ledger itself. No credits are spent.