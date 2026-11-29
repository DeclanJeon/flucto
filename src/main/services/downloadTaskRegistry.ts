export interface ActiveDownloadEntry {
  readonly requestId: string;
  readonly batchId?: string;
  readonly controller: AbortController;
}

/**
 * Tracks active desktop download AbortControllers so individual downloads,
 * batches, or all active downloads can be cancelled cleanly via IPC.
 */
export class DownloadTaskRegistry {
  private readonly tasks = new Map<string, ActiveDownloadEntry>();

  register(requestId: string, batchId?: string): AbortController {
    const existing = this.tasks.get(requestId);
    if (existing) {
      existing.controller.abort();
      this.tasks.delete(requestId);
    }
    const controller = new AbortController();
    this.tasks.set(requestId, { requestId, batchId, controller });
    return controller;
  }

  cancel(targetId?: string): string[] {
    const cancelled: string[] = [];
    if (!targetId) {
      for (const [id, entry] of this.tasks.entries()) {
        entry.controller.abort();
        cancelled.push(id);
      }
      this.tasks.clear();
      return cancelled;
    }

    const direct = this.tasks.get(targetId);
    if (direct) {
      direct.controller.abort();
      this.tasks.delete(targetId);
      cancelled.push(targetId);
    }

    for (const [id, entry] of this.tasks.entries()) {
      if (entry.batchId === targetId) {
        entry.controller.abort();
        this.tasks.delete(id);
        cancelled.push(id);
      }
    }
    return cancelled;
  }

  complete(requestId: string, controller?: AbortController): void {
    if (controller) {
      const existing = this.tasks.get(requestId);
      if (!existing || existing.controller !== controller) {
        return;
      }
    }
    this.tasks.delete(requestId);
  }

  has(requestId: string): boolean {
    return this.tasks.has(requestId);
  }

  activeCount(): number {
    return this.tasks.size;
  }
}

export const downloadTaskRegistry = new DownloadTaskRegistry();
