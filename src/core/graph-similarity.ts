/** Read-only layout hints. Never add these pairs to the association graph. */
import type {Database} from 'sqlite';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {acceptsUnlabelledLegacyVectors,legacyEmbeddingIdentity} from './embedding.js';
import type {MemoryNode} from './graph-memory.js';

type Cell = Pick<MemoryNode,'id'|'domain'|'layer'|'dimension'|'updatedAt'>;
type Space = {profile:string; key?:string; dimensions:number};
type Pair = [number,number,number];
type Hints = {profile:string; vectorCount:number; pairs:Pair[]};
type Vector = {index:number; values:Float32Array; top:[number,number][]; sum:number; squares:number};

function normalize(values:Float32Array){
  let total=0;
  for(let i=0;i<values.length;i++)total+=values[i]*values[i];
  if(!Number.isFinite(total)||total<=0)return false;
  const scale=1/Math.sqrt(total);
  for(let i=0;i<values.length;i++)values[i]*=scale;
  return true;
}
function dot(a:Float32Array,b:Float32Array){
  let sum=0,i=0;
  for(;i+3<a.length;i+=4)sum+=a[i]*b[i]+a[i+1]*b[i+1]+a[i+2]*b[i+2]+a[i+3]*b[i+3];
  for(;i<a.length;i++)sum+=a[i]*b[i];
  return Math.min(1,sum);
}
function consider(row:Vector,neighbor:number,score:number){
  row.sum+=score;
  row.squares+=score*score;
  const top=row.top;
  if(score<.55 || (top.length===3 && score<=top[2][1]))return;
  let i=top.length;
  while(i && top[i-1][1]<score)i--;
  top.splice(i,0,[neighbor,score]);
  if(top.length>3)top.pop();
}
// A high baseline is common with small embedding models. Require mutual
// nearest neighbors and a score above each end's local background.
async function nearby(group:Vector[], pairs:Pair[]){
  const count=group.length-1;
  if(!count)return;
  let deadline=performance.now()+6;
  for(let i=0;i<count;i++){
    const a=group[i];
    for(let j=i+1;j<=count;j++){
      const b=group[j],score=dot(a.values,b.values);
      consider(a,j,score);consider(b,i,score);
    }
    if(performance.now()>=deadline){await yieldTurn();deadline=performance.now()+6;}
  }
  const floors=group.map(row=>{
    if(count<6)return .65;
    const mean=row.sum/count;
    return Math.max(.55,Math.min(.94,mean+1.5*Math.sqrt(Math.max(0,row.squares/count-mean*mean))));
  });
  group.forEach((a,i)=>{
    for(const [j,score] of a.top){
      if(j<=i || score<Math.max(floors[i],floors[j]))continue;
      const b=group[j];
      if(b.top.some(([other])=>other===i))pairs.push([a.index,b.index,Math.round(score*10000)/10000]);
    }
  });
}

export class GraphSimilarity {
  // Only retain the last window's compact result, never the bodies or vectors.
  private cache?:{key:string;value:Promise<Hints>};
  constructor(private db:Database){}
  async forWindow(nodes:Cell[],space:Space){
    const epoch=space.key
      ? await this.db.get<{generation:number}>('SELECT generation FROM memory_embedding_spaces WHERE space_key=?',[space.key])
      : await this.db.get<{generation:string}>("SELECT value AS generation FROM memory_meta WHERE key='index_generation'");
    const key=JSON.stringify([space,epoch?.generation,nodes.map(n=>[n.id,n.domain,n.updatedAt,n.layer,n.dimension])]);
    if(this.cache?.key===key)return this.cache.value;
    const value=this.compute(nodes,space);
    this.cache={key,value};
    try{return await value;}
    catch(error){if(this.cache?.value===value)this.cache=undefined;throw error;}
  }
  private async compute(nodes:Cell[],space:Space):Promise<Hints>{
    const result:Hints={profile:space.profile,vectorCount:0,pairs:[]};
    const groups=new Map<string,Vector[]>();
    const entries=nodes.map((node,index)=>({node,index})).filter(({node})=>node.layer!=='L0'&&node.dimension!=='event');
    // Page the blobs, including the worst case of a fully chunked document.
    const batchSize=space.key?Math.max(1,Math.floor(4194304/(128*space.dimensions*4))):128;
    for(let start=0;start<entries.length;start+=batchSize){
      const batch=entries.slice(start,start+batchSize);
      const ids=JSON.stringify(batch.map(e=>e.node.id));
      type Row={id:string;embedding:Buffer};
      const rows=space.key?await this.db.all<Row[]>(`
        SELECT e.memory_id AS id,e.embedding FROM memory_profile_vectors e
        LEFT JOIN memory_profile_body_versions v ON v.memory_id=e.memory_id
        WHERE e.space_key=? AND e.kind='body' AND e.owner_id IN (SELECT value FROM json_each(?))
          AND e.owner_id=e.memory_id AND e.version=CAST(COALESCE(v.version,0) AS TEXT)
        ORDER BY e.owner_id,e.chunk`,[space.key,ids])
        :await this.db.all<Row[]>(`SELECT id,embedding FROM nodes WHERE id IN (SELECT value FROM json_each(?))
          AND (embedding_profile=? OR (?=1 AND embedding_profile IS NULL)) AND embedding IS NOT NULL`,
          [ids,legacyEmbeddingIdentity(),Number(acceptsUnlabelledLegacyVectors())]);
      const sums=new Map<string,Float32Array>();
      for(const {id,embedding} of rows){
        if(embedding.length!==space.dimensions*4)continue;
        const values=sums.get(id)??new Float32Array(space.dimensions);
        for(let i=0;i<values.length;i++)values[i]+=embedding.readFloatLE(4*i);
        sums.set(id,values);
      }
      for(const {node,index} of batch){
        const values=sums.get(node.id);
        if(!values||!normalize(values))continue;
        const key=JSON.stringify([node.domain.kind,node.domain.id]);
        const group=groups.get(key)??[];
        group.push({index,values,top:[],sum:0,squares:0});
        groups.set(key,group);
        result.vectorCount++;
      }
    }
    for(const group of groups.values())await nearby(group,result.pairs);
    return result;
  }
}
