import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

class Element {
  constructor(tag) { Object.assign(this,{tag,children:[],dataset:{},hidden:false,value:''}); }
  append(...children){ this.children.push(...children); }
  replaceChildren(...children){ this.children=children; }
  setAttribute() {}
  focus(){this.focused=true;}
  select(){this.selected=true;}
  after(child){ this.append(child); }
}
const all=el=>[el,...el.children.flatMap(all)];
const roots={officeView:new Element('main'),officeTabScene:new Element('button')};
const window={MindPondOfficeMarkdown:{render:text=>Object.assign(new Element('p'),{textContent:text})}};
const queue={id:'task',title:'离线验收',ownerId:'role',status:'review',revision:3,revisionsRequested:0,summary:'已交付',
  lastReportedAt:1794000000000,needsAttention:false,reviewSuggested:false,
  checks:[{criterion:'依赖已校验',status:'verified',hasEvidence:true,conclusion:'pass',observed:'缓存完整',evidenceVersion:'candidate-a'}]};
const task={...queue,goal:'离线验收',acceptance:'校验依赖',guidance:{},rooms:[],outcomes:[],
  delivery:{summary:'已交付',checks:[{criterion:'确认脚本',activity:'inspection',status:'verified'}]},
  toolchain:{tools:[{name:'compiler',path:'/opt/tools/compiler',version:'1.0'}],files:[{path:'/build/input',access:'read'}]},
  deliveryInput:{basis:'reported_digest_matched',title:'生成包清单',materialId:'frozen-input',version:'candidate-a',sha256:'a'.repeat(64)},
  progress:{note:'已完成第一轮取证',reportedAt:queue.lastReportedAt,materialId:'evidence'},
  evidenceIndex:{arguments:{action:'evidence_index',taskId:'task'}}};
const releaseAssessment={status:'pending',counts:{total:1,hold:0,pending:1,ready:0},
  reasons:[{code:'evidence_unavailable',taskId:'task',title:'备份验证',criterion:'恢复校验'}],
  taskAcceptance:{accepted:0,awaitingReview:1},
  recordCall:{arguments:{action:'record_assessment',officeId:'office',snapshotId:'fixture-snapshot'}}};
let riskReview=null;
const calls=[];
let clipboard='';
const api=async (path,args)=>{
  calls.push({path,args});
  if(path==='guided-tasks/usage')return {
    billable:{reportedMicrousd:null,estimatedMicrousd:100,missingCostEntries:0},
    task:{recordedChanges:2,assignmentToClaimMs:null,claimToSubmissionMs:700,submissionToReviewMs:null},
    entries:[{model:'DeepSeek',phase:'work',meter:'local',inputTokens:100,outputTokens:3}]
  };
  if(path==='guided-tasks/launcher-grant')return {token:'fixture-token',expiresAt:1800000600000};
  if(path==='guided-tasks/settings'){riskReview=args.riskReview;return {};}
  if(path==='guided-tasks/readiness')return {binding:{lastContactAt:1},memory:{chat:{fresh:true,retrieval:{
    profile:'legacy',requestedProfile:'specialist-v1',fallbackReason:'active_profile_not_configured',vector:'unavailable',textAvailable:true
  }}}};
  if(args.action==='review_packet')return {
    submissionId:'submission',checkCount:1,requiredCount:1,pendingCount:1,missingCheckIds:[],missingDelivery:false,
    targetVersion:'candidate-a',nextCheckOffset:null,checks:queue.risk.checks
  };
  if(args.action==='get'||args.action==='create')return {task};
  if(path==='task-console')return {officeId:args.officeId,counts:{review:1,blocked:1},releaseAssessment,
    supervisorId:'role',supervisorMode:'observe',policyRevision:1,reviewMode:'exceptions',priorities:[
      {id:'other-page',status:'review',title:'下一页任务',total:1}
    ],members:[{id:'role',name:'构建专家',taskId:'task',taskTitle:'离线验收',taskStatus:'review',pending:2,processing:1}],
    tasks:[{...task,ownerName:'构建专家',updatedAt:1794000000000}],
    activity:[
      {kind:'message',id:'message-1',actor:'发布主管',recipient:'构建专家',preview:'新消息',status:'processing',at:1794000000000},
      {kind:'progress',id:'shared-evidence',taskId:'task',actor:'构建专家',preview:'ABI 对照',at:1793999999900}
    ]};
  if(path==='message')return {message:{senderName:'发布主管',recipientName:'构建专家',state:'processing',
    body:'**请核对目标 ABI**',sentAt:1794000000000}};
  if(path==='records')return {records:[{payload:{title:'ABI 对照',summary:'候选与目标 ABI 不一致。',materialIds:[]}}]};
  if(args.action==='evidence_index')return {evidence:[{title:'另一专业的取证',version:'candidate-a',reportedBy:'role',materialId:'peer'}]};
  return {tasks:[queue],reviewMode:'exceptions',policyRevision:1,supervisorId:'role',nextAfterId:null,riskReview};
};
vm.runInNewContext(await fs.readFile(new URL('../web/office-guided-tasks.js',import.meta.url),'utf8'),{
  window,crypto:webcrypto,URL,navigator:{clipboard:{writeText:async text=>{clipboard=text;}}},location:{href:'https://example.test/prefix/collaboration'},document:{createElement:tag=>new Element(tag),getElementById:id=>roots[id]}
});
const fixture={office:{office:{id:'office',state:'active'},seats:[{enabled:true}]},logged:true,generation:1,authEpoch:1};
const app=window.MindPondOfficeGuidedTasks.mount({getState:()=>fixture,api,run:callback=>callback(),setRoomTab:()=>{},
  notice:()=>{},memberForSeat:()=>({id:'role',state:'active',name:'主管'}),confirmAction:()=>true,
  showMaterial:(id)=>calls.push({materialId:id}),download:(text,filename)=>calls.push({text,filename}),openRole:id=>calls.push({roleId:id})});
const find=text=>all(roots.officeView).find(el=>el.textContent===text);
await app.refresh({force:true});
const panel=roots.officeView.children[0];
panel.hidden=false;
const filter=all(panel).find(el=>el.tag==='select');
filter.value='attention';
filter.onchange();
await new Promise(resolve=>setImmediate(resolve));
assert.equal(calls.at(-1).args.action,'review_queue');
assert(find('已交付 · 待验收'));
assert(find('负责人已验证 · 依赖已校验'));
assert(find('观测 · 缓存完整'));
assert(find('证据版本 · candidate-a'));
assert(all(panel).some(el=>el.textContent?.startsWith('最近报告 · ')));
find('验收…').onclick();
await new Promise(resolve=>setImmediate(resolve));
assert(find('保存验收'));
await app.openTask('task');
assert(find('已完成第一轮取证'));
assert(find('负责人报告的摘要与任务输入一致 · '));
assert(find('a'.repeat(64)));
assert(find('取证方式 · 只读取证'));
assert(find('compiler · /opt/tools/compiler · 声明版本 1.0'));
find('下载工具链清单').onclick();
assert.equal(calls.at(-1).filename,'office-toolchain.json');
assert.deepEqual(JSON.parse(calls.at(-1).text),task.toolchain);
find('生成包清单').onclick();
assert.equal(calls.at(-1).materialId,'frozen-input');
find('查看同批共享证据').onclick();
await new Promise(resolve=>setImmediate(resolve));
find('另一专业的取证').onclick();
assert.equal(calls.at(-1).materialId,'peer');
let shown;
window.MindPondTaskRecording={show(_body,data,page){shown={data,page};return true;}};
find('模型用量').onclick();
await new Promise(resolve=>setImmediate(resolve));
assert.equal(calls.at(-1).path,'guided-tasks/usage');
assert.equal(shown.data.entries[0].model,'DeepSeek');
assert.equal(shown.data.billable.estimatedMicrousd,100);
await shown.page(undefined,{key:'import'},7);
assert.deepEqual({...calls.at(-1).args},{officeId:'office',taskId:'task',before:undefined,entry:{key:'import'},recordingRevision:7});
console.log('PASS task UI: compact review, explicit acceptance, and separate local/billable usage');

const findLabel=text=>all(panel).find(el=>el.tag==='label'&&el.textContent===text);
find('主管与验收设置').onclick();
const riskEnabled=findLabel('开启风险验收').children[0];
assert.equal(riskEnabled.checked,false,'the feature is disabled until the operator enables it');
riskEnabled.checked=true;riskEnabled.onchange();
findLabel('常规项抽查百分比（全审为 100%）').children[0].value='20';
findLabel('主管权限').children[0].value='observe';
all(panel).find(el=>el.tag==='form').onsubmit({preventDefault(){}});
await new Promise(resolve=>setImmediate(resolve));
assert.equal(calls.find(c=>c.path==='guided-tasks/settings').args.riskReview.samplePercent,20);
assert.equal(calls.find(c=>c.path==='guided-tasks/settings').args.supervisorMode,'observe');
queue.risk={submissionId:'submission',requiredCount:1,pendingCount:1,missingCheckIds:[],checks:[
  {index:0,criterion:'ABI',evidenceStatus:'referenced',observed:'ABI 118',activity:'inspection',reasons:['sample']}
]};
await app.refresh({force:true});
find('打开核验清单').onclick();
await new Promise(resolve=>setImmediate(resolve));
assert(find('记录独立核验'));
assert(find('报告观测 · ABI 118'));
assert(find('取证方式 · 只读取证'));
assert(findLabel('取证方式（可选）'));
assert.equal(calls.at(-1).args.action,'review_packet');
console.log('PASS risk review UI: opt-in settings and evidence packet');

const dashboard=roots.officeView.children.find(el=>el.id==='officeTaskDashboard');
panel.hidden=true;dashboard.hidden=false;
await app.refresh();
assert.equal(calls.at(-1).path,'task-console');
assert(find('任务清单'));
assert(find('协作动态'));
assert(find('待处理 2 · 处理中 1'));
assert(find('主管权限 · 仅观察'));
assert(find('放行检查 · 待核验'));
assert(find('材料或附件已失效'));
assert(find('标记 1 项 · 正式验收 0 项 · 待验收 1 项'));
assert(find('负责人报告未通过 · 下一页任务'));
find('记录判断').onclick();
await new Promise(resolve=>setImmediate(resolve));
assert(calls.some(c=>c.args?.action==='record_assessment'&&c.args.snapshotId==='fixture-snapshot'));
assert(find('已留档'));
const buttonAround=content=>all(dashboard).find(el=>el.tag==='button'&&el.children.includes(find(content)));
buttonAround('发布主管 → 构建专家').onclick();
await new Promise(resolve=>setImmediate(resolve));
assert.equal(calls.at(-1).path,'message');
assert(find('**请核对目标 ABI**'));
buttonAround('ABI 对照').onclick();
await new Promise(resolve=>setImmediate(resolve));
const opened=find('候选与目标 ABI 不一致。');
assert(opened);
await app.refresh();
assert.equal(find('候选与目标 ABI 不一致。'),opened,'automatic refresh preserves opened evidence');
find('查看关联任务').onclick();
await new Promise(resolve=>setImmediate(resolve));
const draft=all(dashboard).find(el=>el.tag==='form');
draft.oninput();
await app.refresh();
assert.equal(all(dashboard).find(el=>el.tag==='form'),draft,'automatic refresh preserves a task rule draft');
assert.equal(app.hasDraft(),true);
find('证据').onclick();
await new Promise(resolve=>setImmediate(resolve));
assert.equal(calls.at(-1).args.activity,'evidence');
dashboard.hidden=true;panel.hidden=false;
await app.openTask('task');
find('设置放行规则').onclick();
await new Promise(resolve=>setImmediate(resolve));
findLabel('放行规则').children[0].value='require_evidence';
all(panel).find(el=>el.tag==='form').onsubmit({preventDefault(){}});
await new Promise(resolve=>setImmediate(resolve));
const releaseSave=calls.find(c=>c.args?.action==='set_release_rule');
assert.equal(releaseSave.args.releaseRule,'require_evidence');
assert.equal(releaseSave.args.expectedRevision,task.revision);
app.reset();
assert(!find('候选与目标 ABI 不一致。'));
console.log('PASS office console UI: filtered activity, read-only message detail, evidence, drafts and release records');

task.officeId='office';
task.status='queued';
task.hostStatus={connected:true,lastContactAt:1800000000000,handoff:{outcome:'writer_busy',at:1800000000000,source:'launcher'}};
fixture.office.materials=[{id:'snapshot',label:'冻结版本',state:'published',bytes:100,version:'v1'}];
await app.openTask('task');
assert(find('授权宿主审查'));
assert(all(panel).some(el=>el.textContent?.startsWith('宿主报告会话已有写入者 · ')));
find('查看负责人连接').onclick();
assert.equal(calls.at(-1).roleId,'role');
assert(all(panel).some(el=>el.textContent?.includes('外部启动器')));
assert(find('恢复会话未成功。任务仍待领取，当前回执不能确认原聊天在线、收到任务或开始执行。'));
const handoffText=findLabel('原聊天领取指引').children[0];
assert(handoffText.readOnly);
assert(handoffText.value.includes('"officeId":"office","taskId":"task"'));
find('复制领取指引').onclick();
await new Promise(resolve=>setImmediate(resolve));
assert.equal(clipboard,handoffText.value);
assert.equal(task.status,'queued','copying instructions does not claim or deliver the task');
assert(all(panel).some(el=>el.textContent?.includes('客户端提示额度不足时，任务仍未交付')));
find('签发启动器回执凭据').onclick();
await new Promise(resolve=>setImmediate(resolve));
const grant=calls.find(call=>call.path==='guided-tasks/launcher-grant');
assert.equal(grant.args.expectedRevision,task.revision);
const launch=JSON.parse(calls.find(call=>call.filename==='mindpond-launcher-receipt.json').text);
assert.equal(launch.url,'https://example.test/prefix/api/office-admin/guided-tasks/launcher-receipt');
assert.equal(launch.taskId,'task');
const snapshotSelect=all(panel).find(el=>el.tag==='label'&&el.textContent==='冻结快照').children[0];
snapshotSelect.value='snapshot';
find('确认授权').onclick();
await new Promise(resolve=>setImmediate(resolve));
const scheduled=calls.find(call=>call.path==='guided-tasks/execution');
assert.equal(scheduled.args.action,'schedule');
assert.equal(scheduled.args.materialId,'snapshot');
assert.equal(scheduled.args.expectedRevision,task.revision);
task.execution={roleId:'role',state:'started',source:{materialId:'snapshot'}};
task.status='working';
await app.openTask('task');
assert(find('宿主已报告开始'));
find('停止审查').onclick();
await new Promise(resolve=>setImmediate(resolve));
assert.equal(calls.filter(call=>call.path==='guided-tasks/execution').at(-1).args.action,'stop');
task.execution={...task.execution,state:'submitted',resultMaterialId:'host-report',resultSha256:'b'.repeat(64)};
task.deliveryInput={...task.deliveryInput,basis:'host_snapshot'};
task.status='review';
await app.openTask('task');
assert(find('宿主交付关联的快照 · '));
assert(find('b'.repeat(64)));
find('打开审查报告').onclick();
assert.equal(calls.at(-1).materialId,'host-report');
console.log('PASS task UI host authorization, exact-revision stop and receipt display');

find('新建任务').onclick();
await new Promise(resolve=>setImmediate(resolve));
assert(find('工具链清单（可选）'));
find('添加工具').onclick();
findLabel('负责人').children[0].value='role';
find('检查负责人接入和记忆').onclick();
await new Promise(resolve=>setImmediate(resolve));
assert(all(panel).some(el=>el.textContent?.includes('聊天诊断 · specialist-v1 · 向量不可用 · 已启用的检索配置未加载')));
findLabel('任务标题').children[0].value='核对生成包';
findLabel('目标与范围').children[0].value='读取清单';
findLabel('验收证据').children[0].value='SHA-256';
findLabel('工具名称').children[0].value='compiler';
findLabel('绝对路径（留空查 PATH）').children[0].value='/opt/tools/bin/compiler';
findLabel('输入 SHA-256').children[0].value='a'.repeat(64);
findLabel('工作区或快照位置说明').children[0].value='frozen/workspace';
findLabel('证据版本').children[0].value='candidate-a';
all(panel).find(el=>el.tag==='form').onsubmit({preventDefault(){}});
await new Promise(resolve=>setImmediate(resolve));
const created=calls.find(call=>call.args?.action==='create');
assert.deepEqual(JSON.parse(JSON.stringify(created.args.toolchain)),{tools:[{name:'compiler',path:'/opt/tools/bin/compiler'}]});
assert.deepEqual(JSON.parse(JSON.stringify(created.args.input)),{sha256:'a'.repeat(64),workspace:'frozen/workspace',version:'candidate-a'});
console.log('PASS task UI toolchain creation, role-visible metadata and downloadable manifest');
