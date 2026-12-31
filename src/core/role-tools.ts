import { z } from 'zod';
import type { GraphMemory } from './graph-memory.js';
import type { WorkCallRuntime } from './collaboration-wait.js';
import type { TrustedCallContext } from './trust.js';
import { MindPondError } from './errors.js';
import {MAX_ROLE_GUIDANCE_BYTES} from './roles.js';
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const text = (n: number) => z.string().trim().min(1).max(n);
export const roleReviewSchema = z.object({ applicationId: id, expectedRevision: z.number().int().min(1), action: z.enum(['approve', 'reject']), name: text(120).optional(), introduction: text(4000).optional() });
export const roleConfigureSchema = z.object({ roleId: id, expectedRevision: z.number().int().min(1), name: text(120), introduction: text(4000), state: z.enum(['active', 'disabled']),
  workingGuidance:z.string().trim().max(MAX_ROLE_GUIDANCE_BYTES).refine(v=>Buffer.byteLength(v)<=MAX_ROLE_GUIDANCE_BYTES,
    'Role guidance exceeds 2048 UTF-8 bytes').optional() });
export const roleLinkSchema = z.object({ sender: id, recipient: id, enabled: z.boolean() });
// Reuse the descriptions and schemas, never the caller's graph or authorization.
export function officeTool(name:string, description:string, schema:z.ZodObject<any>,
  run:(graph:GraphMemory, input:any, actor?:TrustedCallContext, runtime?:WorkCallRuntime)=>Promise<unknown>) {
  return {name,description,schema,run};
}

export const roleOperations = [
  officeTool('role_application', `New roles on request only. submit needs name,introduction,reason,key. Check status once, await human approval. cancel needs applicationId,key. Host supplies identity. Never read or pass tokens. For existing duties or drafts use memory_action → memory_knowledge profile.`, z.object({ action: z.enum(['submit', 'status', 'cancel']), name: text(120).optional(), introduction: text(4000).optional(), reason: text(2000).optional(), key: text(256).optional(), applicationId: id.optional() }), async (graph, i, a) => {
    const required = i.action === 'submit' ? ['name', 'introduction', 'reason', 'key'] : i.action === 'cancel' ? ['applicationId', 'key'] : [];
    if (required.some(k => i[k] === undefined)) throw new MindPondError('invalid_input', 'Missing application fields: ' + required.join(', '));
    return graph.roles.application(i, a);
  }),
  officeTool('role_sync', `Restore identity, controls, role guidance, office rules and pending work. After context loss call with no arguments, follow guidanceNextCall/pages, then memory_resume on Memory MCP. Use knownGuidanceRevision only with cached guidance, includeGuidance=false for polling and afterTaskChange for handled changes.`, z.object({
    afterTaskChange:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    includeGuidance:z.boolean().optional(),knownGuidanceRevision:z.string().regex(/^[a-f0-9]{64}$/).optional(),
    guidanceCursor:z.string().regex(/^[a-f0-9]{64}:[1-9][0-9]{0,8}$/).optional()
  }), (graph, i, a) => graph.roles.sync(a,i.includeGuidance!==false&&i.afterTaskChange===undefined&&!i.guidanceCursor&&!i.knownGuidanceRevision&&!i.diagnosticId)),
];
