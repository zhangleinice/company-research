type Reader<T> = (cik: string, signal: AbortSignal) => Promise<T>;
interface Pending<T> {
  controller: AbortController;
  promise: Promise<T>;
  subscribers: number;
}
const readers = new WeakMap<Reader<unknown>, Map<string, Pending<unknown>>>();
/** Share only live reads; defer final cancellation across React StrictMode's effect replay. */
export function acquireRead<T>(read: Reader<T>, cik: string, revision: number) {
  let entries = readers.get(read);
  if (!entries) {
    entries = new Map();
    readers.set(read, entries);
  }
  const key = JSON.stringify([cik, revision]);
  let entry = entries.get(key) as Pending<T> | undefined;
  if (!entry) {
    const controller = new AbortController();
    entry = {
      controller,
      promise: read(cik, controller.signal),
      subscribers: 0,
    };
    entries.set(key, entry);
  }
  entry.subscribers++;
  const current = entry;
  let released = false;
  return {
    promise: current.promise,
    release() {
      if (released) return;
      released = true;
      current.subscribers--;
      queueMicrotask(() => {
        if (current.subscribers === 0) {
          current.controller.abort();
          if (entries!.get(key) === current) entries!.delete(key);
        }
      });
    },
  };
}
