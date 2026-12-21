/** Offline developer review. Field evidence and controlled QA stay separate. */
import { readFile, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { buildHash, gaps, problems, usageReportSchema, type UsageReport } from '../src/core/usage-report.js';

const verdict = z.enum(['correct','supported','wrong']);
const score = z.discriminatedUnion('source',[
  z.strictObject({source:z.literal('pending')}),
  z.strictObject({source:z.enum(['model','replay']),verdict,traceSha256:buildHash}),
]);
// Array positions are the indices in the pinned cleaned dataset. No prompts,
// responses or judge reasoning are accepted in this file.
export const scorecard = z.strictObject({
  format:z.literal('mindpond.longmemeval-s.v1'),buildId:buildHash,protocolSha256:buildHash,
  datasetSha256:z.literal('d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442'),
  rows:z.array(score).length(500)
});
type Card=z.infer<typeof scorecard>;
const pct=(hits:number,n:number)=>n?(100*hits/n).toFixed(1)+'%':'未知';
const fraction=(hits:number,n:number)=>n?hits+' / '+n+'（'+pct(hits,n)+'）':'未知';
const sum=(obj:Record<string,number>)=>Object.values(obj).reduce((n,i)=>n+i,0);
const abbrev=(id:string)=>id.slice(0,12);
export function benchmark(before:Card,after:Card){
  if(before.protocolSha256!==after.protocolSha256)throw Error('模型、预算或评测协议不一致，不能配对。');
  let oldRight=0,oldBonus=0,right=0,bonus=0,replayed=0,pending=0,wins=0,losses=0;
  for(let index=0;index<500;index++){
    const a=before.rows[index],b=after.rows[index];
    if(a.source==='pending')throw Error('全量基线缺少判分。');
    oldRight+=Number(a.verdict==='correct');
    oldBonus+=Number(a.verdict==='supported');
    if(b.source==='pending'){pending++;continue;}
    if(b.source==='replay'){
      if(a.traceSha256!==b.traceSha256||a.verdict!==b.verdict)
        throw Error('回放材料或判分不一致，请重新评测有变化的题目。');
      replayed++;
    }
    right+=Number(b.verdict==='correct');
    bonus+=Number(b.verdict==='supported');
    wins+=Number(a.verdict!=='correct'&&b.verdict==='correct');
    losses+=Number(a.verdict==='correct'&&b.verdict!=='correct');
  }
  const lines=['## LongMemEval-S 基础回归','',
    '基线 '+abbrev(before.buildId)+'　首答 '+fraction(oldRight,500)+'，证据充分补计 '+oldBonus+'，合计 '+fraction(oldRight+oldBonus,500)+'。',
    '候选 '+abbrev(after.buildId)+'　模型判分 '+(500-pending-replayed)+' 题，同输入回放 '+replayed+' 题，待重测 '+pending+' 题。'];
  if(pending){
    lines.push('**全量未验证**。已核对的 '+(500-pending)+' 题中，首答正确 '+right+' 题，证据充分另计 '+bonus+' 题。缺失题保留未知。');
  }else{
    lines.push('候选首答 '+fraction(right,500)+'，证据充分补计 '+bonus+'，合计 '+fraction(right+bonus,500)+'。',
      '首答逐题变化　由错变对 '+wins+'，由对变错 '+losses+'。'+
      (right<oldRight||right+bonus<oldRight+oldBonus?'存在总分回退。':'两种口径的总分均未下降。'));
    if(replayed)lines.push('回放仅能检查给定历史输出时的兼容性，无法衡量模型再次采样的波动。');
  }
  return {lines,passed:pending===0&&right>=oldRight&&right+bonus>=oldRight+oldBonus};
}

const issueNames={
  missed:'该找的记忆没找到',irrelevant:'结果不相关',incorrect:'内容有误',outdated:'内容过期',incomplete:'信息不全',
  bad_link:'关联不当',misapplied:'材料够用但使用有误',not_recalled:'未主动检索',not_saved:'未主动保存',not_linked:'未主动关联'
};
const next={
  missed:'用原权限和预算检查是否已保存、是否可读、补读能否补齐证据。',
  irrelevant:'核对场景、适用条件和多轮补读后保留的无关材料。',
  incorrect:'对照原始来源，检查整理是否把推测写成了事实。',
  outdated:'检查新旧版本、生效日期及矛盾信息的提示。',
  incomplete:'核实原文、例外和跨会话前提是否在整理时丢失。',
  bad_link:'抽查关联依据及生效范围，验证错误关系是否带偏后续行动。',
  misapplied:'在固定材料下复核宿主读法、指令与答案，单独定位模型错误。',
  not_recalled:'检查宿主在任务起点和遇到缺口时是否提供了回忆机会。',
  not_saved:'检查里程碑的写入提示、权限及保存失败的回执。',
  not_linked:'核对新记忆形成时是否能看到真正用过的旧记忆和版本。'
};
const what={memory:'记忆',association:'关联',curation:'整理',retrieval:'检索',guidance:'Agent 指引',upgrade:'版本升级'};
type Problem=keyof typeof issueNames;
type Counts=UsageReport['current'];
const observations=(c:Counts,k:Problem)=>k in c.ratings?c.ratings[k as typeof problems[number]]:c.gaps[k as typeof gaps[number]];
function metrics(c:Counts){
  return [
    ['检索回执',String(c.recalls)],['其中空结果',String(c.empty)],
    ['工作台搜索',String(c.channels.workbench)],
    ['Agent 明确判断 / 宿主非空回执',fraction(c.host.assessed,c.host.nonempty)],
    ['至少采用一条 / 宿主有判断的回执',fraction(c.host.withUse,c.host.assessed)],
    ['关联结果有明确判断 / 含关联结果',fraction(c.linkedAssessed,c.withLinks)],
    ['采用关联结果 / 关联结果有判断',fraction(c.withLinkedUse,c.linkedAssessed)],
    ['用户首次评价 / 带版本的回执',fraction(sum(c.ratings),c.recalls-c.channels.legacy)],
    ['有帮助 / 有需求的首次评价',fraction(c.ratings.helpful,sum(c.ratings)-c.ratings.neutral)],
    ['记忆有帮助或给够材料 / 有需求的首次评价',fraction(c.ratings.helpful+c.ratings.misapplied,sum(c.ratings)-c.ratings.neutral)],
    ['手动报告遗漏',String(sum(c.gaps))],['待复核的 Agent 线索',String(c.review.pending)],
    ['登记改动',String(sum(c.changes))],['后续有帮助',String(c.checks.helped)],['后续仍有问题',String(c.checks.recurred)]
  ];
}
export function field(report:UsageReport,previous?:UsageReport){
  if(previous&&previous.days!==report.days)throw Error('反馈统计周期不同，请按相同天数重新导出。');
  const c=report.current,p=previous?.current??report.previous;
  const version=(x:Counts)=>x.singleBuild?abbrev(x.singleBuild):x.recalls?'混合或未知':'无检索';
  const lines=['## 实际使用','',
    '统计截至 UTC '+report.utcDate+'，每期 '+report.days+' 天。本期构建 '+version(c)+'，对照构建 '+version(p)+'。'+
    (previous?'对照使用另一个导出文件，截止日期为 '+previous.utcDate+'。':'对照使用紧邻的上一个周期。'),
    '每页对应一条回执。使用报告、用户评价与真实任务总数的口径不同。未反馈的数据保留为未知。','',
    '| 指标 | 本期 | 对照 |','| --- | ---: | ---: |'];
  const other=metrics(p);
  metrics(c).forEach(([name,n],i)=>lines.push('| '+name+' | '+n+' | '+other[i][1]+' |'));
  lines.push('','「材料够用但用错了」在记忆侧单独补计 '+c.ratings.misapplied+' 次。这是用户对实际工作的判断，不计入任务完成数或受控评测。',
    '','### 后续使用','');
  if(!c.followups.length)lines.push('没有实际复验，改动效果未知。');
  for(const f of c.followups)lines.push('- '+issueNames[f.problem]+' → '+what[f.change]+'，'+f.cases+
    ' 个问题。有帮助 '+f.helped+' 次，仍有问题 '+f.recurred+' 次。曾经通过后再次有效 '+f.sustained+
    ' 次，复发 '+f.relapsed+' 次。至少 7 天后有帮助 '+f.weekHelped+' 次，仍有问题 '+f.weekRecurred+' 次。');
  if(c.followups.length&&!c.followups.some(f=>f.weekHelped+f.weekRecurred))
    lines.push('尚无改动至少 7 天后的使用记录，持续效果未知。');
  lines.push('','### 下一轮核查','');
  const todo=[...problems,...gaps].map(key=>({key,n:observations(c,key),prev:observations(p,key),
    unresolved:c.followups.filter(f=>f.problem===key).reduce((n,f)=>n+f.recurred,0)}))
    .filter(x=>x.n+x.unresolved>0).sort((a,b)=>b.unresolved-a.unresolved||b.n-a.n);
  for(const item of todo)lines.push('- '+issueNames[item.key]+'　首次报告 '+item.n+'，对照 '+item.prev+
    '，复验仍有问题 '+item.unresolved+' 次。'+next[item.key]);
  if(!todo.length)lines.push('本期没有收到明确的问题反馈。请核对评价覆盖情况。');
  if(c.review.pending)lines.push('另有 '+c.review.pending+' 条 Agent 建议待核实，在本机查看原始证据。');
  if(!sum(c.ratings))lines.push('缺少用户评价，无法判断对实际工作是否有帮助。');
  lines.push('','优先检查复验仍出错的问题。固定版本、任务类型、权限和预算，补一个可公开复现的回归用例。'+
    '改动后重新跑基础评测，在原问题登记改动，并用下一次相似任务独立复验。汇总只提供排查方向，不能证明因果。');
  return lines;
}

async function read<T>(file:string,schema:z.ZodType<T>):Promise<T>{
  if((await stat(file)).size>2_000_000)throw Error('汇总文件过大。请提供指标或逐题状态，不要提交数据库或原始对话。');
  try{return schema.parse(JSON.parse(await readFile(file,'utf8')));}
  catch{throw Error('文件格式或计数无效。请核对数据集、完整性和导出版本。');}
}
async function main(){
  const {values:v}=parseArgs({options:{usage:{type:'string'},previous:{type:'string'},baseline:{type:'string'},
    candidate:{type:'string'},'require-full':{type:'boolean'}}});
  if((!v.usage&&!v.candidate)||!!v.baseline!==!!v.candidate||v.previous&&!v.usage)
    throw Error('npm run feedback:review -- [--usage usage.json [--previous previous.json]] [--baseline baseline.json --candidate candidate.json] [--require-full]');
  const baseline=v.baseline?await read(v.baseline,scorecard):undefined;
  const candidate=v.candidate?await read(v.candidate,scorecard):undefined;
  const usage=v.usage?await read(v.usage,usageReportSchema):undefined;
  const previous=v.previous?await read(v.previous,usageReportSchema):undefined;
  const comparison=baseline&&candidate?benchmark(baseline,candidate):undefined;
  const out=['# MindPond 反馈复核','',...(comparison?.lines??['## LongMemEval-S 基础回归','','未提供成对的 500 题评测，全量未验证。'])];
  if(usage&&candidate&&usage.current.singleBuild!==candidate.buildId)
    out.push('','当前使用样本未能对应到候选的单一构建。两项结果请分开解读。');
  if(usage)out.push('',...field(usage,previous));
  console.log(out.join('\n'));
  if(v['require-full']&&!comparison?.passed)process.exitCode=2;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(error=>{console.error(error instanceof Error?error.message:'无法读取反馈文件。');process.exitCode=1;});
}
