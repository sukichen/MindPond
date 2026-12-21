import assert from 'node:assert/strict';
import type {GraphMemory} from '../../src/core/graph-memory.js';
import type {TrustedCallContext} from '../../src/core/trust.js';

type Store=Pick<GraphMemory,'getNodeById'|'getMemberships'>&{
  knowledgeReview:Pick<GraphMemory['knowledgeReview'],'manage'>,
  memoryOwners:Pick<GraphMemory['memoryOwners'],'ownerContext'>
};
export async function approveKnowledge(graph:Store,admin:TrustedCallContext,submission:any){
  assert.equal(submission.pendingReview,true);
  assert.equal(submission.published,false);
  assert.equal(submission.id,undefined);
  const manage=(input:object):Promise<any>=>graph.knowledgeReview.manage(input,admin);
  const row=await manage({action:'detail',id:submission.reviewId});
  assert.equal(row.state,'pending');
  assert(!row.blocked,row.reason);
  const result=await manage({action:'decide',decision:'approve',id:row.id,signature:row.signature,note:'Checked against fixture'});
  assert.equal(result.state,'approved');
  if(row.op==='office_save'){
    const node=await graph.getNodeById(result.id,{trackAccess:false,context:await graph.memoryOwners.ownerContext(submission.owner)});
    assert(node);
    assert.equal(node.content,row.request.input.content);
    return {...result,owner:submission.owner,memberships:await graph.getMemberships(node.id,{activeOnly:true})};
  }
  return result;
}
