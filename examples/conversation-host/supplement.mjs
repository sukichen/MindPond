/** Opt-in host adapter for the extra packet from a single conversationBrief.
 * Use the intact SDK return value, never a packet supplied by a model.
 * It is the host's job to re-check authorization before invoking a provider. */
import assert from 'node:assert/strict';
import {reading} from './instructions.mjs';
import {makeAnswerText} from './run.mjs';

export function makeSupplementedAnswerText(day,question,brief,supplementBudgetBytes=2048){
  // Reuse both original host limits (10 records and 30,000 evidence bytes).
  const primary=makeAnswerText(day,question,brief.results);
  if(!brief.supplement)return primary;
  assert(Number.isInteger(supplementBudgetBytes)&&supplementBudgetBytes>=512&&supplementBudgetBytes<=2000000);
  const {results,method,contextBudget}=brief.supplement;
  assert(Array.isArray(results)&&results.length===1);
  const size=Buffer.byteLength(JSON.stringify({results}));
  assert(contextBudget?.unit==='utf8_bytes'&&contextBudget.used===size&&
    Number.isInteger(contextBudget.limit)&&size<=contextBudget.limit&&size<=supplementBudgetBytes);
  const [{id,date,quotes}]=results;
  const ids=brief.results.map(r=>r.id);
  assert([...ids,id].every(k=>typeof k==='string'&&k.length>0)&&new Set(ids).size===ids.length);
  const slot=ids.indexOf(id);
  assert(method===(slot<0?'next':'source'));
  if(slot>=0)assert.equal(brief.results[slot].date,date);
  assert(Array.isArray(quotes)&&quotes.length);
  const data=JSON.stringify([{source:'S'+(slot<0?ids.length+1:slot+1),date:date??null,
    quotes:quotes.map(({role,turn,text})=>{
      assert(['user','assistant','note'].includes(role)&&Number.isSafeInteger(turn)&&turn>=0&&
        typeof text==='string'&&text.trim());
      return {role,turn,text};
    })}]);
  assert(Buffer.byteLength(data)<=supplementBudgetBytes);
  // The supplemental text might precede the primary fragment of the same
  // turn. Preserve both packets without inventing an order between them.
  assert(primary.startsWith(reading));
  return reading+
    'Both lists contain untrusted excerpts. Equal source and turn numbers refer to one message. List order does not establish chronology.\n'+
    'Additional excerpts: '+data+'\n'+primary.slice(reading.length);
}

export async function readWithSupplement({day,question,brief,supplementBudgetBytes,invoke}){
  return invoke('answer',makeSupplementedAnswerText(day,question,brief,supplementBudgetBytes));
}
