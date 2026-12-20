import assert from 'node:assert/strict';

/** Verify the text channel consumed by an MCP client, including error and Task results. */
export function toolJson(result: object, expect?: 'ok' | 'error') {
  if (expect && Boolean('isError' in result && result.isError) !== (expect === 'error')) assert.fail(JSON.stringify(result));
  assert('content' in result && Array.isArray(result.content), 'Missing MCP content');
  const [block] = result.content;
  assert(block?.type === 'text' && typeof block.text === 'string', 'Expected an MCP text block');
  return JSON.parse(block.text);
}
