'use strict';
const $ = id => document.getElementById(id);
const state = { spaces: [], dimensions:null, view: 'search', page: 0, selected: new Map(), memory: null,
  task: null, request: null, plan: null, logCursor: null, search: null, workContext: null, taskLeases: new Map() };
const busy = new WeakSet();
const assignmentSelection=new Map();let memoryRoles=[],memoryOffices=[],memoryMcpUrl=null,memoryConnected=false,searchRevision=0,libraryRevision=0;
const text = (tag, value, cls) => { const n = document.createElement(tag); n.textContent = value ?? ''; if (cls) n.className = cls; return n; };
const empty = (title, note) => { const n = text('div', '', 'empty'); n.append(text('strong', title), text('span', note)); return n; };
const badge = (value, cls = '') => text('span', value, 'badge ' + cls);
const when = ts => ts ? new Date(ts).toLocaleString('zh-CN') : '—';
function notice(message, error = false) {
  $('notice').textContent = message; $('notice').className = error ? 'error' : ''; $('notice').hidden = false;
  clearTimeout(notice.timer); notice.timer = setTimeout(() => { $('notice').hidden = true; }, error ? 15000 : 4500);
}
async function api(url, body) {
  const headers = { 'Content-Type': 'application/json' };
  if ($('apiKey').value) headers['x-api-key'] = $('apiKey').value;
  if ($('operatorKey').value) headers['x-operator-key'] = $('operatorKey').value;
  const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', cache:'no-store', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => ({ error: '服务返回了非 JSON 响应' }));
  if (!response.ok || data.ok === false) throw new Error(response.status === 401 ? '请在页面上方“管理登录”填写有效的服务密钥。' : data.error || '请求失败');
  return data;
}
async function run(fn, button) {
  if (button && busy.has(button)) return;
  if (button) { busy.add(button); button.setAttribute('aria-busy', 'true'); }
  try { await fn(); } catch (e) { notice(e.message || String(e), true); }
  finally { if (button) { busy.delete(button); button.removeAttribute('aria-busy'); } }
}
function button(label, action, cls = 'smallbtn') {
  const b = text('button', label, cls); b.type = 'button'; b.onclick = () => run(action, b); return b;
}
function on(id, action) { $(id).onclick = e => run(() => action(e), e.currentTarget); }
const freshnessName = value => ({checked:'已核对来源版本',needs_review:'来源或依据已变化 · 待复核',unknown:'尚未核对来源版本'}[value] || '版本未知');
const supportDrafts = new Map();
const actionNames = {organization_add_dimensions:'补充记忆维度',reminder_review:'审核聊天提醒',curator_access:'更新专属整理角色授权',office_memory_policy:'更新办公室记忆权限', embedding_profile_build:'构建模型索引',embedding_profile_activated:'切换向量模型', dimension_configuration_updated:'更新维度与提示词', profile_revised:'修订画像', profile_needs_review:'画像依据待复核', organization_synthesize:'形成 / 修订画像', source_observed:'观察来源变化', memory_sources_updated:'更新来源引用', host_checkpoint:'宿主记忆检查', host_work_claimed:'领取宿主整理工作', host_work_finished:'完成 / 延后宿主整理', host_work_failed:'宿主整理失败', host_work_retried:'重新安排宿主整理', host_work_renewed:'续期宿主整理', transcript_ingested:'摄取原始消息',  node_created:'写入记忆', node_updated:'编辑记忆', node_deleted:'删除记忆', membership_created:'加入空间', association_created:'建立关联', association_reweighted:'更新关联依据与权重', association_deleted:'移除关联', association_carried:'迁移关联依据', association_evidence_reviewed:'复核关联依据', organization_job_claimed:'领取整理任务', organization_job_released:'释放整理任务', organization_consolidate:'整合记忆', organization_associate:'整理并关联', organization_keep:'保留并复查', organization_defer:'暂缓整理', organization_reanchor:'复核检索入口', team_reference_updated:'更新团队知识引用' };
function options(id, values, placeholder, format = v => v) {
  const select = $(id), current = select.value;
  select.replaceChildren(new Option(placeholder, ''), ...values.map(v => new Option(format(v), v)));
  if (values.includes(current)) select.value = current;
}
function dimensionDefinition(id){return state.dimensions?.definitions.find(d=>d.id===id);}
function dimensionLabel(id){return dimensionDefinition(id)?.label||id;}
function selectedDimensions(){return [...new Set($('memoryDimensions').value.split(/[,，]/).map(s=>s.trim()).filter(Boolean))];}
function renderDimensionChoices(){
  const selected=new Set(selectedDimensions()),box=$('memoryDimensionChoices');box.replaceChildren();
  for(const d of state.dimensions?.definitions||[]){
    if(!d.enabled&&!selected.has(d.id))continue;
    const label=text('label','','dimension-choice'),input=document.createElement('input');input.type='checkbox';input.checked=selected.has(d.id);input.value=d.id;
    label.style.setProperty('--dimension-color',d.color);label.title=d.id+' · '+d.description;
    input.onchange=()=>{const values=new Set(selectedDimensions());if(input.checked)values.add(d.id);else values.delete(d.id);$('memoryDimensions').value=[...values].join(', ');};
    label.append(input,text('strong',d.label+(d.enabled?'':' · 停用')),text('small',d.description));box.append(label);
  }
}
$('memoryDimensions').oninput=renderDimensionChoices;
function types(prefix) {
  const space = $(prefix + 'Space').value;
  options(prefix + 'Type', [...new Set((prefix==='org'?(state.orgSpaces||state.spaces):state.spaces).filter(s => !space || s.spaceId === space).map(s => s.memoryType))], prefix === 'org' ? '选择类型' : '全部类型');
}
function scope(prefix) {
  return { spaceId: $(prefix + 'Space').value || undefined, memoryType: $(prefix + 'Type').value || undefined };
}
function ownerSelection(value){if(value==='user')return {kind:'user',id:'default'};const at=value.indexOf(':');return {kind:value.slice(0,at),id:value.slice(at+1)};}
function memoryRoleName(role){
  if(!role)return '角色不可用';
  const same=memoryRoles.filter(r=>r.name===role.name);
  if(same.length<2)return role.name;
  let size=8;while(size<role.id.length&&same.some(r=>r.id!==role.id&&r.id.slice(0,size)===role.id.slice(0,size)))size++;
  return role.name+' · '+(role.connectorName||'未连接')+' · '+role.id.slice(0,size)+(Number.isInteger(role.memoryCount)?' · '+role.memoryCount+' 条记忆':'');
}
function ownerLabel(owner){return owner?.kind==='office'?'办公室 · '+(memoryOffices.find(o=>o.id===owner.id)?.title||'办公室不可用'):owner?.kind==='agent'?'角色 · '+memoryRoleName(memoryRoles.find(r=>r.id===owner.id)):'人类记忆';}
function memoryConnectionStatus(connected,message){
  memoryConnected=connected;$('memoryConnectionStatus').textContent=message;$('searchSubmit').disabled=!connected;
  $('roleMemoryConfig').disabled=!connected;
  if(!connected){$('stats').textContent='';$('assignSelected').disabled=true;$('memoryConnectionSettings').open=true;}
}
let memoryOwnersRevision=0,memoryOwnersSnapshot=null;
function applyMemoryOwners(owners){
  const snapshot=JSON.stringify(owners);if(snapshot===memoryOwnersSnapshot)return;
  // Identity is the role ID. Repeated rows may never create repeated choices;
  // genuinely distinct same-name roles remain separate and clearly labelled.
  memoryRoles=[...new Map(owners.roles.map(r=>[r.id,r])).values()];memoryOffices=owners.offices||[];memoryMcpUrl=owners.memoryMcpUrl||null;
  const previousLibraryOwner=$('libraryOwner').value;
  $('libraryOwner').replaceChildren(new Option('全部记忆（人类管理）',''),...memoryRoles.map(r=>new Option('角色 · '+memoryRoleName(r)+(r.state==='active'?'':'（已停用）'),r.id)),...memoryOffices.map(o=>new Option('办公室 · '+o.title+(o.state==='deleted'?'（已删除）':''),'office:'+o.id)));
  if(memoryRoles.some(r=>r.id===previousLibraryOwner)||memoryOffices.some(o=>'office:'+o.id===previousLibraryOwner))$('libraryOwner').value=previousLibraryOwner;
  else if(previousLibraryOwner){++libraryRevision;state.page=0;state.selected.clear();selectionChanged();$('libraryResults').replaceChildren(empty('记忆归属已变化','请重新选择归属并刷新记忆库。'));$('librarySummary').textContent='当前筛选已失效，请重新选择';}
  const previousOwner=$('searchOwner').value;
  $('searchOwner').replaceChildren(new Option('全部记忆（人类管理）',''),...memoryRoles.map(r=>new Option('角色 · '+memoryRoleName(r)+(r.state==='active'?'':'（已停用）'),r.id)),...memoryOffices.map(o=>new Option('办公室 · '+o.title+(o.state==='deleted'?'（已删除）':''),'office:'+o.id)));
  if(memoryRoles.some(r=>r.id===previousOwner)||memoryOffices.some(o=>'office:'+o.id===previousOwner))$('searchOwner').value=previousOwner;
  else if(previousOwner)$('searchOwner').onchange();
  if(!state.task&&!state.claiming){
  const previousOrg=$('orgOwner').value;
  $('orgOwner').replaceChildren(new Option('人类记忆','user'),...memoryRoles.map(r=>new Option('角色 · '+memoryRoleName(r),'agent:'+r.id)),...memoryOffices.map(o=>new Option('办公室 · '+o.title,'office:'+o.id)));
  $('orgOwner').value=memoryRoles.some(r=>'agent:'+r.id===previousOrg)||memoryOffices.some(o=>'office:'+o.id===previousOrg)?previousOrg:'user';
  if(previousOrg&&previousOrg!==$('orgOwner').value)invalidateOrganizationOwner();
  }
  for(const id of ['assignmentRole','roleConnectionRole']){const previous=$(id).value;$(id).replaceChildren(new Option('请选择角色',''),...memoryRoles.filter(r=>r.state==='active').map(r=>new Option(memoryRoleName(r),r.id)));if(memoryRoles.some(r=>r.id===previous&&r.state==='active'))$(id).value=previous;}
  $('confirmAssignment').disabled=!$('assignmentRole').value;
  updateRoleConnection();
  memoryOwnersSnapshot=snapshot;
}
async function refreshMemoryOwners(background=false){
  const revision=++memoryOwnersRevision;
  const owners=await api('./api/memory/owners');
  if(revision!==memoryOwnersRevision||background&&document.querySelector('dialog[open]'))return;
  applyMemoryOwners(owners);
}
async function refreshMeta() {
  try{
  const [stats, scopes, config] = await Promise.all([api('./api/memory/stats'), api('./api/memory/spaces'),api('./api/memory/dimensions'),refreshMemoryOwners()]);
  try{await refreshRetrieval();}catch{$('retrievalStatus').textContent='模型状态暂不可用，仍可执行搜索；实际检索状态以搜索结果说明为准。';}
  state.dimensions=config.configuration;
  renderDimensionFilters();
  state.spaces = scopes.spaces;
  $('stats').textContent = '共 '+stats.stats.total + ' 条记忆';
  memoryConnectionStatus(true,'已连接 · 人类管理');$('memoryConnectionSettings').open=false;
  options('librarySpace', [...new Set(state.spaces.map(s => s.spaceId))], '全部空间');
  types('library');
  await refreshOrganizationScopes();
  }catch(error){memoryMcpUrl=null;memoryConnectionStatus(false,'未连接：'+error.message);throw error;}
}
async function show(view) {
  state.view = view;
  $('currentPage').textContent = {search:'搜索记忆',library:'记忆库',organize:'整理记忆',auto:'自动记忆',work:'协作任务',dimensions:'维度与提示词',log:'操作日志'}[view];
  document.querySelectorAll('.view').forEach(n => { n.hidden = n.id !== 'view-' + view; });
  document.querySelectorAll('[data-view]').forEach(n => n.classList.toggle('active', n.dataset.view === view));
  if (view === 'auto') {autoOffset=0;await refreshMemoryOwners();await loadAuto();}
  if (view === 'dimensions') await loadDimensions();
  if (view === 'library') {await refreshMemoryOwners();await loadLibrary();}
  if (view === 'work') await loadWorkContexts();
  if (view === 'log') await loadLog();
  if (view === 'organize') {await refreshMemoryOwners();await refreshOrganizationScopes();await loadOrganizationRequests();await refreshCurator();}
}
const relationLabels = {
  updates:['本条更新了对方','对方更新了本条'],
  supersedes:['本条替代了对方','对方替代了本条'],
  exception:['本条是对方的例外','对方是本条的例外'],
  prerequisite:['本条是对方的前提','对方是本条的前提'],
  complements:['两条记忆互补'], contradicts:['两条记忆存在冲突'],
};
function relationLabel(note, reversed=false) {
  const labels=relationLabels[note.relation];
  if (!labels) return '关联记忆';
  return labels[Number((note.direction==='incoming')!==reversed)] || labels[0];
}
function sourceLabel(r) {
  return [r.context, r.revision, r.observedAt && '观察于 '+r.observedAt,
    r.effectiveFrom && '自 '+r.effectiveFrom+' 生效', r.effectiveUntil && '至 '+r.effectiveUntil+' 前',
    r.lastVerifiedAt && '核实于 '+r.lastVerifiedAt].filter(Boolean).join(' · ');
}
function evidenceView(a) {
  const box = text('div', '', 'evidence-box');
  const status = { supported: '已有依据 · 适用性仍需判断', needs_review: '来源已变化 · 待复核', missing: '历史关联 · 待补充依据', retired: '依据已停用 · 暂停传播' }[a.evidenceStatus] || '待补充依据';
  box.append(text('strong', status + ' / 权重 ' + a.weight));
  for (const e of a.evidence || []) {
    box.append(text('p', '为何相关　' + e.reason), text('p', '适用场景　' + e.context),
      text('p', '记录于 ' + when(e.createdAt) + (e.review ? ' · ' + (e.review.decision === 'retire' ? '已停用' : '已复核') + '：' + e.review.reason : ''), 'basis-meta'));
  }
  if (!a.evidence?.length) box.append(text('p', '尚未记录原始情境。缺少依据不代表关联无效；请补充来源后再判断。'));
  return box;
}
function card(n, result = false) {
  const c = text('article', '', 'card'), header = text('div', '', 'row between'), tags = text('div', '', 'row');

  for(const id of n.dimensions?.length?n.dimensions:[n.dimension].filter(Boolean)){const b=badge(dimensionLabel(id),'dimension-badge');b.dataset.dimensionId=id;b.style.setProperty('--dimension-color',dimensionDefinition(id)?.color||'#8a9a8e');b.title=id+' · '+(dimensionDefinition(id)?.description||'');tags.append(b);}
  if(n.owner)tags.append(badge(ownerLabel(n.owner)));if(n.officePolicy?.locked)tags.append(badge('角色只读'));
  if(n.profiles?.length)tags.append(badge('画像','direct'));
  if(n.freshness)tags.append(badge(freshnessName(n.freshness.status),n.freshness.status==='needs_review'?'review':''));
  if(result)c.dataset.review=n.freshness?.status==='needs_review'?'yes':'no';

  header.append(tags, button('查看 / 编辑', () => openMemory(n.id)));header.append(button('添加给角色',()=>assignMemories([n])));
  const rendered=window.MindPondOfficeMarkdown.render(n.content);rendered.classList.add('memory-markdown');c.append(header,rendered);
  if(result){const label=text('label','分配给角色','check'),box=document.createElement('input');box.type='checkbox';box.className='memory-assignment-check';box.checked=assignmentSelection.has(n.id);box.onchange=()=>{if(box.checked)assignmentSelection.set(n.id,n);else assignmentSelection.delete(n.id);$('assignSelected').disabled=!assignmentSelection.size;$('assignmentCount').textContent='已选择 '+assignmentSelection.size+' 条记忆';};label.prepend(box);c.append(label);}
  const footer = text('div', '', 'row between');
  if(n.tags?.length)footer.append(text('span',n.tags.join(' · '),'muted'));
  const advanced=document.createElement('details');advanced.append(text('summary','检索详情'),text('p',[n.layer,n.spaceId,n.memoryType,'重要度 '+n.importance,result?'得分 '+n.score.toFixed(4):''].filter(Boolean).join(' · '),'muted'));if(!result)footer.append(advanced);
  c.append(footer);
  return c;
}
$('searchForm').onsubmit = e => { e.preventDefault(); run(search, e.submitter); };
async function search() {
  const revision=++searchRevision;
  assignmentSelection.clear();$('assignSelected').disabled=true;$('assignmentCount').textContent='勾选记忆后可分配独立副本';
  const request = { retrievalProfile:$('searchProfile').value||undefined,vectorAlgorithm:$('searchAlgorithm').value||undefined,reranker:$('searchReranker').value||undefined,dimension:$('searchDimension').value||undefined, query: $('query').value.trim(), limit: +$('searchLimit').value, maxDepth: +$('searchDepth').value,
    minScore: $('searchScore').value===''?undefined:+$('searchScore').value,ownerRoleId:$('searchOwner').value.startsWith('office:')?undefined:$('searchOwner').value||undefined,ownerOfficeId:$('searchOwner').value.startsWith('office:')?$('searchOwner').value.slice(7):undefined, sourceContext: $('sourceContext').value.trim() || undefined, includeL0: $('includeL0').checked };
  if (!request.query) return;
  if($('sourceAsOf')?.value)request.asOf=$('sourceAsOf').value;
  if($('preferDate')?.value){
    const start=new Date($('preferDate').value+'T00:00:00');
    request.preferTime={from:+start,until:start.setDate(start.getDate()+1),field:$('preferField').value};
  }
  $('searchResults').replaceChildren(empty('正在搜索…','请稍候'));$('copySearch').disabled=true;$('searchRaw').hidden=true;
  $('searchSummary').textContent = '正在搜索…';
  const started = performance.now();
  try {
    const [response, direct] = await Promise.all([api('./api/memory/search', request),
      $('compare').checked ? api('./api/memory/search', { ...request, maxDepth: 0 }) : Promise.resolve(null)]);
    if(revision!==searchRevision)return;
    $('view-search').classList.add('has-results');
    let searchTime=performance.now()-started;
    const pages=[response];
    function render(response){
      state.search = { endpoint: 'POST /api/memory/search', request, response:pages[0], directOnly: direct,
        ...(pages.length>1?{continuations:pages.slice(1)}:{}) };
      $('searchJson').textContent = JSON.stringify(state.search, null, 2); $('searchRaw').hidden = false; $('copySearch').disabled = false;
      $('searchInsights').replaceChildren(...[['直接命中', response.results.filter(h => h.depth === 0).length], ['关联带出', response.results.filter(h => h.depth > 0).length]].map(([label, value]) => { const n = text('div', '', 'insight'); n.append(text('span', label), text('strong', value)); return n; }));
      const hits = response.results, base = new Set(direct?.results.map(h => h.id));
      const names = new Map(hits.map(h => [h.id, h.content.replace(/^#+\s*/,'').split('\n')[0].slice(0,45)]));
      $('searchSummary').textContent = '“'+request.query+'” · '+(request.ownerOfficeId?(memoryOffices.find(o=>o.id===request.ownerOfficeId)?.title||'所选办公室'):request.ownerRoleId?memoryRoleName(memoryRoles.find(r=>r.id===request.ownerRoleId)):'全部记忆')+' · '+hits.length + ' 条结果 · ' + hits.filter(h => h.depth === 0).length + ' 个直接命中 · ' +
        hits.filter(h => h.depth > 0).length + ' 条关联带出 · ' + Math.round(searchTime) + ' ms' +
        (direct ? ' ｜直接检索 ' + direct.results.length + ' 条，本次新增 ' + hits.filter(h => !base.has(h.id)).length + ' 条（同上限对照）' : '');
      const period=response.retrieval?.preferredTime;
      if(period)$('searchSummary').textContent+=' · 优先'+(period.field==='updatedAt'?'更新':'写入')+'于 '+new Date(period.from).toLocaleDateString('zh-CN')+' 至 '+new Date(period.until-1).toLocaleDateString('zh-CN');
      if(response.retrieval?.degraded) {
        const labels={'semantic-index':'长文与关键词索引','body-vector':'正文向量','body-text':'正文文本','body-zh':'中文向量','anchors':'锚点','reranker':'重排'};
        const failed=[...new Set(response.retrieval.channels.filter(c=>c.status==='failed'||(c.status==='unavailable'&&c.channel!=='anchors')).map(c=>labels[c.channel]||c.channel))];
        const reasons=[];if(failed.length)reasons.push(failed.join('、')+'暂不可用');if(response.retrieval.profile?.fallbackReason)reasons.push('配置模型尚未就绪，使用基础索引');if(response.retrieval.profile?.algorithm?.fallbackReason)reasons.push('HNSW 不可用，使用精确检索');
        $('searchSummary').textContent+=' ｜'+reasons.join('；');
      }

      $('searchResults').replaceChildren(...hits.map(h => {
        const c = card(h, true), p = text('div', '', 'path'); p.append(text('span', '召回路径'));
        (h.path || []).forEach((id, i) => { if (i) p.append(text('span', '→')); p.append(button((names.get(id) || id.slice(0, 12)).replace(/^#+\s*/,''), () => openMemory(id))); });
        const explanation=document.createElement('details');explanation.append(text('summary','检索依据与详情'),text('p',(h.depth===0?'直接匹配当前查询':'经 '+h.depth+' 层关联找到')+' · 得分 '+h.score.toFixed(4),'muted'),p);
        const routes={'body-window':'长文分段','factor':'关键词与短语向量','body-vector':'向量','body-zh':'中文向量','body-text':'词面',anchor:'锚点',literal:'精确标识',rare:'低频标识',time:'时间窗口',graph:'图谱'};
        if(h.routes?.length)explanation.append(text('p','匹配依据 · '+h.routes.map(k=>routes[k]||k).join(' / '),'muted'));
        for(const ref of h.sourceRefs||[])explanation.append(text('p',sourceLabel(ref),'muted'));
        if(h.sourceWindows){
          const states={before_start:'尚未生效',within_window:'在适用期内',elapsed:'已过适用期'};
          const {asOf,windows}=h.sourceWindows;
          c.append(text('p',asOf+' · '+windows.map(w=>'来源 '+(w.index+1)+' '+states[w.status]).join(' / '),'note'));
        }
        for(const note of response.suggestions||[]){
          if(!note.ids.includes(h.id))continue;
          const line=text('div',note.basis,'note');
          for(const other of note.ids.filter(id=>id!==h.id))line.append(button('对照原文',()=>openMemory(other)));
          c.append(line);c.dataset.review='yes';
        }
        c.append(explanation);

        if(h.matchedAnchors?.length)explanation.append(text('p','命中入口：'+h.matchedAnchors.map(a=>a.text).join('；')+'（请核对适用条件）','muted'));
        if(h.dimensionBridges?.length)explanation.append(text('p','维度桥梁：'+h.dimensionBridges.map(b=>dimensionLabel(b.from)+' → '+dimensionLabel(b.to)+'（同一记忆，不增加跳数）').join('；'),'note'));
        if (h.associationPath?.length) {
          const basis = document.createElement('details');
          basis.append(text('summary', '为什么带出这条记忆？ · 查看 ' + h.associationPath.length + ' 段关联依据'));
          for (const a of h.associationPath) basis.append(evidenceView(a));
          explanation.append(basis);
        }
        if (direct && !base.has(h.id)) explanation.append(badge('相较仅直接命中新增', 'ripple'));
        return c;
      }));
      $('onlyReview').onchange();
      if (!hits.length) $('searchResults').append(empty('没有匹配的记忆', '试试更具体的关键词，或切换记忆归属与分类。'));
      if(!direct&&response.nextCursor){
        const more=button('加载更多完整记忆 · 还有 '+response.remaining+' 条',async()=>{
          const start=performance.now();
          const page=await api('./api/memory/search',{...request,cursor:response.nextCursor});
          searchTime+=performance.now()-start;
          if(revision!==searchRevision)return;
          pages.push(page);
          render({...page,results:[...hits,...page.results],suggestions:pages.flatMap(p=>p.suggestions||[])});
        });
        $('searchResults').append(more);
      }
    }
    render(response);
  } catch (e) { if(revision!==searchRevision)return;$('searchResults').replaceChildren(empty('搜索未完成',e.message));$('searchSummary').textContent='搜索失败，请重试';throw e; }
}
function selectionChanged() {
  $('selectionBar').hidden = !state.selected.size;
  $('selectionCount').textContent = '已选择 ' + state.selected.size + ' 条记忆';
  $('organizeSelection').disabled = state.selected.size < 2;
}
async function loadLibrary() {
  const revision=++libraryRevision,roleId=$('libraryOwner').value;
  $('libraryResults').replaceChildren(empty('正在读取记忆…','请稍候'));$('librarySummary').textContent='';
  const q = new URLSearchParams({ limit: '30', offset: String(state.page * 30), activeOnly: $('libraryState').value, scope: 'operator' });
  if(roleId)q.set(roleId.startsWith('office:')?'ownerOfficeId':'ownerRoleId',roleId.startsWith('office:')?roleId.slice(7):roleId);
  for (const [k, v] of Object.entries(scope('library'))) if (v) q.set(k, v);
  if ($('libraryLayer').value) q.set('layer', $('libraryLayer').value);
  if ($('libraryDimension').value) q.set('dimension', $('libraryDimension').value);
  let data;try{data=await api('./api/memory/list?'+q);}catch(error){if(revision!==libraryRevision)return;$('libraryResults').replaceChildren(empty('读取失败',error.message));throw error;}
  if(revision!==libraryRevision)return;
  $('librarySummary').textContent=(roleId?((memoryRoles.some(r=>r.id===roleId)?memoryRoleName(memoryRoles.find(r=>r.id===roleId)):null)||memoryOffices.find(o=>'office:'+o.id===roleId)?.title||'所选归属'):'全部记忆')+' · '+data.total+' 条';
  $('pageLabel').textContent = '第 ' + (state.page + 1) + ' 页';
  $('prevPage').disabled = state.page === 0; $('nextPage').disabled = (state.page + 1) * 30 >= data.total;
  $('libraryResults').replaceChildren(...data.nodes.map(n => {
    const c = card(n), m = (n.memberships || []).filter(m => m.active &&
      (!$('librarySpace').value || m.spaceId === $('librarySpace').value) && (!$('libraryType').value || m.memoryType === $('libraryType').value));
    const check = document.createElement('input'); check.type = 'checkbox'; check.checked = state.selected.has(n.id);
    check.disabled = !m.length || n.layer === 'L0'; check.setAttribute('aria-label', '选择记忆 ' + n.content.slice(0, 30));
    check.onchange = () => { if (check.checked) state.selected.set(n.id, n); else state.selected.delete(n.id); c.classList.toggle('selected', check.checked); selectionChanged(); };
    c.classList.toggle('selected', check.checked); c.querySelector('.row').prepend(check);
    const placements=document.createElement('details');placements.append(text('summary','分类与整理范围'));
    for (const membership of n.memberships || []) placements.append(badge(membership.spaceId + ' / ' + membership.memoryType + (membership.active ? '' : ' · 已整合来源')));
    c.append(placements); return c;
  }));
  if (!data.nodes.length) $('libraryResults').append(empty('这里还没有记忆', '调整筛选条件，或新增第一条完整记忆。'));
  selectionChanged();
}
async function openMemory(id) {
  const data = id ? await api('./api/memory/node/' + encodeURIComponent(id) + '?scope=operator') : null;
  if(!id)await refreshMemoryOwners();
  state.memory = data;
  $('memoryOwnerActions').replaceChildren();$('memoryOwnerField').hidden=!!id;
  $('memoryNewOwner').replaceChildren(new Option('人类记忆','user'),...memoryRoles.filter(r=>r.state==='active').map(r=>new Option('角色 · '+memoryRoleName(r),'agent:'+r.id)),...memoryOffices.filter(o=>o.state!=='deleted').map(o=>new Option('办公室 · '+o.title,'office:'+o.id)));
  const selected=state.view==='library'?$('libraryOwner').value:$('searchOwner').value;
  $('memoryNewOwner').value=selected?(selected.startsWith('office:')?selected:'agent:'+selected):'user';
  if(!$('memoryNewOwner').value)$('memoryNewOwner').value='user';
  $('officeMemoryPolicy').hidden=data?.node.owner?.kind!=='office';
  if(data?.node.owner?.kind==='office'){
    const locked=!!data.node.officePolicy?.locked;$('officeMemoryPolicyStatus').textContent=locked?'角色只读：成员可检索，不能修改或删除。':'成员可维护：办公室成员可更新与删除，人类可随时锁定。';
    $('toggleOfficeMemoryPolicy').textContent=locked?'允许角色维护':'设为角色只读';
  }
  if(data)$('memoryOwnerActions').append(button('添加独立副本给角色',()=>assignMemories([data.node])));
  $('nodeHistory').hidden=!id;$('memoryHistory').hidden=true;$('memoryHistory').replaceChildren();
  $('memoryEditReasonField').hidden=!id;$('memoryEditReason').value='';
  $('editTeamGrant').hidden=data?.node.domain.kind!=='team';$('memoryTeamAuthorization').value='';
  $('memoryTitle').textContent = id ? '记忆详情 / 编辑' : '新增记忆';
  $('memoryContent').value = data?.node.content || ''; $('memoryImportance').value = data?.node.importance ?? 5;
  $('memorySources').value = JSON.stringify(data?.node.sourceRefs || [],null,2);
  $('memoryDimensions').value=(data?.node.dimensions||(id?[]:[state.dimensions?.defaultDimension||'fact'])).join(', ');
  renderDimensionChoices();
  $('memoryAnchors').value=JSON.stringify((data?.node.anchors||[]).map(({text,basis,spaceId,memoryType,hint,summary,details})=>({text,basis,spaceId,memoryType,hint,summary,details})),null,2);
  $('reviewAnchors').checked=false;
  $('hintEditor').open=false;
  for(const key of ['hintText','hintTrigger','hintBasis','recallSummary'])$(key).value='';
  $('hintEditor').hidden=!data||data.node.domain.kind!=='personal';
  $('hintPlacement').replaceChildren(...(data?.memberships||[]).filter(m=>m.active).map(m=>new Option(m.spaceId+' · '+m.memoryType,m.id)));
  $('anchorStatus').textContent=(data?.node.anchors||[]).filter(a=>a.status==='needs_review').length+' 个入口待复核';
  $('memoryTags').value = (data?.node.tags || []).join(', ');
  $('memoryScope').textContent=data?ownerLabel(data.node.owner)+'。独立副本的修改不会同步到来源。':'选择记忆归属。办公室记忆由成员共享，角色私有经验保存在角色名下。';
  if(data?.node.provenance){const p=data.node.provenance;$('memoryScope').append(text('p','副本来源：'+p.sourceId+' · 来源版本 '+when(p.sourceRevision)),button('查看原记忆',()=>openMemory(p.sourceId)));}
  $('nodeLog').hidden = !id; $('deleteArea').hidden = !id; $('deleteConfirm').checked = false; $('deleteMemory').disabled = true;
  $('memoryRelations').replaceChildren();
  if (!$('memoryDialog').open) $('memoryDialog').showModal();
  if (!data) return;
  for(const p of data.node.profiles || []) $('memoryRelations').append(button('画像：'+p.title+' · 第 '+p.revision+' 版',()=>showProfile(p.membershipId)));
  const relations = text('section'); relations.append(text('h3', '记忆关联'));
  for (const a of data.associations) {
    const own = new Set(data.memberships.map(m => m.id)), target = own.has(a.memberAId) ? a.memoryB : a.memoryA;
    const row = text('div', '', 'relation');
    const reasonLabel = text('label', '关联理由（新增或补充，保留已有记录）'), contextLabel = text('label', '适用场景 / 条件与例外');
    const reasonInput = document.createElement('textarea'), contextInput = document.createElement('textarea');
    reasonInput.value = a.evidence?.at(-1)?.reason || ''; contextInput.value = a.evidence?.at(-1)?.context || '';
    reasonInput.style.minHeight = contextInput.style.minHeight = '75px';
    reasonLabel.append(reasonInput); contextLabel.append(contextInput);
    const isA=own.has(a.memberAId);
    const kind=document.createElement('select'), label=text('label','本条相对关联记忆的关系');
    kind.add(new Option('仅补充依据',''));
    for(const [value,labels] of Object.entries(relationLabels))kind.add(new Option(labels[0],value));
    label.append(kind);
    const editor = document.createElement('details'); editor.append(text('summary', '补充关联依据 / 调整权重'), label, reasonLabel, contextLabel);
    for(const note of a.relations||[])row.append(badge(relationLabel(note,!isA)));
    const value = document.createElement('input'); value.type = 'number'; value.min = '0'; value.max = '1'; value.step = '.05'; value.value = a.weight; value.style.width = '90px'; value.setAttribute('aria-label', '关联权重 ' + a.id);
    row.append(text('p', a.spaceId + ' / ' + a.memoryType, 'muted'),
      target ? button(target.content.slice(0, 90), () => openMemory(target.id)) : text('span', '关联记忆'), evidenceView(a));
    editor.append(value, button('保存依据与权重', async () => { await api('./api/memory/association', {
      memberAId:isA?a.memberAId:a.memberBId, memberBId:isA?a.memberBId:a.memberAId,
      spaceId:a.spaceId, memoryType:a.memoryType, relation:kind.value||undefined,
      weight: +value.value, reason: reasonInput.value, context: contextInput.value }); notice('关联依据已保存'); await openMemory(id); }));
    for (const e of a.evidence || []) {
      const review = document.createElement('details'), whyLabel = text('label', '复核结论的具体依据'), why = document.createElement('textarea');
      why.style.minHeight = '70px'; whyLabel.append(why);
      const recorded=e.relation && [e.memberAId,e.memberBId].includes(isA?a.memberAId:a.memberBId)
        ? relationLabel({relation:e.relation,direction:'outgoing'},isA?a.memberAId!==e.memberAId:a.memberBId!==e.memberAId)+' · ' : '';
      review.append(text('summary', recorded+'复核场景：' + e.context.slice(0, 55)), whyLabel);
      const apply = async decision => { await api('./api/memory/association/review', { id: a.id, evidenceId: e.id, decision, reason: why.value, expectedUpdatedAt: a.updatedAt }); notice('复核已记录'); await openMemory(id); };
      review.append(button('确认原场景下仍有效', () => apply('confirm')), button('停用这条依据', () => apply('retire')),
        text('p', '只因当前任务不同，不应停用。全部依据停用后，这条关联暂停传播；可重新确认恢复。', 'muted'));
      editor.append(review);
    }
    row.append(editor,
      button('移除关联', async () => { await api('./api/memory/association/delete', { id: a.id, reason: '用户在工作台移除关联' }); notice('关联已移除'); await openMemory(id); }, 'smallbtn danger'));
    relations.append(row);
  }
  if (!data.associations.length) relations.append(text('p', '暂无活跃关联。可在人工整理中选择两条同范围记忆建立关联。', 'muted'));
  $('memoryRelations').append(relations);
  const connections = await api('./api/memory/node/' + encodeURIComponent(id) + '/connections?scope=operator');
  if (state.memory?.node.id !== id) return;
  const sources = connections.connections.filter(c => ['derived_from', 'aggregates', 'distills'].includes(c.label));
  if (sources.length) {
    $('memoryRelations').append(text('h3', '来源与整合记录'));
    for (const c of sources) $('memoryRelations').append(button(c.label + ' · ' + c.node.content.slice(0, 55), () => openMemory(c.node.id)));
  }
}
$('memoryForm').onsubmit = e => { e.preventDefault(); run(async () => {
  const patch = { sourceRefs: JSON.parse($('memorySources').value || '[]'), content: $('memoryContent').value, importance: +$('memoryImportance').value, tags: $('memoryTags').value.split(/[,，]/).map(t => t.trim()).filter(Boolean) };
  const dimensions=selectedDimensions();
  if(!dimensions.length)throw new Error('至少选择一个知识维度');
  if(dimensions.some(id=>!dimensionDefinition(id)))throw new Error('维度 ID 不在当前配置中，请重新选择');
  if(JSON.stringify(dimensions)!==JSON.stringify(state.memory?.node.dimensions||[]) || (!state.memory&&dimensions.length))patch.dimensions=dimensions;
  if($('reviewAnchors').checked)patch.anchors=JSON.parse($('memoryAnchors').value||'[]');
  if (state.memory) {
    const hint=$('hintText').value.trim(),trigger=$('hintTrigger').value.trim(),basis=$('hintBasis').value.trim();
    const summary=$('recallSummary').value.trim();
    if(hint||trigger||basis||summary){
      const placement=state.memory.memberships.find(m=>m.id===$('hintPlacement').value&&m.active);
      if(!placement||(!hint&&!summary)||!trigger||!basis||!patch.content.includes(basis))throw Error('请填写场景、适用范围和逐字摘自正文的依据，并提供摘要或聊天提示。');
      if(!patch.anchors&&state.memory.node.anchors?.some(a=>a.status!=='active'))throw Error('请先在检索入口复核失效的依据。');
      patch.anchors??=JSON.parse($('memoryAnchors').value||'[]');
      patch.anchors.push({text:trigger,basis,hint:hint||undefined,summary:summary||undefined,spaceId:placement.spaceId,memoryType:placement.memoryType});
    }
    patch.reason=$('memoryEditReason').value.trim();if(!patch.reason)throw new Error('请填写本次修改原因');
    await api('./api/memory/update', { nodeId: state.memory.node.id, scope: 'operator', ...patch,
    expectedContent: state.memory.node.content, expectedUpdatedAt: state.memory.node.updatedAt,teamAuthorization:$('memoryTeamAuthorization').value||undefined });
  } else {
    await api('./api/memory/save', { ...patch,owner:ownerSelection($('memoryNewOwner').value),
      memberships: dimensions.map(memoryType=>({spaceId:'memory',memoryType})) });
  }
  $('memoryDialog').close(); notice('记忆已保存，操作已记录'); await refreshMeta();
  if (state.view === 'library') await loadLibrary();
  if (state.view === 'auto') await loadAuto(false);
  if (state.task) invalidatePreview();
}, e.submitter); };
function invalidatePreview() { state.plan = null; $('planPreview').hidden = true; $('commitPlan').hidden = true; }
let curatorState=null,curatorRefresh=0,modelBusy=false;
function resetAssistant(){
  $('modelEnabled').checked=false;
  $('modelUsage').textContent='';
  assistantControls();
}
function assistantControls(){
  const info=curatorState,task=state.task;
  $('curatorGrant').disabled=!info||!$('curatorPick').value;
  $('curatorRevoke').disabled=!info?.selected;
  $('curatorAssign').disabled=!task||!info?.selected||!!info?.jobId;
  $('curatorFetch').disabled=!task||info?.jobId!==task.job.id;
  $('modelEnabled').disabled=!task||!info?.model||!info.modelAllowed||modelBusy;
  $('modelDraft').disabled=$('modelEnabled').disabled||!$('modelEnabled').checked;
}
async function refreshCurator(){
  const revision=++curatorRefresh;
  const info=await api('./api/curation');
  if(revision!==curatorRefresh)return;
  if(!info.modelAllowed||info.model?.revision!==curatorState?.model?.revision)$('modelEnabled').checked=false;
  curatorState=info;
  const label=c=>c.name+' · '+c.host+' · '+c.chat;
  $('curatorPick').replaceChildren(new Option(info.choices.length?'选择已绑定的聊天':'暂无可授权的聊天',''),
    ...info.choices.map(c=>new Option(label(c),c.binding)));
  $('curatorPick').value=info.selected?.binding||'';
  $('curatorStatus').textContent=info.selected?info.selected.name+' · 到期 '+when(info.expires):'关闭';
  $('curatorHint').textContent=info.jobId?(info.hasPlan?'方案已提交，可取回预览。':'请在指定聊天中通过 memory_action 调用 memory_curator，先用 next 读取任务，再用 propose 提交方案。'):info.selected?'已授权。请在当前任务租约内取回方案。':'授权不会改变普通检索范围。';
  $('modelStatus').textContent=info.model?info.model.model+' · '+info.model.origin:'未配置';
  $('modelHint').textContent=info.model?'仅本批次。方案格式错误时可再试一次，合计最多两次调用。请确认所选服务允许处理这些内容。':
    '在 Web 服务环境设置 MINDPOND_CURATOR_URL（完整的 /chat/completions 地址）、MINDPOND_CURATOR_MODEL 和可选的 MINDPOND_CURATOR_API_KEY，重启后刷新。请使用允许程序调用的云端模型 API。';
  if(info.model&&!info.modelAllowed)$('modelHint').textContent='已配置模型。请到「自动记忆」允许使用内置整理助手，然后再选择具体批次。';
  assistantControls();
}
async function setCurator(clear){
  const info=curatorState,choice=info.choices.find(c=>c.binding===$('curatorPick').value);
  if(!clear && (!choice||!confirm('允许 '+choice.name+' 的聊天 '+choice.chat+' 查阅全部知识 1 小时？包含人类私有、其他角色和办公室记忆。更改授权会清除待取回方案。')))return;
  await api('./api/curation',{action:'configure',revision:info.revision,grant:clear?null:{binding:choice.binding,epoch:choice.epoch}});
  await refreshCurator();
}
async function fetchDraft(model){
  const task=state.task,info=curatorState;
  if(!task||!info)return;
  if(model){
    if(!info.modelAllowed||!info.model||!$('modelEnabled').checked||modelBusy)return;
    modelBusy=true;
    $('modelEnabled').checked=false;
    $('modelUsage').textContent='正在核对证据、关联和适用条件…';
    assistantControls();
  }
  invalidatePreview();
  try{
    const data=await api('./api/curation',{action:model?'model':'result',jobId:task.job.id,...(model?{provider:info.model.revision}:{})});
    if(state.task!==task)return;
    if(model)$('modelUsage').textContent=data.calls+' 次调用 · '+(data.totalTokens==null?'服务未提供用量':data.totalTokens+' tokens');
    $('agentPlan').value=JSON.stringify(data.plan,null,2);
    await preview(data.plan);
    if(state.task===task)$('planPreview').scrollIntoView({block:'nearest'});
  }catch(e){
    if(model&&state.task===task)$('modelUsage').textContent='未写入记忆。'+e.message;
    throw e;
  }finally{if(model)modelBusy=false;assistantControls();}
}
on('refreshCurator',refreshCurator);
$('curatorPick').onchange=assistantControls;
$('modelEnabled').onchange=assistantControls;
on('curatorGrant',()=>setCurator(false));
on('curatorRevoke',()=>setCurator(true));
on('curatorAssign',async()=>{
  if(!state.task||!curatorState?.selected)return;
  await api('./api/curation',{action:'assign',revision:curatorState.revision,jobId:state.task.job.id});
  await refreshCurator();
});
on('curatorFetch',()=>fetchDraft(false));
on('modelDraft',()=>fetchDraft(true));


async function releaseTask() {
  if (state.task) {
    if(state.task.requestId)await api('./api/host/organization/request/report',{requestId:state.task.requestId,jobId:state.task.job.id,result:'released',reason:'用户释放人工批次'});
    else await api('./api/organization/release', { jobId: state.task.job.id });
  }
  state.task = null;resetAssistant();void run(refreshCurator);$('orgOwner').disabled=false;invalidatePreview(); $('orgEditor').hidden = true;
  if(state.request)await inspectOrganizationRequest(state.request.requestId);
  $('release').disabled = true; $('renew').disabled = true; $('claim').disabled = false;
  $('jobSummary').textContent = '任务已释放，可以重新领取或从记忆库选择。';
}
async function claim(ids) {
  const s = scope('org');
  if (!s.spaceId || !s.memoryType) throw new Error('请先选择一个空间和一个记忆类型');
  if (state.task||state.claiming) throw new Error('请先完成当前领取或释放任务，避免覆盖尚未完成的整理');
  state.claiming=true;$('orgOwner').disabled=true;
  try{
    const task = await api('./api/organization/claim', { ...s,...organizationOwnerFilter(),membershipIds: ids,reviewMode:ids||$('reviewMode').value==='batch'?undefined:$('reviewMode').value,maxMembers: 8 });
    if (!task.job) { notice('此范围暂无符合条件的记忆，或已被其他任务领取。可切换选取范围。'); return; }
    displayOrganizationTask(task);
  }finally{state.claiming=false;$('orgOwner').disabled=!!state.task;}
}
function displayOrganizationTask(task) {
  state.task = task;resetAssistant();void run(refreshCurator);$('orgOwner').disabled=true;supportDrafts.clear();invalidatePreview();
  $('profileTitle').value='';$('profileCoverage').value='';$('profileUnknowns').value='';
  $('profileTarget').replaceChildren(new Option('新建画像',''),...task.job.members.filter(m=>m.memory.profiles?.some(p=>p.membershipId===m.membership.id)).map(m=>new Option(m.memory.profiles.find(p=>p.membershipId===m.membership.id).title,m.membership.id))); $('orgEditor').hidden = false; $('release').disabled = false; $('renew').disabled = false;
  $('jobSummary').textContent = task.job.members.length + ' 条来源 · ' + task.job.spaceId + ' / ' + task.job.memoryType + ' · 租约截至 ' + when(task.job.leaseExpiresAt);
  $('orgContent').value = ''; $('orgReason').value = ''; $('orgContext').value = ''; $('agentPlan').value = '';
  $('orgAssociations').replaceChildren(text('h3', '已有关系 · 在原始情境下判断'));
  for (const a of task.job.associations || []) {
    const d = document.createElement('details'); d.append(text('summary', (a.memoryA?.content.slice(0, 35) || '记忆') + ' ↔ ' + (a.memoryB?.content.slice(0, 35) || '记忆')), evidenceView(a)); $('orgAssociations').append(d);
  }
  if (!task.job.associations?.length) $('orgAssociations').append(text('p', '本批次暂无已记录关联。', 'muted'));
  $('orgSources').replaceChildren(...task.job.members.map((item, i) => {
    const n = text('article', '', 'card'), label = text('label', '', 'check'), check = document.createElement('input');
    check.type = 'checkbox'; check.checked = !task.job.focus || task.job.focus.membershipId===item.membership.id; check.value = item.membership.id; check.className = 'org-choice';
    check.onchange = () => { invalidatePreview(); showExtraDimensions(); showRelationOptions(); if ($('opKind').value === 'synthesize') renderSupports(); };
    const focus=task.job.focus, badge=focus?.membershipId===item.membership.id?({new:'待整理',changed:'有变化',aging:'到期复核',isolated:'孤立记忆'}[focus.reason]+' · '):'';
    label.append(check,text('strong',badge+'来源 '+(i+1)+' · '+(item.memory.dimensions||[]).map(dimensionLabel).join(' / ')));
    n.append(label, text('div', item.memory.content, 'source'), text('p', item.membership.id + ' · 版本 ' + item.membership.version, 'mono'),
      text('p', '来源：' + (item.memory.source || '未提供') + ' · 会话：' + (item.memory.sessionId || '全局'), 'muted'),
      button('查看原记忆', () => openMemory(item.memory.id)));
    return n;
  }));
  $('opKind').value=task.job.focus||task.job.members.length===1?'keep':'consolidate';
  $('opKind').onchange();
}
const requestEventPages=new Map();
let requestRefreshVersion=0;
const requestStates={queued:'等待 agent 或人工领取',running:'处理中（以事件与提交回执为准）',waiting:'等待执行者 / 租约',completed:'本次范围已处理',partial:'部分完成',failed:'处理失败',cancelled:'已取消'};
function organizationOwnerFilter() {
  const owner=ownerSelection($('orgOwner').value||'user');
  return owner.kind==='agent'?{ownerRoleId:owner.id}:owner.kind==='office'?{ownerOfficeId:owner.id}:{};
}
let orgScopesRevision=0;
let requestListRevision=0;
function invalidateOrganizationOwner(){
  ++requestRefreshVersion;++requestListRevision;++orgScopesRevision;state.request=null;state.orgSpaces=[];
  $('requestDetail').hidden=true;$('requestList').replaceChildren();options('orgSpace',[],'选择分类范围');types('org');
}
async function refreshOrganizationScopes(){
  const revision=++orgScopesRevision;const r=await api('./api/memory/spaces?'+new URLSearchParams(organizationOwnerFilter()));
  if(revision!==orgScopesRevision||state.task)return;
  state.orgSpaces=r.spaces;options('orgSpace',[...new Set(r.spaces.map(s=>s.spaceId))],'选择分类范围');types('org');
}
async function loadOrganizationRequests() {
  const revision=++requestListRevision,owner=$('orgOwner').value;
  const r=await api('./api/organization/requests?'+new URLSearchParams(organizationOwnerFilter()));
  if(revision!==requestListRevision||owner!==$('orgOwner').value)return;
  $('requestList').replaceChildren(...r.requests.map(p=>{
    const row=text('article','','card');row.append(text('strong',p.spaceId+' / '+p.memoryType),text('p',requestStates[p.status]+' · '+p.total+' 条候选'),button('查看请求',()=>inspectOrganizationRequest(p.requestId)));return row;
  }));
  if(!r.requests.length)$('requestList').append(text('p','此范围暂无请求。','muted'));
  const remembered=sessionStorage.getItem('mindpond:request');if(!state.request&&r.requests.some(p=>p.requestId===remembered))await inspectOrganizationRequest(remembered);
}
async function inspectOrganizationRequest(requestId) {
  const version=++requestRefreshVersion;
  const p=await api('./api/organization/request/'+encodeURIComponent(requestId));
  if(version!==requestRefreshVersion)return;
  state.request=p;sessionStorage.setItem('mindpond:request',p.requestId);
  $('requestDetail').hidden=false;$('requestHeading').textContent=p.spaceId+' / '+p.memoryType+' · '+requestStates[p.status];
  const done=p.concluded;
  $('requestProgress').textContent=`候选 ${p.total} · 待处理 ${p.pending} · 已领取 ${p.inFlight||0} · 已整理 ${done.reviewed} · 无需修改 ${done.no_change} · 暂缓 ${done.deferred} · 失败 ${done.failed} · 未覆盖 ${done.uncovered}
`+(p.waitReason||p.receipt?.reason||'')+'\n'+p.requestId;
  const terminal=['completed','partial','failed','cancelled'].includes(p.status);
  $('nextRequestBatch').disabled=terminal||!!state.task;$('cancelRequest').disabled=terminal;$('retryRequest').hidden=!terminal;
  const page=requestEventPages.get(requestId)||{seq:0,events:[]};
  const events=await api('./api/organization/request/'+encodeURIComponent(requestId)+'/events?afterSeq='+page.seq+'&limit=100');
  if(version!==requestRefreshVersion)return;
  for(const event of events.events)if(event.seq>page.seq){page.events.push(event);page.seq=event.seq;}
  page.events=page.events.slice(-100);requestEventPages.set(requestId,page);
  $('requestEvents').textContent=JSON.stringify({throughSeq:page.seq,latestSeq:events.latestSeq,events:page.events},null,2);
}
async function startOrganizationRequest(input) {
  const owner=$('orgOwner').value,version=requestRefreshVersion;
  const scopeInput=input||{...scope('org'),...organizationOwnerFilter(),batchSize:+$('requestBatch').value,limit:+$('requestLimit').value};
  if(!scopeInput.spaceId||!scopeInput.memoryType)throw new Error('请选择整理空间和类型');
  const fingerprint=JSON.stringify(scopeInput);
  let pending;try{pending=JSON.parse(sessionStorage.getItem('mindpond:request-draft')||'null');}catch{}
  if(!pending||pending.fingerprint!==fingerprint)pending={fingerprint,key:'workbench-'+Date.now()+'-'+Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16)).join('')};
  sessionStorage.setItem('mindpond:request-draft',JSON.stringify(pending));
  const p=await api('./api/organization/request',{...scopeInput,idempotencyKey:pending.key});
  sessionStorage.removeItem('mindpond:request-draft');
  if(owner!==$('orgOwner').value||version!==requestRefreshVersion){notice('整理请求已创建，请在对应归属的请求列表查看');return;}
  await loadOrganizationRequests();await inspectOrganizationRequest(p.requestId);
}
async function nextOrganizationBatch() {
  if(state.task||state.claiming)throw new Error('请先完成当前领取，或提交、释放当前批次');
  const requestId=state.request?.requestId;if(!requestId)return;
  state.claiming=true;$('orgOwner').disabled=true;
  try{
    const r=await api('./api/host/organization/request/next',{requestId});
    if(r.job)displayOrganizationTask({...r,requestId});
    await inspectOrganizationRequest(requestId);
  }finally{state.claiming=false;$('orgOwner').disabled=!!state.task;}
}

async function organizeSelected() {
  if(state.task||state.claiming)throw new Error('请先完成领取或释放当前整理任务');
  const selected=[...state.selected.values()],owners=new Set(selected.map(n=>n.owner?.kind+':'+n.owner?.id));
  if(owners.size!==1)throw new Error('请选择同一记忆归属的条目');
  const owner=selected[0]?.owner;$('orgOwner').value=owner?.kind==='agent'?'agent:'+owner.id:owner?.kind==='office'?'office:'+owner.id:'user';
  await refreshOrganizationScopes();
  const s = scope('library');
  if (!s.spaceId || !s.memoryType) throw new Error('先在记忆库筛选到一个空间和类型，再选择要整理的记忆');
  if (state.selected.size < 2 || state.selected.size > 24) throw new Error('请选择 2–24 条记忆');
  const ids = [...state.selected.values()].map(n => n.memberships.find(m => m.active && m.spaceId === s.spaceId && m.memoryType === s.memoryType)?.id);
  if (ids.some(id => !id)) throw new Error('所选记忆不全属于当前范围，请清空后重新选择');
  $('orgSpace').value = s.spaceId; types('org'); $('orgType').value = s.memoryType;
  await show('organize'); await claim(ids);
}
const chosen = () => [...document.querySelectorAll('.org-choice:checked')].map(n => n.value);
function renderSupports() {
  const target=$('profileTarget').value;
  $('profileSupports').replaceChildren();
  for(const id of chosen().filter(id=>id!==target)) {
    const item=state.task.job.members.find(m=>m.membership.id===id);
    const values=supportDrafts.get(id) || {claim:'',context:''};supportDrafts.set(id,values);
    const box=text('section','','basis');box.append(text('strong',item.memory.content.slice(0,100)));
    for(const [key,label] of [['claim','支撑的具体认识'],['context','成立的场景 / 条件']]) {
      const field=text('label',label),input=document.createElement('textarea');input.value=values[key];
      input.oninput=()=>{values[key]=input.value;invalidatePreview();};field.append(input);box.append(field);
    }
    $('profileSupports').append(box);
  }
}
function sourceRelation(task,ids,relation) {
  const [a,b]=ids.map(id=>'来源 '+(1+task.job.members.findIndex(m=>m.membership.id===id)));
  return relationLabels[relation][0].replace('本条',a+' ').replace('对方',' '+b).replace('两条记忆',a+' 与 '+b);
}
function showRelationOptions(){
  if($('opKind').value!=='associate')return;
  const ids=chosen(),field=$('orgRelation');
  field.disabled=ids.length!==2;
  field.replaceChildren(new Option(field.disabled?'先勾选两条来源':'有关联，暂不标明关系',''));
  if(!field.disabled)for(const [kind,labels] of Object.entries(relationLabels)){
    field.add(new Option(sourceRelation(state.task,ids,kind),kind));
    if(labels.length>1)field.add(new Option(sourceRelation(state.task,[...ids].reverse(),kind),kind+':reverse'));
  }
}
function humanPlan() {
  const kind=$('opKind').value, target=$('profileTarget').value;
  const membershipIds=chosen().filter(id=>kind!=='synthesize'||id!==target),reason=$('orgReason').value.trim();
  if(!membershipIds.length)throw new Error('请选择来源成员');
  if(['consolidate','associate','synthesize'].includes(kind)&&membershipIds.length<2)throw new Error('请至少选择两条来源');
  if(kind==='associate'&&membershipIds.length!==2)throw new Error('关联需要恰好两条来源');
  if(!reason)throw new Error('请填写整理说明');
  const op={kind,membershipIds,reason};
  if(kind==='add_dimensions'){
    if(membershipIds.length!==1)throw new Error('补充维度时只选一条来源');
    op.dimensions=[...$('extraDimensions').querySelectorAll('input:checked')].map(el=>el.value);
    if(!op.dimensions.length)throw new Error('请至少选择一个新维度');
  }
  if(['consolidate','synthesize'].includes(kind))op.content=$('orgContent').value;
  if(kind==='associate'){
    op.weight=+$('orgWeight').value;op.context=$('orgContext').value.trim();
    const [relation,reverse]=$('orgRelation').value.split(':');
    if(relation)op.relation=relation;
    if(reverse)op.membershipIds.reverse();
  }
  if(kind==='synthesize') {
    const lines=id=>$(id).value.split('\n').map(v=>v.trim()).filter(Boolean);
    op.profile={title:$('profileTitle').value.trim(),coverage:lines('profileCoverage'),unknowns:lines('profileUnknowns')};
    if(target)op.targetMembershipId=target;
    op.supports=membershipIds.map(id=>({membershipId:id,...supportDrafts.get(id)}));
  }
  return {operations:[op]};
}
async function showProfile(membershipId,offset=0) {
  const p=await api('./api/memory/profile/get',{membershipId,offset,limit:10,scope:'operator'});
  $('profileHeading').textContent=p.profile.title+' · 第 '+p.revision+' 版';
  const box=$('profileBody');box.replaceChildren(badge(freshnessName(p.freshness.status)),text('div',p.content,'source'),text('h3','实际覆盖范围'));
  for(const v of p.profile.coverage)box.append(text('p',v));
  box.append(text('h3','未知 / 未审查范围'));for(const v of p.profile.unknowns)box.append(text('p',v));
  box.append(text('h3','保留的支撑记忆'));
  for(const child of p.supports) {
    const row=text('section','','basis');row.append(text('strong',child.claim),text('p',child.context),text('p','依据版本 '+child.sourceVersion+' / 当前 '+(child.currentVersion ?? '已删除')+(child.active?'':' · 已停用'),'muted'),text('div',child.content || '原始内容已删除，请重新核验','source'));
    if(child.memoryId)row.append(button('查看 / 编辑依据记忆',async()=>{$('profileDialog').close();await openMemory(child.memoryId);}));box.append(row);
  }
  const pager=text('div','','row');if(offset)pager.append(button('上一页依据',()=>showProfile(membershipId,Math.max(0,offset-10))));if(p.nextOffset!==null)pager.append(button('下一页依据',()=>showProfile(membershipId,p.nextOffset)));box.append(pager);
  if(p.parents.length){box.append(text('h3','依赖这份认识的上层画像'));for(const id of p.parents)box.append(button('查看上层画像',()=>showProfile(id)));}
  box.append(button('查看修订历史',async()=>{const revisions=await api('./api/memory/profile/history',{membershipId,scope:'operator'});const history=text('section');history.append(text('h3','修订历史'));for(const r of revisions){const entry=document.createElement('details');entry.append(text('summary','第 '+r.revision+' 版 · '+when(r.at)),text('div',r.content,'source'),text('p',r.reason));history.append(entry);}box.append(history);}));
  if(!$('profileDialog').open)$('profileDialog').showModal();
}
async function showWork() {
  const selected=scope('org');if(!selected.spaceId||!selected.memoryType)throw new Error('先选择整理空间和类型');
  const work=await api('./api/host/work/list',selected);const box=$('workBody');box.replaceChildren(text('h3',selected.spaceId+' / '+selected.memoryType));
  for(const item of work){const row=text('section','','basis');row.append(text('strong',({pending:'待处理',leased:'宿主处理中',completed:'已完成',failed:'需要处理失败原因'}[item.status]||item.status)+' · 尝试 '+item.attempts+' 次'),text('p',item.payload.reason),text('p',item.payload.hostId+' / '+item.payload.runId,'muted'));if(item.receipt)row.append(text('p',item.receipt.reason));if(item.status==='failed')row.append(button('重新安排整理',async()=>{await api('./api/host/work/retry',{workId:item.id,reason:'用户在工作台检查失败记录后重新安排'});await showWork();}));box.append(row);}
  if(!work.length)box.append(empty('暂无宿主整理工作','宿主提交记忆检查点后，待处理事项会出现在这里。'));
  if(!$('workDialog').open)$('workDialog').showModal();
}

async function preview(plan) {
  if (!state.task) throw new Error('请先领取任务');
  invalidatePreview();
  const task=state.task;
  const result = await api('./api/organization/validate', { jobId: task.job.id, plan });
  if(state.task!==task)return;
  state.plan = JSON.parse(JSON.stringify(plan));
  const box = $('planPreview'); box.hidden = false;
  box.replaceChildren(text('h3', '03 / 核对变更'), text('p', '将替换 ' + result.replacedMembershipIds.length + ' 个空间成员；其他空间成员与原始正文保留。'));
  if(!plan.operations.length)box.append(text('p','建议保持原样，本批次无需修改。'));
  const operationNames = { add_dimensions:'补充记忆维度', reanchor:'更新检索锚点', synthesize:'形成 / 修订画像（保留所有来源）', consolidate: '整合为一条完整记忆', associate: '建立关联', keep: '保持原样并标记复查', defer: '暂缓整理' };
  for (const op of plan.operations) {
    box.append(text('div', operationNames[op.kind] + ' · ' + op.membershipIds.length + ' 条来源', 'note'), text('div', op.content || op.reason || '', 'source'));
    box.append(text('p','来源序号 '+op.membershipIds.map(id=>1+task.job.members.findIndex(m=>m.membership.id===id)).join('、'),'muted'));
    if(op.content && op.reason)box.append(text('p',op.reason,'muted'));
    const {kind,content,reason,membershipIds,weight,context,...metadata}=op;
    if(kind==='add_dimensions')box.append(text('p','新增维度 · '+op.dimensions.map(dimensionLabel).join(' / ')));
    else if(kind==='associate'&&op.relation)box.append(text('p',sourceRelation(task,op.membershipIds,op.relation)));
    else if(Object.keys(metadata).length)box.append(text('pre',JSON.stringify(metadata,null,2),'source'));
    if (op.kind === 'associate') box.append(text('p', '适用场景：' + op.context + ' · 权重 ' + op.weight, 'note'));
  }
  for (const w of result.warnings) box.append(text('p', w, 'warning'));
  for (const a of result.removedAssociations) {
    const name = (id, memory) => memory?.content || state.task.job.members.find(m => m.membership.id === id)?.memory.content || '当前批次以外的关联记忆';
    box.append(text('p', '迁移 / 归入来源记录：' + name(a.memberAId, a.memoryA).slice(0, 70) + ' ↔ ' + name(a.memberBId, a.memoryB).slice(0, 70), 'note'), evidenceView(a));
  }
  box.append(text('p', '程序已校验范围与版本；请核对正文是否保留关键条件、数值和例外。', 'muted'));
  $('commitPlan').hidden = false;
}
async function loadLog(more = false) {
  const q = new URLSearchParams({ limit: '40' });
  if (more && state.logCursor) q.set('before', state.logCursor);
  if ($('logAction').value) q.set('action', $('logAction').value);
  if ($('logNode').value.trim()) q.set('nodeId', $('logNode').value.trim());
  const data = await api('./api/memory/actionlog?' + q);
  options('logAction', data.actions, '全部操作', v => actionNames[v] || v);
  state.logCursor = data.nextCursor; $('moreLog').hidden = !state.logCursor;
  if (!more) $('logResults').replaceChildren();
  for (const entry of data.log) {
    const item = text('article', '', 'logitem'), body = text('div');
    body.append(text('strong', actionNames[entry.action] || entry.action), text('p', entry.action + ' · ' + [entry.nodeId, entry.edgeId].filter(Boolean).map(id => id.slice(0, 12)).join(' / '), 'mono'));
    if (entry.reason) {
      let reason; try { reason = JSON.stringify(JSON.parse(entry.reason), null, 2); } catch { reason = entry.reason; }
      const d = document.createElement('details'); d.append(text('summary', '操作详情 / 内容变更'), text('pre', reason)); body.append(d);
    }
    if (entry.nodeId) body.append(button('查看记忆', () => openMemory(entry.nodeId)));
    item.append(text('time', when(entry.ts)), body); $('logResults').append(item);
  }
  if (!more && !data.log.length) $('logResults').append(empty('暂无操作记录', '写入、编辑或整理后，记录会出现在这里。'));
}
// ── 图谱：知识层优先 + 神经元放电 ─────────────────────────────
// 结构真相（2026-09-17 实测）：全库 9678 节点中 event 4388（L0 原始 3390），
function workDomain() {
  const id = $('workDomainId').value.trim();
  if (!id) throw new Error('请填写协作 domain ID');
  return {kind:$('workDomainKind').value,id};
}
async function loadWorkContexts() {
  const domain = workDomain();
  const data = await api('./api/work/context/list', { domains: [domain] });
  const box = $('workContexts'); box.replaceChildren(...data.map(context => {
    const c = text('article', '', 'card');
    c.append(text('strong', context.goal), text('p', context.domain.kind + ' / ' + context.domain.id + ' · ' + context.status + ' · r' + context.revision, 'muted'),
      button('查看任务', () => openWorkContext(context)));
    return c;
  }));
  if (!data.length) box.append(empty('暂无协作上下文', '新建一个明确目标，再拆分待办和验收条件。'));
}
async function openWorkContext(context) {
  state.workContext = context; const tasks = await api('./api/work/task/list', {contextId:context.id,domains:[context.domain]});
  const box = $('workTasks'); box.hidden = false; box.replaceChildren(text('h2', context.goal), text('p', 'domain：' + context.domain.kind + ' / ' + context.domain.id, 'muted'));
  const form = document.createElement('form'), title = document.createElement('input'), criteria = document.createElement('input');
  title.placeholder = '新待办'; criteria.placeholder = '验收条件（可选，逗号分隔）';
  const add = button('添加待办', async () => { if (!title.value.trim()) throw new Error('请填写待办标题'); await api('./api/work/task/create', {contextId:context.id,domains:[context.domain],title:title.value.trim(),acceptanceCriteria:criteria.value.split(/[,，]/).map(x=>x.trim()).filter(Boolean)}); await openWorkContext(context); });
  form.append(title, criteria, add); box.append(form);
  for (const task of tasks) {
    const row = text('article', '', 'relation');
    row.append(text('strong', task.title), text('p', task.status + ' · r' + task.revision + ' · 尝试 ' + task.attempt + (task.assignee ? ' · ' + task.assignee : ''), 'muted'));
    if (task.acceptanceCriteria.length) row.append(text('p', '验收：' + task.acceptanceCriteria.join('；')));
    if (task.status === 'open') row.append(button('以 agent-ui 认领', async () => { const claimed = await api('./api/work/task/claim', {taskId:task.id,domains:[context.domain],agentId:'agent-ui',expectedRevision:task.revision}); state.taskLeases.set(task.id, claimed.leaseToken); await openWorkContext(context); }));
    if (task.status === 'claimed') row.append(button('提交结果', async () => { const token = state.taskLeases.get(task.id); if (!token) throw new Error('只有持有认领租约的 agent 可提交；请使用对应 agent 的 leaseToken。'); await api('./api/work/task/transition', {taskId:task.id,domains:[context.domain],agentId:'agent-ui',eventId:'submit-ui-'+Date.now(),expectedRevision:task.revision,leaseToken:token,status:'submitted',reason:'UI 提交，等待验收'}); await openWorkContext(context); }));
    if (task.status === 'submitted') row.append(button('验收完成', async () => { await api('./api/work/task/transition', {taskId:task.id,domains:[context.domain],agentId:'reviewer-ui',eventId:'accept-ui-'+Date.now(),expectedRevision:task.revision,status:'completed',reason:'用户在工作台验收'}); await openWorkContext(context); }));
    box.append(row);
  }
}
async function copy(value) {
  try { await navigator.clipboard.writeText(value); notice('已复制'); }
  catch { const blob = new Blob([value], { type: 'text/plain;charset=utf-8' }), url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = 'mindpond-task.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); notice('剪贴板不可用，已导出文本文件'); }
}
for (const n of document.querySelectorAll('[data-view]')) n.onclick = () => {
  if(window.matchMedia('(max-width:700px)').matches)document.querySelector('.nav-advanced').open=false;
  return run(() => show(n.dataset.view));
};
function openMemoryGraph(owner) {
  sessionStorage.setItem('mindpond:graph-api-key',$('apiKey').value);
  sessionStorage.setItem('mindpond:graph-operator-key',$('operatorKey').value);
  const q=new URLSearchParams();
  if(owner)q.set('owner',owner.startsWith('office:')?owner:'agent:'+owner);
  location.href='./graph'+(q.size?'?'+q:'');
}
$('openGraphPage').onclick=()=>openMemoryGraph(state.view==='library'?$('libraryOwner').value:state.view==='search'?$('searchOwner').value:'');
$('openLibraryGraph').onclick=()=>openMemoryGraph($('libraryOwner').value);
for (const n of document.querySelectorAll('[data-close]')) n.onclick=()=>{if($(n.dataset.close).dataset.saving!=='true')$(n.dataset.close).close();};
for (const prefix of ['library', 'org']) $(prefix + 'Space').onchange = () => {
  types(prefix);
  if (prefix === 'library') { state.page = 0; state.selected.clear(); selectionChanged(); run(loadLibrary); }
};
$('libraryOwner').onchange = $('libraryDimension').onchange = $('libraryType').onchange = $('libraryLayer').onchange = $('libraryState').onchange = () => {
  state.page = 0; state.selected.clear(); selectionChanged(); run(loadLibrary);
};
on('connect', async () => { await refreshMeta(); await show(state.view); notice('已连接 MindPond'); });
on('createWorkContext', async () => { const domain=workDomain(),goal=$('workGoal').value.trim(); if(!goal)throw new Error('请填写协作目标'); const context=await api('./api/work/context/create',{domain,goal,teamAuthorization:$('workTeamAuthorization').value||undefined}); $('workGoal').value=''; await loadWorkContexts(); await openWorkContext(context); });
on('refreshWork', loadWorkContexts);
on('copySearch', () => copy(JSON.stringify(state.search, null, 2)));
on('loadLibrary', async()=>{await refreshMemoryOwners();await loadLibrary();}); on('newMemory', () => openMemory());
on('prevPage', async () => { if (state.page) state.page--; await loadLibrary(); });
on('nextPage', async () => { state.page++; await loadLibrary(); });
on('clearSelection', async () => { state.selected.clear(); await loadLibrary(); });
on('organizeSelection', organizeSelected);
$('orgOwner').onchange=e=>run(async()=>{invalidateOrganizationOwner();await refreshOrganizationScopes();await loadOrganizationRequests();},e.currentTarget);
on('startRequest',()=>startOrganizationRequest());on('listRequests',loadOrganizationRequests);on('nextRequestBatch',nextOrganizationBatch);
on('cancelRequest',async()=>{if(!state.request)return;const id=state.request.requestId;await api('./api/host/organization/request/cancel',{requestId:id,reason:'用户在工作台取消未提交工作'});if(state.task?.requestId===id){state.task=null;invalidatePreview();$('orgEditor').hidden=true;$('release').disabled=true;$('renew').disabled=true;}await inspectOrganizationRequest(id);await loadOrganizationRequests();});
on('retryRequest',async()=>{const p=state.request;if(p)await startOrganizationRequest({domain:p.domain,spaceId:p.spaceId,memoryType:p.memoryType,batchSize:+$('requestBatch').value,limit:+$('requestLimit').value});});
$('reviewMode').onchange=()=>{$('reviewHelp').textContent={
 incremental:'优先检查新增、变更和未复核的记忆，带上同一范围内的相关旧记录。首次使用时，存量记忆也需要复核。领取不会调用模型。',
 maintenance:'复核至少 7 天未检查的记忆，优先选择没有关联的记录。由你主动发起，不定时调用模型。',
 batch:'按上次复核时间选择一批材料。下方的整次请求使用独立的固定范围。'
}[$('reviewMode').value];};
on('claim', () => claim()); on('release', releaseTask);
on('renew', async () => { if (!state.task) return; const r = await api('./api/organization/renew', { jobId: state.task.job.id }); state.task.job.leaseExpiresAt = r.leaseExpiresAt; $('jobSummary').textContent = '任务已续期至 ' + when(r.leaseExpiresAt); });
on('copyTask', () => copy(state.task.prompt));
on('combineSources', () => { const ids = new Set(chosen()); $('orgContent').value = state.task.job.members.filter(m => ids.has(m.membership.id)).map(m => m.memory.content).join('\n\n'); invalidatePreview(); });
on('previewPlan', () => preview(humanPlan())); on('previewAgent', () => preview(JSON.parse($('agentPlan').value)));
on('commitPlan', async () => {
  if (!state.plan || !state.task) throw new Error('请先预览变更');
  const task=state.task,plan=state.plan;
  const result = await api('./api/organization/commit', { jobId: task.job.id, plan });
  state.task = null;resetAssistant();void run(refreshCurator);$('orgOwner').disabled=false;state.selected.clear(); invalidatePreview(); $('orgEditor').hidden = true; $('release').disabled = true; $('renew').disabled = true;
  let reportError=null;
  if(task.requestId){
    // A lost report response is recoverable from the durable committed job via next.
    try{await api('./api/host/organization/request/report',{requestId:task.requestId,jobId:task.job.id,result:'committed'});}catch(error){reportError=error;}
  }
  $('jobSummary').replaceChildren(text('span', '整理已完成。新建 ' + result.createdMemoryIds.length + ' 条记忆，修订 ' + (result.updatedMemoryIds || []).length + ' 条画像，全部操作已写入日志。'));
  for (const id of [...result.createdMemoryIds,...(result.updatedMemoryIds || [])]) $('jobSummary').append(button('查看整理结果', () => openMemory(id)));
  notice(reportError?'变更已提交，进度回执待恢复：'+reportError.message:'整理已应用',!!reportError); await refreshMeta();
  if(task.requestId)await inspectOrganizationRequest(task.requestId);
});
function showExtraDimensions(){
  const enabled=$('opKind').value==='add_dimensions';
  $('extraDimensionFields').hidden=!enabled;
  if(!enabled)return;
  const selected=chosen();
  if(selected.length!==1){$('extraDimensions').replaceChildren();return;}
  const item=state.task.job.members.find(m=>m.membership.id===selected[0]);
  $('extraDimensions').replaceChildren(...(state.dimensions?.definitions||[]).filter(d=>d.enabled&&!item.memory.dimensions?.includes(d.id)).map(d=>{
    const label=text('label','','check'),input=document.createElement('input');
    input.type='checkbox';input.value=d.id;input.onchange=invalidatePreview;label.append(input,document.createTextNode(d.label));return label;
  }));
}
$('opKind').onchange = () => { const kind=$('opKind').value; showExtraDimensions(); showRelationOptions(); $('consolidateFields').hidden=!['consolidate','synthesize'].includes(kind);$('profileFields').hidden=kind!=='synthesize';$('weightField').hidden=kind!=='associate';if(state.task)renderSupports();invalidatePreview(); };
$('profileTarget').onchange=()=>run(async()=>{
  invalidatePreview();
  const id=$('profileTarget').value, task=state.task;
  if(id) {
    const p=task.job.members.find(m=>m.membership.id===id)?.profileDetails || await api('./api/memory/profile/get',{membershipId:id,limit:100,scope:'operator'});
    if(state.task!==task || $('profileTarget').value!==id)return;
    $('profileTitle').value=p.profile.title;$('profileCoverage').value=p.profile.coverage.join('\n');
    $('profileUnknowns').value=p.profile.unknowns.join('\n');$('orgContent').value=p.content;
    for(const child of p.supports)supportDrafts.set(child.membershipId,{claim:child.claim,context:child.context});
  }
  renderSupports();
});
on('showWork',showWork);
$('onlyReview').onchange=()=>{for(const card of $('searchResults').querySelectorAll('.card'))card.hidden=$('onlyReview').checked&&card.dataset.review!=='yes';};
for (const id of ['orgContent', 'orgReason', 'orgContext', 'orgWeight', 'orgRelation', 'agentPlan','profileTitle','profileCoverage','profileUnknowns']) $(id).oninput = invalidatePreview;
on('showPolicy', async () => { const p = await api('./api/organization/policy'); $('policyText').textContent = JSON.stringify({ memory: await api('./api/memory/capabilities'), organization: p.policy }, null, 2); $('policyDialog').showModal(); });
on('copyPolicy', () => copy($('policyText').textContent));
on('refreshLog', () => loadLog()); on('filterLog', () => loadLog()); on('moreLog', () => loadLog(true));
on('nodeLog', async () => { $('logNode').value = state.memory.node.id; $('memoryDialog').close(); await show('log'); });
on('nodeHistory',async()=>{
  const memory=state.memory;if(!memory)return;
  const rows=await api('./api/memory/edit/history',{nodeId:memory.node.id,scope:'operator'});
  if(state.memory!==memory)return;
  const box=$('memoryHistory');box.replaceChildren(text('h3','编辑历史 · 撤销会创建新版本'),text('p','仅能撤销其后未变动的编辑；已有后续编辑、关联变动或画像依赖时会拒绝。永久删除不能从这里恢复。','note'));box.hidden=false;
  if(!rows.length)box.append(text('p','尚无可撤销的编辑记录。操作日志用于核对操作，不包含修订快照。','muted'));
  for(const r of rows){
    const entry=document.createElement('details');entry.append(text('summary',when(r.at)+' · '+r.reason));
    entry.append(text('h3','修改前'),text('div',r.before.node.content,'source'),text('h3','修改后'),text('div',r.after.node.content,'source'));
    const metadata=document.createElement('details');metadata.append(text('summary','比较来源、维度与检索入口'),text('pre',JSON.stringify({before:r.before,after:r.after},null,2)));entry.append(metadata);
    const label=text('label','撤销原因'),reason=document.createElement('textarea');reason.style.minHeight='70px';label.append(reason);entry.append(label);
    entry.append(button('撤销此编辑',async()=>{if(!reason.value.trim())throw new Error('请填写撤销原因');await api('./api/memory/edit/restore',{nodeId:memory.node.id,revisionId:r.id,expectedUpdatedAt:memory.node.updatedAt,reason:reason.value.trim(),teamAuthorization:$('memoryTeamAuthorization').value||undefined,scope:'operator'});await openMemory(memory.node.id);notice('已创建恢复版本；当前编辑历史仍保留');await refreshMeta();}));box.append(entry);
  }
});
$('deleteConfirm').onchange = () => { $('deleteMemory').disabled = !$('deleteConfirm').checked; };
on('deleteMemory', async () => {
  if (!state.memory || !$('deleteConfirm').checked) return;
  await api('./api/memory/delete', { nodeId: state.memory.node.id, scope: 'operator',teamAuthorization:$('memoryTeamAuthorization').value||undefined, reason: '用户在工作台明确删除所有空间中的记忆本体' });
  state.selected.delete(state.memory.node.id); $('memoryDialog').close(); notice('记忆已删除，操作已记录'); await refreshMeta();
  if (state.view === 'library') await loadLibrary();
});
run(async()=>{await refreshMeta();const officeId=new URLSearchParams(location.search).get('office');if(officeId&&memoryOffices.some(o=>o.id===officeId)){$('libraryOwner').value='office:'+officeId;await show('library');}});

setInterval(()=>{if(state.view==='organize'&&!document.hidden&&state.request)run(()=>inspectOrganizationRequest(state.request.requestId));},5000);


function renderDimensionFilters(){for(const id of ['searchDimension','libraryDimension'])options(id,(state.dimensions?.definitions||[]).map(d=>d.id),'全部维度',dimensionLabel);}
function dimensionRows(){return [...$('dimensionDefinitions').children].map(row=>{const values={};for(const input of row.querySelectorAll('[data-field]'))values[input.dataset.field]=input.type==='checkbox'?input.checked:input.value;return values;});}
function refreshDimensionDefault(){const selected=$('dimensionDefault').value;const defs=dimensionRows().filter(d=>d.enabled&&d.id);$('dimensionDefault').replaceChildren(...defs.map(d=>new Option(d.label||d.id,d.id)));if(defs.some(d=>d.id===selected))$('dimensionDefault').value=selected;}
function addDimensionRow(d={id:'',label:'',description:'',instructions:'',color:'#55b8ff',enabled:true}){
  const row=document.createElement('article');row.className='dimension-card';
  for(const [field,label,kind] of [['id','稳定 ID','input'],['label','显示名称','input'],['color','节点颜色','color'],['enabled','允许新记忆使用','checkbox'],['description','定义与含义','textarea'],['instructions','此维度的 agent 提示词','textarea']]){
    const wrap=text('label',label);const input=document.createElement(kind==='textarea'?'textarea':'input');input.dataset.field=field;
    if(kind==='color'||kind==='checkbox')input.type=kind;
    if(kind==='checkbox'){input.checked=d[field];wrap.className='check';}else{input.value=d[field]??'';if(field!=='instructions')input.required=true;}
    if(kind==='textarea')input.rows=3;
    input.oninput=refreshDimensionDefault;wrap.append(input);row.append(wrap);
  }
  row.append(button('移除此定义',()=>{row.remove();refreshDimensionDefault();},'smallbtn danger'));
  $('dimensionDefinitions').append(row);refreshDimensionDefault();
}
async function loadDimensions(){const {configuration}=await api('./api/memory/dimensions');state.dimensions=configuration;state.dimensionEditRevision=configuration.revision;$('dimensionPrompt').value=configuration.prompt;$('dimensionRevision').textContent='配置版本 '+configuration.revision;$('dimensionDefinitions').replaceChildren();configuration.definitions.forEach(addDimensionRow);$('dimensionDefault').value=configuration.defaultDimension;}
on('reloadDimensions',loadDimensions);
on('addDimension',()=>addDimensionRow());
$('dimensionForm').onsubmit=e=>{e.preventDefault();run(async()=>{
  const input={expectedRevision:state.dimensionEditRevision,defaultDimension:$('dimensionDefault').value,prompt:$('dimensionPrompt').value,definitions:dimensionRows()};
  const result=await api('./api/memory/dimensions',input);state.dimensions=result.configuration;notice('维度定义和提示词已保存；已有记忆保持原分类');await refreshMeta();await loadDimensions();
},e.submitter);};

// Refresh metadata without replacing a user's unsaved dimension policy or memory form.
let dimensionRefreshPending=false;
async function refreshDimensionMetadata(){
  if(document.hidden||dimensionRefreshPending)return;dimensionRefreshPending=true;
  try{const {configuration}=await api('./api/memory/dimensions');if(configuration.revision===state.dimensions?.revision)return;state.dimensions=configuration;renderDimensionFilters();for(const b of document.querySelectorAll('[data-dimension-id]')){const d=dimensionDefinition(b.dataset.dimensionId);b.textContent=d?.label||b.dataset.dimensionId;b.style.setProperty('--dimension-color',d?.color||'#8a9a8e');b.title=b.dataset.dimensionId+' · '+(d?.description||'');}if($('memoryDialog').open)renderDimensionChoices();if(state.view==='library')await loadLibrary();if(state.view==='dimensions')notice('维度配置已在其他窗口更新；当前未保存内容保留，请重新加载后再编辑',true);}
  catch(e){notice('维度配置同步失败：'+e.message,true);}finally{dimensionRefreshPending=false;}
}
window.addEventListener('focus',refreshDimensionMetadata);
setInterval(refreshDimensionMetadata,15000);

async function refreshRetrieval(){
  const catalog=await api('./api/memory/retrieval/profiles');
  const inference=catalog.localInference,localUnavailable=inference?.enabled===false;
  const unavailableLabel=inference?.reason==='text_mode'?'本地推理已停用，当前使用文本检索':'本地推理库未安装，当前使用文本检索';
  const profileLabel=p=>p.id==='legacy'?'基础检索':p.label;
  const configuredLabel=id=>profileLabel(catalog.profiles.find(p=>p.id===id)??{label:id});
  const chosen=$('searchProfile').value;
  $('searchProfile').replaceChildren(new Option('服务默认',''),...catalog.profiles.map(p=>{const option=new Option(profileLabel(p)+(p.coverage&&!p.coverage.complete?' · 构建未完成':''),p.id);option.disabled=!!p.error||!!p.coverage&&!p.coverage.complete;return option;}));
  if(catalog.profiles.some(p=>p.id===chosen&&!p.error&&(!p.coverage||p.coverage.complete)))$('searchProfile').value=chosen;
  const selectedRanker=$('searchReranker').value;
  $('searchReranker').replaceChildren(new Option('关闭',''),...catalog.rerankers.map(p=>{const option=new Option(p.label,p.id);option.disabled=localUnavailable;return option;}));
  if(!localUnavailable&&catalog.rerankers.some(p=>p.id===selectedRanker))$('searchReranker').value=selectedRanker;else $('searchReranker').value='';
  $('retrievalStatus').textContent=(localUnavailable?unavailableLabel:'已检测到本地推理库，模型状态以实际检索结果为准')+' · 已配置方案：'+configuredLabel(catalog.activeProfile)+' · 默认：'+configuredLabel(catalog.preferredProfile)+' · 模型文件不会自动下载';
  $('retrievalProfiles').replaceChildren(...catalog.profiles.map(p=>{
    const box=text('article','','card');box.append(text('strong',profileLabel(p)),text('p',p.model||(localUnavailable?'当前仅文本检索':'基础向量与文本检索'),'muted'));
    if(p.coverage)box.append(text('p',p.dimensions+' 维 · '+p.pooling+' · '+p.dtype+' · '+p.coverage.indexed+'/'+p.coverage.required+' 个正文 / 锚点已构建'+(p.building?' · 正在构建':'')));
    if(p.runtime)box.append(text('p','请求设备 '+p.runtime.requestedDevice+' → 实际 '+p.runtime.actualDevice,'muted'));
    if(p.error)box.append(text('p','状态：'+(['text_mode','local_runtime_not_installed'].includes(p.error)?unavailableLabel:p.error),'warning'));
    const actions=text('div','','row');
    if(!localUnavailable&&p.coverage&&!p.coverage.complete&&p.spaceKey)actions.append(button('构建下一批（64 项）',async()=>{const result=await api('./api/memory/retrieval/build',{profileId:p.id,maxItems:64});notice('已构建 '+result.completed+' 项，剩余 '+result.coverage.remaining+(result.failures.length?'；部分失败，请查看状态':''),!!result.failures.length);await refreshRetrieval();}));
    const activate=button(p.id==='legacy'?'使用基础索引':'启用模型',async()=>{await api('./api/memory/retrieval/activate',{profileId:p.id});notice('检索方案已切换');await refreshRetrieval();});
    activate.disabled=catalog.activeProfile===p.id||!!p.error||!!p.coverage&&!p.coverage.complete;actions.append(activate);box.append(actions);return box;
  }));
}
on('refreshRetrieval',refreshRetrieval);
on('probeDevices',async()=>{const result=await api('./api/memory/retrieval/devices');$('retrievalDevices').textContent=JSON.stringify(result,null,2);$('retrievalDevices').hidden=false;});

$('assignmentDialog').addEventListener('cancel',e=>{if($('assignmentDialog').dataset.saving==='true')e.preventDefault();});
function clearAssignmentSelection(){assignmentSelection.clear();for(const box of document.querySelectorAll('.memory-assignment-check'))box.checked=false;$('assignSelected').disabled=true;$('assignmentCount').textContent='勾选记忆后可分配独立副本';}
$('searchOwner').onchange=()=>{++searchRevision;clearAssignmentSelection();$('searchResults').replaceChildren(empty('已切换记忆归属','点击“搜索记忆”查看所选范围。'));$('searchSummary').textContent='尚未搜索当前范围';$('searchRaw').hidden=true;$('copySearch').disabled=true;state.search=null;};
async function assignMemories(memories){
  await refreshMemoryOwners();
  assignmentSelection.clear();for(const n of memories)assignmentSelection.set(n.id,n);
  if(!memoryRoles.some(r=>r.state==='active'))throw Error('请先在协作办公室批准一个角色，再为它添加知识。');
  $('assignmentRole').value='';$('confirmAssignment').disabled=true;$('assignmentError').hidden=true;
  $('assignmentNote').textContent='已选 '+assignmentSelection.size+' 条记忆。请选择接收角色：';
  $('assignmentPreview').replaceChildren(...[...assignmentSelection.values()].slice(0,5).map(n=>text('li',n.content.replace(/^#+\s*/,'').split('\n')[0].slice(0,90))));
  if(assignmentSelection.size>5)$('assignmentPreview').append(text('li','另有 '+(assignmentSelection.size-5)+' 条'));
  $('assignmentDialog').showModal();
}
on('assignSelected',()=>assignMemories([...assignmentSelection.values()]));
$('assignmentRole').onchange=()=>{$('confirmAssignment').disabled=!$('assignmentRole').value;};
on('confirmAssignment',async()=>{
  const role=memoryRoles.find(r=>r.id===$('assignmentRole').value&&r.state==='active');
  if(!role||!assignmentSelection.size)throw Error('请选择记忆与接收角色');if(assignmentSelection.size>50)throw Error('每次最多添加50条记忆');
  $('confirmAssignment').disabled=true;$('assignmentRole').disabled=true;$('assignmentDialog').dataset.saving='true';
  try{
    const result=await api('./api/memory/assign',{memoryIds:[...assignmentSelection.keys()],roleId:role.id});
    const created=result.copies.filter(c=>!c.existing).length,existing=result.copies.length-created;
    const summary='已为“'+memoryRoleName(role)+'”新增 '+created+' 份副本'+(existing?'；'+existing+' 条已存在，保留原副本':'')+'。原记忆保持不变。';
    $('assignmentLastResult').textContent=summary;$('assignmentLastResult').hidden=false;
    if($('memoryDialog').open)$('memoryOwnerActions').append(text('p',summary),button('查看该角色记忆',async()=>{$('memoryDialog').close();$('libraryOwner').value=role.id;state.page=0;await show('library');}));clearAssignmentSelection();$('assignmentDialog').close();notice(summary);
    try{await refreshMeta();}catch(error){$('assignmentLastResult').textContent=summary+' 连接状态刷新失败：'+error.message;}
  }catch(error){$('assignmentError').textContent=error.message+' 本次操作未全部完成，可核对后重试；已有副本不会覆盖。';$('assignmentError').hidden=false;}
  finally{delete $('assignmentDialog').dataset.saving;$('assignmentRole').disabled=false;$('confirmAssignment').disabled=!$('assignmentRole').value;}
});
on('toggleOfficeMemoryPolicy',async()=>{
  const node=state.memory?.node;if(node?.owner?.kind!=='office')throw Error('请打开办公室记忆');
  await api('./api/memory/office-policy',{memoryId:node.id,locked:!node.officePolicy?.locked,expectedRevision:node.officePolicy?.revision??0});
  await openMemory(node.id);notice('办公室记忆权限已更新');if(state.view==='library')await loadLibrary();
});
function updateRoleConnection(){
  const role=memoryRoles.find(r=>r.id===$('roleConnectionRole').value&&r.state==='active');
  $('roleRotationLabel').hidden=!role?.hasMemoryCredential;
  $('roleConnectionStatus').textContent=!role?'请选择连接角色。':!memoryMcpUrl?'请先在办公室的连接设置中保存可达的 MCP 服务地址。':(!role.connectorId||role.hostState!=='active')?'请先在办公室将角色连接到可用聊天。':role.hasMemoryCredential?'此角色已有专用配置。重新生成会立即撤销当前专用配置。':'首次生成此角色的专用配置。';
  $('roleConnectionAddress').textContent=memoryMcpUrl?'Memory 服务地址：'+memoryMcpUrl:'';
  $('downloadRoleMemory').disabled=!memoryConnected||!role||!role.connectorId||role.hostState!=='active'||!memoryMcpUrl||!!role.hasMemoryCredential&&!$('roleRotationConfirm').checked;
}
on('roleMemoryConfig',async()=>{await refreshMeta();$('roleConnectionRole').value='';$('roleRotationConfirm').checked=false;$('roleConnectionResult').hidden=true;updateRoleConnection();$('roleConnectionDialog').showModal();});
$('roleConnectionRole').onchange=()=>{$('roleRotationConfirm').checked=false;$('roleConnectionResult').hidden=true;updateRoleConnection();};
$('roleRotationConfirm').onchange=updateRoleConnection;
on('downloadRoleMemory',async()=>{
  const role=memoryRoles.find(r=>r.id===$('roleConnectionRole').value&&r.state==='active');
  if(!role||!memoryMcpUrl)throw Error('请选择角色并配置可达的服务地址');
  if(role.hasMemoryCredential&&!$('roleRotationConfirm').checked)throw Error('请先确认替换当前专用配置');
  $('downloadRoleMemory').disabled=true;$('roleConnectionRole').disabled=true;
  try{
    const r=await api('./api/memory/role-credential',{roleId:role.id,replaceExisting:$('roleRotationConfirm').checked});
    role.hasMemoryCredential=true;
    const config=r.configuration;
    const blob=new Blob([config.text],{type:config.mime}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=config.filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    $('roleConnectionResult').textContent='已生成“'+memoryRoleName(role)+'”当前宿主的专用配置并发起下载。请核对下载文件后合并到该宿主设置，再重新连接。';$('roleConnectionResult').hidden=false;
  }catch(error){$('roleConnectionResult').textContent=error.message;$('roleConnectionResult').hidden=false;}
  finally{$('roleConnectionRole').disabled=false;try{await refreshMeta();}catch(error){notice('连接状态刷新失败：'+error.message,true);}$('roleRotationConfirm').checked=false;updateRoleConnection();}
});

let memoryOwnerSyncPending=false;
async function syncMemoryOwners(){
  if(!memoryConnected||document.hidden||memoryOwnerSyncPending||document.querySelector('dialog[open]'))return;
  memoryOwnerSyncPending=true;
  try{await refreshMemoryOwners(true);}
  catch(error){notice('角色与办公室列表同步失败：'+error.message,true);}
  finally{memoryOwnerSyncPending=false;}
}
window.addEventListener('focus',syncMemoryOwners);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void syncMemoryOwners();});
setInterval(syncMemoryOwners,15000);

let autoConfig=null,autoOffset=0,autoRequest=0;
function readAuto(){
  return {roles:$('autoRoles').checked,offices:$('autoOffices').checked,human:$('autoHuman').checked,
    model:$('autoModel').checked,bytes:Number($('autoBytes').value),limit:Number($('autoLimit').value)};
}
function autoControls(){
  const opts=readAuto(),enabled=opts.roles||opts.offices||opts.human;
  const changed=autoConfig&&Object.keys(opts).some(k=>opts[k]!==autoConfig.options[k]);
  $('autoStatus').textContent=(enabled?'允许提醒':'已关闭')+(changed?' · 未保存':'');
  $('autoStatus').dataset.enabled=String(enabled);
  $('applyAuto').disabled=!changed;
}
async function loadAuto(reset=true){
  const filter=$('hintFilter').value,req=++autoRequest;
  const page=await api('./api/reminders?filter='+filter+'&offset='+autoOffset);
  if(req!==autoRequest)return;
  if(reset||!autoConfig){
    autoConfig=page;
    for(const key of ['Roles','Offices','Human','Model'])$('auto'+key).checked=page.options[key.toLowerCase()];
    $('autoBytes').value=String(page.options.bytes);
    $('autoLimit').value=String(page.options.limit);
    $('autoModel').disabled=!page.model&&!page.options.model;
    $('autoModelStatus').textContent=page.model?page.model.model+' · '+page.model.origin:'未配置模型。可使用人工整理或专属角色。';
    $('autoRoleStatus').textContent=page.curator?'已授权 · '+page.curator:'未授权专属角色';
    autoControls();
  }
  for(const [i,k] of ['pending','approved','stale'].entries())$('hintFilter').options[i].textContent=['待审核','已批准','原文已变'][i]+' · '+page.stats[k];
  $('hintPrev').hidden=!autoOffset;
  $('hintNext').hidden=autoOffset+12>=page.stats[filter];
  const list=$('hintRows');list.replaceChildren();
  if(!page.rows.length)list.append(text('p',filter==='pending'?'没有待审核的提示。可在记忆详情中添加，也可由整理角色或内置助手预先撰写。':'这里暂无提示。','muted'));
  for(const row of page.rows){
    const card=text('article','','hint-item');
    const top=text('div','','row between');
    top.append(text('strong',row.text),text('span',ownerLabel(row.owner)+' · '+dimensionLabel(row.memoryType),'muted'));
    card.append(top,text('p',row.hint),text('blockquote',row.basis));
    const actions=text('div','','row');
    actions.append(button('查看原文',()=>openMemory(row.memoryId)));
    if(filter!=='stale')actions.append(button(filter==='pending'?'批准提醒':'停用提醒',async()=>{
      await api('./api/reminders',{action:'review',id:row.id,approved:filter==='pending'});
      if(page.rows.length===1)autoOffset=Math.max(0,autoOffset-12);
      await loadAuto(false);
    },filter==='pending'?'primary':'smallbtn'));
    card.append(actions);list.append(card);
  }
}
for(const id of ['autoRoles','autoOffices','autoHuman','autoModel','autoBytes','autoLimit'])$(id).onchange=autoControls;
on('applyAuto',async()=>{
  const options=readAuto();
  if(options.human&&!autoConfig.options.human&&!confirm('允许已识别的个人未绑定聊天接收全部归属下已批准的提示？内容将进入该聊天的模型上下文。'))return;
  await api('./api/reminders',{action:'configure',revision:autoConfig.revision,options});
  await loadAuto();notice('自动记忆设置已保存');
});
$('hintFilter').onchange=()=>{autoOffset=0;void run(()=>loadAuto(false));};
on('hintRefresh',()=>loadAuto(false));
on('hintNext',()=>{autoOffset+=12;return loadAuto(false);});
on('hintPrev',()=>{autoOffset=Math.max(0,autoOffset-12);return loadAuto(false);});
on('autoLibrary',()=>show('library'));
on('autoDraft',()=>show('organize'));
on('autoCurator',async()=>{
  await show('organize');
  const section=$('curatorPick').closest('details');
  section.open=true;section.scrollIntoView({block:'center'});
});
on('downloadReminder',async()=>{
  const {source}=await api('./api/reminders/plugin');
  const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
  const a=document.createElement('a');a.href=url;a.download='mindpond-reminders.js';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});
