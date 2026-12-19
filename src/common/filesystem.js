// idb.filesystem.js is required for Firefox because it doesn't support `requestFileSystem` and `webkitRequestFileSystem`
import 'idb.filesystem.js'

const fs = (function () {
  const requestFileSystem = self.requestFileSystem || self.webkitRequestFileSystem

  if (!requestFileSystem) {
    console.warn('requestFileSystem not supported')
    return undefined
  }

  const dumbSize  = 1024 * 1024
  const maxSize   = 5 * 1024 * 1024
  const getFS = (size) => {
    size = size || maxSize

    return new Promise((resolve, reject) => {
      requestFileSystem(window.TEMPORARY, size, resolve, reject)
    })
  }

  const getDirectory = (dir, shouldCreate, fs) => {
    const parts   = (Array.isArray(dir) ? dir : dir.split('/')).filter(p => p && p.length)
    const getDir  = (parts, directoryEntry) => {
      if (!parts || !parts.length)  return Promise.resolve(directoryEntry)

      return new Promise((resolve, reject) => {
        directoryEntry.getDirectory(
          parts[0],
          { create: !!shouldCreate },
          (dirEntry) => resolve(dirEntry),
          (e) => reject(e)
        )
      })
      .then(entry => getDir(parts.slice(1), entry))
    }

    const pFS = fs ? Promise.resolve(fs) : getFS(dumbSize)
    return pFS.then(fs => getDir(parts, fs.root))
  }

  const ensureDirectory = (dir, fs) => {
    return getDirectory(dir, true, fs)
  }

  const rmdir = (dir, fs) => {
    return getDirectory(dir, false, fs)
    .then((directoryEntry) => {
      return new Promise((resolve, reject) => {
        directoryEntry.remove(resolve, reject)
      })
    })
  }

  const rmdirR = (dir, fs) => {
    return getDirectory(dir, false, fs)
    .then((directoryEntry) => {
      return new Promise((resolve, reject) => {
        return directoryEntry.removeRecursively(resolve, reject)
      })
    })
  }

  // @return a Promise of [FileSystemEntries]
  const list = (dir = '/') => {
    return getFS(dumbSize)
    .then(fs => {
      return new Promise((resolve, reject) => {
        getDirectory(dir).then(dirEntry => {
          let result      = []
          const dirReader = dirEntry.createReader()
          const read = () => {
            dirReader.readEntries(entries => {
              if (entries.length === 0) {
                resolve(result.sort())
              } else {
                result = result.concat(Array.from(entries))
                read()
              }
            }, reject)
          }

          read()
        })
        .catch(reject)
      })
    })
    .catch(e => {
      console.warn('list', e.code, e.name, e.message)
      throw e
    })
  }

  const fileLocator = (filePath, fs) => {
    const parts = filePath.split('/')
    return getDirectory(parts.slice(0, -1), false, fs)
    .then(directoryEntry => ({
      directoryEntry,
      fileName: parts.slice(-1)[0]
    }))
  }

  const readFile = (filePath, type) => {
    if (['ArrayBuffer', 'BinaryString', 'DataURL', 'Text'].indexOf(type) === -1) {
      throw new Error(`invalid readFile type, '${type}'`)
    }

    return getFS()
    .then(fs => {
      return fileLocator(filePath, fs)
      .then(({ directoryEntry, fileName }) => {
        return new Promise((resolve, reject) => {
          directoryEntry.getFile(fileName, {}, (fileEntry) => {
            fileEntry.file(file => {
              const reader = new FileReader()

              reader.onerror    = reject
              reader.onloadend  = function () {
                resolve(this.result)
              }

              switch (type) {
                case 'ArrayBuffer':   return reader.readAsArrayBuffer(file)
                case 'BinaryString':  return reader.readAsBinaryString(file)
                case 'DataURL':       return reader.readAsDataURL(file)
                case 'Text':          return reader.readAsText(file)
                default:              throw new Error(`unsupported data type, '${type}`)
              }
            }, reject)
          }, reject)
        })
      })
    })
    .catch(e => {
      console.warn('readFile', e.code, e.name, e.message)
      throw e
    })
  }

  const writeFile = (filePath, blob, size) => {
    return getFS(size)
    .then(fs => {
      return fileLocator(filePath, fs)
      .then(({ directoryEntry, fileName }) => {
        return new Promise((resolve, reject) => {
          directoryEntry.getFile(fileName, { create: true }, (fileEntry) => {
            try {
              fileEntry.createWriter(fileWriter => {
                fileWriter.onwriteend = () => {
                  try { resolve(fileEntry.toURL()) } catch (e) { reject(e) }
                }
                fileWriter.onerror    = reject
                try { fileWriter.write(blob) } catch (e) { reject(e) }
              }, reject)
            } catch (e) { reject(e) }
          }, reject)
        })
      })
    })
    .catch(e => {
      console.warn(e.code, e.name, e.message)
      throw e
    })
  }

  const removeFile = (filePath) => {
    return getFS()
    .then(fs => {
      return fileLocator(filePath, fs)
      .then(({ directoryEntry, fileName }) => {
        return new Promise((resolve, reject) => {
          // create MUST be false: with create:true a remove that misses its
          // target (name mismatch) silently creates an empty file, deletes
          // that, and reports success — the real file survives forever
          directoryEntry.getFile(fileName, { create: false }, (fileEntry) => {
            fileEntry.remove(resolve, reject)
          }, reject)
        })
      })
    })
    .catch(e => {
      console.warn('removeFile', e.code, e.name, e.message)
      throw e
    })
  }

  const moveFile = (srcPath, targetPath) => {
    return getFS()
    .then(fs => {
      return Promise.all([
        fileLocator(srcPath, fs),
        fileLocator(targetPath, fs)
      ])
      .then(tuple => {
        const srcDirEntry = tuple[0].directoryEntry
        const srcFileName = tuple[0].fileName
        const tgtDirEntry = tuple[1].directoryEntry
        const tgtFileName = tuple[1].fileName

        return new Promise((resolve, reject) => {
          srcDirEntry.getFile(srcFileName, {}, (fileEntry) => {
            try {
              fileEntry.moveTo(tgtDirEntry, tgtFileName, resolve, reject)
            } catch (e) {
              // Note: For firefox, we use `idb.filesystem.js`, but it hasn't implemented `moveTo` method
              // so we have to mock it with read / write / remove
              readFile(srcPath, 'ArrayBuffer')
              .then(arrayBuffer => writeFile(targetPath, new Blob([new Uint8Array(arrayBuffer)])))
              .then(() => removeFile(srcPath))
              .then(resolve, reject)
            }
          }, reject)
        })
      })
    })
  }

  const copyFile = (srcPath, targetPath) => {
    return getFS()
    .then(fs => {
      return Promise.all([
        fileLocator(srcPath, fs),
        fileLocator(targetPath, fs)
      ])
      .then(tuple => {
        const srcDirEntry = tuple[0].directoryEntry
        const srcFileName = tuple[0].fileName
        const tgtDirEntry = tuple[1].directoryEntry
        const tgtFileName = tuple[1].fileName

        return new Promise((resolve, reject) => {
          srcDirEntry.getFile(srcFileName, {}, (fileEntry) => {
            try {
              fileEntry.copyTo(tgtDirEntry, tgtFileName, resolve, reject)
            } catch (e) {
              // Note: For firefox, we use `idb.filesystem.js`, but it hasn't implemented `copyTo` method
              // so we have to mock it with read / write
              readFile(srcPath, 'ArrayBuffer')
              .then(arrayBuffer => writeFile(targetPath, new Blob([new Uint8Array(arrayBuffer)])))
              .then(resolve, reject)
            }
          }, reject)
        })
      })
    })
    .catch(e => {
      console.warn('copyFile', e.code, e.name, e.message)
      throw e
    })
  }

  const getMetadata = (filePath, isDirectory = false) => {
    return getFS()
    .then(fs => {
      if (filePath.getMetadata) {
        return new Promise((resolve, reject) => {
          return filePath.getMetadata(resolve)
        })
      }

      return fileLocator(filePath, fs)
      .then(({ directoryEntry, fileName }) => {
        return new Promise((resolve, reject) => {
          const args = [
            fileName,
            { create: false },
            (entry) => {
              entry.getMetadata(resolve)
            },
            reject
          ]

          if (isDirectory) {
            directoryEntry.getDirectory(...args)
          } else {
            directoryEntry.getFile(...args)
          }
        })
      })
    })
    .catch(e => {
      console.warn('getMetadata', e.code, e.name, e.message)
      throw e
    })
  }

  const existsStat = (entryPath) => {
    // idb.filesystem.js reports {code: 1, name: 'Not found'} on Firefox;
    // code 1 alone is not sufficient to classify an error as missing.
    const isNotFound = e => !!e && (e.code === 8 || e.name === 'NotFoundError' || (e.code === 1 && e.name === 'Not found'))
    return getFS()
    .then(fs => {
      return fileLocator(entryPath, fs)
      .then(({ directoryEntry, fileName }) => {
        const isTypeMismatch = e => !!e && (e.code === 11 || e.code === 9 || e.name === 'TypeMismatchError' || e.name === 'InvalidModificationError')
        const probe = method => new Promise((resolve, reject) => {
          directoryEntry[method](fileName, { create: false }, () => resolve('found'), e => {
            if (isNotFound(e)) return resolve('missing')
            // The opposite-type lookup may legitimately report type mismatch.
            if (isTypeMismatch(e)) return resolve('mismatch')
            reject(e || new Error('filesystem stat failed'))
          })
        })

        return Promise.all([probe('getFile'), probe('getDirectory')])
        .then(([file, directory]) => {
          if ((file === 'mismatch' && directory !== 'found') || (directory === 'mismatch' && file !== 'found') ||
              (file === 'found' && directory === 'found')) throw new Error('inconsistent filesystem stat')
          return { isFile: file === 'found', isDirectory: directory === 'found' }
        })
      })
    })
    .catch(e => {
      // DOMException.NOT_FOUND_ERR === 8
      if (isNotFound(e)) {
        return {
          isFile:      false,
          isDirectory: false
        }
      }

      console.warn('fs.exists', e.code, e.name, e.message)
      throw e
    })
  }

  const exists = (entryPath, { type } = {}) => {
    return existsStat(entryPath)
    .then((stat) => {
      switch (type) {
        case 'file':
          return stat.isFile

        case 'directory':
          return stat.isDirectory

        default:
          return stat.isFile || stat.isDirectory
      }
    })
  }

  // Every exported browser filesystem mutation shares this origin-wide lock.
  // Internal move/copy fallbacks call the unwrapped functions above, avoiding
  // reentrant acquisition while keeping their whole operation serialized.
  const withMutationLock = action => {
    const locks = self.navigator && self.navigator.locks
    if (!locks || typeof locks.request !== 'function') return Promise.reject(new Error('unsupported-lock'))
    return locks.request('uivision:browser-fs-mutation:v1', { mode: 'exclusive' }, action)
  }

  const writeFileIfAbsent = (filePath, blob, alternatePaths = []) => withMutationLock(async () => {
    if (!Array.isArray(alternatePaths) || alternatePaths.some(p => typeof p !== 'string')) throw new Error('invalid alternate paths')
    // Check legacy twins and primary path inside the same lock as creation.
    for (const candidate of [...alternatePaths, filePath]) {
      const stat = await existsStat(candidate)
      if (stat.isFile || stat.isDirectory) return false
    }
    const fs = await getFS()
    const { directoryEntry, fileName } = await fileLocator(filePath, fs)
    return new Promise((resolve, reject) => {
      directoryEntry.getFile(fileName, { create: true, exclusive: true }, fileEntry => {
        try {
          fileEntry.createWriter(writer => {
            writer.onwriteend = () => resolve(true)
            writer.onerror = reject
            try { writer.write(blob) } catch (e) { reject(e) }
          }, reject)
        } catch (e) { reject(e) }
      }, reject)
    })
  })

  return {
    list,
    readFile,
    writeFile: (...args) => withMutationLock(() => writeFile(...args)),
    writeFileIfAbsent,
    removeFile: (...args) => withMutationLock(() => removeFile(...args)),
    moveFile: (...args) => withMutationLock(() => moveFile(...args)),
    copyFile: (...args) => withMutationLock(() => copyFile(...args)),
    getDirectory: (dir, shouldCreate, fs) => shouldCreate ? withMutationLock(() => getDirectory(dir, true, fs)) : getDirectory(dir, false, fs),
    getMetadata,
    ensureDirectory: (...args) => withMutationLock(() => ensureDirectory(...args)),
    exists,
    existsStat,
    rmdir: (...args) => withMutationLock(() => rmdir(...args)),
    rmdirR: (...args) => withMutationLock(() => rmdirR(...args))
  }
})()

// For test only
self.fs = fs

export default fs
