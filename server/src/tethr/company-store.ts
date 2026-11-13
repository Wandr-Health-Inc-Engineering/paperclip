import { editStore, lostFor, readStore, storePath, storeRef, type StoreLoss, type StoreRef } from "./store-file.js";

// A per-company JSON record in the instance dir (phase 26): the same pattern as
// tethr-memory.json and tethr-growth-map.json, in one place. Reads are plain
// file reads; every write is a serialized read-modify-write with an atomic
// write, mirrored to Postgres (store-file.ts). Tests set the env var; a test
// that doesn't never touches the instance.

export interface CompanyStore<T extends object> {
  ref: StoreRef;
  file(): string;
  get(companyId: string): T;
  update(companyId: string, fn: (s: T) => T): Promise<T>;
  /** Set while the file was found unreadable and nobody at this company has cleared it. */
  lost(companyId: string): StoreLoss | null;
}

export function companyStore<T extends object>(envVar: string, fileName: string): CompanyStore<T> {
  const ref = storeRef(envVar, fileName);
  return {
    ref,
    file: () => storePath(ref),
    get: (companyId) => readStore<T>(ref)[companyId] ?? ({} as T),
    update: (companyId, fn) =>
      editStore<T, T>(ref, (data) => {
        const next = fn({ ...(data[companyId] ?? ({} as T)) });
        data[companyId] = next;
        return { value: next, changed: true };
      }),
    lost: (companyId) => lostFor(ref, companyId),
  };
}
