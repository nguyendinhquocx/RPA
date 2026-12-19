import Dexie from 'dexie'

const db = new Dexie('selenium-ide')

db.version(1).stores({
  testCases: 'id,name,updateTime'
})

db.version(2).stores({
  testCases: 'id,name,updateTime',
  testSuites: 'id,name,updateTime'
})

// No db.open() at import time: opening creates/upgrades the IndexedDB
// database, which would destroy fresh-profile evidence before the storage
// gate decides. Dexie opens lazily on the first table operation — by then
// the panel bootstrap has passed the gate.
export default db
