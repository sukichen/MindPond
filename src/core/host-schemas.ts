import {timeFields} from './evidence-context.js';
import { z } from 'zod';
import {byteRangeString} from './tool-schema.js';
export const domainSchema=z.object({kind:z.enum(['session','personal','team']),id:z.string().min(1).max(256)});
export const sourceReferenceSchema=z.object({...timeFields.shape,uri:z.string().min(1).max(2000),context:z.string().min(1).max(256),revision:z.string().min(1).max(256),fingerprint:z.string().min(1).max(256).optional(),locator:z.string().min(1).max(2000).optional()});
export const dimensionIdSchema=z.string().min(1).max(128).regex(/^[\p{L}\p{N}][\p{L}\p{N}_.:-]*$/u).refine(id=>id!=='event','event is reserved evidence')
  // Python-based schema validators reject Unicode property escapes. Retain
  // the full multilingual check in Zod and give callers the same rule in text.
  .meta({pattern:undefined,description:'Start with a Unicode letter or number. Continue with letters, numbers, underscore, period, colon or hyphen. The ID event is reserved.'});
export const dimensionsSchema=z.array(dimensionIdSchema).min(1);
const turnSchema=z.number().int().min(0).max(2047).optional().describe('Zero-based speaker turn in a stored transcript. Use for a repeated exact quote. Omit for ordinary notes.');
export const detailSchema=z.object({turn:turnSchema,topic:z.string().trim().min(1).max(96),basis:z.string().trim().min(1).max(500)}).strict();
export const anchorSchema=z.object({turn:turnSchema,details:z.array(detailSchema).max(32).optional().describe('On a summary anchor, index distinct facts by short topic and exact original quote. No extra graph edges.'),summary:z.string().trim().min(1).max(1600).optional().describe('Optional factual digest for brief retrieval. Keep dates, numbers, negations and exceptions. Use one per long memory.'),hint:byteRangeString(z.string().trim().min(1).max(160),/^[^\r\n\u0000-\u001f]+$/).optional().describe('Optional short reminder, with conditions, supported by basis. Prepared now, requires human approval before injection.'),text:z.string().trim().min(1).max(240),basis:z.string().trim().min(1).max(1000),spaceId:z.string().trim().min(1).max(128),memoryType:z.string().trim().min(1).max(128)});
