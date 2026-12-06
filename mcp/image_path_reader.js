'use strict'

const fs = require('fs')
const path = require('path')

const IMAGE_EXTENSIONS_OK = ['.png', '.jpg', '.jpeg', '.webp', '.gif']
// 2.5 MiB = 2,621,440 bytes INCLUSIVE cap on the file's bytes.
const IMAGE_MAX_BYTES = 2.5 * 1024 * 1024

const sniffImageMimeNode = (b) => {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif'
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  return null
}

const readImageFileAsDataUrl = async (p, options = {}) => {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('image_path must be an absolute path')
  const fileSystem = options.fileSystem || fs.promises
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes >= 0 ? options.maxBytes : IMAGE_MAX_BYTES
  const ext = path.extname(p).toLowerCase()
  if (!IMAGE_EXTENSIONS_OK.includes(ext)) throw new Error('unsupported extension — send_chat image_path needs .png, .jpg, .jpeg, .webp or .gif')

  let st
  try {
    st = await fileSystem.stat(p)
  } catch (e) {
    if (e && e.code === 'ENOENT') throw new Error('the file does not exist')
    if (e && e.code === 'EACCES') throw new Error('the file is not readable (permissions)')
    if (e && e.code === 'EISDIR') throw new Error('the path is a directory, not an image file')
    throw new Error('the file cannot be accessed')
  }
  if (!st.isFile()) throw new Error('the path is not a regular image file')
  if (st.size > maxBytes) throw new Error('the image exceeds the 2.5 MiB decoded-bytes limit (2,621,440 bytes) — resize it and retry')

  let handle
  try {
    const flags = fs.constants.O_RDONLY | (typeof fs.constants.O_NONBLOCK === 'number' ? fs.constants.O_NONBLOCK : 0)
    handle = await fileSystem.open(p, flags)
  } catch (e) {
    if (e && e.code === 'EACCES') throw new Error('the file is not readable (permissions)')
    if (e && e.code === 'EISDIR') throw new Error('the path is a directory, not an image file')
    throw new Error('the file cannot be opened for reading')
  }

  try {
    // fstat the opened handle (not the earlier path) and reject special files.
    if (!(await handle.stat()).isFile()) throw new Error('the path is not a regular image file')
    // One fixed buffer: cap+1 is the exact maximum read/retained payload.
    const buffer = Buffer.alloc(maxBytes + 1)
    let total = 0
    while (total < maxBytes + 1) {
      const length = Math.min(256 * 1024, maxBytes + 1 - total)
      const { bytesRead } = await handle.read(buffer, total, length, null)
      if (bytesRead === 0) break // EOF — short reads loop until then
      total += bytesRead
      if (total > maxBytes) throw new Error('the image exceeds the 2.5 MiB decoded-bytes limit (2,621,440 bytes) — resize it and retry')
    }

    const data = buffer.subarray(0, total)
    const mime = sniffImageMimeNode(data)
    if (!mime) throw new Error('the file is not a recognizable image (PNG/JPEG/GIF/WebP magic bytes missing)')
    const extMime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }[ext]
    if (mime !== extMime) throw new Error(`the file's real format (${mime.replace('image/', '').toUpperCase()}) does not match its ${ext} extension`)
    return `data:${mime};base64,${data.toString('base64')}`
  } finally {
    await handle.close().catch(() => {})
  }
}

module.exports = { IMAGE_EXTENSIONS_OK, IMAGE_MAX_BYTES, sniffImageMimeNode, readImageFileAsDataUrl }
