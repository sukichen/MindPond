import { z } from 'zod';
import { relationSchema } from './evidence-context.js';
import { domainSchema, dimensionsSchema, sourceReferenceSchema } from './host-schemas.js';
import { memoryUseShape } from './memory-use-schema.js';

const key = z.string().min(1).max(256);
const content = z.string().min(1).max(100000);
const reason = z.string().min(1).max(2000);
const placement = z.object({ spaceId: z.string().min(1).max(128), memoryType: z.string().max(128).optional() });
const metadata = {
  importance: z.number().int().min(1).max(10).optional(), tags: z.array(z.string()).max(16).optional(),
};
const sources = z.array(sourceReferenceSchema).max(64).optional();

// Keep raw anchors for the indexed validation errors. The enclosing stage owns idempotency.
const save = z.strictObject({
  content, dimensions: dimensionsSchema.optional(), dimension: z.string().optional(),
  anchors: z.unknown().optional(), memberships: z.array(placement).max(16).optional(),
  related: z.array(z.object({
    relation: relationSchema, membershipId: z.string().optional(), memoryId: z.string().optional(),
    spaceId: z.string().optional(), memoryType: z.string().optional(), expectedUpdatedAt:z.number().int().optional(),
    score: z.number().min(0).max(1), reason, context: reason,
  })).max(64).optional(),
  ...metadata, source: z.string().max(64).optional(), sessionId: z.string().max(256).optional(),
  domain: domainSchema.optional(), sourceRefs: sources, teamAuthorization: z.string().optional(),
});
export const savePreviewSchema = z.object({ ...save.shape, idempotencyKey: z.string().max(256).optional() });
export const updateSchema = z.strictObject({
  content: content.optional(), dimensions: dimensionsSchema.optional(), anchors: z.unknown().optional(),
  ...metadata, verified: z.boolean().optional(), expectedUpdatedAt: z.number().int(),
  sourceRefs: sources, reason, teamAuthorization: z.string().optional(),
});

// Nested operations cannot supply their own trusted context.
const id = z.string().min(1).max(128);
export const memoryFinishSchema = z.object({
  hostId: key, runId: key, stageId: key, sessionId: z.string().optional(), domains: z.array(domainSchema).optional(),
  operations: z.array(z.discriminatedUnion('kind', [
    z.strictObject({ id, kind: z.literal('save'), input: save }),
    z.strictObject({ id, kind: z.literal('update'), nodeId: z.string().min(1), input: updateSchema }),
    z.strictObject({ id, kind: z.literal('use_report'), input: z.strictObject(memoryUseShape) }),
  ])).max(16),
});
