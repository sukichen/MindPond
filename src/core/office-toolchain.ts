import { z } from 'zod';
import { byteRangeString } from './tool-schema.js';

export const TOOLCHAIN_MAX_BYTES = 8192;
const hostPath = byteRangeString(z.string().min(1).max(500),
  /^(?:\/|[A-Za-z]:[\\/]|\\\\)[^\u0000-\u001f\u007f]*$/,
  'Use an absolute path on the intended host.'
);

export const toolchainSchema = z.object({
  tools: z.array(z.object({
    name: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,79}$/),
    path: hostPath.optional(),
    version: z.string().trim().min(1).max(160).optional()
  }).strict()).max(12).optional(),
  files: z.array(z.object({
    path: hostPath,
    access: z.enum(['read','read_write']),
    sha256: z.string().regex(/^[a-f0-9]{64}$/).optional()
  }).strict()).max(12).optional()
}).strict()
  .refine(i=>Boolean(i.tools?.length||i.files?.length),'List at least one tool or file.')
  .refine(i=>Buffer.byteLength(JSON.stringify(i))<=TOOLCHAIN_MAX_BYTES,'Keep the toolchain manifest within 8192 bytes.');

export type OfficeToolchain = z.infer<typeof toolchainSchema>;
