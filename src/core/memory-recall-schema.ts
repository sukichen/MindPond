import {asOfSchema} from './evidence-context.js';
import {z} from 'zod';
const id=z.string().min(1).max(160);
/** Shared by HTTP/stdio MCP and the native OpenCode adapter. No identity or
 * workspace selector may enter this retrieval-only parameter set. */
export const layeredRecallShape={
  diagnostics:z.boolean().optional().describe('Include scores, paths, sources and full retrieval diagnostics. Default is concise.'),
  asOf:asOfSchema,
  view:z.enum(['compact','full','excerpts']).optional().describe('compact: saved summaries or originals. excerpts: exact passages. full: originals.'),
  preferTime:z.object({from:z.number().int().nonnegative(),until:z.number().int().positive(),
    field:z.enum(['createdAt','updatedAt']).optional()}).strict().optional().describe('Prefer records in [from,until) Unix ms. Does not filter out older evidence.'),
  cursor:z.string().min(1).max(128).optional().describe('Repeat the same search with nextCursor for more results.'),
  queries:z.array(z.string().min(1).max(10000)).max(4).optional(),
  dimension:z.union([id,z.array(id).min(1).max(10)]).optional(),memoryType:z.union([id,z.array(id).min(1).max(10)]).optional(),tags:z.array(id).max(16).optional(),
  maxDepth:z.number().int().min(0).max(5).optional(),minScore:z.number().min(0).max(1).optional(),useAnchors:z.boolean().optional(),sourceContext:z.string().min(1).max(256).optional(),
  retrievalProfile:id.optional(),vectorAlgorithm:z.enum(['exact','hnsw']).optional(),reranker:id.optional(),candidateLimit:z.number().int().min(1).max(500).optional(),
  limit:z.number().int().min(1).max(30).optional(),contextBudgetBytes:z.number().int().min(2048).max(2000000).optional()
};
