// A small key-value store in IndexedDB for the wallet and agent keys.
const TABLE = "values";

function run<T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open("arrhessa-web", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(TABLE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(TABLE, mode, { durability: "strict" });
      const request = work(tx.objectStore(TABLE));
      tx.oncomplete = () => {
        open.result.close();
        resolve(request.result);
      };
      tx.onabort = tx.onerror = () => reject(tx.error);
    };
  });
}

export const load = <T>(key: string) =>
  run<T | undefined>("readonly", (t) => t.get(key) as IDBRequest<T | undefined>);
export const save = (key: string, value: unknown) =>
  run("readwrite", (t) => t.put(value, key)).then(() => {});
/** Stores only if nothing is there, and returns what is stored. */
export async function saveOnce<T>(key: string, value: T): Promise<T> {
  try {
    await run("readwrite", (t) => t.add(value, key));
    return value;
  } catch {
    const existing = await load<T>(key);
    if (existing === undefined) throw new Error("could not save in this browser");
    return existing;
  }
}
