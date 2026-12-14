import type { DatabaseAsset, LocalRecord } from './types'

const DB_NAME = 'zhou-study-local'
const DB_VERSION = 1
const ASSETS = 'assets'
const RECORDS = 'records'

function openLocalDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(ASSETS)) db.createObjectStore(ASSETS, { keyPath: 'key' })
      if (!db.objectStoreNames.contains(RECORDS)) {
        const store = db.createObjectStore(RECORDS, { keyPath: 'id' })
        store.createIndex('kind', 'kind')
        store.createIndex('caseUid', 'caseUid')
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function commit(stores: string[], write: (tx: IDBTransaction) => void) {
  const db = await openLocalDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite')
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error || new Error('写入未完成，请检查存储空间并重试。'))
      try { write(tx) } catch (error) { tx.abort(); reject(error) }
    })
  } finally { db.close() }
}

export async function getDatabaseAsset(): Promise<DatabaseAsset | undefined> {
  const db = await openLocalDb()
  try {
    return await requestResult(db.transaction(ASSETS, 'readonly').objectStore(ASSETS).get('database'))
  } finally {
    db.close()
  }
}

export async function saveDatabaseAsset(asset: DatabaseAsset): Promise<void> {
  await commit([ASSETS], tx => tx.objectStore(ASSETS).put(asset))
}

export async function removeDatabaseAsset(): Promise<void> {
  await commit([ASSETS], tx => tx.objectStore(ASSETS).delete('database'))
}

export async function getLocalRecord(id: string): Promise<LocalRecord | undefined> {
  const db = await openLocalDb()
  try {
    return await requestResult(db.transaction(RECORDS, 'readonly').objectStore(RECORDS).get(id))
  } finally {
    db.close()
  }
}

export async function getAllLocalRecords(): Promise<LocalRecord[]> {
  const db = await openLocalDb()
  try {
    return await requestResult(db.transaction(RECORDS, 'readonly').objectStore(RECORDS).getAll())
  } finally {
    db.close()
  }
}

export async function saveLocalRecord(record: LocalRecord): Promise<void> {
  await commit([RECORDS], tx => {
    const store=tx.objectStore(RECORDS)
    if (record.kind!=='blind') { store.put(record); return }
    const read = store.get(record.id)
    read.onsuccess=()=>{
      const prior=read.result as LocalRecord | undefined
      if (prior && (prior.body!==record.body || prior.firstAt!==record.firstAt || prior.revealed && !record.revealed)) {
        tx.abort()
        return
      }
      store.put(record)
    }
  })
}

export async function getSnapshot(): Promise<LocalRecord[] | undefined> {
  const db = await openLocalDb()
  try {
    const snapshot = await requestResult(db.transaction(ASSETS).objectStore(ASSETS).get('before-import'))
    return snapshot?.records
  } finally { db.close() }
}

export async function importLocalRecords(records: LocalRecord[], expected: LocalRecord[], restore = false) {
  await commit([ASSETS, RECORDS], tx => {
    const store = tx.objectStore(RECORDS)
    const read = store.getAll()
    read.onsuccess = () => {
      // Check again under the write lock, including edits in other tabs.
      const before = read.result as LocalRecord[]
      const map = new Map(expected.map(item => [item.id, JSON.stringify(item)]))
      if (before.length !== expected.length || before.some(item => map.get(item.id) !== JSON.stringify(item))) {
        tx.abort()
        return
      }
      tx.objectStore(ASSETS).put({ key: 'before-import', records: before })
      if (restore) store.clear()
      for (const record of records) {
        const prior=expected.find(r=>r.id===record.id)
        if(!restore && prior?.kind==='blind' && (record.body!==prior.body || record.firstAt!==prior.firstAt)) { tx.abort(); return }
        store.put(record)
      }
    }
  })
}
