// Diagnostic prototype, no database or network access. One already isolated
// library, one embedding profile. Owner/ACL/version checks belong to the
// caller. Do not mix domains or let a proposal grant access to an original.
// Input is Map<id, unit vector>. Each optional report is one independent
// historical task, containing unit vectors for its short query, any actual
// search alternatives and its adopted originals. No feedback from the current
// task. Dense factorization is intended only for small, offline studies.
const dot=(a,b)=>{let s=0;for(let i=0;i<a.length;i++)s+=a[i]*b[i];return s};
const diff=(a,b,k=1)=>Float64Array.from(a,(x,i)=>x-k*b[i]);
function unit(x){
  const n=Math.sqrt(dot(x,x));
  if(!(n>1e-12&&Number.isFinite(n)))return null;
  return Float64Array.from(x,v=>v/n);
}
function mean(X){
  const out=new Float64Array(X[0].length);
  for(const x of X)for(let j=0;j<out.length;j++)out[j]+=x[j]/X.length;
  return out;
}
function direction(C){
  // Power iteration uses no query. Return no proposal on unstable data.
  let axis=unit(C.reduce((a,b)=>dot(a,a)>dot(b,b)?a:b));
  for(let i=0;i<512&&axis;i++){
    const t=new Float64Array(axis.length);
    for(const v of C){
      const k=dot(axis,v);
      for(let j=0;j<t.length;j++)t[j]+=v[j]*k;
    }
    const next=unit(t);
    if(next&&dot(next,axis)>1-1e-14)return next;
    axis=next;
  }
  return null;
}
function shrink(groups,d){
  const rows=[];
  for(const group of groups){
    if(group.length<2)continue;
    const m=mean(group);
    for(const x of group)rows.push(Float64Array.from(x,(v,i)=>(v-m[i])/Math.sqrt(group.length)));
  }
  const ridge=rows.reduce((s,x)=>s+dot(x,x),0)/d;
  if(!(ridge>1e-12))return;
  // Only solve in the span of within-task differences. Use a Cholesky
  // factor to share the cost of the projection over all visible originals.
  const L=[];
  for(const [i,x] of rows.entries()){
    const r=new Float64Array(rows.length);
    for(let j=0;j<i;j++)r[j]=(dot(x,rows[j])-dot(r,L[j]))/L[j][j];
    r[i]=Math.sqrt(ridge+dot(x,x)-dot(r,r));
    if(!(r[i]>0))return;
    L.push(r);
  }
  return x=>{
    const t=new Float64Array(rows.length);
    for(let j=0;j<rows.length;j++)t[j]=(dot(rows[j],x)-dot(L[j],t))/L[j][j];
    return t;
  };
}
export function fit(points,reports=[]){
  const entries=[...points.entries()];
  const docs=entries.map(([,x])=>x);
  const empty=()=>({pc:null,full:null});
  if(!docs.length||!docs[0].length||reports.some(row=>row.length<2))return empty;
  const d=docs[0].length;
  for(const v of docs.concat(reports.flat()))if(v.length!==d||Math.abs(dot(v,v)-1)>1e-5||!Number.isFinite(dot(v,v)))return empty;
  const m=mean(docs);
  const axis=direction(docs.map(x=>diff(x,m)));
  const weak=reports.length>=2?shrink(reports,d):undefined;
  const view=x=>{
    const y=diff(x,m),t=weak?.(y);
    const magnitude=t?Math.sqrt(dot(y,y)-dot(t,t)):0;
    return {pc:axis?unit(diff(y,axis,dot(y,axis))):null,full:magnitude>1e-12?{y,t,magnitude}:null};
  };
  const library=entries.map(([id,vector])=>[id,view(vector)]);
  return query=>{
    if(query.length!==d||!(Math.abs(dot(query,query)-1)<=1e-5))return empty();
    const q=view(query);
    const pick=method=>{
      let best=0,which=null;
      const a=q[method];
      if(!a)return null;
      for(const [id,row] of library){
        const b=row[method];
        if(!b)continue;
        const value=method==='pc'?dot(a,b):(dot(a.y,b.y)-dot(a.t,b.t))/(a.magnitude*b.magnitude);
        if(value>best+1e-12){best=value;which=id;}
        else if(Math.abs(value-best)<=1e-12)which=null;
      }
      return which;
    };
    return {pc:pick('pc'),full:pick('full')};
  };
}
