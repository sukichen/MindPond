import {visibleEpisodes} from './schema.js';
import {DOMAIN_GRANT_SQL,OPEN_SESSION_SQL,resolveReadDomains} from '../domain.js';
import {packVector,unpackVector,similarity} from '../semantic-factors.js';
import type {MemoryQuery} from '../graph-types.js';
import {localText} from '../usage-context.js';
import {matchedKeys,contextRank,invalid,stale,type EpisodeSettings,type Situation} from './model.js';
import type {EpisodeStore} from './store.js';

export type CueEncoder={
  label:string;space:string;dimensions:number;
  encode:(text:string,role:'query'|'anchor')=>Promise<number[]>;
};
export type CueQuery={space:string;version:number;vector:Float32Array};
export type CueHealth={model:string|null;indexed:number;remaining:number;building:boolean;background:boolean};
export type CueBuild={completed:number;failed:number;skipped:number;busy:boolean;available:boolean};
type Point={id:string;seq:number;cues:string;revision:number};
type Row={seq:number;id:string;domain_kind:string;domain_id:string;conditions:string;vectors:Buffer};
const active=`n.state='active' AND (n.expires_at IS NULL OR n.expires_at>?) AND ${OPEN_SESSION_SQL}`;

// Nothing here is a grant. The ranked IDs still go through full episode,
// placement, provenance, condition, atomic group and delivery validation.
export class CueIndex {
  private building=false;
  private after=0;
  private retry=0;
  constructor(private s:EpisodeStore){}
  async status(cfg:EpisodeSettings,total:number):Promise<CueHealth>{
    const model=cfg.enabled&&cfg.semantic?await this.s.u.encoder().catch(()=>undefined):undefined;
    const indexed=model?(await this.s.db.get(`SELECT count(*) k FROM episode_cue_vectors v
      JOIN ${visibleEpisodes} n ON n.id=v.episode AND v.revision=n.revision
      WHERE v.space=? AND ${active}`,[model.space,this.s.u.now()])).k:0;
    return {model:model?.label??null,indexed,remaining:total-indexed,building:this.building,
      background:process.env.MINDPOND_SEMANTIC_BUILD!=='off'};
  }
  async background(){
    if(this.s.u.closing()||this.building||Date.now()<this.retry)return 0;
    const cfg=await this.s.settings();
    if(!cfg.enabled||!cfg.semantic)return 0;
    const result=await this.build(cfg.revision,8,()=>{});
    if(result.failed||!result.available)this.retry=Date.now()+30000;
    return result.completed;
  }
  async build(expected:number,limit:number,authorize:()=>void):Promise<CueBuild>{
    const report={completed:0,failed:0,skipped:0,busy:this.building,available:false};
    if(report.busy)return report;
    this.building=true;
    try{
      const cfg=await this.s.settings();
      if(cfg.revision!==expected)stale();
      if(!cfg.enabled||!cfg.semantic)invalid('Enable local semantic cues before indexing.');
      const encoder=await this.s.u.encoder().catch(()=>undefined);
      if(!encoder)return report;
      report.available=true;
      const pending=(after:number)=>this.s.db.all<Point[]>(`SELECT n.id,n.seq,n.cues,n.revision FROM ${visibleEpisodes} n
        WHERE n.seq>? AND ${active} AND NOT EXISTS(SELECT 1 FROM episode_cue_vectors v
          WHERE v.episode=n.id AND v.revision=n.revision AND v.space=?)
        ORDER BY n.seq LIMIT ?`,[after,this.s.u.now(),encoder.space,limit]);
      let points=await pending(this.after);
      if(!points.length&&this.after){this.after=0;points=await pending(0);}
      for(const point of points){
        if(this.s.u.closing())break;
        authorize();
        this.after=point.seq;
        // Inference is outside the writer. Encode each approved cue on its
        // own, never the whole receipt, a summary or a private chat history.
        const vectors:Buffer[]=[];
        try{
          for(const cue of JSON.parse(point.cues) as string[]){
            const vector=await encoder.encode(cue,'anchor');
            vectors.push(packVector(vector,encoder.dimensions));
          }
          if(!vectors.length)throw Error('missing_cue');
        }catch{
          if(++report.failed>=3)break;
          continue;
        }
        const saved=await this.s.u.write(async()=>{
          authorize();
          const current=await this.s.settings();
          if(!current.enabled||!current.semantic||current.revision!==expected)stale();
          const result=await this.s.db.run(`INSERT OR IGNORE INTO episode_cue_vectors(episode,space,revision,vectors)
            SELECT n.id,?,n.revision,? FROM ${visibleEpisodes} n WHERE n.id=? AND n.revision=? AND n.cues=? AND ${active}`,
            [encoder.space,Buffer.concat(vectors),point.id,point.revision,point.cues,this.s.u.now()]);
          return result.changes;
        });
        if(saved)report.completed++;else report.skipped++;
      }
      return report;
    }finally{this.building=false;}
  }

  async prepare(q:MemoryQuery,cfg:EpisodeSettings):Promise<CueQuery|undefined>{
    if(!cfg.enabled||!cfg.semantic||q.episodes===false||q.embedding?.length)return;
    const text=q.query?.trim()||q.queries?.[0]?.trim();
    if(!text||localText(text,10000)!==text)return;
    try{
      const model=await this.s.u.encoder(q.retrievalProfile);
      if(!model||!await this.s.db.get('SELECT 1 FROM episode_cue_vectors WHERE space=? LIMIT 1',[model.space]))return;
      const vector=unpackVector(packVector(await model.encode(text,'query'),model.dimensions));
      return {space:model.space,version:cfg.revision,vector};
    }catch{return;} // The lexical and reviewed graph channels remain available.
  }

  async rank(query:CueQuery,q:MemoryQuery,facts:Situation){
    const {space,vector}=query,dim=vector.length;
    const scope=q.operatorAll?'1':DOMAIN_GRANT_SQL;
    const grants=q.operatorAll?[]:[JSON.stringify(resolveReadDomains(q))];
    const groups=new Map<string,{id:string;score:number;matches:number}[]>();
    const now=this.s.u.now();
    // Page compressed vectors, keeping scalar scores, never all bodies.
    let after=0;
    for(;;){
      const rows=await this.s.db.all<Row[]>(`SELECT n.id,n.seq,n.domain_kind,n.domain_id,n.conditions,v.vectors
        FROM ${visibleEpisodes} n JOIN episode_cue_vectors v ON v.episode=n.id AND v.revision=n.revision
        WHERE v.space=? AND n.seq>? AND ${active} AND ${scope} ORDER BY n.seq LIMIT 128`,
        [space,after,now,...grants]);
      for(const row of rows){
        const keys=matchedKeys(row.conditions,facts);
        if(!keys||!row.vectors.length||row.vectors.length%dim)continue;
        let score=0;
        for(let i=0;i<row.vectors.length;i+=dim)
          score=Math.max(score,similarity(vector,unpackVector(row.vectors.subarray(i,i+dim))));
        const domain=JSON.stringify([row.domain_kind,row.domain_id]);
        if(!groups.has(domain))groups.set(domain,[]);
        groups.get(domain)!.push({id:row.id,score:Math.min(1,score),matches:keys.size});
      }
      if(rows.length<128)break;
      after=rows[rows.length-1].seq;
    }
    const top:{id:string;score:number;rank:number}[]=[];
    for(const entries of groups.values()){
      // Some encoders give even unrelated pairs high cosine similarity.
      // Measure the fraction of the remaining distance above a typical
      // in-scope match. Never use another owner's scores to set this level.
      entries.sort((a,b)=>b.score-a.score);
      const middle=entries.length>=3?entries[Math.floor(entries.length/2)].score:0;
      for(const row of entries){
        const score=middle<1?(row.score-middle)/(1-middle):0;
        if(score<=0||score<(q.minScore??.3))break;
        top.push({id:row.id,score,rank:contextRank(score,row.matches)});
      }
    }
    return new Map(top.sort((a,b)=>b.rank-a.rank).slice(0,96).map(e=>[e.id,e.score]));
  }
}
