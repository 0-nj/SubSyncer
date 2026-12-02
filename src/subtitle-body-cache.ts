/** Shared byte-bounded LRU for subtitle text only. Metadata remains in SQLite. */
export class SubtitleBodyCache {
  private entries = new Map<string, Buffer>();
  private bytes = 0;
  constructor(readonly maxBytes = 32_000_000) {}
  get(key: string): string | undefined {
    const value = this.entries.get(key);
    if (!value) return;
    this.entries.delete(key); this.entries.set(key, value);
    return value.toString('utf8');
  }
  set(key: string, body: string): void {
    this.delete(key);
    const value = Buffer.from(body);
    if (value.length > this.maxBytes) return;
    while (this.bytes + value.length > this.maxBytes && this.entries.size) this.delete(this.entries.keys().next().value!);
    this.entries.set(key, value); this.bytes += value.length;
  }
  delete(key: string): void { const old = this.entries.get(key); if (old) this.bytes -= old.length; this.entries.delete(key); }
  get sizeBytes(): number { return this.bytes; }
}
export const subtitleBodyCache = new SubtitleBodyCache();
