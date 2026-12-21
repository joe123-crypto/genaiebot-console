/** Transactional test store; no Firebase project or external service is touched. */
export class SubscriptionStore {
  rows = new Map<string, Record<string, any>>();
  private serial: Promise<unknown> = Promise.resolve();
  private sequence = 0;
  collection = (path: string): any => ({
    doc: (...args: [string?]) => {
      if (args.length && typeof args[0] !== "string") throw new Error("An explicit document ID must be a string");
      return this.ref(`${path}/${args.length ? args[0] : `event-${++this.sequence}`}`);
    },
    get: async () => ({ docs: [...this.rows.keys()].filter(key => key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes("/"))
      .map(key => this.snapshot(key)) }),
  });
  ref = (path: string): any => ({
    path, id: path.split("/").at(-1),
    get: async () => this.snapshot(path),
    collection: (name: string) => this.collection(`${path}/${name}`),
    update: async (patch: Record<string, unknown>) => { this.rows.set(path, { ...this.rows.get(path), ...structuredClone(patch) }); },
  });
  snapshot(path: string): any {
    const data = structuredClone(this.rows.get(path));
    return { id: path.split("/").at(-1), ref: this.ref(path), exists: data !== undefined,
      data: () => structuredClone(data), get: (key: string) => structuredClone(key.split(".").reduce((v, k) => v?.[k], data)) };
  }
  runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const work = this.serial.then(async () => {
      const staged = new Map<string, Record<string, any>>();
      const tx = {
        get: async (ref: any) => this.snapshot(ref.path),
        create: (ref: any, data: any) => {
          if (this.rows.has(ref.path) || staged.has(ref.path)) throw new Error("Document already exists");
          staged.set(ref.path, structuredClone(data));
        },
        update: (ref: any, patch: any) => {
          const current = staged.get(ref.path) ?? this.rows.get(ref.path);
          if (!current) throw new Error("Document missing");
          staged.set(ref.path, { ...structuredClone(current), ...structuredClone(patch) });
        },
      };
      const result = await fn(tx);
      for (const [path, data] of staged) this.rows.set(path, data);
      return result;
    });
    this.serial = work.catch(() => undefined);
    return work;
  }
}
