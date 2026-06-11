import type { DraftTree, InventoryBackup, Photo, TreeRecord } from "../types/tree";

const DB_NAME = "tree-inventory-survey";
const DB_VERSION = 1;
const RECORD_STORE = "records";
const META_STORE = "meta";
const DRAFT_KEY = "draft-v1";
const INITIALIZED_KEY = "initialized-v1";
const LEGACY_RECORDS_STORAGE_KEY = "tree-inventory-records-v1";
const LEGACY_DRAFT_STORAGE_KEY = "tree-inventory-draft-v1";

type MetaRecord<T> = {
  key: string;
  value: T;
};

export type LoadInventoryResult = {
  records: TreeRecord[];
  draft: DraftTree | null;
  source: "indexedDB" | "localStorage" | "empty";
  migratedLegacyRecords: boolean;
};

export type ParsedInventoryBackup = {
  records: TreeRecord[];
  draft: DraftTree | null;
};

let dbPromise: Promise<IDBDatabase> | null = null;
let recordsWriteQueue: Promise<void> = Promise.resolve();
let draftWriteQueue: Promise<void> = Promise.resolve();

function hasBrowserStorage() {
  return typeof window !== "undefined";
}

function hasIndexedDb() {
  return hasBrowserStorage() && "indexedDB" in window;
}

function openDatabase() {
  if (!hasIndexedDb()) {
    return Promise.reject(new Error("IndexedDB is not available in this browser"));
  }

  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(RECORD_STORE)) {
        db.createObjectStore(RECORD_STORE, { keyPath: "id" });
      }

      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: "key" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error("Unable to open inventory database"));
    };
  });

  return dbPromise;
}

async function openDatabaseOrNull() {
  try {
    return await openDatabase();
  } catch {
    return null;
  }
}

function sortRecords(records: TreeRecord[]) {
  return [...records].sort((first, second) => {
    const firstDate = Date.parse(first.createdAt);
    const secondDate = Date.parse(second.createdAt);

    if (Number.isFinite(firstDate) && Number.isFinite(secondDate) && firstDate !== secondDate) {
      return firstDate - secondDate;
    }

    return first.id.localeCompare(second.id);
  });
}

function runTransaction<T>(
  db: IDBDatabase,
  storeNames: string | string[],
  mode: IDBTransactionMode,
  work: (transaction: IDBTransaction) => Promise<T>
) {
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(storeNames, mode);
    let settled = false;
    let result: T;

    transaction.oncomplete = () => {
      settled = true;
      resolve(result);
    };
    transaction.onerror = () => {
      settled = true;
      reject(transaction.error ?? new Error("Inventory database transaction failed"));
    };
    transaction.onabort = () => {
      if (!settled) {
        reject(transaction.error ?? new Error("Inventory database transaction aborted"));
      }
    };

    work(transaction)
      .then((value) => {
        result = value;
      })
      .catch((error: unknown) => {
        transaction.abort();
        reject(error);
      });
  });
}

function requestToPromise<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Inventory database request failed"));
  });
}

function getMeta<T>(db: IDBDatabase, key: string) {
  return runTransaction(db, META_STORE, "readonly", async (transaction) => {
    const store = transaction.objectStore(META_STORE);
    const record = await requestToPromise<MetaRecord<T> | undefined>(store.get(key));
    return record?.value ?? null;
  });
}

function setMeta<T>(db: IDBDatabase, key: string, value: T) {
  return runTransaction(db, META_STORE, "readwrite", async (transaction) => {
    const store = transaction.objectStore(META_STORE);
    store.put({ key, value });
  });
}

function readAllRecords(db: IDBDatabase) {
  return runTransaction(db, RECORD_STORE, "readonly", async (transaction) => {
    const store = transaction.objectStore(RECORD_STORE);
    const records = await requestToPromise<TreeRecord[]>(store.getAll());
    return sortRecords(normalizeRecords(records));
  });
}

function writeRecords(db: IDBDatabase, records: TreeRecord[]) {
  return runTransaction(db, [RECORD_STORE, META_STORE], "readwrite", async (transaction) => {
    const recordStore = transaction.objectStore(RECORD_STORE);
    const metaStore = transaction.objectStore(META_STORE);

    await requestToPromise(recordStore.clear());
    records.forEach((record) => recordStore.put(record));
    metaStore.put({ key: INITIALIZED_KEY, value: true });
  });
}

function writeDraft(db: IDBDatabase, draft: DraftTree) {
  return runTransaction(db, META_STORE, "readwrite", async (transaction) => {
    const store = transaction.objectStore(META_STORE);
    store.put({ key: DRAFT_KEY, value: draft });
    store.put({ key: INITIALIZED_KEY, value: true });
  });
}

function safeLocalStorageGet(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeLocalStorageSet(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    throw new Error("Unable to save inventory data in browser storage");
  }
}

function safeLocalStorageRemove(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Non-fatal. IndexedDB is the source of truth after migration.
  }
}

function readLocalStorageRecords() {
  if (!hasBrowserStorage()) return [];

  const stored = safeLocalStorageGet(LEGACY_RECORDS_STORAGE_KEY);
  if (!stored) return [];

  try {
    return normalizeRecords(JSON.parse(stored));
  } catch {
    return [];
  }
}

function readLocalStorageDraft() {
  if (!hasBrowserStorage()) return null;

  const stored = safeLocalStorageGet(LEGACY_DRAFT_STORAGE_KEY);
  if (!stored) return null;

  try {
    return normalizeDraft(JSON.parse(stored));
  } catch {
    return null;
  }
}

function saveLocalStorageRecords(records: TreeRecord[]) {
  safeLocalStorageSet(LEGACY_RECORDS_STORAGE_KEY, JSON.stringify(records));
}

function saveLocalStorageDraft(draft: DraftTree) {
  safeLocalStorageSet(LEGACY_DRAFT_STORAGE_KEY, JSON.stringify(draft));
}

function cleanLegacyStorage() {
  safeLocalStorageRemove(LEGACY_RECORDS_STORAGE_KEY);
  safeLocalStorageRemove(LEGACY_DRAFT_STORAGE_KEY);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function asOptionalString(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function asNullableNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function makePhotoId() {
  return `photo-${
    globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  }`;
}

function asPhotos(value: unknown): Photo[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((photo) => {
    if (!isRecord(photo)) return [];

    const dataUrl = asString(photo.dataUrl);
    if (!dataUrl) return [];

    return {
      id: asString(photo.id, makePhotoId()),
      name: asString(photo.name, "Tree photo"),
      dataUrl
    };
  });
}

function asStatus(value: unknown): TreeRecord["status"] {
  return value === "remove" || value === "future-road" || value === "future-building"
    ? value
    : "preserve";
}

function asHealth(value: unknown): TreeRecord["health"] {
  return value === "excellent" || value === "fair" || value === "poor" || value === "dead"
    ? value
    : "good";
}

function asConflictType(value: unknown): TreeRecord["conflictType"] {
  return value === "driveway" ||
    value === "building" ||
    value === "septic" ||
    value === "utility" ||
    value === "boundary"
    ? value
    : "none";
}

function normalizeRecord(value: unknown): TreeRecord | null {
  if (!isRecord(value)) return null;

  const id = asString(value.id);
  if (!id) return null;

  const now = new Date().toISOString();

  return {
    id,
    latitude: asNumber(value.latitude),
    longitude: asNumber(value.longitude),
    gpsAccuracyM: asNullableNumber(value.gpsAccuracyM),
    species: asString(value.species, "Douglas Fir"),
    circumferenceIn: asNumber(value.circumferenceIn),
    dbhIn: asNumber(value.dbhIn),
    heightFt: asNumber(value.heightFt),
    health: asHealth(value.health),
    status: asStatus(value.status),
    conflictType: asConflictType(value.conflictType),
    notes: asString(value.notes),
    photos: asPhotos(value.photos),
    timberBoardFeet: asNumber(value.timberBoardFeet),
    firewoodCords: asNumber(value.firewoodCords),
    mulchCubicYards: asNumber(value.mulchCubicYards),
    createdAt: asString(value.createdAt, now),
    updatedAt: asString(value.updatedAt, now)
  };
}

function normalizeRecords(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((record) => {
    const normalized = normalizeRecord(record);
    return normalized ? [normalized] : [];
  });
}

function normalizeDraft(value: unknown): DraftTree | null {
  if (!isRecord(value)) return null;

  return {
    id: asOptionalString(value.id),
    latitude: asString(value.latitude),
    longitude: asString(value.longitude),
    gpsAccuracyM: asNullableNumber(value.gpsAccuracyM),
    species: asString(value.species, "Douglas Fir"),
    circumferenceIn: asString(value.circumferenceIn),
    heightFt: asString(value.heightFt, "80"),
    health: asHealth(value.health),
    status: asStatus(value.status),
    conflictType: asConflictType(value.conflictType),
    notes: asString(value.notes),
    photos: asPhotos(value.photos)
  };
}

export async function loadInventory(): Promise<LoadInventoryResult> {
  const legacyRecords = readLocalStorageRecords();
  const legacyDraft = readLocalStorageDraft();

  if (!hasIndexedDb()) {
    return {
      records: legacyRecords,
      draft: legacyDraft,
      source: legacyRecords.length > 0 || legacyDraft ? "localStorage" : "empty",
      migratedLegacyRecords: false
    };
  }

  const db = await openDatabaseOrNull();
  if (!db) {
    return {
      records: legacyRecords,
      draft: legacyDraft,
      source: legacyRecords.length > 0 || legacyDraft ? "localStorage" : "empty",
      migratedLegacyRecords: false
    };
  }

  const [records, draftValue, initialized] = await Promise.all([
    readAllRecords(db),
    getMeta<unknown>(db, DRAFT_KEY),
    getMeta<boolean>(db, INITIALIZED_KEY)
  ]);
  const draft = normalizeDraft(draftValue);

  if (!initialized && (legacyRecords.length > 0 || legacyDraft)) {
    await Promise.all([
      writeRecords(db, legacyRecords),
      legacyDraft ? writeDraft(db, legacyDraft) : setMeta(db, INITIALIZED_KEY, true)
    ]);
    cleanLegacyStorage();

    return {
      records: legacyRecords,
      draft: legacyDraft,
      source: "localStorage",
      migratedLegacyRecords: true
    };
  }

  if (!initialized) {
    await setMeta(db, INITIALIZED_KEY, true);
  }

  return {
    records,
    draft,
    source: records.length > 0 || draft ? "indexedDB" : "empty",
    migratedLegacyRecords: false
  };
}

export function saveInventoryRecords(records: TreeRecord[]) {
  recordsWriteQueue = recordsWriteQueue
    .catch(() => undefined)
    .then(async () => {
      if (!hasIndexedDb()) {
        saveLocalStorageRecords(records);
        return;
      }

      const db = await openDatabaseOrNull();
      if (db) {
        await writeRecords(db, records);
        return;
      }

      saveLocalStorageRecords(records);
    });

  return recordsWriteQueue;
}

export function saveInventoryDraft(draft: DraftTree) {
  draftWriteQueue = draftWriteQueue
    .catch(() => undefined)
    .then(async () => {
      if (!hasIndexedDb()) {
        saveLocalStorageDraft(draft);
        return;
      }

      const db = await openDatabaseOrNull();
      if (db) {
        await writeDraft(db, draft);
        return;
      }

      saveLocalStorageDraft(draft);
    });

  return draftWriteQueue;
}

export async function replacePersistedInventory(records: TreeRecord[], draft: DraftTree) {
  await Promise.all([saveInventoryRecords(records), saveInventoryDraft(draft)]);
}

export async function requestPersistentStorage() {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) {
    return "unsupported" as const;
  }

  if (await navigator.storage.persisted()) {
    return "persisted" as const;
  }

  return (await navigator.storage.persist()) ? ("persisted" as const) : ("best-effort" as const);
}

export function createInventoryBackup(records: TreeRecord[], draft: DraftTree): InventoryBackup {
  return {
    app: "tree-inventory-survey-app",
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    records,
    draft
  };
}

export function parseInventoryBackup(raw: string): ParsedInventoryBackup {
  const parsed = JSON.parse(raw) as unknown;

  if (Array.isArray(parsed)) {
    return {
      records: normalizeRecords(parsed),
      draft: null
    };
  }

  if (!isRecord(parsed)) {
    throw new Error("Backup file is not a valid tree inventory backup");
  }

  const records = normalizeRecords(parsed.records);
  const draft = normalizeDraft(parsed.draft);

  if (!Array.isArray(parsed.records)) {
    throw new Error("Backup file does not include tree records");
  }

  return { records, draft };
}
