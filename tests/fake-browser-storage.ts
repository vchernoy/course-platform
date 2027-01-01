/** A browser's local storage and Web Locks, for tests of what calculators save and when they delete it. */

export class FakeStorage {
  readonly data = new Map<string, string>();
  /** Every write and removal that was tried, in order. */
  readonly changes: string[] = [];
  /** Keys that were read. */
  readonly reads: string[] = [];
  /** Set to make an operation fail, as full or denied storage does. */
  refuses: (operation: "get" | "set" | "remove", key: string) => boolean = () => false;
  private check(operation: "get" | "set" | "remove", key: string) {
    if (this.refuses(operation, key)) throw new DOMException("Refused", "QuotaExceededError");
  }
  get length() {
    return this.data.size;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    this.reads.push(key);
    this.check("get", key);
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.changes.push("set " + key);
    this.check("set", key);
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.changes.push("remove " + key);
    this.check("remove", key);
    this.data.delete(key);
  }
}

/** Locks that the test grants one at a time, in the order of the requests. */
export class FakeLocks {
  private waiting: (() => void)[] = [];
  request<T>(_name: string, callback: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
      this.waiting.push(() => {
        try {
          resolve(callback());
        } catch (error) {
          reject(error);
        }
      });
    });
  }
  get requests() {
    return this.waiting.length;
  }
  /** Lets the first request have the lock, and waits for what follows from it. False if nobody waits. */
  async grant(): Promise<boolean> {
    const next = this.waiting.shift();
    next?.();
    await new Promise((done) => setImmediate(done));
    return !!next;
  }
}
