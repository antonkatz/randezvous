export const MAX_LIVE_PEER_CONNECTIONS = 100;

/**
 * Tracks live peer connections, not known beings. The budget is per browser.
 * A failed acquire means the UI must refuse the new transfer rather than
 * silently exceeding the cap.
 */
export class ConnectionBudget {
  private readonly live = new Set<string>();

  constructor(private limit = MAX_LIVE_PEER_CONNECTIONS) {}

  get size(): number {
    return this.live.size;
  }

  get capacity(): number {
    return this.limit;
  }

  /** Narrow or widen the live cap. Existing entries are never evicted here. */
  setLimit(limit: number): void {
    if (Number.isSafeInteger(limit) && limit > 0) this.limit = limit;
  }

  has(id: string): boolean {
    return this.live.has(id);
  }

  tryAcquire(id: string): boolean {
    if (this.live.has(id)) return true;
    if (this.live.size >= this.limit) return false;
    this.live.add(id);
    return true;
  }

  release(id: string): void {
    this.live.delete(id);
  }

  clear(): void {
    this.live.clear();
  }
}
