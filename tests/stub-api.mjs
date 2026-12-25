/**
 * Local stub of the Digen + catbox APIs, used to verify queue behaviour
 * (concurrency 2, slot refill, polling cadence) without spending credits.
 *
 * Run: node tests/stub-api.mjs [port]
 */
import { createServer } from 'node:http'

const port = Number(process.argv[2] || 8787)

const jobs = new Map()
let nextId = 1
let digenUploads = 0
const inflight = { current: 0, peak: 0 }
const timeline = []
/** Count of catbox uploads, so tests can prove a ledger prevented a re-upload. */
let uploads = 0

/** Render time is derived from the file name so tests can control ordering. */
function renderSecondsFor(url) {
  if (/slow/.test(url)) return 6
  if (/medium/.test(url)) return 3
  return 1
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  let body = ''
  for await (const chunk of req) body += chunk

  const send = (status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(payload))
  }

  if (url.pathname === '/__stats') {
    return send(200, { inflight, timeline, jobs: jobs.size, uploads })
  }

  if (url.pathname === '/__reset') {
    jobs.clear()
    digenUploads = 0
    inflight.current = 0
    inflight.peak = 0
    timeline.length = 0
    uploads = 0
    return send(200, { ok: true })
  }

  if (url.pathname === '/v1/tools/upload') {
    // Simulate Digen's image-upload response. Accept multipart body, parse manually.
    const boundary = req.headers['content-type']?.match(/boundary=(.+)/)?.[1]
    let imageUrl = 'https://cdn.digen.ai/uploads/dogen-img-' + (digenUploads + 1) + '.png'
    if (!boundary && typeof body === 'string' && body.includes('filename="')) {
      // Minimal parsing for tests that send multipart form data.
      const name = (body.match(/filename="([^"]+)"/) || [])[1] || `upload-${Date.now()}`
      digenUploads += 1
      timeline.push({ at: Date.now(), event: 'upload', id: name, count: digenUploads })
      // Response shape matches the real API; we return a public URL so tests don't hit the live service.
    }
    send(200, {
      data: {
        imageUrl,
        imageUrlV1: `${imageUrl}?v=${Date.now()}`,
        showImageUrlV1: `${imageUrl}?sig=${Date.now()}`,
        width: 480,
        height: 217,
      },
      errCode: 0,
      errMsg: 'success',
    })
    return
  }

  if (url.pathname === '/catbox/user/api.php') {
    // catbox replies with a bare URL in the body, not JSON.
    const filename = (body.match(/filename="([^"]+)"/) || [])[1] || 'unknown'
    uploads += 1
    timeline.push({ at: Date.now(), event: 'upload', id: filename, count: uploads })
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end(`https://files.catbox.moe/${encodeURIComponent(filename)}\n`)
    return
  }

  if (url.pathname === '/img402/api/free') {
    // img402 replies with JSON, the direct link under url. The returned URL
    // keeps the uploaded file name so tests can pattern-match it (the queue's
    // "slow render" stub reads that name to decide how long the render takes).
    const filename = (body.match(/filename="([^"]+)"/) || [])[1] || 'unknown'
    uploads += 1
    timeline.push({ at: Date.now(), event: 'upload', id: filename, count: uploads })
    send(200, {
      url: `https://i.img402.dev/${filename}`,
      id: `img402-${uploads}`,
      contentType: 'image/png',
      sizeBytes: 128,
      expiresAt: null,
    })
    return
  }

  if (url.pathname === '/v1/lyart/image-models') {
    return send(200, {
      code: 0,
      data: [
        {
          value: 'stub-model-a',
          label: 'Stub Model A',
          description_en: 'first stub model',
          ultra: false,
          tags: [{ name: 'NEW' }],
        },
        {
          value: 'stub-model-b',
          label: 'Stub Model B',
          description: 'second stub model (en fallback)',
          ultra: true,
          tags: [],
        },
      ],
    })
  }

  if (url.pathname === '/v2/tools/text_to_image') {
    let payload = {}
    try {
      payload = JSON.parse(body || '{}')
    } catch {
      return send(400, { errCode: 1, errMsg: 'bad json' })
    }

    const seenHeaders = req.headers['digen-token']
    if (!seenHeaders) return send(401, { errCode: 401, errMsg: 'missing Digen-Token' })

    timeline.push({
      at: Date.now(),
      event: 'submit-headers',
      id: `headers-${nextId}`,
      digenAppversion: req.headers['digen-appversion'] ?? null,
      digenPlatform: req.headers['digen-platform'] ?? null,
      userAgent: req.headers['user-agent'] ?? null,
      origin: req.headers['origin'] ?? null,
      contentType: req.headers['content-type'] ?? null,
      acceptEncoding: req.headers['accept-encoding'] ?? null,
      contentLength: req.headers['content-length'] ?? null,
      cookie: req.headers['cookie'] ?? null,
    })

    const imageUrl = payload.reference_images?.[0]?.image_url || ''

    // Test hook: an upscale submit whose source name contains 'upfail' is
    // rejected, so tests can exercise the fallback-to-original path.
    if (payload.model === 'image-upscale' && /upfail/.test(imageUrl)) {
      return send(500, { errCode: 500, errMsg: 'stub upscale failure' })
    }

    const id = `job-${nextId++}`
    jobs.set(id, {
      createdAt: Date.now(),
      seconds: renderSecondsFor(imageUrl),
      payload,
    })

    timeline.push({
      at: Date.now(),
      event: 'submit',
      id,
      imageUrl,
      width: payload.width,
      height: payload.height,
      image_size: payload.image_size,
      model: payload.model,
      code: payload.code,
      strength: payload.strength,
      batch_size: payload.batch_size,
      lora_id: payload.lora_id,
      resolution_model: payload.resolution_model ?? null,
      upscale_model: payload.upscale_model ?? null,
      prompt: payload.prompt ?? null,
      hasReferences: Array.isArray(payload.reference_images),
    })

    return send(200, {
      data: { id, itemId: `${id}-item` },
      errCode: 0,
      errMsg: 'success',
      sessionId: 'stub-session',
    })
  }

  if (url.pathname === '/v6/video/get_task_v2') {
    let payload = {}
    try {
      payload = JSON.parse(body || '{}')
    } catch {
      return send(400, { errCode: 1, errMsg: 'bad json' })
    }

    const id = payload.jobID
    const job = jobs.get(id)
    if (!job) return send(200, { data: null, errCode: 404, errMsg: 'unknown job' })

    const elapsed = (Date.now() - job.createdAt) / 1000
    inflight.current = [...jobs.values()].filter(
      (item) => Date.now() - item.createdAt < item.seconds * 1000,
    ).length
    if (inflight.current > inflight.peak) inflight.peak = inflight.current

    timeline.push({ at: Date.now(), event: 'poll', id, elapsed: Number(elapsed.toFixed(2)) })

    if (elapsed < job.seconds) {
      return send(200, {
        data: { status: 1, isPro: false, isMark: false, resource_urls: [{}] },
        errCode: 0,
        errMsg: 'success',
      })
    }

    timeline.push({ at: Date.now(), event: 'done', id })

    // A batch_size render yields one resource_urls entry per generated image,
    // so the queue has something real to save per image.
    const batch = Math.max(1, Number(job.payload?.batch_size) || 1)
    const resource_urls = []
    for (let i = 0; i < batch; i++) {
      const suffix = batch > 1 ? `_${i + 1}` : ''
      resource_urls.push({
        thumbnail: `http://localhost:${port}/__img/${id}_thumb${suffix}.bin`,
        image: `http://localhost:${port}/__img/${id}${suffix}.bin`,
        imgV1: `http://localhost:${port}/__img/${id}_v1${suffix}.bin`,
        thumbnailV1: `http://localhost:${port}/__img/${id}_thumb_v1${suffix}.bin`,
      })
    }

    // A .bin URL so the result is written to a distinct file per job.
    return send(200, {
      data: {
        status: 2,
        isPro: false,
        isMark: false,
        resource_urls,
      },
      errCode: 0,
      errMsg: 'success',
    })
  }

  if (url.pathname.startsWith('/__img/')) {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
    res.end(Buffer.alloc(2048, 7))
    return
  }

  send(404, { errCode: 404, errMsg: 'not found' })
})

server.listen(port, () => {
  console.log(`stub api on http://localhost:${port}`)
})