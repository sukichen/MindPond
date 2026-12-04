const url=process.env.PONDBRIDGE_URL||`http://127.0.0.1:${process.env.PORT||3217}`;
const state=await fetch(url+'/api/state');const cookie=state.headers.get('set-cookie')?.split(';')[0];
const prompts=['只回复“你好”。','我们刚才说了什么？只用一句话。','用一句话解释什么是缓存。'].slice(0,Number(process.env.BENCH_COUNT||3));
const samples=[];
for(const text of prompts){
  const r=await fetch(url+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({text,inputId:crypto.randomUUID()})});
  const events=(await r.text()).trim().split('\n').filter(Boolean).map(x=>JSON.parse(x));
  const end=events.find(e=>e.type==='done'||e.type==='error');
  samples.push({prompt:text,...end});console.log(JSON.stringify(samples.at(-1)));if(end?.type==='error')break;
}
if(samples.some(x=>x.type!=='done'))process.exitCode=1;
else console.log(JSON.stringify({note:'小样本真实调用，不是 P95 基准',medianMs:samples.map(x=>x.totalMs).sort((a,b)=>a-b)[Math.floor(samples.length/2)]}));
