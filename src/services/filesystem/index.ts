import { MethodTypeInvocationNames } from './constants'
import { KantuFileAccess } from './kantu-file-access'
import { NativeMessagingHost } from '../native_host'
import { XMODULE2_HOST_NAME } from '../xmodules2/native'
import { singletonGetter, snakeToCamel, until } from '@/common/ts_utils'
import log from '@/common/log'
import path from '@/common/lib/path'
import { utf8 } from '@/common/utf8'
import { base64 } from '@/common/base64'
import { blobToDataURL } from '@/common/utils'
import semver from 'semver'
import config from '@/config'
import { nativeGateway } from '../storage/fresh/runtime'

// Primitive FS methods routed through the NativeFsGateway (storage-state /
// resource-state locks + pending-marker protocol). Composite helpers
// (getEntries, ensureDir, readBigFile, compat reads) call these primitives,
// so each underlying host op is gated exactly once. Non-FS methods
// (get_version, get_special_folder_path, get_max_file_range, run_process)
// stay direct: they never touch macro files and must keep working while an
// XFile marker is pending.
const GATEWAY_READ_METHODS = new Set([
  'get_file_system_entries', 'get_directories', 'get_files', 'get_file_system_entry_info',
  'directory_exists', 'file_exists', 'read_all_text', 'read_all_bytes', 'get_file_size', 'read_file_range'
])
const GATEWAY_WRITE_METHODS = new Set([
  'create_directory', 'remove_directory', 'copy_file', 'move_file', 'delete_file',
  'write_all_text', 'append_all_text', 'write_all_bytes', 'append_all_bytes'
])

export type PromiseFunc           = (...args: any[]) => Promise<any>
export type DumbPromiseFunc<T>    = () => Promise<T>
export type PathPromiseFunc<T>    = (params: { path: string }) => Promise<T>
export type ListPromiseFunc<T>    = (params: { path: string, extensions: string[], brief?: boolean }) => Promise<T>
export type WritePromiseFunc<T>   = (params: { path: string, content: any }) => Promise<T>
export type RangePromiseFunc<T>   = (params: { path: string, rangeStart: number }) => Promise<T>
export type CopyPromiseFunc<T>    = (params: { sourcePath: string, targetPath: string }) => Promise<T>
export type SpecialFolderPromiseFunc = (params: { folder: SpecialFolder }) => Promise<string>
export type APIGroup              = Record<string, PromiseFunc>

export enum SpecialFolder {
  UserProfile,
  UserDesktop
}

export type FileSystemEntry = {
  name: string;
  isDirectory: boolean;
}

export type FileSystemEntryInfo = {
  isDirectory: boolean;
  lastWriteTime: number; // Unix Epoch in milliseconds
  length: number;
}

export type FileSystemEntryWithInfo = FileSystemEntry & FileSystemEntryInfo

export type FileRangeBuffer = {
  rangeStart: number;
  rangeEnd: number;
  buffer: string;
}

export type ProcessStartInfo = {
  fileName: string;
  arguments: string;
  waitForExit: boolean;
}

export type ProcessExitInfo = {
  exitCode: number | null;
}

export type InvocationResult<T> = {
  errorCode: KantuFileAccess.ErrorCode;
  content:   T;
}

export type RunProcessOptions = {
  fileName:    string;
  arguments:   string;
  waitForExit: boolean;
}

export interface NativeFileAPI {
  getVersion:             DumbPromiseFunc<string>;
  getFileSystemEntries:   ListPromiseFunc<{ entries: string[]; errorCode: KantuFileAccess.ErrorCode }>;
  getDirectories:         PathPromiseFunc<any[]>;
  getFiles:               PathPromiseFunc<any[]>;
  getFileSystemEntryInfo: PathPromiseFunc<FileSystemEntryInfo>;
  getSpecialFolderPath:   SpecialFolderPromiseFunc;
  directoryExists:        PathPromiseFunc<boolean>;
  fileExists:             PathPromiseFunc<boolean>;
  createDirectory:        PathPromiseFunc<boolean>;
  removeDirectory:        PathPromiseFunc<boolean>;
  copyFile:               CopyPromiseFunc<boolean>;
  moveFile:               CopyPromiseFunc<boolean>;
  deleteFile:             PathPromiseFunc<boolean>;
  readAllText:            PathPromiseFunc<InvocationResult<string>>;
  readAllTextCompat:      PathPromiseFunc<InvocationResult<string>>;
  writeAllText:           WritePromiseFunc<boolean>;
  appendAllText:          WritePromiseFunc<boolean>;
  readAllBytes:           PathPromiseFunc<InvocationResult<string>>;
  readAllBytesCompat:     PathPromiseFunc<InvocationResult<string>>;
  writeAllBytes:          WritePromiseFunc<boolean>;
  appendAllBytes:         WritePromiseFunc<boolean>;
  getFileSize:            PathPromiseFunc<number>;
  readFileRange:          RangePromiseFunc<FileRangeBuffer>;
  reconnect:              () => Promise<NativeFileAPI>;
  getEntries:             ListPromiseFunc<{ entries: FileSystemEntryWithInfo[]; errorCode: KantuFileAccess.ErrorCode }>;
  ensureDir:              PathPromiseFunc<boolean>;
  readBigFile:            PathPromiseFunc<Uint8Array>;
  isReadBigFileSupported: () => Promise<boolean>;
  runProcess:             (params: RunProcessOptions) => Promise<ProcessExitInfo>;
}

const makeFileAPI = (nativeHost: NativeMessagingHost): NativeFileAPI => {
  let pReady          = nativeHost.connectAsync().catch(e => {
    log.warn('pReady - error', e)
    throw e
  })
  let pendingRequestCount = 0
  const api: APIGroup =  MethodTypeInvocationNames.reduce((prev: APIGroup, method: string) => {
    const camel = snakeToCamel(method)

    if (prev[camel]) {
      return prev
    }

    prev[camel] = (() => {
      const fn = (params: any) => pReady.then(() => {
        pendingRequestCount += 1
        const run = () => nativeHost.invokeAsync(method, params)
        const gated = GATEWAY_READ_METHODS.has(method)
          ? nativeGateway.read(method, params, run)
          : GATEWAY_WRITE_METHODS.has(method)
            ? nativeGateway.write(method, params, run)
            : run()
        return gated.then(
          (data) => {
            pendingRequestCount -= 1
            return data
          },
          e => {
            pendingRequestCount -= 1
            // No global auto-reconnect: one failed op must not disconnect
            // other in-flight requests. Reconnect is explicit (callers
            // decide when the connection itself is dead).
            throw e
          }
        )
      })

      return fn
    })()

    return prev
  }, <APIGroup>{
    reconnect: () => {
      return until('pendingRequestCount === 0', () => {
        return {
          pass: pendingRequestCount === 0,
          result: true
        }
      })
      .then(() => {
        log(`FileSystem - reconnect`, new Error().stack)
        nativeHost.disconnect()
        pReady = nativeHost.connectAsync()
        return pReady.then(() => api)
      })
    },
    getEntries: (params: { path: string, extensions: string[], brief?: boolean; }): Promise<{ entries: FileSystemEntryWithInfo[], errorCode: KantuFileAccess.ErrorCode }> => {
      const typeSafeAPI: NativeFileAPI = <NativeFileAPI>(<any>api)

      return typeSafeAPI.getFileSystemEntries(params)
      .then(res => {
        const { errorCode, entries } = res

        if (params.brief) {
          return Promise.resolve({
            errorCode,
            entries: entries.map((name: string) => ({
              name,
              length: 0,
              isDirectory: false,
              lastWriteTime: 0
            }))
          })
        }

        return Promise.all(
          entries.map((name: string) => {
            const entryPath = path.join(params.path, name)

            return typeSafeAPI.getFileSystemEntryInfo({ path: entryPath })
            .then(info => ({
              name,
              length:         info.length,
              isDirectory:    info.isDirectory,
              lastWriteTime:  info.lastWriteTime
            }))
          })
        )
        .then(entryInfos => ({
          errorCode,
          entries: entryInfos
        }))
      })
    },
    ensureDir: (params: { path: string }): Promise<boolean> => {
      const typeSafeAPI: NativeFileAPI = <NativeFileAPI>(<any>api)

      return typeSafeAPI.directoryExists({
        path: params.path
      })
      .then(exists => {
        if (exists) return true

        return typeSafeAPI.ensureDir({ path: path.dirname(params.path) })
        .then(done => {
          if (!done)  return false
          return typeSafeAPI.createDirectory({ path: params.path })
        })
      })
      .catch(e => false)
    },
    readBigFile: (params: { path: string }): Promise<Uint8Array> => {
      const typeSafeAPI= api as any as NativeFileAPI

      return typeSafeAPI.getFileSize(params)
      .then((fileSize: number) => {
        if (fileSize === 0) {
          return new Uint8Array(0)
        }

        const content = [] as number[]
        const go = (pos: number): Promise<Uint8Array> => {
          return typeSafeAPI.readFileRange({
            path: params.path,
            rangeStart: pos
          })
          .then(result => {
            const data = base64.decode(result.buffer)

            if (data) {
              for (let i = 0; i < data.length; i++) {
                content.push(data[i])
              }
            }

            if (result.rangeEnd <= pos || result.rangeEnd >= fileSize) {
              return new Uint8Array(content)
            }

            return go(result.rangeEnd)
          })
        }

        return go(0)
      })
    },
    isReadBigFileSupported: (): Promise<boolean> => {
      const typeSafeAPI= api as any as NativeFileAPI

      return typeSafeAPI.getVersion()
      .then(version => {
        return !semver.lt(version, config.xfile.minVersionToReadBigFile)
      })
    },
    readAllTextCompat: (params: { path: string }): Promise<InvocationResult<string>> => {
      const typeSafeAPI= api as any as NativeFileAPI

      return typeSafeAPI.isReadBigFileSupported()
      .then(supported => {
        if (!supported) {
          return typeSafeAPI.readAllText(params)
        }

        return typeSafeAPI.readBigFile(params)
        .then(content => {
          const text = utf8.decode(content)

          return {
            errorCode: 0,
            content:   text
          }
        })
      })
    },
    readAllBytesCompat: (params: { path: string }): Promise<InvocationResult<string>> => {
      const typeSafeAPI= api as any as NativeFileAPI

      return typeSafeAPI.isReadBigFileSupported()
      .then(supported => {
        if (!supported) {
          return typeSafeAPI.readAllBytes(params)
        }

        return typeSafeAPI.readBigFile(params)
        .then(content => {
          return blobToDataURL(new Blob([content]))
          .then(dataUrl => ({
            errorCode: 0,
            content:   dataUrl
          }))
        })
      })
    },
  })

  return <NativeFileAPI>(<any>api)
}

// ALL file access — hard-drive mode included — goes to the xmodule2 host,
// the only native backend since 10.0.151. The root/home directory lives in
// extension storage (XModule config).
export const getNativeFileSystemAPI = singletonGetter(() => makeFileAPI(new NativeMessagingHost(XMODULE2_HOST_NAME)))
