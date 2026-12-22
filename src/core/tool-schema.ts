import { z } from 'zod';

/** Preserve Zod's tuple types, validation and error paths. Both the MCP
 * catalog (Draft 7) and memory_action descriptions (2020-12) can express
 * homogeneous tuples with a single items schema and Zod's original bounds. */
export function fixedIdSchemas(id: z.ZodString) {
  const { items } = z.toJSONSchema(z.array(id), { io: 'input' });
  const wire = { items, additionalItems: undefined, prefixItems: undefined };
  return {
    one: z.tuple([id]).meta(wire),
    pair: z.tuple([id, id]).meta(wire),
  };
}

/** RE2 accepts two-digit hex escapes for these byte ranges. Keep the
 * original expression and diagnostics in the runtime validator. */
export function byteRangeString(schema: z.ZodString, pattern: RegExp, message?: string) {
  return schema.regex(pattern, message).meta({ pattern: pattern.source.replaceAll('\\u00', '\\x') });
}
