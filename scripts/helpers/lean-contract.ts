import assert from 'node:assert/strict';
import type {Tool} from '@modelcontextprotocol/sdk/types.js';

/** Independently project a tools/list entry. Only these presentation
 * differences are allowed. Keep all other keys, including array arity,
 * enum order, types, formats, real numeric limits and annotations. */
export function expectedLean(tool:Tool):Tool{
  if(['memory_action','office_wait_task'].includes(tool.name))return structuredClone(tool);
  const copy=JSON.parse(JSON.stringify(tool,function(key,value){
    if(this.type==='string'&&['minLength','maxLength','pattern'].includes(key))return;
    if(this.type==='integer'&&key==='maximum'&&value===Number.MAX_SAFE_INTEGER)return;
    return value;
  }));
  if(copy.name==='office_context'){
    const actions=copy.inputSchema.properties.action.enum;
    assert(!actions.includes('describe'));
    actions.push('describe');
  }
  return copy;
}
