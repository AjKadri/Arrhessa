import type { PassportState, PayeeStore } from "./store.ts";

const TABLE = "passports";

/** Browser store. One transaction per update, so tabs sharing it never get the same seq. */
export function indexedDbStore(name = "arrhessa"): PayeeStore {
  let opened: Promise<IDBDatabase> | undefined;
  const open = () =>
    (opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }));

  return {
    async update(key, change) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(TABLE, "readwrite", { durability: "strict" });
        const table = tx.objectStore(TABLE);
        let next: PassportState;
        let refused: unknown;
        const read = table.get(key);
        read.onsuccess = () => {
          try {
            next = change((read.result as PassportState | undefined) ?? {});
            table.put(next, key);
          } catch (error) {
            refused = error;
            tx.abort();
          }
        };
        tx.oncomplete = () => resolve(next);
        tx.onerror = tx.onabort = () =>
          reject(refused ?? tx.error ?? new Error("store update failed"));
      });
    },
  };
}
