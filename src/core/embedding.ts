/** Optional CPU encoders. Each instance owns its pipeline, warm-up and text cache. */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createModuleLogger } from '../infra/logger.js';
import { getErrorMessage } from './errors.js';
import { loadLocalTransformers, localInferenceStatus } from './local-inference.js';
import { defaultModelDirectory } from './runtime-paths.js';
import { documentWindows } from './semantic-factors.js';

const defaults = { model: 'Xenova/all-MiniLM-L6-v2', dimensions: 384 };
const options = { pooling: 'mean', normalize: true } as const;
type Pipeline = {
  (text: string, config: typeof options): Promise<{ data: Float32Array }>;
  tokenizer: unknown;
};

export interface EmbeddingOptions {
  model?: string;
  dimensions?: number;
}

export class EmbeddingService {
  private readonly model: string;
  private readonly dimensions: number;
  private readonly log;
  private readonly cache = new Map<string, number[]>();
  private loading?: Promise<Pipeline | undefined>;
  private state: 'ready' | 'uninitialized' | 'unavailable' = 'uninitialized';

  constructor(config: EmbeddingOptions = {}, private readonly chinese = false) {
    this.model = config.model || process.env.EMBEDDING_MODEL || defaults.model;
    this.dimensions = config.dimensions ?? parseInt(process.env.EMBEDDING_DIMS || String(defaults.dimensions), 10);
    this.log = createModuleLogger(chinese ? 'embedding-zh' : 'embedding');
  }

  getModelName() { return this.model; }
  getDimensions() { return this.dimensions; }

  identity() {
    const {model, dimensions} = this;
    return createHash('sha256').update(JSON.stringify({model, dimensions, pooling:options.pooling, dtype:'q8'})).digest('hex');
  }

  status() {
    const runtime = localInferenceStatus();
    const state = runtime.mode === 'text' ? 'disabled' : runtime.installed ? this.state : 'unavailable';
    return {model:this.model, state, ...(runtime.reason ? {reason:runtime.reason} : {})};
  }

  private async load(): Promise<Pipeline | undefined> {
    try {
      const {pipeline, env} = await loadLocalTransformers();
      env.localModelPath = defaultModelDirectory(fileURLToPath(new URL('../../models', import.meta.url)));
      const encoder: Pipeline = await pipeline('feature-extraction', this.model, {dtype:'q8', device:'cpu'});
      await encoder(this.chinese ? '预热' : 'warmup', options);
      this.state = 'ready';
      this.log.info('Local embedding model loaded: ' + this.model);
      return encoder;
    } catch (err) {
      this.state = 'unavailable';
      this.log.warn('Failed to load ' + this.model + ': ' + getErrorMessage(err) + '. Text retrieval remains available.');
      return undefined;
    }
  }

  private pipeline() {
    if (localInferenceStatus().enabled) return this.loading ??= this.load();
  }

  async testConnection() { return !!(await this.pipeline()); }

  async windows(text: string) {
    const encoder = await this.pipeline();
    if (!encoder) throw Error('embedding_unavailable');
    return documentWindows(text, encoder.tokenizer);
  }

  async generateEmbedding(text: string): Promise<number[]> {
    if (this.chinese && !text) return [];
    const pending = this.pipeline();
    if (!pending) return [];
    const cached = this.cache.get(text);
    if (cached) {
      this.cache.delete(text);
      this.cache.set(text, cached);
      return cached;
    }
    const encoder = await pending;
    // Missing vectors stay empty so the write path stores NULL instead of an artificial zero vector.
    if (!encoder) return [];
    try {
      const vector = Array.from((await encoder(text, options)).data);
      this.cache.set(text, vector);
      if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value!);
      return vector;
    } catch (err) {
      this.log.warn('Embedding inference failed: ' + getErrorMessage(err));
      return [];
    }
  }

  async generateBatch(texts: string[]): Promise<(number[] | null)[]> {
    if (!texts.length || !(await this.pipeline())) return texts.map(() => null);
    const results = [];
    for (const text of texts) {
      const vector = await this.generateEmbedding(text);
      results.push(vector.length ? vector : null);
    }
    return results;
  }
}

let primary: EmbeddingService | undefined;
export function getEmbeddingService(config?: EmbeddingOptions) {
  return primary ??= new EmbeddingService(config);
}
export function legacyEmbeddingIdentity() { return getEmbeddingService().identity(); }
export function acceptsUnlabelledLegacyVectors() {
  const service = getEmbeddingService();
  return service.getModelName() === defaults.model && service.getDimensions() === defaults.dimensions;
}
