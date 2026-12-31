import {asOfSchema} from './evidence-context.js';
import {z} from 'zod';
import {situationSchema} from './episodes/model.js';
// Models see these before the first call, including clients that ignore
// initialize.instructions. Do not repeat them in the returned memories.
export const briefFocus='In task, give a short cue and what to find.';
export const searchFocus='In query, give a short cue and what to find.';
export const roleSearchEnvironment=z.enum(['remember','once','clear']).optional().describe(
  'remember saves role environment/env.* from situation. once skips. Verify assumed.');
const id=z.string().min(1).max(160);
/** Shared by HTTP/stdio MCP and the native OpenCode adapter. No identity or
 * workspace selector may enter this retrieval-only parameter set. */
export const layeredRecallShape={
  episodes:z.boolean().optional().describe('False skips episode recall.'),
  situation:situationSchema.optional().describe('Exact known pairs (often 1-3) for purpose, environment or constraints. No grants.'),
  diagnostics:z.boolean().optional().describe('Include scores, paths and sources.'),
  asOf:asOfSchema,
  view:z.enum(['compact','full','excerpts']).optional().describe('Content is full memory text unless marked summary or excerpts. Evidence quotes originals.'),
  preferTime:z.object({from:z.number().int().nonnegative(),until:z.number().int().positive(),
    field:z.enum(['createdAt','updatedAt']).optional()}).strict().optional().describe('Prefer [from,until) Unix ms without filtering.'),
  cursor:z.string().min(1).max(128).optional().describe('Repeat with nextCursor.'),
  queries:z.array(z.string().min(1).max(10000)).max(4).optional(),
  dimension:z.union([id,z.array(id).min(1).max(10)]).optional(),memoryType:z.union([id,z.array(id).min(1).max(10)]).optional(),tags:z.array(id).max(16).optional(),
  maxDepth:z.number().int().min(0).max(5).optional(),minScore:z.number().min(0).max(1).optional(),useAnchors:z.boolean().optional(),sourceContext:z.string().min(1).max(256).optional(),
  retrievalProfile:id.optional(),vectorAlgorithm:z.enum(['exact','hnsw']).optional(),reranker:id.optional(),candidateLimit:z.number().int().min(1).max(500).optional(),
  limit:z.number().int().min(1).max(30).optional(),contextBudgetBytes:z.number().int().min(2048).max(2000000).optional()
};
