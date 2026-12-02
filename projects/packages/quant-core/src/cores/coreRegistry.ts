import type { CoreId } from '@sixseven/contracts';
import type { CorePlugin } from './types.js';

export class CoreRegistry implements Iterable<CorePlugin> {
  private readonly plugins = new Map<CoreId, CorePlugin>();

  public register(plugin: CorePlugin): void {
    if (!plugin || !plugin.id) {
      throw new Error('CorePlugin must have a valid id');
    }
    this.plugins.set(plugin.id, plugin);
  }

  public get(id: CoreId): CorePlugin | undefined {
    return this.plugins.get(id);
  }

  public has(id: CoreId): boolean {
    return this.plugins.has(id);
  }

  public unregister(id: CoreId): boolean {
    return this.plugins.delete(id);
  }

  public getAll(): CorePlugin[] {
    return Array.from(this.plugins.values());
  }

  public getAllIds(): CoreId[] {
    return Array.from(this.plugins.keys());
  }

  public get size(): number {
    return this.plugins.size;
  }

  public clear(): void {
    this.plugins.clear();
  }

  public [Symbol.iterator](): IterableIterator<CorePlugin> {
    return this.plugins.values();
  }
}

export const coreRegistry = new CoreRegistry();
