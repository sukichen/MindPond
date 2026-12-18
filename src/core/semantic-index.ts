import type {Database} from 'sqlite';
import {packVector,projection,semanticKeys,similarity,unpackVector,vectorKey} from './semantic-factors.js';
import {getEmbeddingService,legacyEmbeddingIdentity} from './embedding.js';
import {getZhEmbeddingService,legacyZhEmbeddingIdentity,isChineseText,zhDims,zhEnabled} from './embedding-zh.js';
import {localInferenceStatus} from './local-inference.js';

export type SemanticModel={
  space:string;dimensions:number;chinese:boolean;
  service:{windows?(text:string):Promise<string[]>;generateEmbedding(text:string):Promise<number[]>};
};
type Source={seq:number;id:string;content:string;tags:string;version:number};
type Posting={id:string;version:number};
type Indexed={kind:string;key:string;vector:Float32Array;owners:Posting[]};
type Match={id:string;score:number;version:number;exactFactor?:boolean};
const empty=()=>({windows:[] as Match[],factors:[] as Match[]});

export function semanticModels():SemanticModel[]{
  if(!localInferenceStatus().enabled)return [];
  const main=getEmbeddingService();
  const models:SemanticModel[]=[{space:'w1:'+legacyEmbeddingIdentity(),dimensions:main.getDimensions(),chinese:false,service:main}];
  if(zhEnabled())models.push({space:'zh1:'+legacyZhEmbeddingIdentity(),dimensions:zhDims(),chinese:true,service:getZhEmbeddingService()});
  return models;
}

/** Derived data only. Posting ownership follows the canonical node, never a
 * term or model. A commit publishes every window and factor together. */
export class SemanticIndex {
  private cache=new Map<string,{generation:number;entries:Indexed[]}>();
  private before=new Map<string,number>();
  private paused=new Map<string,number>();
  constructor(private db:Database,private write:<T>(work:()=>Promise<T>)=>Promise<T>,
    private models=semanticModels(),private closing=()=>false){}
  get enabled(){return this.models.length>0;}
  async init(){
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS semantic_documents(
        space TEXT NOT NULL,memory_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,PRIMARY KEY(space,memory_id));
      CREATE INDEX IF NOT EXISTS semantic_owner ON semantic_documents(memory_id);
      CREATE TABLE IF NOT EXISTS semantic_vectors(
        space TEXT NOT NULL,key TEXT NOT NULL,kind TEXT NOT NULL,embedding BLOB NOT NULL,PRIMARY KEY(space,key));
      CREATE TABLE IF NOT EXISTS semantic_postings(
        space TEXT NOT NULL,key TEXT NOT NULL,memory_id TEXT NOT NULL,
        PRIMARY KEY(space,key,memory_id),
        FOREIGN KEY(space,key) REFERENCES semantic_vectors(space,key),
        FOREIGN KEY(space,memory_id) REFERENCES semantic_documents(space,memory_id) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS semantic_by_owner ON semantic_postings(space,memory_id);
      CREATE TABLE IF NOT EXISTS semantic_generations(space TEXT PRIMARY KEY,generation INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS semantic_changed AFTER UPDATE OF content,tags,superseded_by,layer ON nodes
      WHEN OLD.content IS NOT NEW.content OR OLD.tags IS NOT NEW.tags OR OLD.superseded_by IS NOT NEW.superseded_by OR OLD.layer IS NOT NEW.layer
      BEGIN DELETE FROM semantic_documents WHERE memory_id=OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS semantic_forget AFTER DELETE ON semantic_postings
      BEGIN
        DELETE FROM semantic_vectors WHERE space=OLD.space AND key=OLD.key
          AND NOT EXISTS(SELECT 1 FROM semantic_postings WHERE space=OLD.space AND key=OLD.key);
        UPDATE semantic_generations SET generation=generation+1 WHERE space=OLD.space;
      END;
      CREATE TRIGGER IF NOT EXISTS semantic_publish AFTER INSERT ON semantic_postings
      BEGIN INSERT INTO semantic_generations VALUES(NEW.space,1)
        ON CONFLICT(space) DO UPDATE SET generation=generation+1; END;
    `);
  }
  async coverage(profile?:SemanticModel){
    const spaces=[];
    for(const {space} of profile?[profile]:this.models){
      const counts=await this.db.get<{required:number;indexed:number}>(`
        SELECT count(*) required,count(d.memory_id) AS "indexed" FROM nodes n
        LEFT JOIN semantic_documents d ON d.memory_id=n.id AND d.space=?
        WHERE n.layer!='L0' AND n.superseded_by IS NULL`,[space]);
      const vectors=await this.db.get(`SELECT count(*) vectors,
        count(*) FILTER(WHERE kind='factor') factors FROM semantic_vectors WHERE space=?`,[space]);
      spaces.push({space,...counts,remaining:counts!.required-counts!.indexed,...vectors});
    }
    return spaces;
  }
  async build(limit:number,profile?:SemanticModel){
    let completed=0,failed=0;
    for(const model of profile?[profile]:this.models){
      if(this.closing()||(this.paused.get(model.space)??0)>Date.now())continue;
      const before=this.before.get(model.space)??Number.MAX_SAFE_INTEGER;
      const batch=await this.db.all<Source[]>(`SELECT n.rowid seq,n.id,n.content,n.tags,COALESCE(v.version,0) version
        FROM nodes n LEFT JOIN memory_profile_body_versions v ON v.memory_id=n.id
        WHERE n.layer!='L0' AND n.superseded_by IS NULL
        AND n.rowid<? AND NOT EXISTS(SELECT 1 FROM semantic_documents d WHERE d.space=? AND d.memory_id=n.id)
        ORDER BY n.rowid DESC LIMIT ?`,[before,model.space,limit]);
      let failures=0;
      if(!batch.length)this.before.delete(model.space);
      for(const row of batch){
        if(this.closing())break;
        try{if(await this.indexOne(row,model))completed++;}
        catch{
          failed++;
          // Continue past a bad item. Back off on repeated model failures.
          this.before.set(model.space,row.seq);
          if(++failures>=3){
            this.paused.set(model.space,Date.now()+30000);
            break;
          }
        }
      }
    }
    return {completed,failed};
  }
  private async indexOne(row:Source,model:SemanticModel){
    const {space,service}=model;
    const parts=new Map<string,{kind:string;text:string}>();
    if(!model.chinese||isChineseText(row.content)){
      const windows=await service.windows?.(row.content)??[];
      // The existing primary index already covers single-window documents.
      if(windows.length>1)for(const text of windows)parts.set(vectorKey('window',text),{kind:'window',text});
      for(const text of semanticKeys(row.content,JSON.parse(row.tags||'[]')))
        parts.set(vectorKey('factor',text),{kind:'factor',text});
    }
    const rows=parts.size?await this.db.all<{key:string;embedding:Buffer}[]>(
      'SELECT key,embedding FROM semantic_vectors WHERE space=? AND key IN (SELECT value FROM json_each(?))',
      [space,JSON.stringify([...parts.keys()])]):[];
    const vectors=new Map(rows.map(r=>[r.key,r.embedding]));
    for(const [key,part] of parts){
      if(this.closing())return false;
      if(!vectors.has(key))vectors.set(key,packVector(await service.generateEmbedding(part.text),model.dimensions));
    }
    return this.write(async()=>{
      const inserted=await this.db.run(`INSERT OR IGNORE INTO semantic_documents
        SELECT ?,n.id,? FROM nodes n LEFT JOIN memory_profile_body_versions v ON v.memory_id=n.id
        WHERE n.id=? AND n.layer!='L0' AND n.superseded_by IS NULL AND n.content=? AND n.tags IS ?
          AND COALESCE(v.version,0)=?`,[space,row.version,row.id,row.content,row.tags,row.version]);
      if(!inserted.changes)return false;
      for(const [key,{kind}] of parts){
        await this.db.run('INSERT OR IGNORE INTO semantic_vectors VALUES(?,?,?,?)',[space,key,kind,vectors.get(key)]);
        await this.db.run('INSERT INTO semantic_postings VALUES(?,?,?)',[space,key,row.id]);
      }
      return true;
    });
  }
  private async entries(model:SemanticModel){
    const {space}=model;
    const generation=(await this.db.get<{generation:number}>('SELECT generation FROM semantic_generations WHERE space=?',[space]))?.generation??0;
    const cached=this.cache.get(space);
    if(cached?.generation===generation)return cached.entries;
    const rows=await this.db.all<Array<{key:string;kind:string;embedding:Buffer;owners:string}>>(`
      SELECT v.key,v.kind,v.embedding,json_group_array(json_array(p.memory_id,d.version)) owners
      FROM semantic_vectors v JOIN semantic_postings p USING(space,key) JOIN semantic_documents d USING(space,memory_id)
      WHERE v.space=? GROUP BY v.key`,[space]);
    const entries=rows.filter(r=>r.embedding.length===model.dimensions).map(r=>({
      key:r.key,kind:r.kind,vector:unpackVector(r.embedding),
      owners:JSON.parse(r.owners).map(([id,version]:[string,number])=>({id,version})),
    }));
    this.cache.set(space,{generation,entries});
    while(this.cache.size>3)this.cache.delete(this.cache.keys().next().value!);
    return entries;
  }
  async search(text:string,scope:{where:string;params:unknown[]},limit:number,profile?:SemanticModel,queryVector?:number[]){
    if(!this.enabled)return empty();
    const allowed=await this.db.all<{id:string;version:number}[]>(`SELECT n.id,COALESCE(v.version,0) version
      FROM nodes n LEFT JOIN memory_profile_body_versions v ON v.memory_id=n.id WHERE ${scope.where}`,scope.params);
    const eligible=new Map(allowed.map(r=>[r.id,r.version]));
    if(!eligible.size)return empty();
    const exact=new Set(semanticKeys(text,[],12).map(k=>vectorKey('factor',k)));
    const windows=new Map<string,Match>(),factors=new Map<string,Match>();
    for(const model of profile?[profile]:this.models){
      if(model.chinese&&!isChineseText(text))continue;
      const entries=await this.entries(model);
      if(!entries.length)continue;
      const query=queryVector??await model.service.generateEmbedding(text);
      if(query.length!==model.dimensions)continue;
      const groups=new Map<string,{vectors:Float32Array[];peak:number;exact:number}>();
      for(const entry of entries){
        let score:number|undefined;
        for(const posting of entry.owners){
          const {id,version}=posting;
          if(eligible.get(id)!==version)continue;
          score??=similarity(query,entry.vector);
          if(entry.kind==='window'){
            if(score>(windows.get(id)?.score??.30))windows.set(id,{id,version,score});
          }else{
            const g=groups.get(id)??{vectors:[],peak:0,exact:0};
            g.vectors.push(entry.vector);g.peak=Math.max(g.peak,score);
            if(exact.has(entry.key))g.exact++;
            groups.set(id,g);
          }
        }
      }
      for(const [id,g] of groups){
        const mean=new Float32Array(query.length);
        for(const v of g.vectors)for(let i=0;i<v.length;i++)mean[i]+=v[i];
        const cos=similarity(query,mean)/Math.sqrt(similarity(mean,mean)||1);
        const span=process.env.MINDPOND_FACTOR_PROJECTION==='1'?projection(query,g.vectors):0;
        const score=Math.max(g.peak,cos,span*.9)+Math.min(.2,.08*g.exact);
        if(score>(factors.get(id)?.score??.35))factors.set(id,{id,version:eligible.get(id)!,score,exactFactor:g.exact>0});
      }
    }
    const top=(hits:Map<string,Match>)=>[...hits.values()].sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,limit);
    return {windows:top(windows),factors:top(factors)};
  }
}
