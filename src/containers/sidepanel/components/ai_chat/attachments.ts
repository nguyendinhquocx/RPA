import { ConversationAttachment } from './ai_conversation'

// Attachments ingest pipeline (SPEC-2026-12-05) — the ONE place every ingress
// route (picker / drag-drop / paste / MCP image_data) funnels files through:
// extension allowlist + magic-byte sniff + decode-check + caps + image
// resize. Async work keeps its slot via `seq` — a slow decode can never
// reorder the attachment chips.

// Caps — each violation rejects just ITS file; valid siblings stay attached.
export const ATTACH_MAX_FILES = 10
export const ATTACH_MAX_TEXT_BYTES = 200 * 1024
export const ATTACH_MAX_TOTAL_TEXT_BYTES = 500 * 1024
export const ATTACH_MAX_IMAGE_BYTES = 8 * 1024 * 1024
// decoded pixel cap (40MP) — a 20000x3000 panorama decodes to ~240MB RAM;
// reject it before Image.decode() allocates
export const ATTACH_MAX_DECODED_PIXELS = 40 * 1024 * 1024
// image resize targets (assumptions in the spec): max side 1024 by PIXELS
const IMAGE_MAX_SIDE = 1024
const IMAGE_JPEG_QUALITY = 0.85
// an original PNG is only kept byte-for-byte when it is already small AND
// within the pixel budget; everything else is re-encoded
const PNG_KEEP_MAX_BYTES = 300 * 1024

// picker allowlist — no .exe, no arbitrary binaries
export const ATTACH_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.txt,.md,.json,.csv,.log,.js,.yaml,.yml,.xml,.html'

const TEXT_EXTENSIONS = ['.txt', '.md', '.json', '.csv', '.log', '.js', '.yaml', '.yml', '.xml', '.html']
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif']

// Magic-byte sniff — the ONLY image-type authority. Extensions and the
// File.type hint are advisory (Explorer drops carry an empty MIME; a renamed
// .exe cannot fake PNG magic).
export const sniffImageMime = (bytes: Uint8Array): string | null => {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && // RIFF
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50 // WEBP @ 8
  ) return 'image/webp'
  return null
}

export const bytesToDataUrl = (bytes: Uint8Array, mime: string): string => {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)) as any)
  }
  return `data:${mime};base64,${btoa(bin)}`
}

const abortError = (): Error => Object.assign(new Error('attachment processing cancelled'), { name: 'AbortError' })

const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal && signal.aborted) throw abortError()
}

// File.arrayBuffer() cannot be cancelled. FileReader.abort() lets chip removal
// release a pending file read instead of merely ignoring its eventual result.
const readBlobAsArrayBuffer = (blob: Blob, signal?: AbortSignal): Promise<ArrayBuffer> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (signal) signal.removeEventListener('abort', onAbort)
      reader.onload = null
      reader.onerror = null
      reader.onabort = null
      fn()
    }
    const onAbort = () => {
      try { reader.abort() } catch (e) { /* not started yet */ }
      finish(() => reject(abortError()))
    }
    if (signal && signal.aborted) return reject(abortError())
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    reader.onload = () => {
      const result = reader.result
      if (result instanceof ArrayBuffer) finish(() => resolve(result))
      else finish(() => reject(new Error('file read returned no bytes')))
    }
    reader.onerror = () => finish(() => reject(reader.error || new Error('file read failed')))
    reader.onabort = () => finish(() => reject(abortError()))
    reader.readAsArrayBuffer(blob)
  })

const loadImage = (dataUrl: string, signal?: AbortSignal): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image()
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (signal) signal.removeEventListener('abort', onAbort)
      img.onload = null
      img.onerror = null
      fn()
    }
    const onAbort = () => {
      img.src = '' // abort a pending dataURL decode/load where the browser permits
      finish(() => reject(abortError()))
    }
    if (signal && signal.aborted) return reject(abortError())
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    img.onload = () => finish(() => resolve(img))
    img.onerror = () => finish(() => reject(new Error('decode failed')))
    img.src = dataUrl
  })

// Decode a data URL: confirms it is a REALLY decodable image and reports the
// decoded pixel size (the caps are pixel-based, not byte-based).
export const decodeImageDataUrl = async (dataUrl: string, signal?: AbortSignal): Promise<{ width: number; height: number }> => {
  const img = await loadImage(dataUrl, signal)
  return { width: img.naturalWidth, height: img.naturalHeight }
}

const fileExtension = (name: string): string => {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i).toLowerCase() : ''
}

// Router decision: image vs text vs unsupported. MIME hint wins nothing over
// sniffed bytes for images; for TEXT, a matching extension admits the file
// even when the MIME is empty (Explorer drag) or generic (application/octet-
// stream). MIME/extension conflict → sniff decides for images, extension for
// text — exactly the spec's rule.
export const classifyAttachment = (name: string, bytes: Uint8Array, mimeHint: string): 'image' | 'text' | null => {
  const sniffed = sniffImageMime(bytes)
  if (sniffed) return 'image'
  const ext = fileExtension(name)
  if (TEXT_EXTENSIONS.includes(ext)) return 'text'
  // a known image extension whose bytes are NOT a known image → unsupported
  // (prevents shipping garbage to the model as an image part)
  if (IMAGE_EXTENSIONS.includes(ext) || ext) return null
  // Clipboard File items can be nameless; accept text MIME only in that case.
  // A named, non-allowlisted extension (e.g. evil.exe + text/plain) is refused.
  if (mimeHint && /^text\//i.test(mimeHint) && bytes.length) {
    // MIME says text and the extension list is exhausted — still only accept
    // when it decodes as UTF-8 without control chars beyond tabs/newlines
    const sample = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 512))
    // eslint-disable-next-line no-control-regex
    if (!/[\u0000-\u0008\u000e-\u001f]/.test(sample)) return 'text'
  }
  return null
}

// paste-20261206-143012-a3f.png — timestamp + 3 hex chars, extension from the
// sniffed OUTPUT format (what the model actually receives)
export const pasteAttachmentName = (ext: string): string => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const ts = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  const hex = Math.floor(Math.random() * 0x1000).toString(16).padStart(3, '0')
  return `paste-${ts}-${hex}${ext}`
}

const extFromMime = (mime: string): string => {
  switch (mime) {
    case 'image/png': return '.png'
    case 'image/jpeg': return '.jpg'
    case 'image/gif': return '.gif'
    case 'image/webp': return '.webp'
    default: return '.png'
  }
}

export const formatSize = (bytes?: number): string => {
  if (bytes == null || !isFinite(bytes)) return ''
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

// Resize an image data URL into its final wire form:
//  - PNG ≤300KB AND ≤1024px → byte-for-byte original (the only keep path)
//  - everything else → canvas re-encode as JPEG 0.85, alpha flattened on
//    white; an animated GIF decodes to its first (static) frame here
// The returned mime decides the part's media_type AND the paste naming —
// what lands in the transcript is exactly what the model receives.
const finalizeImageDataUrl = async (dataUrl: string, bytes: number, signal?: AbortSignal): Promise<{ dataUrl: string; width: number; height: number }> => {
  const dims = await decodeImageDataUrl(dataUrl, signal)
  throwIfAborted(signal)
  if (dims.width * dims.height > ATTACH_MAX_DECODED_PIXELS) {
    throw Object.assign(new Error('decoded too large'), { code: 'imageTooLarge' as const })
  }
  const maxSide = Math.max(dims.width, dims.height)
  const isPng = /^data:image\/png[;,]/i.test(dataUrl)
  if (isPng && bytes <= PNG_KEEP_MAX_BYTES && maxSide <= IMAGE_MAX_SIDE) {
    return { dataUrl, width: dims.width, height: dims.height }
  }

  const scale = maxSide > IMAGE_MAX_SIDE ? IMAGE_MAX_SIDE / maxSide : 1
  const w = Math.max(1, Math.round(dims.width * scale))
  const h = Math.max(1, Math.round(dims.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Object.assign(new Error('canvas unavailable'), { code: 'imageRead' as const })
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, w, h)
  const img = await loadImage(dataUrl, signal)
  throwIfAborted(signal)
  ctx.drawImage(img, 0, 0, w, h)
  const out = canvas.toDataURL('image/jpeg', IMAGE_JPEG_QUALITY)
  return { dataUrl: out, width: w, height: h }
}

export type IngestOutcome =
  | { ok: true; attachment: ConversationAttachment }
  | { ok: false; errorKey: 'imageTooLarge' | 'imageRead' | 'textTooLarge' | 'textRead' | 'unsupported'; name: string }

// Process ONE picked/dropped/pasted file into a ready attachment (or a typed
// rejection). Runs fully async — the caller attaches a `pending` chip first
// and swaps it with this result, preserving `seq` regardless of completion
// order.
export const ingestFile = async (file: File, seq: number, signal?: AbortSignal): Promise<IngestOutcome> => {
  const id = `att_${Date.now().toString(36)}_${Math.floor(Math.random() * 0xffffff).toString(36)}`
  const name = file.name || ''
  let kind: 'image' | 'text' | null = null
  try {
    throwIfAborted(signal)
    // Read only a tiny prefix to classify image magic before allocating the
    // whole file. Then enforce the per-kind cap using File.size first.
    const sample = new Uint8Array(await readBlobAsArrayBuffer(file.slice(0, 12), signal))
    kind = classifyAttachment(name, sample, (file as any).type || '')
    if (!kind) return { ok: false, errorKey: 'unsupported', name }

    const cap = kind === 'image' ? ATTACH_MAX_IMAGE_BYTES : ATTACH_MAX_TEXT_BYTES
    if (file.size > cap) {
      return { ok: false, errorKey: kind === 'image' ? 'imageTooLarge' : 'textTooLarge', name }
    }

    const bytes = new Uint8Array(await readBlobAsArrayBuffer(file, signal))
    throwIfAborted(signal)
    // Reclassify with the full content sample too (notably nameless text MIME
    // clipboard files) so a later binary/control byte cannot bypass routing.
    if (classifyAttachment(name, bytes, (file as any).type || '') !== kind) {
      return { ok: false, errorKey: 'unsupported', name }
    }
    // File.size is the preflight; actual bytesRead remain authoritative.
    if (bytes.length > cap) {
      return { ok: false, errorKey: kind === 'image' ? 'imageTooLarge' : 'textTooLarge', name }
    }

    if (kind === 'image') {
      const sniffed = sniffImageMime(bytes)
      if (!sniffed) return { ok: false, errorKey: 'unsupported', name }
      const final = await finalizeImageDataUrl(bytesToDataUrl(bytes, sniffed), bytes.length, signal)
      throwIfAborted(signal)
      return {
        ok: true,
        attachment: {
          id,
          seq,
          kind: 'image',
          name: name || pasteAttachmentName(extFromMime((/^data:([^;,]+)/i.exec(final.dataUrl) || [])[1] || 'image/png')),
          size: bytes.length,
          status: 'ready',
          dataUrl: final.dataUrl,
          width: final.width,
          height: final.height
        }
      }
    }

    const content = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    return {
      ok: true,
      attachment: {
        id,
        seq,
        kind: 'file',
        name: name || pasteAttachmentName('.txt'),
        size: bytes.length,
        status: 'ready',
        content
      }
    }
  } catch (e: any) {
    if (e && e.name === 'AbortError') throw e
    if (kind === 'image') return { ok: false, errorKey: 'imageRead', name }
    if (kind === 'text') return { ok: false, errorKey: 'textRead', name }
    return { ok: false, errorKey: 'unsupported', name }
  }
}

// MCP bridge path: image_data is a dataURL (≤2.5MiB decoded bytes enforced by
// the bridge); validate scheme + decode + dims here before it becomes a chip.
export const ingestDataUrlImage = async (dataUrl: string, seq: number, name?: string): Promise<IngestOutcome> => {
  const id = `att_${Date.now().toString(36)}_${Math.floor(Math.random() * 0xffffff).toString(36)}`
  const fallbackName = name || 'image'
  if (!/^data:image\//i.test(dataUrl)) return { ok: false, errorKey: 'unsupported', name: fallbackName }
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
  // padding-aware decoded count (see mcp_bridge — same cap)
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  const decodedBytes = Math.floor(b64.length / 4) * 3 - padding
  if (decodedBytes > 2.5 * 1024 * 1024) {
    return { ok: false, errorKey: 'imageTooLarge', name: fallbackName }
  }
  try {
    const final = await finalizeImageDataUrl(dataUrl, decodedBytes)
    const ext = extFromMime((/^data:([^;,]+)/i.exec(final.dataUrl) || [])[1] || 'image/png')
    return {
      ok: true,
      attachment: {
        id,
        seq,
        kind: 'image',
        name: name || `mcp-image${ext}`,
        size: decodedBytes,
        status: 'ready',
        dataUrl: final.dataUrl,
        width: final.width,
        height: final.height
      }
    }
  } catch (e: any) {
    if (e && e.code === 'imageTooLarge') return { ok: false, errorKey: 'imageTooLarge', name: fallbackName }
    return { ok: false, errorKey: 'imageRead', name: fallbackName }
  }
}
