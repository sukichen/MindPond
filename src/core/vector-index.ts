import { createHash } from 'node:crypto';
import { createModuleLogger } from '../infra/logger.js';
import type { MemoryNode } from './graph-types.js';

const logger = createModuleLogger('vector-index');
type Vector = number[] | Float32Array;
type MemoryMetadata = Pick<MemoryNode, 'layer' | 'domain' | 'supersededBy'>;

export interface VectorItem<M = MemoryMetadata> {
  id: string;
  vector: Vector;
  metadata?: M;
}

interface SearchOptions<M> {
  topK: number;
  minScore?: number;
  /** Filter before ranking. A caller without a stable scope key bypasses the cache. */
  filter?: (item: VectorItem<M>) => boolean;
  filterKey?: string;
}

type Hit<M> = { id: string; score: number; metadata?: M };

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function norm(vector: Vector) {
  let squared = 0;
  for (const x of vector) squared += x * x;
  return Math.sqrt(squared);
}

export class VectorIndex<M = MemoryMetadata> {
  private readonly items = new Map<string, VectorItem<M>>();
  private readonly cache = new Map<string, { results: Hit<M>[]; expires: number }>();

  get size() { return this.items.size; }
  get(id: string) { return this.items.get(id); }
  getAll() { return Array.from(this.items.values()); }

  private store(item: VectorItem<M>) {
    const length = norm(item.vector);
    const vector = Float32Array.from(item.vector, x => length ? x / length : 0);
    this.items.set(item.id, { ...item, vector });
  }

  add(item: VectorItem<M>) {
    this.store(item);
    this.cache.clear();
    logger.debug('VectorIndex: added item ' + item.id + ', total: ' + this.size);
  }

  addBatch(items: VectorItem<M>[]) {
    for (const item of items) this.store(item);
    if (items.length) this.cache.clear();
    logger.info('VectorIndex: added ' + items.length + ' items, total: ' + this.size);
  }

  remove(id: string) {
    const deleted = this.items.delete(id);
    if (deleted) this.cache.clear();
    return deleted;
  }

  clear() {
    this.items.clear();
    this.cache.clear();
    logger.info('VectorIndex: cleared all items');
  }

  search(query: Vector, { topK, minScore, filter, filterKey }: SearchOptions<M>): Hit<M>[] {
    let key: string | undefined;
    if (!filter || filterKey !== undefined) {
      const hash = createHash('sha256').update(Float64Array.from(query)).digest('hex');
      key = JSON.stringify([hash, topK, minScore, !!filter, filterKey]);
      const cached = this.cache.get(key);
      if (cached && cached.expires > Date.now()) return cached.results;
    }

    const length = norm(query);
    const unit = Float64Array.from(query, x => length ? x / length : 0);
    const hits: Hit<M>[] = [];
    for (const item of this.items.values()) {
      if (filter && !filter(item)) continue;
      const vector = item.vector;
      // A prefix match across different model widths is not a valid similarity.
      let score = 0;
      if (unit.length === vector.length) {
        for (let i = 0; i < unit.length; i++) score += unit[i] * vector[i];
      }
      if (minScore === undefined || score >= minScore) {
        hits.push({ id: item.id, score, metadata: item.metadata });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    const results = hits.slice(0, topK);
    if (key !== undefined) {
      if (this.cache.size >= 1000) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { results, expires: Date.now() + 300_000 });
    }
    return results;
  }
}
