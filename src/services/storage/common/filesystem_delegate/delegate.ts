import fs, { IBrowserFileSystem } from '@/common/filesystem'

const FS_API = 'fs_api'
const fsFuncs = [
  'list',
  'readFile',
  'writeFile',
  'writeFileIfAbsent',
  'removeFile',
  'moveFile',
  'copyFile',
  'getDirectory',
  'getMetadata',
  'exists',
  'existsStat',
  'ensureDirectory',
  'rmdir',
  'rmdirR',
]

type Payload = {
  type: string;
  method: keyof IBrowserFileSystem;
  args: string;
}

type Response = {
  result: string;
  error: string;
}

export function getBrowserFileSystem(): IBrowserFileSystem {
  return fs ?? delegateBrowserFileSystemAPI()
}

// Chrome extension messaging uses JSON serialization; a raw Blob would turn
// into {}. Encode explicitly and reconstruct it only for write methods.
const BLOB_WIRE_TYPE = 'uivision-blob-v1'
async function encodeBlob (blob: any): Promise<any> {
  if (!(blob instanceof Blob)) throw new Error('browser filesystem write requires a Blob')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const chunks: string[] = []
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)))
  }
  return { type: BLOB_WIRE_TYPE, mime: blob.type, data: btoa(chunks.join('')) }
}
function decodeBlob (wire: any): Blob {
  if (!wire || wire.type !== BLOB_WIRE_TYPE || typeof wire.mime !== 'string' || typeof wire.data !== 'string' ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(wire.data)) {
    throw new Error('invalid browser filesystem Blob transport')
  }
  const decoded = atob(wire.data)
  const bytes = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
  return new Blob([bytes], { type: wire.mime })
}

export function delegateBrowserFileSystemAPI(): IBrowserFileSystem {
  return fsFuncs.reduce((api, funcName) => {
    api[funcName] = async (...args: any[]) => {
      const wireArgs = args.slice()
      if (funcName === 'writeFile' || funcName === 'writeFileIfAbsent') wireArgs[1] = await encodeBlob(args[1])
      return new Promise((resolve, reject) => {
        chrome.runtime.sendMessage(
          {
            type: FS_API,
            method: funcName,
            args: JSON.stringify(wireArgs)
          } as Payload,
          (response: Response) => {
            // no answer at all (the background side did not run the handler,
            // or the message channel died) used to throw inside this callback
            // and leave the promise pending; an error without text became
            // "failed: undefined" for the AI agent (OPEN-ISSUES 44.2)
            if (!response) {
              const why = (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'no answer from the background filesystem handler'
              return reject(new Error(`browser file storage: ${why}`))
            }
            if (response.error && response.error.length > 0) {
              return reject(new Error(response.error))
            }

            if (response.result === "undefined") {
              return resolve(undefined)
            }

            try {
              resolve(JSON.parse(response.result))
            } catch (e) {
              reject(e)
            }
          }
        )
      })
    }
    return api
  }, {} as any) as IBrowserFileSystem
}

export function handleDelegatedBrowserFileSystemAPI(): void {
  chrome.runtime.onMessage.addListener((message: Payload, sender, sendResponse: (response: Response) => void) => {
    if (message?.type != FS_API) {
      return
    }

    if (!fs) {
      sendResponse({
        result: "",
        error: "fs is not available on handler side",
      })
      return true
    }

    const method: keyof IBrowserFileSystem = message.method

    if (!fsFuncs.includes(method)) {
      sendResponse({
        result: "",
        error: `unknown fs method: ${method}`,
      })
      return true
    }

    let args: any[]

    try {
      args = JSON.parse(message.args)
      if (!Array.isArray(args)) throw new Error('invalid filesystem arguments')
      if (method === 'writeFile' || method === 'writeFileIfAbsent') args[1] = decodeBlob(args[1])
    } catch (e) {
      sendResponse({
        result: "",
        error: (e as Error).message
      })
      return true
    }

    const fn = fs[method] as Function

    fn(...args).then(
      (data: any) => {
        sendResponse({
          result: data === undefined ? "undefined" : JSON.stringify(data),
          error: "",
        })
      },
      (e: any) => {
        // the idb.filesystem.js polyfill (Firefox) rejects with plain
        // strings and bare DOMExceptions too — never send an empty reason
        const reason = (e && e.message) || (e ? String(e) : '') || `browser file storage: ${method} failed without an error message`
        sendResponse({
          result: "",
          error: reason
        })
      }
    )

    return true
  })
}
