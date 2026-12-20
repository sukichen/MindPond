import { EmbeddingService } from './embedding.js';

const model = 'Xenova/bge-small-zh-v1.5';
const dimensions = 512;

// Resolve environment settings on first use, after the host loads its configuration.
export function zhEnabled(): boolean {
  return /^(?:1|true)$/i.test(process.env.EMBEDDING_ZH_ENABLED ?? '');
}

/** Use the Chinese channel for queries with at least 25% CJK among non-whitespace code points. */
export function isChineseText(text: string): boolean {
  if (!text) return false;
  let count = 0, cjk = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    count++;
    if (/[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff]/.test(ch)) cjk++;
  }
  return count > 0 && cjk * 4 >= count;
}

export class ZhEmbeddingService extends EmbeddingService {
  constructor(name?: string) {
    super({
      model: name || process.env.EMBEDDING_ZH_MODEL || model,
      dimensions: parseInt(process.env.EMBEDDING_ZH_DIMS || String(dimensions), 10),
    }, true);
  }
}

let chinese: ZhEmbeddingService | undefined;
export function getZhEmbeddingService() { return chinese ??= new ZhEmbeddingService(); }
export function zhDims() { return getZhEmbeddingService().getDimensions(); }
export function legacyZhEmbeddingIdentity() { return getZhEmbeddingService().identity(); }
export function acceptsUnlabelledZhVectors() {
  return getZhEmbeddingService().getModelName() === model && zhDims() === dimensions;
}
