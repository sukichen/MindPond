/* Browser operator view only. Agents use native HTTP MCP, never these routes. */
(() => {
  'use strict';
  const UI_VERSION='0.3.0';
  const el = id => document.getElementById(id);
  const {node: make, label} = window.MindPondUI;
  const uuid = () =>
    crypto.randomUUID
      ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
          n.toString(16).padStart(2, '0')
        ).join('');
  let replyWaitSettings=null,replyWaitSettingsEpoch=-1;
  const state = {
    data: null, directoryThrough:{}, directoryLoading:false, directoryGeneration:0,
    office: null,
    cursor: 0,
    events: [],
    loading: false,
    generation: 0,
    opening: false,
    logged: false,
    editing: null,
    editingProject: null,
    poll: null, mail: null, mailGeneration: 0,
    authEpoch: 0,
    roleEditing: false,
    renderedFacilities: null,
    roleQuery: '', roleFilter: 'all', roleView: 'main', roomQuery: '',
    roleDraft: null, expanded: null, appView: 'officeRooms', roomTab: 'officeCanvas',
    scene: { scale: 1, x: 0, y: 0, autoFit: true, zone: null }
  };
  const mailRenderVersions = new WeakMap();
  const scenePlayer = new window.MindPondOfficeScene.Scene(el('officeScene'),el('officeWires'),el('officeSceneStatus'),()=>state.scene.scale,e=>eventLabel(e));
  const officeStates = {
    active: '开放',
    paused: '已暂停',
    completed: '已归档',
    cancelled: '已归档'
  };
  const roles = {
    member: '参与者',
    worker: '开发 / 处理',
    reviewer: '验收',
    reporter: '问题发起',
    coordinator: '协调',
    observer: '观察'
  };
  const states = {
    pending: '待配置凭据',
    active: '可接入',
    disabled: '已停用',
    paused: '已暂停',
    completed: '已完成',
    cancelled: '已取消',
    open: '待领取',
    claimed: '已领取',
    submitted: '等待验收',
    blocked: '条件不足'
  };
  const mailStates={pending:'待处理',processing:'处理中',archived:'已处理（归档）'};
  const eventLabel=e=>e.kind==='guided_task'?(window.MindPondOfficeGuidedTasks?.eventLabel(e.body)??'任务更新'):(kinds[e.kind]??e.kind);
  const kinds = {message_take:'领取消息',message_finish:'处理完成',message:'消息',message_read:'阅读消息',message_archive:'归档消息',container:'更新容器',
    inform: '通知',
    request: '请求答复',
    reply: '回复',
    read: '已读',
    accepted: '明确接受',
    configured: '用户更新设置',
    session_opened: '会话已绑定',
    material_published: '文本材料已发布',
    material_read: '读取文本分段',
    progress: '进展报告',
    access_report: '文件条件报告',
    item_create: '新工作项',
    item_claim: '领取任务',
    item_renew: '续租',
    item_submit: '提交本轮验收',
    item_verify: '反馈验证结果',
    item_transfer: '提议移交',
    item_transfer_accept: '接受负责权',
    item_transfer_reject: '拒绝移交',
    item_cancel: '取消工作项'
  };
  const notice = (text, error = false) => {
    if (error && el('officeDetailDialog').open) {
      el('officeDetailStatus').hidden=false;
      el('officeDetailStatus').textContent=text;
    } else if (error && el('officeRoleInspector').open) {
      el('officeRoleInspectorStatus').hidden=false;
      el('officeRoleInspectorStatus').textContent=text;
    } else window.MindPondWorkspace.announce(el('officeNotice'), text, error);
  };
  async function api(route, body = {}) {
    const r = await fetch('./api/office-admin/' + route, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await r.json();
    if (!r.ok) { const error=Error(data.code === 'stale_version'
      ? route === 'role/memory-permissions' ? '记忆权限已被其他操作更新，请刷新权限后重新设置。' : route.endsWith('/delete') ? '资料已被其他操作更新或删除。请重新打开角色或办公室，核对最新内容后再决定是否删除。' : '资料已被其他操作更新。你的草稿仍保留，请复制需要的内容，关闭后重新打开再编辑。'
      : data.error ?? '操作失败'); error.status=r.status;error.code=data.code;error.nextAction=data.nextAction; throw error; }
    return data;
  }
  function confirmAction(message, {destructive=false,title='确认操作'} = {}) {
    const dialog = el('officeConfirm');
    if (dialog.open) return Promise.resolve(false);
    el('officeConfirmTitle').textContent=title;
    const accept=dialog.querySelector('button[value="confirm"]');
    accept.textContent=destructive?'确认永久删除':'确认';
    accept.className=destructive?'office-danger':'office-primary';
    el('officeConfirmText').textContent = message;dialog.returnValue = '';
    return new Promise(resolve => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), {once: true});
      dialog.showModal();el('officeConfirmCancel').focus();
    });
  }
  async function run(fn, button) {
    if (button?.disabled) return;
    if (button) button.disabled = true;
    try {
      await fn();
    } catch (error) {
      notice(error.message, true);
    } finally {
      if (button) button.disabled = false;
    }
  }
  function button(text, fn) {
    const n = make('button', text);
    n.type = 'button';
    n.addEventListener('click', () => run(fn, n));
    return n;
  }
  function input(value = '', placeholder = '') {
    const n = make('input');
    n.value = value;
    n.placeholder = placeholder;
    return n;
  }
  function download(text, name) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' })),
      a = make('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function clearConnectionConfig() {
    const dialog = el('officeConnectionConfig');
    const body = el('officeConnectionConfigBody');
    const field = body.querySelector('textarea');
    if (field) field.value = '';
    body.replaceChildren();
    if (dialog.open) dialog.close();
  }
  function showConnectionConfig({text,filename,diagnostic=false}, place, hasCredential) {
    clearConnectionConfig();
    const epoch = state.authEpoch;
    const dialog = el('officeConnectionConfig');
    const body = el('officeConnectionConfigBody');
    const field = make('textarea');
    field.value = text;
    field.readOnly = true;
    field.rows = 12;
    field.spellcheck = false;
    field.setAttribute('aria-label', diagnostic?'聊天诊断指令':'MCP 配置内容');
    const status = make('p');
    status.setAttribute('role', 'status');
    const copy = button(diagnostic?'复制指令':'复制配置', async () => {
      if (!state.logged || state.authEpoch !== epoch || !dialog.open || !field.isConnected) return;
      try {
        await navigator.clipboard.writeText(field.value);
        if (field.isConnected) status.textContent = diagnostic?'已复制指令。':'已复制配置。';
      } catch {
        if (!field.isConnected) return;
        field.focus();
        field.select();
        status.textContent = '已选中内容，请按 Ctrl+C 或 ⌘C 复制。';
      }
    });
    const actions = make('div');
    actions.className = 'office-dialog-actions';
    actions.append(copy,button(diagnostic?'下载指令':'下载配置', () => {
      if (state.logged && state.authEpoch === epoch && dialog.open && field.isConnected) download(field.value,filename);
    }));
    el('officeConnectionConfigTitle').textContent = diagnostic?'聊天诊断指令':hasCredential?'完整 MCP 配置':'MCP 配置模板';
    if(diagnostic)body.append(make('p','复制到 '+place+'，然后在连接诊断查看回执。指令有效 15 分钟。'),field,actions,status);
    else body.append(
      make('p','将 Office 和 Memory 两项合并到 '+place+'，然后重新连接宿主。'),
      make('p',hasCredential
        ? '此配置含访问凭据，仅在本次签发后显示。请私下保管。'
        : '模板使用环境变量读取凭据。已有凭据时可继续使用，无需重新签发。'),
      field, actions, status
    );
    dialog.showModal();
    copy.focus();
  }
  let issuingConnectionConfig = false;
  function compactSetup(agent,cfg,details,options,changed){
    const box=make('details'),output=make('div'),codex=agent.host==='codex';
    box.className='office-compact-setup';
    box.append(make('summary','压缩后自动接续（可选）'),
      make('p','没有正式交接时，让下一次 memory_resume 使用最近的压缩摘要。只保留一份，可在角色的「接续工作」查看或清除。'),
      make('p','安装后，客户端会向此 MindPond 服务发送当前角色的摘要。内容可能包含隐私，仅在可信项目启用。生成配置不会修改客户端。'),
      make('p','在启动客户端的环境中设置 '+cfg.env+'，使用这个宿主的凭据。即使用了含凭据的完整配置，也需要设置此变量。不要把值粘贴到聊天里。'));
    const version=make('select');
    if(!codex){
      for(const major of ['1','2']){
        const option=make('option','OpenCode '+major+'.x');option.value=major;version.append(option);
      }
      version.value='1';
      version.onchange=()=>output.replaceChildren();
      box.append(label('插件版本',version));
    }
    const valid=()=>state.logged&&details.isConnected&&!changed();
    box.append(button('生成自动接续配置',async()=>{
      if(!valid())return;
      const epoch=state.authEpoch,selected=version.value,v2=!codex&&selected==='2';
      const current=()=>valid()&&epoch===state.authEpoch&&selected===version.value;
      const template=await api('connection-template',{agentId:agent.id,identityMode:'native',
        compactResume:true,...(v2?{openCode2:true}:{}),...options});
      if(!current())return;
      const files=Object.entries(template.files??{});
      if(files.length!==1||template.identityMode!=='native'||template.name!==cfg.name||template.env!==cfg.env||
         Boolean(template.leanCatalog)!==Boolean(cfg.leanCatalog)||(!v2&&template.text!==cfg.text))
        throw Error('接续配置已变化，请重新读取连接设置。');
      const [file,content]=files[0];
      output.replaceChildren(make('p',codex
        ?'把两条钩子合并到项目的 .codex/hooks.json。确认 PATH 中可用 mindpond-connect，在 Codex 的 /hooks 中审核并信任两条命令。关闭时移除这两条钩子。'
        :v2?'使用下面的 2.x 连接配置和项目插件，移除旧版会话插件后重启。移除此插件即可关闭自动接续。'
          :'用此文件替换上面的逐聊天身份插件，保留正文去重。不要同时安装两份。重启生效，换回原插件即可关闭。'));
      const save=(text,name)=>async()=>{if(current())download(text,name);};
      if(v2)output.append(button('下载 2.x 连接配置',save(template.text,'opencode.json')));
      output.append(make('p','安装路径 '+file),button(codex?'下载压缩钩子':'下载接续插件',save(content,file.split('/').at(-1))),
        make('p','重启后绑定角色，压缩一次非敏感样例，在「角色与申请 → 接续工作」核对来源和时间。'));
    }),output);
    return box;
  }
  function connectionDetails(agent, box, selectedMode=null, customTemplate=null) {
    const details = make('details'),
      summary = make('summary', 'HTTP MCP 配置与凭据');
    details.append(summary);
    const url = state.data.settings.mcpUrl;
    if (!url) {
      details.append(make('p', '打开「连接设置」保存中心服务的 MCP 地址，再回来查看配置。'));
      box.append(details);
      return;
    }
    const cfg = customTemplate??state.data.connectionTemplates?.[agent.id];
    if (!cfg) { details.append(make('p', '配置暂不可用，请重新登录并刷新连接设置。')); box.append(details); return; }
    const colleague=agent.accountAccess==='collaborator';
    selectedMode=colleague?'native':selectedMode??cfg.identityMode??'connection';
    const mode=make('select');
    for(const [value,title] of (colleague?[['native','逐聊天身份']]:[['connection','通用连接身份 · 无需插件'],['native','逐聊天身份 · 需要宿主支持']])){
      const option=make('option',title);option.value=value;mode.append(option);
    }
    mode.value=selectedMode;mode.disabled=colleague;mode.dataset.identityMode='';
    const catalog=make('select'),lean=cfg.leanCatalog===true;
    for(const [value,title] of [['default','使用服务默认设置'],['lean','精简 · 按需查参数限制']]){
      const option=make('option',title);option.value=value;catalog.append(option);
    }
    catalog.dataset.catalog='';catalog.value=lean?'lean':'default';
    const templateOptions=lean?{leanCatalog:true}:{};
    const changed=()=>details.dataset.configurationStale||mode.value!==selectedMode||(catalog.value==='lean')!==lean;
    const fields=make('div');fields.className='office-template-fields';
    fields.append(label('导出配置的身份范围',mode),label('工具声明',catalog));
    const hint=make('p',lean
      ?'已选择精简。已有连接只需按模板给 Office 和 Memory 添加 X-MindPond-Catalog 请求头并重连，原凭据可继续使用。'
      :'精简可减少发送给模型的参数说明。工具和服务端校验保持不变。');
    hint.className='office-template-hint';hint.dataset.catalogHint=catalog.value;
    details.append(fields,hint);
    const readTemplate=event=>run(async()=>{
      const epoch=state.authEpoch,requested=mode.value,wantLean=catalog.value==='lean';
      details.dataset.connectionDraft='true';issue.disabled=mode.disabled=catalog.disabled=true;
      try{
        const template=await api('connection-template',{agentId:agent.id,identityMode:requested,...(wantLean?{leanCatalog:true}:{})});
        if(epoch!==state.authEpoch||!state.logged||!details.isConnected)return;
        if(details.dataset.configurationStale)throw Error('配置已更新，草稿仍保留。请先核对并重新读取配置。');
        if(template.identityMode!==requested)throw Error('服务返回的身份范围不一致，请重新读取配置。');
        if((template.leanCatalog===true)!==wantLean)throw Error('服务返回的工具声明选项不一致，请重新读取配置。');
        const draft=details.dataset.connectionDraft?restrictions.value:null;
        const holder=make('div');connectionDetails(agent,holder,requested,template);const next=holder.firstElementChild;
        next.dataset.connectionDraft='true';if(draft!==null)next.querySelector('[data-restrictions]').value=draft;
        next.open=true;details.replaceWith(next);
        if(event?.target&&document.activeElement===document.body)
          next.querySelector(event.target===mode?'[data-identity-mode]':'[data-catalog]')?.focus({preventScroll:true});
      }catch(error){
        if(epoch===state.authEpoch&&details.isConnected){mode.value=selectedMode;catalog.value=lean?'lean':'default';}
        throw error;
      }finally{
        if(epoch===state.authEpoch&&details.isConnected){
          mode.disabled=colleague;catalog.disabled=false;
          issue.disabled=!state.data.credentialIssuance||state.data.credentialPolicyError||Boolean(policy?.ambiguous)||Boolean(details.dataset.configurationStale);
        }
      }
    });
    mode.addEventListener('change',readTemplate);
    catalog.addEventListener('change',readTemplate);
    details.append(make('p',selectedMode==='connection'?'使用同一连接的聊天共用角色。需要不同角色时，请分别创建连接。':'不同聊天可以绑定不同角色。请确认宿主会提供聊天标识，使用 OpenCode 时请安装下方插件。'+(colleague?'每个聊天需要独立获批或绑定角色。':'个人账户也可使用通用连接身份。')));
    for(const [filename,source] of Object.entries(cfg.files??{}))details.append(button('下载逐聊天身份插件',async()=>{if(state.logged)download(source,filename.split('/').at(-1));}));
    if(agent.host==='opencode'){
      const shared=selectedMode==='connection';
      details.append(make('p',shared
        ?'可选插件只合并模型输入中同一轮的重复正文，保留聊天原文。放到项目的 .opencode/plugins/ 后重启，移除文件即可关闭。'
        :'逐聊天身份插件已包含正文去重。请先移除同一连接的独立去重插件，以免重复加载。'));
      if(shared)details.append(button('下载正文去重插件（可选）',async()=>{
        if(!state.logged||!details.isConnected||changed())return;
        const epoch=state.authEpoch;
        const template=await api('connection-template',{agentId:agent.id,identityMode:selectedMode,contextPlugin:true,...templateOptions});
        if(epoch!==state.authEpoch||!state.logged||!details.isConnected||changed())return;
        const plugin=template.contextPlugin;
        if(!plugin?.source||template.identityMode!==selectedMode||template.name!==cfg.name)
          throw Error('插件配置已变化，请重新读取配置。');
        download(plugin.source,plugin.filename);
      }));
    }
    if(['opencode','codex'].includes(agent.host)){
      if(selectedMode==='native')details.append(compactSetup(agent,cfg,details,templateOptions,changed));
      else details.append(make('p','需要在压缩后自动保留交接摘要时，请先选择「逐聊天身份」。'));
    }
    details.append(make('p','配置包含 Office 和 Memory。合并到宿主设置并重连后，调用 role_sync 和 memory_identity 核对身份。'));
    if (['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname)) {
      details.append(make('p','当前 MCP 地址只适用于本机。其它电脑请使用中心电脑的局域网地址。'));
    }
    const configFilename = agent.id + (agent.host === 'codex' ? '.toml' : agent.host === 'other' ? '.txt' : '.json');
    details.append(button('查看 / 复制配置模板', () => {
      if (!state.logged || !details.isConnected || issuingConnectionConfig) return;
      if (changed()) throw Error('请先读取当前配置。');
      showConnectionConfig({text:cfg.text,filename:configFilename}, cfg.place, false);
    }));
    if(agent.host==='codex'){
      const presets=make('details'),profile=make('select');
      for(const [value,title] of [['inspection','仅查看任务与身份'],['reviewer','只读工作区审查 · 可领取、发布证据和交付'],['supervisor','任务主管 · 可派单与验收']]){
        const option=make('option',title);option.value=value;profile.append(option);
      }
      const preview=button('预览逐工具审批配置',async()=>{
        const epoch=state.authEpoch,selectedProfile=profile.value;
        if(issuingConnectionConfig||el('officeConnectionConfig').open||changed())return;
        const template=await api('connection-template',{agentId:agent.id,identityMode:selectedMode,approvalProfile:selectedProfile,...templateOptions});
        if(epoch!==state.authEpoch||!state.logged||!details.isConnected||issuingConnectionConfig||el('officeConnectionConfig').open||
          changed()||profile.value!==selectedProfile)return;
        if(template.identityMode!==selectedMode||(template.leanCatalog===true)!==lean)throw Error('服务返回的配置不一致，请重新读取配置。');
        showConnectionConfig({text:template.text,filename:configFilename},cfg.place,false);
      });
      presets.append(make('summary','Codex 非交互用法'),label('工具范围',profile),
        make('p','模板预授权明确列出的 MCP 工具。文件系统权限由 Codex 沙箱控制。领取、提交、派单和验收仍须符合角色权限。'),
        make('p','这些预设只允许读取记忆，始终保留 Memory 参数限制。精简选项仅作用于 Office。'),
        preview);
      details.append(presets);
    }
    const advanced=make('details');advanced.append(make('summary','高级：环境变量模板与访问范围'),make('p','连接编号：'+agent.id+' · 账户：'+agent.principal),make('p',cfg.place),make('pre',cfg.text),make('p','上面的模板使用环境变量 '+cfg.env+'；完整配置下载会直接包含凭据。请私下保存配置，不要发给模型或提交仓库。'));
    if(lean)advanced.append(make('p','Agent 可用 memory_action 的 describe 或 office_context 的 describe 查询单个工具的完整参数限制。'));
    for(const warning of cfg.warnings)advanced.append(make('p',warning));
    for(const filename of Object.keys(cfg.files??{}))advanced.append(make('p','逐聊天模式：将上方下载的插件保存到项目 '+filename+'，或用户配置目录 plugins/。'));
    advanced.append(make('p',agent.accountAccess==='collaborator'?'同事账户仅支持逐聊天身份。请在每个目标聊天调用 role_sync，再回到角色目录绑定。':'我的连接：已识别但未绑定角色时可以使用人类记忆。'));
    if(cfg.docs){const a=make('a','宿主配置文档');a.href=cfg.docs;a.target='_blank';a.rel='noopener noreferrer';advanced.append(a);}
    const policy = state.data.credentialPolicies?.[agent.id];
    const initialRestrictions = (policy?.assignmentIds ?? []).join(',');
    const restrictions = input(initialRestrictions, '仅允许的工位 ID，逗号分隔；清空将解除工位限制');
    restrictions.dataset.restrictions='';restrictions.addEventListener('input',()=>{details.dataset.connectionDraft='true';});
    advanced.append(label('限制可用分工', restrictions));
    advanced.append(make('p','不需要填写记忆范围。重新生成保留工位限制，清空已有列表会解除限制。'));
    const issue = button(
      agent.state === 'pending' ? '生成完整配置（含凭据）' : '重新生成配置（当前凭据失效）',
      async () => {
        if (issuingConnectionConfig || el('officeConnectionConfig').open || changed()) return;
        const epoch = state.authEpoch;
        issuingConnectionConfig = true;
        mode.disabled = catalog.disabled = true;
        try {
          if (
            agent.state !== 'pending' &&
            !(await confirmAction('重新签发会撤销当前凭据。请在宿主中替换后重连；是否继续？'))
          )
            return;
          const assignmentIds = restrictions.value.split(',').map(s => s.trim()).filter(Boolean);
          const restrictionsChanged = assignmentIds.join(',') !== initialRestrictions;
          if (policy?.assignmentIds?.length && restrictionsChanged && !assignmentIds.length &&
            !(await confirmAction('清空后此凭据可以选择该 agent 的所有已授权工位。确认解除工位限制？'))) return;
          if(epoch!==state.authEpoch||!state.logged||!details.isConnected)return;
          if(details.dataset.configurationStale)throw Error('配置已更新，草稿仍保留。请先核对并重新读取配置。');
          const response = await api('credential', {
            id: agent.id, identityMode: selectedMode,...templateOptions,
            expectedRevision: agent.revision,
            ...(restrictionsChanged ? { assignmentIds: assignmentIds.length ? assignmentIds : null } : {})
          });
          try {
            if(epoch!==state.authEpoch||!state.logged)return;
            const config = response.download ?? {text:response.token+'\n',filename:agent.id+'.token'};
            if (response.download) showConnectionConfig(config, cfg.place, true);
            else download(config.text,config.filename);
          } finally {
            response.token = '';
            if (response.download) response.download.text = '';
          }
          await refresh();
        } finally {
          issuingConnectionConfig = false;
          mode.disabled = colleague;catalog.disabled=false;
        }
      }
    );
    issue.dataset.issueCredential='';
    issue.disabled = !state.data.credentialIssuance || state.data.credentialPolicyError || Boolean(policy?.ambiguous);
    if(policy?.ambiguous){restrictions.disabled=true;details.append(make('p','此宿主有 '+policy.credentialCount+' 份独立凭据，页面不合并权限或重新签发。请在私有配置中分别管理，或为每份配置登记独立连接。现有接入是否可用以宿主状态为准。'));}
    if (state.data.credentialPolicyError) details.append(make('p', '当前权限配置读取失败，已暂停签发。请先检查服务配置，避免覆盖未知权限。'));
    details.append(issue);
    if (!state.data.credentialIssuance)
      details.append(
        make(
          'p',
          '未启用页面签发：为 Web 和 HTTP MCP 服务设置相同的 MINDPOND_MCP_ACCOUNTS 私有配置文件，并使用同一数据库。也可以由管理员离线签发。'
        )
      );
    advanced.append(
      button('下载无秘密配置模板', () =>
        download(cfg.text, configFilename)
      )
    );

    details.append(advanced);
    box.append(details);
  }
  function roleChoices(){const loaded=new Map((state.data?.characters?.roles??[]).map(r=>[r.id,r]));return (state.data?.choices?.roles??state.data?.characters?.roles??[]).map(r=>loaded.get(r.id)??r);}
  function agentChoices(){return state.data?.choices?.agents??state.data?.agents??[];}
  function directoryFooter(container,kind,page,label='',after){
    if(!page||page.loaded>=page.total)return;
    const row=make('div');row.className='office-directory-page';
    row.append(make('small',`${label?label+' · ':''}已加载 ${page.loaded} / 共 ${page.total}。搜索使用已加载的条目。`));
    if(page.nextCursor)row.append(button('加载更多'+label,async()=>{
      if(state.directoryLoading)return;
      const epoch=state.authEpoch,previous=state.directoryThrough[kind];state.directoryLoading=true;
      state.directoryThrough={...state.directoryThrough,[kind]:page.nextCursor};
      try{await refresh();if(epoch===state.authEpoch)await after?.();}
      catch(error){if(epoch===state.authEpoch)state.directoryThrough={...state.directoryThrough,[kind]:previous};throw error;}
      finally{if(epoch===state.authEpoch)state.directoryLoading=false;}
    }));container.append(row);
  }
  function restoreProjections(data,previous){
    for(const key of ['choices','connectionTemplates']){
      if(data[key]?.unchanged!==true)continue;
      if(typeof data[key+'Revision']!=='string'||!previous?.[key]||previous[key].unchanged===true||previous[key+'Revision']!==data[key+'Revision'])throw Error('页面缓存与服务状态不一致，请刷新页面重新读取。');
      data[key]=previous[key];
    }
    return data;
  }
  // Only management pages render this. A mode change starts a new measurement window.
  const recordingForm=el('taskRecording');
  let recordingPolicy=null,recordingEpoch=-1;
  const modeNames={off:'关闭',basic:'基础统计',deep:'深度评估'};
  function syncRecording(policy) {
    if(!policy||!recordingForm)return;
    if(recordingEpoch===state.authEpoch&&recordingPolicy?.revision>=policy.revision)return;
    const changed=recordingEpoch===state.authEpoch&&recordingPolicy;
    recordingEpoch=state.authEpoch;
    recordingPolicy=policy;
    recordingForm.hidden=false;
    recordingForm.elements.mode.value=policy.mode;
    recordingForm.querySelector('button').disabled=true;
    el('recordingCurrent').textContent='当前 · '+modeNames[policy.mode];
    if(changed){
      for(const box of document.querySelectorAll('[data-recording-window]')){
        if(Number(box.dataset.recordingWindow)>=policy.revision)continue;
        const draft=box.querySelector('textarea')?.value;
        box.replaceChildren(make('p','记录档位已改变，请重新打开查看。'));
        if(draft){
          const input=make('textarea');
          input.readOnly=true;input.value=draft;
          box.append(label('未导入的用量草稿（可复制）',input));
        }
      }
    }
  }
  function clearRecording(){
    window.MindPondTaskInsights?.reset();window.MindPondInsights?.reset();
    recordingPolicy=null;recordingEpoch=-1;recordingForm.hidden=true;
    for(const box of document.querySelectorAll('[data-recording-window]'))box.replaceChildren();
  }
  function showTaskUsage(box,data,submit){
    const {usage,canImport}=data;
    const panel=make('section',null,'task-meter');
    const fmt=n=>n.toLocaleString('zh-CN');
    const tokens=t=>t.records?'已知 '+fmt(t.knownTokens)+' · 覆盖 '+t.known+'/'+t.records+' 条':'暂无回执';
    const phase={assignment:'派单',work:'执行',review:'验收',memory:'记忆整理'};
    const meter={local:'本地资源',subscription:'套餐',billable:'按量',unknown:'计费未知'};
    const source={signed:'宿主签名',host:'导入 · 宿主',plugin:'导入 · 插件',pondbridge:'导入 · PondBridge',manual:'手工',estimate:'估计'};
    const money=n=>n==null?'未知':'US$'+(n/1e6).toFixed(6);
    const reasons={over_budget:'超过汇总上限，请分别查看子任务',source_overlap:'来源可能重叠，按优先级择一',source_conflict:'同一调用的数值冲突',
      unassigned:'执行中途切换，未计入任务',counter_gap:'缺少相邻起点或跨任务',counter_reset:'累计数下降，需核对重置'};
    const draw=d=>{
      const {work,inclusive,unassigned,direct,groups,duplicates,excluded,warnings}=d.usage;
      panel.replaceChildren(make('strong','Token 用量 · 已收回执'),make('div','本任务　'+tokens(direct)));
      panel.append(make('small','各档位回执合计。自动采集限已领取的任务，不含领取前和交付后的会话。'));
      if(work.records&&work.records!==direct.records)panel.append(make('div','其中执行　'+tokens(work)));
      if(inclusive.records>direct.records)panel.append(make('div','含子任务　'+tokens(inclusive)));
      if((inclusive.records&&inclusive.completeTokens===null)||unassigned.records)
        panel.append(make('small','总量未知，缺失项未按零计入。'));
      if(duplicates||excluded)panel.append(make('small','重复 '+duplicates+' 条 · 另排除 '+excluded+' 条'));
      if(unassigned.records)panel.append(make('div','未归属　'+tokens(unassigned)));
      if(warnings.length)panel.append(make('small',warnings.map(w=>reasons[w]).join(' · '),'task-meter-warning'));
      if(groups.length){
        const detail=make('details');
        detail.append(make('summary','按模型与执行阶段核对 · '+groups.length+' / '+d.usage.groupCount+' 组'));
        const list=make('div',null,'task-meter-groups');
        for(const g of groups){
          const line=make('div');
          line.append(make('strong',(g.model==='unknown'?'模型未知':g.model)+' · '+phase[g.phase]+' · '+meter[g.meter]),
            make('div',tokens(g)),
            make('small',[g.child?'子任务 '+g.taskUid.slice(-8):'本任务',source[g.source],
              g.attempt?'窗口 '+g.window+' / 尝试 '+g.attempt:'未指定尝试',
              g.executor?'执行者 '+g.executor:''].filter(Boolean).join(' · ')));
          if(g.meter==='billable')line.append(make('small','报告费用 '+money(g.reportedMicrousd)+' · 估算 '+money(g.estimatedMicrousd)+' · 缺费用 '+g.missingCostEntries+' 条'));
          list.append(line);
        }
        detail.append(list);panel.append(detail);
      }
      if(d.entries?.length){
        const details=make('details');
        details.append(make('summary','本任务回执明细 · 显示 '+d.entries.length+' / '+d.entryCount+' 条'));
        const lines=make('div',null,'task-meter-groups');
        for(const e of d.entries)lines.append(make('div',[e.key,e.model,phase[e.phase],
          e.totalTokens!=null?(e.counter?'累计读数 ':'总计 ')+fmt(e.totalTokens):'',
          e.inputTokens!=null?(e.inputExcludesCache?'未缓存输入 ':'输入 ')+fmt(e.inputTokens):'',
          e.cachedInputTokens!=null?'读缓存 '+fmt(e.cachedInputTokens):'',e.cacheWriteTokens!=null?'写缓存 '+fmt(e.cacheWriteTokens):'',
          e.outputTokens!=null?(e.outputExcludesReasoning?'可见输出 ':'输出 ')+fmt(e.outputTokens):'',
          e.reasoningTokens!=null?'推理 '+fmt(e.reasoningTokens):'',e.responses!=null?'响应 '+e.responses:'',
          e.mcpCalls!=null?'MCP '+e.mcpCalls:'',e.failures!=null?'失败 '+e.failures:'',
          e.elapsedMs!=null?'耗时 '+e.elapsedMs+' ms':''].filter(Boolean).join(' · ')));
        details.append(lines);panel.append(details);
      }
      if(!canImport){panel.append(make('small','本档还没有任务变化，暂时不能补录。'));return;}
      const edit=make('details'),field=make('textarea');
      field.rows=4;field.maxLength=65536;
      field.placeholder='{"key":"run-001","phase":"work","model":"DeepSeek","meter":"local","inputTokens":1400,"outputTokens":250}';
      const save=button('导入回执',async()=>{
        let entry;
        try{entry=JSON.parse(field.value);}catch{throw Error('请输入有效的回执 JSON。');}
        if(!entry||typeof entry!=='object'||Array.isArray(entry)&&!entry.length)throw Error('请提供回执对象或非空数组。');
        const next=await submit(entry,d.policy.revision);
        if(!panel.isConnected)return;
        draw(next);notice('已核对回执，重复记录不会累计。');
      });
      edit.append(make('summary','补录用量'),make('small','粘贴单条 JSON 或 PondBridge 数组（最多 128 条），key 使用稳定编号。默认输入含缓存、输出含推理。请勿粘贴密钥和聊天原文。'),
        label('用量回执',field),save);
      panel.append(edit);
    };
    if(usage){draw(data);box.append(panel);}
  }
  window.MindPondTaskRecording={
    show(box,data,page){
      const {policy,summary,timeline}=data;
      if(!policy)return true;
      box.dataset.recordingWindow=String(policy.revision);
      if(!state.logged||!recordingPolicy||recordingEpoch!==state.authEpoch||policy.revision<recordingPolicy.revision){
        box.replaceChildren(make('p','档位已更新，请重新打开查看。'));return false;
      }
      syncRecording(policy);
      if(policy.mode==='off'){
        box.append(make('p','任务效能记录已关闭。可在「连接设置」中开启。'));return false;
      }
      box.append(make('p',modeNames[policy.mode]+' · '+(summary?
        '本档记录 '+summary.updates+' 次 · 最近一次 '+new Date(summary.lastAt).toLocaleString():'当前档位下还没有任务变化。')));
      if(summary?.sourceRevision!=null){
        const line=make('p','任务版本 '+summary.sourceRevision+' · '+(summary.evidenceSha256?'版本 '+summary.evidenceRevision+' 的证据指纹 SHA-256':'暂无证据指纹'));
        if(summary.evidenceSha256)line.append(make('code',summary.evidenceSha256));
        box.append(line);
      }
      showTaskUsage(box,data,(entry,revision)=>page(undefined,entry,revision));
      if(timeline?.events.length){
        const names={model_unknown_end:'待识别阶段结束',model_identified:'识别模型或版本',
          model_change:'换模型结束',model_start:'新模型接手',claim:'领取',pause:'暂停',resume:'恢复',switch:'切换任务',disconnect:'报告断线',unbind:'解绑',
          control:'收到控制请求',retry:'重试前结束',submit:'提交',blocked:'阻塞',waiting:'等待',cancelled:'取消',
          stopped:'宿主停止',failed:'宿主失败',office_pause:'办公室暂停',reassign:'转交',leave:'移出办公室',done:'完成'};
        const section=make('section',null,'task-run-history');
        section.append(make('strong','执行轨迹'),make('small','最新在前 · 仅显示本统计档位期间的记录'));
        const list=make('ol');
        section.append(list);box.append(section);
        let seenAttempt;
        const environment=(attempt,fact)=>{
          const line=make('li',null,'task-environment');
          const details=make('details');
          const model=fact?.model;
          const summary='尝试 '+attempt+' · '+(fact?
            fact.roleName+' · '+fact.host+' · '+(model?model.provider+' / '+model.id:'模型未知'):'未记录执行环境');
          details.append(make('summary',summary));
          if(fact){
            const fields=[
              ['执行角色',fact.roleName+' · 档案 v'+fact.roleRevision+(fact.parentId?' · 分身 v'+fact.cloneRevision:'')],
              ['宿主连接',fact.connectorId+' · 配置 v'+fact.connectorRevision+' · 绑定代次 '+fact.bindingEpoch],
              ['MCP 客户端',fact.client?fact.client.name+' '+fact.client.version+'（客户端自报）':'未知'],
              ['模型来源',model?(fact.source==='signed_host'?'连接签名上报':'本地插件上报')+' · 模型版本 '+(model.version||'未知'):'未收到宿主报告'],
              ['任务版本','进度 v'+fact.taskRevision+' · 定义 v'+fact.definitionRevision+
                (fact.officeRevision!=null?' · 办公室 v'+fact.officeRevision:'')]
            ];
            for(const [label,value] of fields)details.append(make('div',label+' · '+value));
          }else details.append(make('small','保留原有轨迹，无法确认当时的配置。'));
          line.append(details);list.append(line);
        };
        const append=data=>{
          for(const event of data.events){
            if(seenAttempt!==event.attempt){
              environment(event.attempt,data.environments?.[event.attempt]);
              seenAttempt=event.attempt;
            }
            const row=make('li'),time=make('time',new Date(event.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}));
            row.dataset.state=event.state;
            row.append(make('span',names[event.event]||event.event),make('small','尝试 '+event.attempt+' · 片段 '+event.segment+(event.parallel?' · 并行':'')),time);
            list.append(row);
          }
          if(data.nextBefore&&page){
            const more=button('查看更早记录',async()=>{
              more.disabled=true;
              try{
                const earlier=await page(data.nextBefore);
                if(!section.isConnected)return;
                if(earlier.policy.revision!==policy.revision||!earlier.timeline){
                  section.replaceChildren(make('p','统计档位已改变，请重新打开。'));return;
                }
                more.remove();append(earlier.timeline);
              }finally{more.disabled=false;}
            });
            section.append(more);
          }
        };
        append(timeline);
      }
      return true;
    }
  };
  async function refresh() {
    const epoch=state.authEpoch,ticket=++state.directoryGeneration,previous=state.data, next=await api('state',{directoryThrough:state.directoryThrough,selectedOfficeId:state.office?.office.id,choicesRevision:previous?.choicesRevision,connectionTemplatesRevision:previous?.connectionTemplatesRevision});
    if(epoch!==state.authEpoch||ticket!==state.directoryGeneration)return;
    state.data = restoreProjections(next,previous);
    // A refresh can update the directory without replacing an open profile draft.
    state.logged = true;startObserver();
    el('officeLogin').hidden = true;
    el('officeSettings').hidden = false;
    el('officeShellStatus').textContent=!state.data.release?.version?'服务版本未提供，请更新并重启服务':state.data.release.version!==UI_VERSION?'页面与服务版本不同，请刷新':'人类管理已连接 · v'+UI_VERSION;
    el('officeNavRoomCount').textContent=String(state.data.directory?.offices.total??state.data.offices.length);
    el('officeLoginStatus').textContent = '已登录用户管理';
    el('officeEndpoint').elements.mcpUrl.value = state.data.settings.mcpUrl ?? '';
    if(replyWaitSettingsEpoch!==state.authEpoch){const epoch=state.authEpoch;replyWaitSettingsEpoch=epoch;replyWaitSettings=window.MindPondOfficeReplyWait?.mount({container:el('officeReplyWaitPolicy'),api,current:()=>state.logged&&state.authEpoch===epoch});}
    replyWaitSettings?.update(state.data.replyWaitPolicy);
    syncRecording(state.data.taskRecording);
    renderAccountChoices();
    renderDiagnostics();
    el('officeInstance').textContent =
      '实例 ' +
      state.data.settings.instanceId +
      ' · 握手记录来自此数据库；记录存在不代表宿主当前仍在运行。';
    el('officeAgentCount').textContent = (state.data.directory?.agents.total??state.data.agents.length) + ' 个连接';
    renderCharacters(state.data.characters);
    if(!state.data.characters)throw Error('角色信息读取失败，请重新加载页面。');
    renderAgents();
    if (state.office && state.data.selectedOffice?.id===state.office.office.id && state.data.selectedOffice.exists===false) {
      await clearDeletedRoom(state.office.office.id);
      notice('当前办公室已被删除。');
    }
    renderRoomChoices();
    refreshSeatChoices();
    renderProjects();

  }
  function renderAccountChoices(){
    const form=el('officeAgentForm'),type=form.elements.accountAccess.value;
    const accounts=[...new Set(agentChoices().filter(a=>(a.accountAccess??'personal')===type).map(a=>a.principal))];
    const options=accounts.map(id=>{const option=make('option');option.value=id;return option;});
    el('officeAccountIds').replaceChildren(...options);
    if(!state.agentPrincipalEdited)form.elements.principal.value=type==='personal'?(accounts.length===1?accounts[0]:'human'):'';
    el('officeAccountHelp').textContent=type==='collaborator'
      ?'为同事使用独立标识，例如 colleague-lin。同一同事的多个宿主可用同一标识。未绑定角色时不能读写记忆。'
      :'未绑定角色时可使用人类记忆。请仅为自己的宿主签发此类配置。';
  }
  function agentStatus(agent){return agent.state==='disabled'?'接入已停用':agent.state==='pending'?'等待配置凭据':agent.discovered_at?'已观测工具发现':agent.last_seen?'已观测连接握手':'尚未观测连接';}
  function renderAgents(){
    const box = el('officeAgentList'),previous=new Map([...box.children].filter(n=>n.dataset.connectorId).map(n=>[n.dataset.connectorId,n])),next=[];
    for (const agent of state.data.agents) {
      const signature=JSON.stringify([agent.revision,agent.accountAccess,state.data.credentialPolicies?.[agent.id],state.data.credentialIssuance,state.data.credentialPolicyError,state.data.connectionTemplates?.[agent.id]]),old=previous.get(agent.id);
      if(old){old.querySelector('[data-agent]').textContent=agentStatus(agent);const seen=old.querySelector('[data-last-seen]');if(seen)seen.textContent=agent.last_seen?'最近握手 '+new Date(agent.last_seen).toLocaleString():'尚未观察到握手';}
      if(old?.dataset.signature===signature){next.push(old);continue;}
      const draft=old?.querySelector('[data-connection-draft]');
      if(draft){
        draft.dataset.configurationStale='true';const issue=old.querySelector('[data-issue-credential]');if(issue)issue.disabled=true;
        if(!old.querySelector('[data-configuration-warning]')){
          const warning=make('p','连接设置已更新，未保存的草稿仍保留。请核对后重新读取配置。');warning.dataset.configurationWarning='';
          old.append(warning,button('重新读取配置（放弃草稿）',async()=>{const current=old.querySelector('[data-connection-draft]');if(current)delete current.dataset.connectionDraft;old.dataset.signature='';await refresh();}));
        }
        next.push(old);continue;
      }
      const card = make('article');
      card.className = 'office-agent';card.dataset.connectorId=agent.id;card.dataset.signature=signature;
      const badge=make('span',agentStatus(agent));
      badge.className = 'office-pill';
      badge.dataset.agent = agent.id;
      card.append(
        make('h3', agent.name),
        badge,
        make('p',(hostNames[agent.host]??'HTTP MCP')+' · '+agent.principal+' · '+(agent.accountAccess==='collaborator'?'同事账户':'我的连接'))
      );
      const seen=make('p',agent.last_seen?'最近握手 '+new Date(agent.last_seen).toLocaleString():'尚未观察到握手');seen.dataset.lastSeen='';card.append(seen);
      if (agent.state === 'disabled')
        card.append(make('p', '已停用。历史连接记录不代表仍有权限。'));
      connectionDetails(agent, card);
      card.append(
        button(agent.state === 'disabled' ? '重新启用' : '停用接入', async () => {
          await api('agent', {
            id: agent.id,
            principal: agent.principal,
            name: agent.name,
            host: agent.host,
            expectedRevision: agent.revision,
            state: agent.state === 'disabled' ? 'active' : 'disabled'
          });
          await refresh();
        })
      );
      if(agent.accountAccess!=='collaborator')card.append(button('限制为同事账户',async()=>{
        if(!await confirmAction(`将账户「${agent.principal}」的所有宿主限制为仅限获批角色？已有逐聊天绑定可以继续使用。共享连接需更新配置，在目标聊天调用 role_sync 后重新绑定已有角色。`))return;
        await api('agent',{id:agent.id,principal:agent.principal,name:agent.name,host:agent.host,state:agent.state,
          expectedRevision:agent.revision,accountAccess:'collaborator'});
        await refresh();notice('同事账户已启用逐聊天身份。');
      }));
      const remove=button('删除连接',async()=>{
        if(!(await confirmAction(`永久删除宿主连接「${agent.name}」并撤销其访问？办公室历史与记忆会保留。有关联角色或正在使用的工位时，需先移除它们。`,{destructive:true,title:'删除宿主连接'})))return;
        const result=await api('agent/delete',{id:agent.id,expectedRevision:agent.revision});await refresh();
        notice(result.credentialCleanupPending?'连接已删除，访问已撤销。私有凭据文件清理未完成，请检查配置文件权限或稍后重试管理删除。':'宿主连接已删除，访问已撤销。',Boolean(result.credentialCleanupPending));
      });remove.className='office-danger';card.append(remove);
      card.append(button('查看删除影响',()=>window.MindPondOfficeCollaboration?.deleteImpact?.('agent',agent.id)));
      next.push(card);
    }
    for(const child of [...box.children])if(!next.includes(child))child.remove();
    next.forEach((card,index)=>{if(box.children[index]!==card)box.insertBefore(card,box.children[index]??null);});
    if (!state.data.agents.length)
      box.append(make('p', '还没有宿主连接。填写名称、账户和宿主即可登记。'));
    directoryFooter(box,'agents',state.data.directory?.agents);
  }
  function renderDiagnostics(){
    const box=el('officeDiagnostics');box.replaceChildren(make('h2','连接诊断'));
    box.append(make('p','选择实际处理任务的角色，在绑定的聊天运行诊断。分别检查 Office、Memory、交付预检和任务更新工具。'));
    if(!state.data.settings.mcpUrl)box.append(make('p','尚未保存中心 MCP 地址。'));
    for(const agent of state.data.agents){
      const roleList=(state.data.characters?.roles??[]).filter(r=>r.connection?.connectorId===agent.id);
      const policy=state.data.credentialPolicies?.[agent.id];
      const row=make('article');row.className='office-item';
      row.append(make('strong',agent.name),make('p',`接入：${states[agent.state]??agent.state} · 当前绑定角色 ${agent.roleCount??roleList.length} 个`),make('p',agent.last_seen?'最近握手：'+new Date(agent.last_seen).toLocaleString():'尚未观察到握手'),make('p',agent.discovered_at?'工具发现：'+new Date(agent.discovered_at).toLocaleString():'尚未观察到协作工具发现'));
      row.append(make('p',policy?.ambiguous?'此宿主有多份独立凭据，各自保留身份与权限；快捷签发已停用。':policy?`协作连接策略已读取；办公室限制：${policy.assignmentIds===null?'未额外限制':policy.assignmentIds.length+' 个工位'}。角色记忆通过独立 Memory 连接访问。`:state.data.credentialPolicyError?'凭据策略读取失败，请检查私有配置权限。':'此 Web 进程未发现对应凭据策略；不据此推断 MCP 进程未配置。'));
      for(const report of (state.data.hostReports??[]).filter(h=>roleList.some(r=>r.id===h.role_id&&r.binding_id===h.binding_id))){const p=JSON.parse(report.payload);row.append(make('p',`宿主自检：${p.client} · 角色 ${roleList.find(r=>r.id===report.role_id)?.name??report.role_id} · 服务端实等 ${(p.measuredWaitMs/1000).toFixed(1)} 秒 · ${p.clientReceived?'宿主已确认收到结果':'尚未确认收到结果'} · ${Date.now()-report.observed_at>120000?'当前运行未知':'最近有通信证据'}`));}
      const roles=roleList.filter(role=>role.connection?.bindingId&&role.state==='active');
      const stages=[['office','Office 身份'],['memory','Memory 身份'],['tasks','任务读取 / 交付预检'],['task_updates','任务更新工具（领取、提交）']];
      const reports={approval_blocked:'宿主报告 · 审批阻拦',tool_missing:'宿主报告 · 工具不可用',call_failed:'宿主报告 · 调用失败'};
      for(const role of roles){
        const check=(state.data.modelChecks??[]).find(entry=>entry.roleId===role.id&&entry.bindingId===role.connection.bindingId);
        const line=make('div');line.className='office-item';
        line.append(make('strong',role.name));
        if(check){
          for(const [stage,label] of stages){
            const result=check.checks[stage];
            const outcome=result?.outcome==='observed'
              ?'已收到回执'+(result.taskStatus?' · '+({queued:'待领取',working:'进行中',review:'待验收',blocked:'遇到阻塞',done:'已完成',cancelled:'已取消'}[result.taskStatus]??result.taskStatus):
                result.queuedCount!=null?' · 本页 '+result.queuedCount+' 项待领取':'')
              :reports[result?.outcome]??(['tasks','task_updates'].includes(stage)&&!check.officeId?'角色暂无可选办公室':check.expired?'诊断已到期':'等待回执');
            line.append(make('p',label+' · '+outcome));
            if(stage==='memory'&&result?.retrieval){const r=result.retrieval;line.append(make('small',
              '检索配置 '+r.requestedProfile+' · '+(r.fallbackReason??r.vector)+' · 文本检索可用'));}
          }
        }
        const offices=(state.data.offices??[]).filter(office=>office.state==='active');
        const scope=make('select');scope.setAttribute('aria-label',role.name+'的诊断办公室');
        const automatic=make('option','自动选择角色的办公室');automatic.value='';scope.append(automatic);
        for(const office of offices){const item=make('option',office.title);item.value=office.id;scope.append(item);}
        const actions=make('div');actions.className='office-toolbar';
        actions.append(scope,button(check?'重新生成聊天诊断':'生成聊天诊断',async()=>{
          const epoch=state.authEpoch;
          const {diagnosticId,officeId}=await api('model-check',{roleId:role.id,...(scope.value?{officeId:scope.value}:{})});
          if(epoch!==state.authEpoch||!state.logged)return;
          const text=[
            '请从当前角色聊天逐项调用。任务工具均用 list，只检查这个聊天的工具是否可调用，不领取、不提交。',
            '1. Office role_sync '+JSON.stringify({includeGuidance:false,diagnosticId}),
            '2. Memory memory_identity '+JSON.stringify({diagnosticId})+'；核对两边的 pondId、roleId、bindingId 和聊天 ID。',
            officeId?'3. Office office_guided_task_read '+JSON.stringify({action:'list',officeId,diagnosticId,limit:1})+'（交付预检使用同一工具）':'3. 本次无指定办公室，跳过任务工具检查。',
            ...(officeId?['4. Office office_guided_task '+JSON.stringify({action:'list',officeId,diagnosticId,limit:1})+'（领取、提交使用同一工具）']:[]),
            '遇到审批阻拦、工具不可用或调用失败时，用 office_model_check 上报 {diagnosticId,stage,outcome}，stage 填 office、memory、tasks 或 task_updates，outcome 填 approval_blocked、tool_missing 或 call_failed。无法调用上报工具时直接告诉用户。'
          ].join('\n');
          showConnectionConfig({text,filename:'mindpond-model-check.txt',diagnostic:true},role.name+'绑定的聊天',false);
        }));
        line.append(actions);row.append(line);
      }
      row.append(button('下载宿主自检指引',()=>download('在需要验证的聊天中调用 office_host action=probe，waitMs=300000。收到 probeId 后调用 action=confirm、probeId 和 clientRoundTripMs。或在该宿主环境使用 mindpond-office-doctor --url <MCP地址> --token-env <秘密环境变量名> --session <原会话标识> --long-wait。不要把凭据发到聊天。不同客户端须分别实测。',agent.id+'-doctor.txt')));
      for(const warning of state.data.connectionTemplates?.[agent.id]?.warnings??[])row.append(make('p',warning));
      box.append(row);
    }
    box.append(make('p','我的连接在未绑定角色时可使用全部记忆。同事连接需要先绑定获批角色，只访问该角色和它有权使用的办公室记忆。'));
  }
  function renderRoomChoices() {
    const box = el('officeRoomList'); box.replaceChildren();
    const total=state.data?.directory?.offices.total??state.data?.offices.length??0;
    el('officeNavRoomCount').textContent=String(total);
    el('officeToggleRoomList').hidden=state.appView!=='officeRooms'||!total;
    el('officeEmptyChoose').hidden=!total;
    el('officeEmptyTitle').textContent=total?'进入办公室':'新建第一间办公室';
    el('officeEmptyHint').textContent=total?'选择办公室，查看角色、任务和通信。':
      '为一组协作任务取个名字。可以先建空办公室，等聊天中的角色获批后，再邀请进来。';
    el('officeEmptyRole').hidden=!!total||roleChoices().some(role=>role.state==='active');
    el('officeEmptyRole').textContent=pendingRoles()?'查看申请':'先接入角色';
    const rooms = state.data?.offices ?? [], query = state.roomQuery.trim().toLocaleLowerCase();
    const matches = rooms.filter(room => !query || [room.title, room.goal, room.id].join(' ').toLocaleLowerCase().includes(query));
    for (const room of matches) {
      const row=make('div');row.className='office-room-row';
      const pick = button('', () => {
        if(state.office?.office.id===room.id){el('officeRoomPicker').close();return;}
        return openOffice(room.id);
      });
      pick.append(make('strong', room.title), make('span', officeStates[room.state] ?? room.state));
      pick.className = 'office-room-choice';
      pick.title = room.title;
      pick.setAttribute('data-state', room.state);
      pick.setAttribute('aria-pressed', String(state.office?.office.id === room.id));
      row.append(pick);
      if (['completed','cancelled'].includes(room.state)) {
        const remove=button('删除',()=>deleteRoom(room));remove.className='office-room-delete office-danger';
        remove.setAttribute('aria-label','永久删除办公室「'+room.title+'」');row.append(remove);
      }
      box.append(row);
    }
    directoryFooter(box,'offices',state.data?.directory?.offices);
    if(!matches.length){
      box.append(make('p',total?'已加载的办公室中没有匹配项。':'还没有办公室。可以直接创建一个空房间。'));
      if(query)box.append(button('清除搜索',()=>{
        state.roomQuery=el('officeRoomSearch').value='';
        renderRoomChoices();el('officeRoomSearch').focus();
      }));
    }
  }
  function pendingRoles(data=state.data?.characters){
    return (data?.directory?.pending?.total??data?.pending?.length??0)+(data?.directory?.connections?.total??data?.connections?.length??0);
  }
  function refreshSeatChoices() {
    const selected=new Set([...el('officeSeatRows').querySelectorAll('select')].map(n=>n.value).filter(Boolean));
    const choices=seatChoices();
    const available=choices.some(choice=>!choice.disabled&&!selected.has(choice.value));
    el('officeAddSeat').hidden=!available;
    el('officeSeatHelp').textContent=selected.size?
      '已选择 '+selected.size+' 位参与者。称呼和职责可以留空。保存后，参与者可以读取办公室共享记忆。':
      available?'可以先建空办公室。每位角色只能在一间办公室任职，跨办公室协作时可派遣分身。':
      !choices.length?'还没有已启用的角色。可以先保存办公室，去「角色与申请」接入聊天后再邀请。':
      '暂无空闲角色。需要跨办公室协作时，可以从角色资料派遣分身。';
    for (const row of el('officeSeatRows').children) {
      const select = row.querySelector('[name=roleId]'),
        value = select.value;
      select.replaceChildren(new Option('请选择角色', ''));
      for (const agent of choices) {
        const option = make('option', agent.name);
        option.value = agent.value;option.disabled=(!!agent.disabled||selected.has(agent.value))&&agent.value!==value;
        select.append(option);
      }
      if ([...select.options].some((o) => o.value === value)) select.value = value;
    }
  }
  function seatChoices() {
    const occupied=new Map((state.data?.characters?.mappings??[]).filter(m=>m.currentSeat&&m.office_id!==state.editing?.id).map(m=>[m.role_id,m.office_title]));
    return roleChoices().filter(r=>r.state==='active').map(r=>({value:r.id,...(occupied.has(r.id)?{disabled:true}:{}),
      name:r.name+(occupied.has(r.id)?' · 已在 '+occupied.get(r.id):r.introduction?' · '+r.introduction.slice(0,40):'')}));
  }
  function chatLabel(record) {
    const chat=record.chat??(record.native_chat_id?{source:record.chat_source,id:record.native_chat_id}:null);
    const host=agentChoices().find(a=>a.id===(record.connector_id??record.connectorId))??{name:record.connector_name??record.name,host:record.host};
    return {chat,name:host?.name??record.name??'宿主连接',source:hostNames[chat?.source==='connection'?host?.host:chat?.source??host?.host]??'HTTP MCP'};
  }
  function chatLocator(record) {
    const {chat,name,source}=chatLabel(record),box=make('section');box.className='office-chat-locator';
    box.append(make('strong',source+' · '+name));
    if(chat?.source==='connection')box.append(make('p','通用连接身份：共享配置的聊天共享角色，不区分具体聊天。连接编号：'+chat.id));
    else if(chat){
      const id=input(chat.id);id.readOnly=true;id.setAttribute('aria-label',source+' 聊天 ID');id.className='office-chat-id';
      box.append(label('真实聊天 ID',id),button('复制聊天 ID',async()=>{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(chat.id);notice('已复制聊天 ID。');}else{id.focus();id.select();notice('已选中聊天 ID，请按 Ctrl+C 复制。');}}));
      box.append(make('p',chat.source==='codex'?'在 Codex 的聊天记录或宿主提供的会话信息中核对这个 threadId。':'在 OpenCode 的会话信息中核对这个 sessionID。'));
    }else box.append(make('p','暂未取得真实聊天 ID。请在目标聊天调用 role_sync 更新信息；不要用聊天关联哈希猜测会话。'));
    return box;
  }
  async function resolveApplication(app,action) {
    const epoch=state.authEpoch;
    if(!await confirmAction(action==='delete'?'删除这份申请？申请内容会移除，目标聊天不会因自动同步重新占用待激活名额。':'拒绝这份申请？它会从待处理列表移除，目标聊天不会因自动同步重新申请激活。',{destructive:action==='delete',title:action==='delete'?'删除申请':'拒绝申请'}))return;
    if(epoch!==state.authEpoch||!state.logged)return;
    await api(action==='delete'?'role/application/delete':'role/review',{applicationId:app.id,expectedRevision:app.revision,...(action==='reject'?{action:'reject'}:{})});
    if(epoch!==state.authEpoch)return;
    if(state.roleDraft?.id===app.id)await closeRoleInspector(true);
    await refresh();notice(action==='delete'?'申请已删除。':'申请已拒绝。');
  }
  function renderCharacters(data) {
    if (!data) return;
    const pending = el('officeApplications');
    const selected=new Map([...pending.querySelectorAll('[data-request-id]')].map(card=>[card.dataset.requestId,card.querySelector('select')?.value]));
    pending.replaceChildren();
    const awaiting=pendingRoles(data);
    el('officePendingCount').textContent = awaiting;
    el('officeNavPending').textContent=String(awaiting);el('officeNavPending').hidden=!awaiting;
    for (const app of data.pending) {
      const card = make('article');card.className='office-activation-card';
      const actions=make('div');actions.className='office-chat-actions';
      actions.append(button('查看并批准',()=>openRoleInspector(app,true)),button('拒绝申请',()=>resolveApplication(app,'reject')),button('删除申请',()=>resolveApplication(app,'delete')));
      card.append(make('h3','角色申请 · '+app.name),chatLocator(app),make('p',app.introduction),make('p','申请理由：'+app.reason),actions);pending.append(card);
    }
    if (!awaiting) pending.append(make('p', '没有待审核申请或待激活聊天。'));
    for(const request of data.connections??[]){
      const card=make('article'),select=document.createElement('select');card.className='office-activation-card';card.dataset.requestId=request.id;
      const roles=roleChoices().filter(r=>r.state==='active'&&r.principal===request.principal);
      const {chat,source,name}=chatLabel(request);
      select.setAttribute('aria-label','为 '+source+' 聊天选择角色');select.append(new Option('请选择已有角色',''));
      for(const role of roles)select.append(new Option(role.name,role.id));
      if(roles.some(r=>r.id===selected.get(request.id)))select.value=selected.get(request.id);
      const activate=button('确认激活',async()=>{
        const role=roles.find(r=>r.id===select.value);if(!role)throw Error('请选择已有角色');
        if(!await confirmAction('将“'+role.name+'”连接到 '+source+' · '+name+' 的聊天 '+(chat?.id??'（需先核对激活编号 '+request.id+'）')+'？角色专用凭据会撤销；原聊天解除角色绑定。知识、消息和办公室分工保留。'))return;
        await api(request.requestId?'role/activate':'role/connect',{...(request.requestId?{requestId:request.requestId}:{targetRuntimeId:request.runtime_id}),roleId:role.id,expectedRevision:role.revision});await refresh();
      });activate.disabled=!select.value;select.onchange=()=>{activate.disabled=!select.value;};
      const actions=make('div');actions.className='office-chat-actions';
      async function dismiss(action){const epoch=state.authEpoch;if(!await confirmAction((action==='delete'?'删除':'拒绝')+'这个聊天的激活请求？不会关闭 Codex / OpenCode，也不删除角色或记忆。自动同步不会让该请求重新出现。',{destructive:action==='delete'}))return;if(epoch!==state.authEpoch||!state.logged)return;await api('role/activation/resolve',{requestId:request.id,expectedRevision:request.revision,action});if(epoch!==state.authEpoch)return;await refresh();notice('请求已移出待处理列表。');}
      actions.append(select,activate,button('拒绝激活',()=>dismiss('reject')),button('删除请求',()=>dismiss('delete')));
      card.append(make('h3','待激活聊天'),chatLocator(request),make('p','最近请求：'+new Date(request.last_seen).toLocaleString()+' · 不代表聊天仍在运行'),actions);
      if(!roles.length)card.append(make('p','此账户尚无可用角色。可以让该聊天申请角色，再在这里批准。'));
      const detail=document.createElement('details');detail.append(make('summary','诊断信息'),make('p','请求编号：'+request.id),make('p','宿主连接：'+request.connector_id));card.append(detail);pending.append(card);
    }
    directoryFooter(pending,'pending',data.directory?.pending,'角色申请');
    directoryFooter(pending,'connections',data.directory?.connections,'连接激活');
    renderRoleDirectory();
    const form = el('officeRoleLink');
    for (const name of ['sender', 'recipient']) {
      const select = form.elements[name], old = select.value;select.replaceChildren();
      for (const r of roleChoices().filter(r => r.state === 'active')) { const o = make('option', r.name + ' · ' + r.principal);o.value = r.id;select.append(o); }
      if ([...select.options].some(o => o.value === old)) select.value = old;
    }
    const links=el('officeRoleLinks');links.replaceChildren();
    const nameOf=id=>roleChoices().find(r=>r.id===id)?.name??id;
    for(const link of data.links??[]) {
      const row=make('p',nameOf(link.sender)+' → '+nameOf(link.recipient)+' ');
      row.append(button('撤销这个方向',async()=>{await api('role/link',{...link,enabled:false});await refresh();}));links.append(row);
    }
    if(!data.links?.length)links.append(make('p','尚无跨账户授权；同账户默认可通信。'));
    const events=el('officeRoleEvents'),openEvents=new Set([...events.querySelectorAll('details[open]')].map(n=>n.dataset.eventSeq));events.replaceChildren();
    for(const event of data.events) {
      const row=make('details');row.dataset.eventSeq=String(event.seq);row.open=openEvents.has(String(event.seq));row.append(make('summary',new Date(event.ts).toLocaleString()+' · '+event.kind),make('pre',JSON.stringify(event.body,null,2)));events.append(row);
    }
    const messages = el('officeRoleMessages'),openMessages=new Set([...messages.querySelectorAll('details[open]')].map(n=>n.dataset.messageId));messages.replaceChildren();
    for (const m of data.messages) {
      const card = make('details'), summary = make('summary', `${m.sender_name ?? nameOf(m.sender)} → ${m.recipient_name ?? nameOf(m.recipient)} · ${m.kind} · ${mailStates[m.state]??m.state}`);
      card.dataset.messageId=m.id;card.open=openMessages.has(m.id);
      card.append(summary, make('p', new Date(m.created_at).toLocaleString() + ' · ' + m.id), window.MindPondUI.markdown(m.body));
      if(m.bodyTruncated)card.append(make('p','此处是正文摘要。'));
      if(m.completion)card.append(make('h4','处理反馈'),window.MindPondUI.markdown(m.completion));
      card.append(button('打开完整消息',async()=>{const current=beginDetailRead();const result=await api('role/message',{messageId:m.id});if(current() && !el('officeRoleInspector').open)showDetail('角色消息 · '+(mailStates[result.message.state]??result.message.state),result.message);}));if(m.state==='processing')card.append(button('中止 / 重新安排',()=>window.MindPondOfficeOperations?.recover({id:m.id,officeId:m.office_id??null})));messages.append(card);
    }
    if (!data.messages.length) messages.append(make('p', '尚无角色消息。'));
  }
  function filteredRoles() {
    const roles = state.data?.characters?.roles ?? [];
    const query = state.roleQuery.trim().toLocaleLowerCase();
    return roles.filter(role => {
      if(Boolean(role.cloneState)!==(state.roleView==='clones'))return false;
      const assigned = state.data.characters.mappings.some(m => m.role_id === role.id);
      return (!query || [role.name, role.introduction, role.cloneParentName, role.principal, role.id, role.connection?.name, role.connection?.host, role.connection?.chat?.id].join(' ').toLocaleLowerCase().includes(query)) &&
        (state.roleFilter === 'all' || (state.roleFilter === 'unassigned' ? role.state === 'active' && !assigned : state.roleFilter==='returned'?role.cloneState==='returned':role.state === state.roleFilter));
    });
  }
  const hostNames={codex:'Codex',opencode:'OpenCode',claude:'Claude Code','generic-http-mcp':'HTTP MCP'};
  function roleConnectionLabel(role){
    const c=role.connection;
    return c?`${hostNames[c.chat?.source??c.host]??'HTTP MCP'} · ${c.name} · ${c.chat?.source==='connection'?'连接共享身份':c.chat?.source?'逐聊天身份':'聊天标识未记录'}${c.hostState==='active'?'':' · 宿主已停用'}`:'未连接聊天';
  }
  let roleConnectionGeneration=0;
  async function switchRoleConnection(record){
    const generation=++roleConnectionGeneration;
    const epoch=state.authEpoch;
    if(!(await closeRoleInspector()))return;
    const dialog=el('officeRoleConnection'),body=el('officeRoleConnectionBody');body.replaceChildren(make('p','读取可用聊天…'));
    dialog.showModal();
    try{
      const [data,role]=await Promise.all([api('role/state',{directoryThrough:state.directoryThrough}),api('role/profile',{roleId:record.id})]);
      if(generation!==roleConnectionGeneration||epoch!==state.authEpoch||!state.logged||!dialog.open)return;
      if(role.state!=='active')throw Error('角色已变化，请刷新角色目录。');
      body.replaceChildren(make('h3',role.name),make('p','当前连接：'+roleConnectionLabel(role)),make('p','当前账户：'+role.principal+'。'+(role.cloneState==='active'?'分身可以选择其他账户下的聊天。':'目标宿主连接须登记在同一账户下。')),make('p','先在目标连接调用 role_sync，再核对宿主名称及身份范围。逐聊天模式还需核对真实聊天 ID。'));
      const select=document.createElement('select'),targetInfo=make('div');select.append(new Option('请选择目标连接或聊天',''));
      const requests=[...(data.chats??[]).map(r=>({...r,targetId:r.runtime_id})),...(data.connections??[]).filter(r=>!(data.chats??[]).some(c=>c.runtime_id===r.runtime_id)).map(r=>({...r,targetId:r.id,requestId:r.id}))].filter(r=>role.cloneState==='active'||r.principal===role.principal);
      for(const request of requests){const host=agentChoices().find(a=>a.id===request.connector_id)??{id:request.connector_id,name:request.connector_name??request.connector_id,host:request.host,state:request.host_state};const option=new Option(`${hostNames[request.chat_source==='connection'?host.host:request.chat_source??host.host]??'HTTP MCP'} · ${host.name} · 账户 ${request.principal} · ${request.chat_source==='connection'?'连接共享身份':request.native_chat_id??'激活编号 '+request.id}${request.role_id===role.id?' · 当前连接':request.role_id?' · 已连接「'+request.role_name+'」':host.state!=='active'?' · 宿主已停用':' · 可连接'}`,request.targetId);option.disabled=Boolean(request.role_id)||host.state!=='active';select.append(option);}
      for(const kind of ['chats','connections'])directoryFooter(body,kind,data.directory?.[kind],kind==='chats'?'聊天记录':'连接激活',()=>{if(dialog.open&&generation===roleConnectionGeneration)return switchRoleConnection(role);});
      const error=make('p','');error.className='office-inspector-error';error.setAttribute('role','alert');error.hidden=true;
      const save=button('确认切换连接',async()=>{
        const request=requests.find(r=>r.targetId===select.value);if(!request)throw Error('请选择目标连接或聊天');
        const host=agentChoices().find(a=>a.id===request.connector_id)??{id:request.connector_id,name:request.connector_name??request.connector_id,host:request.host,state:request.host_state};
        const crossAccount=request.principal!==role.principal;
        const destination=request.chat_source==='connection'?host.name:request.native_chat_id??request.id;
        const personalAccount=host.accountAccess!=='collaborator';
        const accountNotice=personalAccount?' 此账户当前为「我的连接」，未绑定的连接可访问人类记忆。给同事用时，请先在「宿主连接」限制为同事账户。':'';
        const transfer=crossAccount
          ?`将「${role.name}」改派给账户「${request.principal}」并绑定「${destination}」？对方将接手此分身的私有记忆、脚本、消息与现有工作。原聊天解绑，角色专用凭据和查阅其他角色记忆的授权撤销。${accountNotice}`
          :`将「${role.name}」连接到「${destination}」？原聊天的角色绑定和专用凭据将撤销。`;
        if(!await confirmAction(transfer))return;
        if(generation!==roleConnectionGeneration||epoch!==state.authEpoch||!dialog.open)return;
        dialog.dataset.saving='true';save.disabled=true;select.disabled=true;el('officeRoleConnectionClose').disabled=true;
        try{await api(request.requestId?'role/activate':'role/connect',{...(request.requestId?{requestId:request.requestId}:{targetRuntimeId:request.runtime_id}),roleId:role.id,expectedRevision:role.revision,...(crossAccount?{recipientPrincipal:request.principal}:{})});if(epoch!==state.authEpoch)return;dialog.close();await refresh();notice(crossAccount?'分身已改派并绑定到目标账户。':'连接已切换，请在目标聊天调用 role_sync 继续。');}
        catch(e){error.textContent=e.message;error.hidden=false;}
        finally{delete dialog.dataset.saving;save.disabled=!select.value;select.disabled=false;el('officeRoleConnectionClose').disabled=false;}
      });save.disabled=true;select.onchange=()=>{save.disabled=!select.value;error.hidden=true;targetInfo.replaceChildren();const target=requests.find(r=>r.targetId===select.value);save.textContent=target&&target.principal!==role.principal?'确认改派并连接':'确认连接';if(target)targetInfo.append(chatLocator(target),make('p','目标最近通信：'+new Date(target.last_seen).toLocaleString()+' · 不代表宿主当前在线'));};
      if(role.connection)body.append(chatLocator(role.connection),make('p','最近通信：'+new Date(role.connection.lastSeen).toLocaleString()+' · 不代表宿主当前在线'));
      body.append(button('刷新聊天列表',async()=>{dialog.close();await switchRoleConnection(role);}),label('目标连接 / 聊天',select),targetInfo,make('p','被其他角色占用的目标需先断开其角色。切换不会启动或关闭宿主；文件与项目权限按实际配置检查。'),error,save);
      if(select.options.length===1)body.append(make('p','尚无可选目标。请让目标聊天调用 role_sync；服务只能列出已调用过 MindPond 的聊天，不能扫描宿主中所有聊天。'));
    }catch(error){if(generation===roleConnectionGeneration&&epoch===state.authEpoch&&dialog.open)body.replaceChildren(make('p',error.message));}
  }
  function renderRoleStart(visible){
    el('officeRoleStart').hidden=!visible;
    if(!visible)return;
    const pending=pendingRoles()>0;
    const registered=(state.data?.directory?.agents.total??agentChoices().length)>0;
    el('officeRoleStartTitle').textContent=pending?'有申请或聊天等待核对':'在聊天里申请第一个角色';
    el('officeCheckRequest').hidden=!pending;
    const next=pending?'officeCheckRequest':registered?'officeCopyPhrase':'officeStartConnect';
    for(const id of ['officeStartConnect','officeCopyPhrase','officeCheckRequest']){
      el(id).classList.toggle('office-primary',id===next);
    }
  }
  function renderRoleDirectory() {
    const list=el('officeCharacterList'),data=state.data?.characters;
    const focused=document.activeElement?.closest('.office-character-row')?.dataset.roleId;
    const counts=data?.roleCounts;
    el('officeMainRoleCount').textContent=counts?.main??'';
    el('officeCloneRoleCount').textContent=counts?.clones??'';
    const applications=state.roleView==='applications';
    el('officeRoster').hidden=applications;
    el('officeRoleRequests').hidden=!applications;
    for(const tab of el('officeRoleViews').querySelectorAll('button'))tab.setAttribute('aria-pressed',String(tab.dataset.roleView===state.roleView));
    el('officeRoleFilter').querySelector('[value=returned]').hidden=state.roleView!=='clones';
    if(applications)return;
    const places=new Map();
    for(const assignment of data?.mappings??[])if(assignment.currentSeat!==0)places.set(assignment.role_id,(places.get(assignment.role_id)??0)+1);
    const roles=filteredRoles().sort((a,b)=>Number(b.cloneState==='returned')-Number(a.cloneState==='returned')||a.name.localeCompare(b.name,'zh-CN')||a.id.localeCompare(b.id));
    const category=state.roleView==='clones'?'clones':'roles';
    const page=data?.directory?.[category];
    const first=state.roleView==='main'&&counts?.main===0&&!page?.nextCursor&&!roles.length;
    renderRoleStart(first);
    el('officeRoleCount').textContent=roles.length+' 个'+(page?.nextCursor?'（已加载）':'');
    list.replaceChildren();
    if(roles.length){
      const headings=make('div',null,'office-role-columns');headings.setAttribute('aria-hidden','true');
      for(const title of [state.roleView==='clones'?'分身 / 本体':'角色 / 简介','账户 / 工位','当前连接','状态'])headings.append(make('span',title));
      list.append(headings);
    }
    for(const role of roles){
      const row=button('',()=>openRoleInspector(role));row.className='office-character-row';
      row.dataset.roleId=role.id;row.dataset.clone=String(Boolean(role.cloneState));
      const initials=make('span',Array.from(role.name)[0]??'◉','office-avatar');initials.setAttribute('aria-hidden','true');
      let hash=0;for(const c of role.id)hash=(hash*31+c.charCodeAt(0))|0;
      initials.style.setProperty('--avatar-hue',Math.abs(hash)%360);
      const identity=make('span',null,'office-row-identity'),titles=make('span');
      titles.append(make('strong',role.name),make('small',role.cloneState?'本体 · '+(role.cloneParentName??'—'):role.introduction));
      identity.append(initials,titles);
      const account=make('span',null,'office-row-account'),seats=places.get(role.id)??0;
      account.append(make('span',role.principal),make('small',seats?seats+' 个工位':'无工位'));
      const conn=make('span',null,'office-row-connection');
      if(role.connection){
        const {source,name,chat}=chatLabel(role.connection);
        conn.append(make('span',source+' · '+name),make('small',chat?.source==='connection'?'共享连接':chat?.id??'聊天标识未记录'));
        conn.title=roleConnectionLabel(role)+(chat&&chat.source!=='connection'?' · '+chat.id:'');
      }else conn.append(make('small','未连接'));
      const status=role.cloneState==='returned'?'待整理':role.state==='disabled'||role.cloneState==='revoked'?'已停用':role.cloneState?'派遣中':'已启用';
      row.dataset.status=status==='待整理'?'returned':status==='已停用'?'disabled':'active';
      const badge=make('span',status,'office-character-status');
      row.append(identity,account,conn,badge);list.append(row);
      if(focused===role.id)row.focus({preventScroll:true});
    }
    if(!roles.length&&!first){
      const filtered=state.roleQuery||state.roleFilter!=='all';
      const note=make('div',filtered?'已加载的角色中没有匹配项。':state.roleView==='clones'?
        '暂无分身。需要让主角色到另一间办公室协作时，可以从主角色资料派遣分身。':'暂无主角色。','office-empty');
      if(filtered)note.append(button('清除筛选',()=>{
        state.roleQuery=el('officeRoleSearch').value='';
        state.roleFilter=el('officeRoleFilter').value='all';
        renderRoleDirectory();el('officeRoleSearch').focus();
      }));
      list.append(note);
    }
    directoryFooter(list,category,page);
  }
  async function deleteCharacter(record) {
    const draft=state.roleDraft, epoch=state.authEpoch;
    if (!draft || draft.saving) return;
    if (!(await confirmAction(`永久删除角色「${record.name}」？这会删除角色资料、会话绑定、接续摘要、角色待办及历史、该角色负责的办公室任务、收发消息、相关临时讨论、角色脚本和退会草稿，撤销工位和角色私有附件访问。记忆、办公室历史材料、工位档案与操作审计保留。删除后无法恢复。`,{destructive:true,title:'永久删除角色'}))) return;
    if (epoch!==state.authEpoch || !state.logged || state.roleDraft!==draft) return;
    draft.saving=true;
    const fields=[...el('officeRoleInspectorBody').querySelectorAll('input,textarea,button')];
    fields.forEach(n=>n.disabled=true);el('officeRoleInspectorClose').disabled=true;
    try {
      await api('role/delete',{id:record.id,expectedRevision:record.revision});
      if (epoch!==state.authEpoch) return;
      if (state.roleDraft===draft) await closeRoleInspector(true);
      await refresh();await updateOffice();
      notice('角色已永久删除；原会话已失去角色权限。');
    } finally {draft.saving=false;fields.forEach(n=>n.disabled=false);el('officeRoleInspectorClose').disabled=false;}
  }
  async function deleteRoom(record) {
    const epoch=state.authEpoch;
    if (!(await confirmAction(`永久删除办公室「${record.title}」？该办公室的消息、文本材料、容器、任务及历史记录、临时讨论和共享脚本会一并删除，工位和办公室共享附件访问立即失效。角色本身、角色私有脚本、未发退会通知草稿、其他办公室和个人记忆保留。此操作无法撤销。`,{destructive:true,title:'永久删除办公室'}))) return;
    if (epoch!==state.authEpoch || !state.logged) return;
    await api('office/delete',{id:record.id,expectedRevision:record.revision});
    if (epoch!==state.authEpoch) return;
    await clearDeletedRoom(record.id);
    if (state.editing?.id===record.id) closeRoomEditor();
    await refresh();notice('办公室及其中的内容已永久删除。');
  }
  async function clearDeletedRoom(id) {
    if (state.office?.office.id===id) {
      rememberRoom(null);
      replayController.close();state.replayIndexRoom=null;
      scenePlayer.reset();
      state.generation++;state.office=null;state.loading=false;state.opening=false;
      state.events=[];state.cursor=0;state.renderedFacilities=null;state.deskSnapshot=null;
      if (state.expanded==='officeCanvas') setExpanded(null);
      await closeOfficeDetail(true);el('officeView').hidden=true;el('officeWorkspaceEmpty').hidden=false;
    }
  }
  async function closeRoleInspector(force = false) {
    if (!force && state.roleDraft?.saving) return false;
    if (!force && state.roleDraft?.dirty && !(await confirmAction('有尚未保存的角色修改，放弃修改并关闭？'))) return false;
    el('officeRoleInspector').close();el('officeRoleInspectorClose').disabled=false;state.roleDraft = null;state.roleEditing = false;
    return true;
  }
  async function openRoleInspector(record, application = false) {
    if (state.roleDraft && !(await closeRoleInspector())) return;
    const dialog = el('officeRoleInspector'), body = el('officeRoleInspectorBody');body.replaceChildren();
    el('officeRoleInspectorStatus').hidden = true;
    el('officeRoleInspectorTitle').textContent = application ? '审核角色申请' : record.name;
    state.roleDraft = { id: record.id, dirty: false };
    const draft = state.roleDraft;
    const requiresNewChat=application&&agentChoices().some(agent=>agent.id===record.connector_id&&agent.accountAccess==='collaborator')
      && !['codex','opencode'].includes(record.chat_source);
    const form = make('form'), name = input(record.name), intro = make('textarea');
    name.required = true;name.maxLength = 120;intro.required = true;intro.rows = 4;intro.maxLength = 4000;
    intro.value = record.introduction;
    const fields=make('div',null,'office-role-profile-fields');
    const identityFields=make('div');identityFields.append(label('名字',name),label('能力与介绍',intro));
    if(!application){
      const help=make('p','简介会展示给联系人。角色可提议更新身份、职责和边界，由你在','office-hint');
      const link=make('a','记忆审核');link.href='./#review';link.target='_blank';link.rel='noopener noreferrer';
      help.append(link,'确认。直接保存角色资料会让原提议失效。');
      identityFields.append(help);
    }
    fields.append(identityFields);form.append(fields);
    const guidance=application?null:make('textarea');
    let guidanceLoaded=false,guidanceLimit=2048;
    if(guidance){
      guidance.rows=4;guidance.maxLength=guidanceLimit;guidance.disabled=true;
      guidance.placeholder='例：离线验收先核对 Node ABI 和锁文件。缺证时标明待确认。交接前记下可复用的验证步骤。';
      const guidanceHint=make('p','正在读取角色常用提示…');guidanceHint.className='office-hint';
      const epoch=state.authEpoch,current=()=>state.roleDraft===draft&&state.authEpoch===epoch;
      const refreshGuidance=async()=>{
        retry.hidden=true;guidanceHint.textContent='正在读取角色常用提示…';
        try{
          const result=await api('role/guidance',{roleId:record.id});
          if(!current())return;
          if(result.profileRevision!==record.revision){guidanceHint.textContent='角色资料已更新，请关闭后重新打开。';return;}
          guidanceLimit=result.maxTextBytes;
          guidance.value=result.workingGuidance;guidanceLoaded=true;guidance.disabled=Boolean(draft.saving);
          showBytes();
        }catch(error){
          if(current()){guidanceHint.textContent=error.message;retry.hidden=false;}
        }
      };
      const showBytes=()=>{guidanceHint.textContent='角色同步时恢复，留空可清除。'+
        new TextEncoder().encode(guidance.value.trim()).length+' / '+guidanceLimit+' 字节。';};
      const retry=button('重新读取角色提示',refreshGuidance);
      guidance.addEventListener('input',showBytes);
      const guidanceFields=make('div');guidanceFields.append(label('角色常用提示词',guidance),guidanceHint,retry);fields.append(guidanceFields);
      void refreshGuidance();
    }
    const roleStatus=record.cloneState==='returned'?'分身 · 已收回，待整理 · 本体 '+record.cloneParentName:
      record.cloneState?'分身 · 本体 '+record.cloneParentName:record.state==='active'?'已批准 · 运行状态未知':'已停用';
    const meta=el('officeRoleInspectorMeta');meta.hidden=false;
    meta.textContent=(application?(requiresNewChat?'需要逐聊天身份':'待审核'):roleStatus)+' · '+record.principal;
    const profile=make('section',null,'office-role-profile');profile.append(form);body.append(profile);let initialFocus=name;
    if(!application){
      const connection=make('section',null,'office-role-current'),toolbar=make('div',null,'office-role-current-bar'),links=make('div',null,'office-role-current-actions');
      const badge=make('div');badge.append(make('small','当前连接'),make('strong',roleConnectionLabel(record)));
      toolbar.append(badge,links);connection.append(toolbar);
      if(record.connection){
        const details=make('details');details.append(make('summary','聊天 ID 与最近通信'),chatLocator(record.connection),make('p','最近通信 '+new Date(record.connection.lastSeen).toLocaleString()+' · 在线状态未知'));
        connection.append(details);
      }
      if(record.state==='active')links.append(button(record.connection?'切换连接':'连接到聊天',()=>switchRoleConnection(record)));
      if(record.connection)links.append(button('断开连接',async()=>{const epoch=state.authEpoch;if(!await confirmAction('断开「'+record.name+'」与当前聊天的连接？该聊天会解除角色身份，角色的记忆、消息与办公室分工保留，角色专用凭据撤销。'))return;if(epoch!==state.authEpoch||state.roleDraft!==draft)return;if(!await closeRoleInspector())return;if(epoch!==state.authEpoch||!state.logged)return;await api('role/disconnect',{roleId:record.id,expectedRevision:record.revision,bindingId:record.connection.bindingId});if(epoch!==state.authEpoch)return;await refresh();notice('角色已断开连接。');}));
      body.prepend(connection);
    }
    const info = make('details');info.append(make('summary', '身份与连接信息'), make('p', `编号：${record.id}`));
    if(application){
      body.append(chatLocator(record));
      if(requiresNewChat)form.prepend(make('p','此申请来自共享连接。请删除或拒绝，再让对方在配置了逐聊天身份的会话里重新申请。','office-hint'));
    }
    else if(record.connection)info.append(make('p','宿主连接：'+record.connection.connectorId));
    if (application) info.append(make('p', record.reason), make('p', '会话关联：' + record.mode));
    else {
      info.append(make('p', '资料版本 ' + record.revision));
      const count = state.data.characters.mappings.filter(m => m.role_id === record.id&&m.currentSeat!==0).length;
      info.append(make('p', `已安排 ${count} 个工位`), button('前往办公室', async () => {if (await closeRoleInspector()) {setExpanded(null);showAppView('officeRooms');}}));
    }
    profile.append(info);
    if(!application){
      const permissions=make('details');permissions.append(make('summary','记忆权限'));
      profile.append(permissions);
      const permissionEpoch=state.authEpoch;
      permissions.addEventListener('toggle',()=>{
        if(!permissions.open||permissions.dataset.loaded)return;
        permissions.dataset.loaded='true';
        window.MindPondRoleMemoryPermissions?.mount({
          container:permissions,roleId:record.id,api,
          current:()=>state.roleDraft===draft&&state.logged&&state.authEpoch===permissionEpoch,
          canEdit:()=>!draft.saving,
          onBusy:busy=>{if(state.roleDraft!==draft)return;draft.saving=busy;el('officeRoleInspectorClose').disabled=busy;}
        });
      });
    }
    if(!application){
      const tabs=make('div'),working=make('section');tabs.className='office-role-views office-inspector-tabs';tabs.setAttribute('aria-label','角色详情视图');
      const scripts=make('section'),reorganization=make('section'),clones=make('section');let libraryMounted=false,reorganizationMounted=false,clonesMounted=false;
      const workTab=button('接续工作',()=>selectView('work')),profileTab=button('角色资料',()=>selectView('profile')),scriptTab=button('专属脚本',()=>selectView('scripts')),reorganizationTab=button('合并 / 拆分',()=>selectView('reorganization')),clonesTab=button(record.cloneState?'分身与收回':'派遣分身',()=>selectView('clones'));
      function selectView(view){
        if(draft.saving)return;
        clones.hidden=view!=='clones';reorganization.hidden=view!=='reorganization';profile.hidden=view!=='profile';
        working.hidden=view!=='work';scripts.hidden=view!=='scripts';
        for(const [tab,name] of [[workTab,'work'],[profileTab,'profile'],[scriptTab,'scripts'],[reorganizationTab,'reorganization'],[clonesTab,'clones']])tab.setAttribute('aria-pressed',String(view===name));
        const epoch=state.authEpoch,current=()=>state.roleDraft===draft&&state.logged&&state.authEpoch===epoch;
        if(view==='clones'&&!clonesMounted){clonesMounted=true;window.MindPondRoleClones?.mount({container:clones,role:record,api,current,notice,confirmAction,onLifecycleChanged:async result=>{await closeRoleInspector(true);notice(result.state==='returned'?'分身已收回。本体可以开始整理经验。':result.state==='archived'?'分身已归档。':result.principal?'已更改接收方账户，请在角色目录连接同事的聊天。':'分身状态已更新。');await refresh();},onDirty:()=>{draft.dirty=true;state.roleEditing=true;},onBusy:saving=>{if(state.roleDraft!==draft)return;draft.saving=saving;el('officeRoleInspectorClose').disabled=saving;}});}
        if(view==='reorganization'&&!reorganizationMounted){
          reorganizationMounted=true;
          window.MindPondRoleReorganization?.mount({container:reorganization,role:record,api,current,
            onDirty:()=>{draft.dirty=true;state.roleEditing=true;},
            onBusy:saving=>{if(state.roleDraft!==draft)return;draft.saving=saving;el('officeRoleInspectorClose').disabled=saving;},
            complete:async result=>{
              await closeRoleInspector(true);
              notice('角色调整完成，请将「'+result.name+'」连接到聊天后继续工作。');
              await refresh();
            }
          });
        }
        if(view==='scripts'&&!libraryMounted){libraryMounted=true;window.MindPondOfficeResources?.library({container:scripts,scope:{roleId:record.id},api,current,notice,confirmAction,download});}
      }
      tabs.append(profileTab,workTab,scriptTab,clonesTab,reorganizationTab);body.insertBefore(clones,profile);body.insertBefore(tabs,profile);body.insertBefore(working,profile);body.insertBefore(scripts,profile);body.insertBefore(reorganization,profile);selectView(record.cloneState?'clones':'profile');initialFocus=record.cloneState?clonesTab:profileTab;
      const continuityEpoch=state.authEpoch;window.MindPondRoleContinuity?.mount({container:working,role:record,offices:state.data.choices?.offices??state.data.offices,api,current:()=>state.roleDraft===draft&&state.logged&&state.authEpoch===continuityEpoch,notice,confirmAction});
    }
    form.addEventListener('input', () => {draft.dirty = true;state.roleEditing = true;save.textContent = application ? '批准这个角色' : '保存修改';});
    const actions = make('div');actions.className = 'office-dialog-actions';
    let saving = false;
    async function saveProfile(action) {
      if (requiresNewChat || saving || state.roleDraft?.saving || !form.reportValidity()) return;
      const draft = state.roleDraft, epoch = state.authEpoch;
      const payload = {expectedRevision: record.revision, name: name.value.trim(), introduction: intro.value.trim()};
      if (!payload.name || !payload.introduction) throw Error('名字与介绍不能为空。');
      if(guidance&&guidanceLoaded){
        payload.workingGuidance=guidance.value.trim();
        if(new TextEncoder().encode(payload.workingGuidance).length>guidanceLimit)
          throw Error('角色常用提示词超过 '+guidanceLimit+' 字节，请保留最重要的内容。');
      }
      saving = true;draft.saving = true;el('officeRoleInspectorClose').disabled = true;
      const fields = [...form.querySelectorAll('input,textarea,button')];fields.forEach(n => n.disabled = true);
      try {
        await api(application ? 'role/review' : 'role/configure', application ? {...payload, applicationId: record.id, action} : {...payload, roleId: record.id, state: action});
        if (epoch !== state.authEpoch) return;
        if (state.roleDraft === draft) await closeRoleInspector(true);
        await refresh();
        notice(application ? (action === 'approve' ? '已批准，下次 MCP 调用即可同步身份。' : '已拒绝申请。') : '角色资料已保存。角色可用 role_sync 读取最新指引。');
      } finally {saving = false;draft.saving = false;el('officeRoleInspectorClose').disabled = false;fields.forEach(n => n.disabled = false);if(guidance&&!guidanceLoaded)guidance.disabled=true;}
    }

    const save = button(application ? '批准这个角色' : '保存修改', () => saveProfile(application ? 'approve' : record.state));save.className = 'office-primary';
    form.addEventListener('submit', e => {e.preventDefault();run(() => saveProfile(application ? 'approve' : record.state), save);});
    actions.append(save, button('取消', () => closeRoleInspector()));
    const secondary = button(application ? '拒绝申请' : record.state === 'active' ? '停用角色' : '重新启用', async () => {
      if(application){await resolveApplication(record,'reject');return;}
      if (!(await confirmAction(record.state === 'active' ? '确认停用这个角色？现有会话将失去角色权限。' : '确认重新启用这个角色？'))) return;
      await saveProfile(record.state === 'active' ? 'disabled' : 'active');
    });secondary.className = 'office-danger';actions.append(secondary);form.append(actions);
    if(application)actions.append(button('删除申请',()=>resolveApplication(record,'delete')));
    if (!application) {
      actions.append(button('权限与运行控制',()=>window.MindPondOfficeCollaboration?.inspectRole?.(record.id)),button('查看删除影响',()=>window.MindPondOfficeCollaboration?.deleteImpact?.('role',record.id)));
      const remove=button('永久删除角色',()=>deleteCharacter(record));remove.className='office-danger';
      actions.append(remove);
    }
    save.disabled=requiresNewChat;
    dialog.showModal();(requiresNewChat?secondary:initialFocus).focus();
  }
  el('officeRoleConnectionClose').onclick=()=>{if(el('officeRoleConnection').dataset.saving!=='true')el('officeRoleConnection').close();};
  el('officeRoleConnection').addEventListener('close',()=>{roleConnectionGeneration++;});
  el('officeRoleConnection').addEventListener('cancel',e=>{if(el('officeRoleConnection').dataset.saving==='true')e.preventDefault();});
  function setExpanded(id) {
    if (state.expanded === id) id = null;
    const wasExpanded = state.expanded;
    if (state.expanded) {el(state.expanded).classList.remove('is-expanded');el(state.expanded).setAttribute('role','tabpanel');el(state.expanded).removeAttribute('aria-modal');}
    if (!state.expanded && id) state.previousOverflow = document.body.style.overflow;
    state.expanded = id;
    document.body.style.overflow = id ? 'hidden' : state.previousOverflow ?? '';
    if (id) {el(id).setAttribute('role', 'dialog');el(id).setAttribute('aria-modal', 'true');el(id).classList.add('is-expanded');el(id).querySelector('input,button')?.focus();}
    else if (wasExpanded) el('officeSceneExpand').focus();
    el('officeSceneExpand').textContent = id === 'officeCanvas' ? '收起场景' : '展开场景';
    el('officeSceneExpand').title=el('officeSceneExpand').textContent;
    el('officeSceneExpand').setAttribute('aria-expanded', String(id === 'officeCanvas'));
    if (state.scene.autoFit) requestAnimationFrame(()=>fitScene());
  }
  const meetingLocations=make('div');meetingLocations.className='office-meeting-locations';meetingLocations.hidden=true;el('officeCanvas').querySelector('.office-canvas-tools').after(meetingLocations);
  const meetingScene=new window.MindPondOfficeMeetings.Meetings(scenePlayer,{
    navigation:meetingLocations,
    focusArea:zone=>{state.scene.zone=zone;fitScene();},
    openDiscussion:id=>void window.MindPondOfficeResources?.openDiscussion?.(id)
  });
  function layoutScene(count) {
    const viewport=el('officeStage');
    const desks=el('officeDesks'),world=el('officeScene');
    const rowHeight=Math.max(420,...[...desks.querySelectorAll('.office-desk')].map(n=>n.offsetHeight));
    let cols=1,best=0;
    for(let candidate=1;candidate<=Math.min(count||1,7);candidate++){
      const score=Math.min((Math.max(viewport.clientWidth,300)-40)/(candidate*312+100),(Math.max(viewport.clientHeight,260)-40)/(Math.ceil((count||1)/candidate)*(rowHeight+62)+195));
      if(score>best){best=score;cols=candidate;}
    }
    const columns=`repeat(${cols}, 280px)`;
    if(el('officeDesks').style.gridTemplateColumns!==columns)scenePlayer.stop();
    desks.style.gridTemplateColumns = columns;
    const meetings=state.office?.facilities?.meetings??[];
    world.style.width = meetingScene.width(cols * 312 + 100,meetings) + 'px';
    if(!replayController.active&&state.office)meetingScene.sync(state.office.office.id,meetings);
    scenePlayer.startIdle();
  }
  function applyScene() {
    const {x, y, scale} = state.scene;
    const { zone, autoFit }=state.scene;
    meetingScene.select(zone,autoFit);
    el('officeSceneFit').setAttribute('aria-pressed',String(autoFit && zone==='all'));
    el('officeScene').style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    el('officeScene').classList.toggle('compact-mail',scale<.8);
    el('officeScene').style.setProperty('--seat-label-size', Math.min(46, Math.max(19, 12/scale))+'px');
    el('officeSceneZoomValue').textContent = Math.round(scale * 100) + '%';
    el('officeSceneZoomOut').disabled = scale <= .1;
    el('officeSceneZoomIn').disabled = scale >= 2;
  }
  function fitScene() {
    const viewport=el('officeStage'), world=el('officeScene');
    if(!viewport.clientWidth||!viewport.clientHeight||!world.offsetWidth||!world.offsetHeight)return;
    const w=viewport.clientWidth, h=viewport.clientHeight;
    let bounds=null;
    if (!meetingScene.replay && !scenePlayer.list) {
      // On entry only, make a single live discussion readable. Never move the user's
      // camera when messages arrive or a new meeting opens.
      if(!state.scene.zone){
        const meetings=state.office?.facilities?.meetings??[];
        const only=meetings.length===1 ? {roomId:meetings[0].id} : null;
        // On a cold open the room may still be hidden during the first render.
        // Wait for the first measured layout before committing the initial camera.
        if(only&&!meetingScene.bounds(only))return;
        state.scene.zone=only && Math.min(w/world.offsetWidth,h/world.offsetHeight)<.42 ? only : 'all';
      }
      bounds=meetingScene.bounds(state.scene.zone);
      if(!bounds)state.scene.zone='all';
    }
    const {left,top,right,bottom}=bounds??{left:0,top:0,right:world.offsetWidth,bottom:world.offsetHeight};
    const inset=bounds?12:24;
    const scale=Math.max(.1,Math.min(1.25,(w-inset)/(right-left),(h-inset)/(bottom-top)));
    Object.assign(state.scene,{scale,x:(w-(right+left)*scale)/2,y:(h-(bottom+top)*scale)/2,autoFit:true});
    applyScene();
  }
  function fitAll(){state.scene.zone='all';fitScene();}
  function zoomScene(scale, point) {
    const viewport = el('officeStage');
    const cx = point?.x ?? viewport.clientWidth / 2, cy = point?.y ?? viewport.clientHeight / 2;
    const next = Math.max(.1, Math.min(2, scale)), ratio = next / state.scene.scale;
    Object.assign(state.scene, {x: cx - (cx - state.scene.x) * ratio, y: cy - (cy - state.scene.y) * ratio, scale: next, autoFit: false});
    applyScene();
  }
  // A destination survives login, including links opened directly under a proxy prefix.
  function showAppView(id, updateHash = true) {
    if (window.MindPondWorkspace.routes.get(id)?.surface !== 'office') id='officeRooms';
    if(updateHash && location.hash!=='#'+id)history.pushState(null,'','#'+id);
    if(!state.logged) id='officeSetup';
    if(state.expanded)setExpanded(null);
    state.appView=id;
    window.MindPondWorkspace.activate(id);
    el('officeToggleRoomList').hidden=id!=='officeRooms'||!(state.office||state.data?.offices.length);
    if(id==='officeInsights')window.MindPondInsights?.mount(api,{
      officeName:id=>state.data?.offices?.find(o=>o.id===id)?.title,
      openRecording:()=>{showAppView('officeSetup');document.querySelector('[aria-controls="officeRecording"]')?.click();}
    });
    if(id==='officeOperations')void window.MindPondOfficeOperations?.refresh();
    for(const panel of document.querySelectorAll('[data-app-view]'))panel.hidden=panel.dataset.appView!==id;
    if(id!=='officeRooms'){
      if(state.opening){state.generation++;state.opening=false;}
      replayController.pause();
      scenePlayer.setActive(false);
    } else if(state.office && state.roomTab==='officeCanvas') {
      requestAnimationFrame(()=>{scenePlayer.setActive(state.appView==='officeRooms'&&state.roomTab==='officeCanvas');layoutScene(el('officeDesks').children.length);if(state.scene.autoFit)fitScene();});
    } else if(!state.office && !state.opening && state.data?.offices.length) {
      const last=lastRoom();
      // The full selector directory includes rooms outside the first page of cards.
      const known=(state.data.choices?.offices??state.data.offices).find(o=>o.id===last?.room);
      const room=known ?? state.data.offices.find(o=>o.state==='active') ?? state.data.offices[0];
      void run(()=>openOffice(room.id,known ? last.tab : undefined));
    }
    el('officeWorkspaceEmpty').hidden=Boolean(state.office || state.opening);
  }
  // Tab-local navigation only. Never store a title, message, draft or permission.
  function roomKey() {
    const instance=state.data?.settings?.instanceId;
    return instance && 'mindpond:room:'+location.pathname+':'+instance;
  }
  function lastRoom() {
    const key=roomKey();
    if(!key)return;
    try {return JSON.parse(sessionStorage.getItem(key));} catch {return;}
  }
  function rememberRoom(tab) {
    const key=roomKey();
    if(!key)return;
    try {
      if(!tab)sessionStorage.removeItem(key);
      else if(state.logged && state.office)sessionStorage.setItem(key,JSON.stringify({room:state.office.office.id,tab}));
    } catch {} // The workspace also works with browser storage disabled.
  }
  function setRoomTab(id, focus = false) {
    const tabs=[...document.querySelectorAll('[data-room-tab]')];
    if(!tabs.some(tab=>!tab.hidden&&tab.dataset.roomTab===id))return;
    if(state.roomTab!==id)el('officeApp').scrollTop=0;
    state.roomTab=id;
    rememberRoom(id);
    for(const tab of tabs){
      const selected=tab.dataset.roomTab===id;
      tab.setAttribute('aria-selected',String(selected));
      tab.tabIndex=selected?0:-1;
      if(selected&&focus)tab.focus();
    }
    for(const panel of document.querySelectorAll('[data-room-panel]'))panel.hidden=panel.id!==id;
    window.MindPondWorkspace.syncHelp();
    if(id!=='officeCanvas'){
      if(state.expanded)setExpanded(null);
      replayController.pause();scenePlayer.setActive(false);
      if(id==='officeMessagePanel'&&state.office)void run(()=>loadMail());
    }
    if(id==='officeGuidedTasks'||id==='officeTaskDashboard')void window.MindPondOfficeGuidedTasks?.refresh?.();
    if(id==='officeCanvas')requestAnimationFrame(()=>{
      scenePlayer.setActive(state.appView==='officeRooms'&&state.roomTab==='officeCanvas');
      layoutScene(el('officeDesks').children.length);
      if(state.scene.autoFit)fitScene();
    });
  }
  function syncAppRoute(){showAppView(location.hash.slice(1)||'officeRooms',false);}
  function showRoomPicker(){
    const picker=el('officeRoomPicker');
    if(!picker.open)picker.showModal();
    el('officeRoomSearch').select();
  }
  window.addEventListener('mindpond:navigate', e=>showAppView(e.detail));
  window.addEventListener('hashchange',syncAppRoute);
  el('officeToggleRoomList').onclick=showRoomPicker;
  el('officeEmptyChoose').onclick=showRoomPicker;
  el('officePickerClose').onclick=()=>el('officeRoomPicker').close();
  el('officeSettingsTabs').addEventListener('click',event=>{
    const selected=event.target.closest('button');if(!selected)return;
    for(const tab of event.currentTarget.querySelectorAll('button')){
      tab.setAttribute('aria-pressed',String(selected===tab));
      el(tab.getAttribute('aria-controls')).hidden=selected!==tab;
    }
  });
  const moreTools=el('officeMoreTools');
  moreTools.onclick=()=>moreTools.setAttribute('aria-expanded',String(moreTools.getAttribute('aria-expanded')!=='true'));
  el('roomTabs').addEventListener('click',event=>{
    const tab=event.target.closest('[data-room-tab]');if(!tab)return;
    // Resource and evidence tabs load their own detail views on activation.
    if(!tab.onclick)setRoomTab(tab.dataset.roomTab);
    moreTools.setAttribute('aria-expanded','false');
  });
  el('roomTabs').addEventListener('keydown',event=>{
    const tab=event.target.closest('[data-room-tab]');if(!tab||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    const tabs=[...event.currentTarget.querySelectorAll('[data-room-tab]')].filter(tab=>!tab.hidden),index=tabs.indexOf(tab);
    const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
    event.preventDefault();
    tabs[next].click();
    tabs[next].focus();
  });
  const roomActions=document.querySelector('.office-room-actions');
  const displayOptions=document.querySelector('.office-display-options');
  document.addEventListener('click',e=>{
    if(displayOptions.open&&(!displayOptions.contains(e.target)||e.target.closest('button')))displayOptions.open=false;
    if(roomActions.open&&(!roomActions.contains(e.target)||e.target.closest('button')))roomActions.open=false;
  });
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||document.querySelector('dialog[open]'))return;
    if(displayOptions.open){displayOptions.open=false;displayOptions.querySelector('summary').focus();e.preventDefault();}
    if(roomActions.open){roomActions.open=false;roomActions.querySelector('summary').focus();}
    if(moreTools.getAttribute('aria-expanded')==='true'){moreTools.setAttribute('aria-expanded','false');moreTools.focus();}
  });
  el('officeReplayOpen').onclick=()=>{moreTools.setAttribute('aria-expanded','false');setRoomTab('officeCanvas');el('officeReplay').open=true;el('officeReplay').scrollIntoView({block:'nearest'});};
  const roomEditor=el('officeRoomEditor'),roomForm=el('officeRoomForm');
  let roomDraft='',roomSaving=false;
  function roomValues(){return JSON.stringify([...new FormData(roomForm)]);}
  function showRoomEditor(officeData){
    if(roomEditor.open||roomSaving)return;
    if(!state.logged){showAppView('officeSetup');el('officeLogin').elements.operatorKey.focus();return;}
    const office=officeData?.office;
    state.editing=office?{id:office.id,revision:office.revision,state:office.state,empty:!officeData.seats.length}:null;
    roomForm.reset();
    el('officeSeatRows').replaceChildren();
    el('officeRoomEditorTitle').textContent=office?'编辑办公室与参与者':'新建办公室';
    if(office){
      roomForm.elements.projectId.value=office.projectId??'';
      roomForm.elements.title.value=office.title;
      roomForm.elements.goal.value=office.goal;
      for(const seat of officeData.seats.filter(s=>s.enabled))addSeat(seat);
      document.querySelector('.office-room-actions').open=false;
    }
    refreshSeatChoices();
    roomDraft=roomValues();
    roomEditor.showModal();
    roomForm.elements.title.focus();
  }
  function closeRoomEditor(){
    state.editing=null;
    roomEditor.close();
    roomForm.reset();
    el('officeSeatRows').replaceChildren();
  }
  async function cancelRoomEditor(){
    if(roomSaving)return;
    if(roomValues()!==roomDraft && !(await confirmAction('未保存的名字、介绍和参与者修改会丢失。确定退出编辑？')))return;
    closeRoomEditor();
  }
  el('officeCreateButton').onclick=()=>{el('officeRoomPicker').close();showRoomEditor();};
  el('officeEmptyCreate').onclick=()=>showRoomEditor();
  el('officeStartConnect').onclick=()=>{
    showAppView('officeAgents');
    if(!agentChoices().length){
      el('officeAddAgent').open=true;
      el('officeAgentForm').elements.namedItem('name').focus();
    }
  };
  el('officeCopyPhrase').onclick=()=>run(async()=>{
    const phrase=el('officeRolePhrase');
    try{
      await navigator.clipboard.writeText(phrase.textContent);
      notice('已复制申请用语。请粘贴到已连接的聊天中。');
    }catch{
      const range=document.createRange();range.selectNodeContents(phrase);
      const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
      notice('已选中申请用语，请手动复制。');
    }
  },el('officeCopyPhrase'));
  el('officeCheckRequest').onclick=()=>{
    const tab=el('officeRoleViews').querySelector('[data-role-view=applications]');
    tab.click();tab.focus();
  };
  function showRoleStart(){
    showAppView('officeCharacters');
    const target=pendingRoles()?'applications':'main';
    const tab=el('officeRoleViews').querySelector('[data-role-view='+target+']');
    tab.click();tab.focus();
  }
  el('officeEmptyRole').onclick=event=>{
    if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    showRoleStart();
  };
  el('officeInviteMembers').onclick=()=>{
    if(!state.office)return;
    if(!seatChoices().some(choice=>!choice.disabled))return showRoleStart();
    showRoomEditor(state.office);
    el('officeAddSeat').click();
  };
  el('officeRoomEditorClose').onclick=cancelRoomEditor;
  el('officeCancelEdit').onclick=cancelRoomEditor;
  roomEditor.addEventListener('cancel',event=>{event.preventDefault();void cancelRoomEditor();});
  el('officeRoomSearch').addEventListener('input', e => {state.roomQuery = e.target.value;renderRoomChoices();});
  el('officeRoleSearch').addEventListener('input', e => {state.roleQuery = e.target.value;renderRoleDirectory();});
  el('officeRoleFilter').addEventListener('change', e => {state.roleFilter = e.target.value;renderRoleDirectory();});
  el('officeRoleViews').addEventListener('click',event=>{
    const tab=event.target.closest('[data-role-view]');if(!tab||state.roleView===tab.dataset.roleView)return;
    state.roleView=tab.dataset.roleView;state.roleFilter='all';el('officeRoleFilter').value='all';renderRoleDirectory();
  });
  el('officeRoleInspectorClose').onclick = () => closeRoleInspector();
  el('officeRoleInspector').addEventListener('cancel', e => {e.preventDefault();void closeRoleInspector();});
  el('officeSceneExpand').onclick = () => setExpanded('officeCanvas');
  function replayName(key){return replayController.meta?.participants.find(p=>p.key===key)?.name??(key==='system'?'用户':key?.replace(/^(role|seat):/,'')??'用户');}
  function prepareReplayParticipants(participants){
    const desks=el('officeDesks');
    for(const p of participants){let node=[...desks.children].find(n=>(p.roleId&&n.dataset.role===p.roleId)||(p.seatId&&n.dataset.seat===p.seatId));
      if(!node){node=button('',()=>showDetail('历史参与者',{name:p.name,roleId:p.roleId,seatId:p.seatId,historical:true}));node.className='office-desk replay-ghost';node.dataset.seat=p.seatId??p.key;node.dataset.role=p.roleId??'';const person=make('span');person.className='office-person unknown';const caption=make('span');caption.className='office-desk-caption';caption.append(make('strong',p.name),make('small','历史参与者 · 当前不在此工位'));node.append(window.MindPondOfficeScene.props(person),caption);desks.append(node);}
      node.dataset.replayKey=p.key;
    }
    layoutScene(desks.querySelectorAll('.office-desk').length);if(state.scene.autoFit)requestAnimationFrame(()=>fitScene());
  }
  function revealReplay(player){
    if(!player.active||state.appView!=='officeRooms'||state.roomTab!=='officeCanvas')return;
    el('officeReplay').open=false;
    el('officeReplay').scrollIntoView({block:'start',behavior:'instant'});
  }
  const replayController=new window.MindPondOfficeReplay.Player({scene:scenePlayer,fetchPage:args=>api('replay',args),prepare:prepareReplayParticipants,restore:()=>{window.MindPondOfficeCollaboration?.restoreLayout?.();if(state.office){state.deskSnapshot=null;renderOffice();}},view:{
    change(player){
      el('officeReplay').classList.toggle('is-active',player.active);el('officeReplayTransport').hidden=!player.active&&!player.loading;el('officeScenePreview').disabled=player.active||player.loading;el('officeActionPreview').disabled=player.active||player.loading;
      el('officeReplayPlay').disabled=!player.active||player.loading||player.playing;el('officeReplayPlay').textContent=player.paused?'继续':player.completed?'重新播放':'播放';
      el('officeReplayPause').disabled=!player.playing;el('officeReplayLoad').disabled=player.loading;el('officeReplayLive').disabled=!player.active&&!player.loading;
      el('officeReplayPrevious').disabled=!player.active||player.index===0||player.loading;el('officeReplayNext').disabled=!player.active||player.index>=player.events.length-1||player.loading;
      el('officeReplaySeek').disabled=!player.active||player.loading;
      if(player.loading)el('officeReplayProgress').textContent='正在读取历史事件…';
      else if(player.active)el('officeReplayProgress').textContent=`历史回放 · ${player.index+1} / ${player.events.length} · ${player.completed?'播放完毕':player.playing?'播放中':player.paused?'已暂停':'已就绪'} · ${player.speed}×`;
      else {el('officeReplayProgress').textContent='实时观察中，选择区间后载入回放。';el('officeReplayCurrent').hidden=true;el('officeReplayEvents').replaceChildren();if(!player.events.length){el('officeReplayRoles').replaceChildren(make('p','载入区间后，可分别设置参与角色的时长。'));}}
    },
    loading(done,total){el('officeReplayProgress').textContent=`正在读取历史事件：${done} / ${total}`;},
    loaded(meta,player){
      requestAnimationFrame(()=>{
        if(player.meta!==meta || !player.active || player.loading || state.appView!=='officeRooms'||state.roomTab!=='officeCanvas')return;
        revealReplay(player);
        el('officeReplayPlay').focus({preventScroll:true});
      });
      window.MindPondOfficeCollaboration?.renderParallel?.(player);
      el('officeReplayFrom').value=String(meta.fromSeq);el('officeReplayTo').value=String(meta.toSeq);
      el('officeReplayBounds').textContent=(meta.threadId?'仅此对话':'所选区间')+` · ${meta.count} 个事件 · #${meta.fromSeq} 至 #${meta.toSeq}`;
      const rows=el('officeReplayRoles');rows.replaceChildren();
      for(const p of [...meta.participants,{key:'system',name:'用户 / 系统事件'}]){const label=make('label',p.name+' · 每件事（秒）'),input=make('input');input.type='number';input.min='.5';input.max='60';input.step='.5';input.value=player.durations.has(p.key)?String(player.durations.get(p.key)):'';input.placeholder=String(player.defaultSeconds)+'（默认）';input.setAttribute('aria-label',p.name+'每件事展示秒数');input.onchange=()=>{if(input.value===''){player.durations.delete(p.key);}else if(input.reportValidity())player.setDuration(p.key,input.valueAsNumber);};label.append(input);rows.append(label);}
      el('officeReplaySeek').max=String(player.events.length-1);el('officeReplaySeek').value='0';
    },
    select(event,index,total,player){
      window.MindPondOfficeCollaboration?.applyReplayLayout?.(player.meta,event.layoutId);
      el('officeReplayNow').textContent=`#${event.seq} · ${replayName(event.actorKey)} · ${eventLabel(event)}`;
      el('officeReplaySeek').value=String(index);const current=el('officeReplayCurrent');current.hidden=false;current.replaceChildren(make('h4',`#${event.seq} · ${replayName(event.actorKey)} · ${eventLabel(event)}`),make('small',new Date(event.ts).toLocaleString()));
      const body=event.body;current.append(typeof body.body==='string'?window.MindPondUI.markdown(body.body):make('p',(event.kind==='guided_task'?body.title:null)??body.result??body.action??body.summary??body.title??(body.materialId?'材料 '+body.materialId:body.itemId?'任务 '+body.itemId:'事件已记录')));
      if(event.kind==='guided_task'&&body.ownerName)current.append(make('p',
        body.previousOwnerName?'负责人 · '+body.previousOwnerName+' → '+body.ownerName:'负责人 · '+body.ownerName));
      if(body.reason)current.append(make('p',body.reason));
      if(body.why)current.append(make('p','原因：'+body.why));if(event.recipientKey)current.append(make('p','发送给：'+replayName(event.recipientKey)));
      current.append(button(event.detailAvailable?'查看完整事件':'查看事件详情',()=>event.detailAvailable?showRecord({eventSeq:event.seq},'事件 #'+event.seq):showDetail('事件 #'+event.seq,event)));
      for(const n of el('officeDesks').children)n.classList.toggle('replay-selected',n.dataset.replayKey===event.actorKey);
      const list=el('officeReplayEvents');list.replaceChildren();for(let i=Math.max(0,index-3);i<Math.min(total,index+5);i++){const e=player.events[i],jump=button(`#${e.seq} · ${replayName(e.actorKey)} · ${eventLabel(e)}`,()=>player.seek(i));jump.setAttribute('aria-current',String(i===index));list.append(jump);}
    },
    progress(progress,player){if(player.playing)el('officeReplayProgress').textContent=`历史回放 · ${player.index+1} / ${player.events.length} · 当前事件 ${Math.round(progress*100)}% · ${player.speed}×`;},
    error(error){notice('回放暂停：'+error.message,true);}
  }});
  scenePlayer.onReplayVisibility=()=>replayController.pause();
  async function refreshReplayIndex(){
    if(!state.office||replayController.active||replayController.loading)return;const room=state.office.office.id,generation=state.generation,version=state.replayIndexVersion=(state.replayIndexVersion??0)+1;
    const meta=await api('replay',{action:'index',officeId:room});if(version!==state.replayIndexVersion||generation!==state.generation||state.office?.office.id!==room)return;
    el('officeReplayBounds').textContent=meta.totalEvents?`共 ${meta.totalEvents} 个事件 · #${meta.firstSeq} 至 #${meta.lastSeq}`:'这间办公室还没有事件。';
    for(const id of ['officeReplayFrom','officeReplayTo']){el(id).min=String(meta.firstSeq??1);el(id).max=String(meta.lastSeq??1);}
    if(state.replayIndexRoom!==room){el('officeReplayFrom').value=meta.firstSeq??'';el('officeReplayTo').value=meta.lastSeq??'';state.replayIndexRoom=room;}
  }
  async function setReplayBoundary(which,seq){
    const generation=state.generation;
    if(state.replayIndexRoom!==state.office?.office.id)await refreshReplayIndex();
    if(generation!==state.generation||!state.logged)return;
    setRoomTab('officeCanvas');
    el(which==='from'?'officeReplayFrom':'officeReplayTo').value=String(seq);
    el('officeReplay').open=true;el('officeReplay').scrollIntoView({block:'start'});
  }
  el('officeReplay').addEventListener('toggle',()=>{if(el('officeReplay').open)void run(refreshReplayIndex);});
  el('officeReplayRange').onsubmit=event=>{event.preventDefault();void run(async()=>{if(!state.office)return;await replayController.load(state.office.office.id,el('officeReplayFrom').valueAsNumber,el('officeReplayTo').valueAsNumber,undefined,window.MindPondOfficeCollaboration?.replayFilters?.()??{});});};
  el('officeReplayPlay').onclick=()=>{replayController.play();revealReplay(replayController);};el('officeReplayPause').onclick=()=>replayController.pause();
  el('officeReplayPrevious').onclick=()=>replayController.seek(replayController.index-1);el('officeReplayNext').onclick=()=>replayController.seek(replayController.index+1);
  el('officeReplayInspect').onclick=()=>{const e=replayController.events[replayController.index];if(e)void run(()=>e.detailAvailable?showRecord({eventSeq:e.seq},'事件 #'+e.seq):showDetail('事件 #'+e.seq,e));};
  el('officeReplaySeek').oninput=()=>replayController.seek(Number(el('officeReplaySeek').value));
  el('officeReplayLive').onclick=()=>{replayController.close();el('officeReplayCurrent').hidden=true;el('officeReplayEvents').replaceChildren();void run(()=>updateOffice());};
  el('officeReplayDuration').onchange=()=>{if(el('officeReplayDuration').reportValidity()){replayController.setDuration(null,el('officeReplayDuration').valueAsNumber);for(const input of el('officeReplayRoles').querySelectorAll('input'))input.placeholder=String(replayController.defaultSeconds)+'（默认）';}};
  el('officeReplaySpeed').onchange=()=>{replayController.setSpeed(Number(el('officeReplaySpeed').value));replayController.view.change(replayController);};
  el('officeScenePreview').onclick = () => scenePlayer.demo(el('officeActionPreview').value);
  el('officeSceneMotion').onclick = () => {const on=!scenePlayer.motion;scenePlayer.setMotion(on);el('officeSceneMotion').setAttribute('aria-pressed',String(!on));el('officeSceneMotion').textContent=on?'暂停动态':'开启动效';};
  el('officeSceneList').onclick = () => {const list=el('officeCanvas').classList.toggle('is-list');el('officeSceneList').setAttribute('aria-pressed',String(list));el('officeSceneList').textContent=list?'场景视图':'列表视图';scenePlayer.list=list;scenePlayer.stop();if(!list)requestAnimationFrame(()=>{layoutScene(el('officeDesks').querySelectorAll('.office-desk').length);fitScene();scenePlayer.startIdle();});};
  el('officeSceneFit').onclick = fitAll;
  el('officeSceneZoomOut').onclick = () => zoomScene(state.scene.scale / 1.2);
  el('officeSceneZoomIn').onclick = () => zoomScene(state.scene.scale * 1.2);
  el('officeSceneReset').onclick = () => {Object.assign(state.scene, {scale: 1, x: 20, y: 20, autoFit: false});applyScene();};
  const stage = el('officeStage'), pointers = new Map();
  let gesture;
  const midpoint = () => {const p = [...pointers.values()];return {x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2, distance: Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y)};};
  stage.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button')) return;
    stage.setPointerCapture(e.pointerId);pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
    if (pointers.size === 2) gesture = midpoint();
    stage.classList.add('is-dragging');
  });
  stage.addEventListener('pointermove', e => {
    const previous = pointers.get(e.pointerId);if (!previous) return;
    pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
    if (pointers.size === 2) {
      const next = midpoint(), rect = stage.getBoundingClientRect();
      if (gesture?.distance > 0) zoomScene(state.scene.scale * next.distance / gesture.distance, {x: gesture.x - rect.left, y: gesture.y - rect.top});
      if (gesture) {state.scene.x += next.x - gesture.x;state.scene.y += next.y - gesture.y;}
      gesture = next;
    } else {state.scene.x += e.clientX - previous.x;state.scene.y += e.clientY - previous.y;}
    state.scene.autoFit = false;applyScene();
  });
  const releasePointer = e => {pointers.delete(e.pointerId);gesture = null;if (!pointers.size) stage.classList.remove('is-dragging');};
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(name, releasePointer);
  stage.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();const rect = stage.getBoundingClientRect();zoomScene(state.scene.scale * Math.exp(-e.deltaY * .008), {x: e.clientX - rect.left, y: e.clientY - rect.top});
  }, {passive: false});
  stage.addEventListener('keydown', e => {
    if (e.target !== stage) return;
    if (e.key === '0') fitAll();
    else if (e.key === '+' || e.key === '=') zoomScene(state.scene.scale * 1.2);
    else if (e.key === '-') zoomScene(state.scene.scale / 1.2);
    else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      state.scene.x += e.key === 'ArrowLeft' ? 30 : e.key === 'ArrowRight' ? -30 : 0;
      state.scene.y += e.key === 'ArrowUp' ? 30 : e.key === 'ArrowDown' ? -30 : 0;
      state.scene.autoFit = false;applyScene();
    } else return;
    e.preventDefault();
  });
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || !state.expanded || el('officeRoleInspector').open || el('officeDetailDialog').open || el('officeConfirm').open) return;
    if (e.key === 'Escape') {setExpanded(null);return;}
    if (e.key === 'Tab') {
      const focusable = [...el(state.expanded).querySelectorAll('button:not(:disabled),input,select,[tabindex="0"]')].filter(n => n.getClientRects().length);
      const first = focusable[0], last = focusable.at(-1);
      if (e.shiftKey && document.activeElement === first) {e.preventDefault();last?.focus();}
      else if (!e.shiftKey && document.activeElement === last) {e.preventDefault();first?.focus();}
    }
  });
  window.addEventListener('beforeunload', e => {if (state.roleDraft?.dirty || state.containerDirty || window.MindPondOfficeRules?.hasDraft?.() || window.MindPondOfficeResources?.hasDraft?.() || window.MindPondOfficeGuidedTasks?.hasDraft?.()) {e.preventDefault();e.returnValue = '';}});
  new ResizeObserver(() => {if (state.scene.autoFit) requestAnimationFrame(()=>{if(!replayController.active)layoutScene(el('officeDesks').querySelectorAll('.office-desk').length);fitScene();});}).observe(stage);
  function renderProjects() {
    const members = el('officeProjectMembers'),
      selected = [...members.selectedOptions].map((o) => o.value);
    members.replaceChildren();
    for (const a of agentChoices()) {
      const option = make('option', a.name);
      option.value = a.id;
      option.selected = selected.includes(a.id);
      members.append(option);
    }
    const pick = el('officeProjectSelect'),
      old = pick.value;
    pick.replaceChildren();
    const none = make('option', '独立办公室');
    none.value = '';
    pick.append(none);
    const box = el('officeProjectList');
    box.replaceChildren();
    for(const p of state.data.choices?.projects??state.data.projects??[]){if(p.enabled){const option=make('option',p.title);option.value=p.id;pick.append(option);}}
    for (const p of state.data.projects ?? []) {
      const n = make('article');
      n.className = 'office-item';
      n.append(
        make('strong', p.title + ' · ' + (p.enabled ? '已启用' : '已停用')),
        make(
          'p',
          p.members.map((id) => agentChoices().find((a) => a.id === id)?.name ?? id).join(' / ')
        ),
        button('修改成员', () => {
          state.editingProject = p;
          el('officeAddProject').open=true;
          el('officeProjectForm').elements.title.focus();
          el('officeProjectForm').elements.title.value = p.title;
          for (const option of members.options) option.selected = p.members.includes(option.value);
        }),
        button(p.enabled ? '停用项目' : '启用项目', async () => {
          await api('project', {
            id: p.id,
            title: p.title,
            members: p.members,
            enabled: !p.enabled,
            expectedRevision: p.revision
          });
          await refresh();
        })
      );
      box.append(n);
    }
    if(!box.children.length)box.append(make('p','暂无项目。需要在多间办公室复用成员授权时，再创建项目。'));
    directoryFooter(box,'projects',state.data.directory?.projects,'项目');
    if ([...pick.options].some((o) => o.value === old)) pick.value = old;
  }
  function addSeat(data) {
    const row = make('div');
    row.className = 'office-seat-row';
    row.dataset.id = data?.id ?? 'seat-' + uuid();
    const agent = make('select');
    agent.name = 'roleId';agent.required=true;agent.append(new Option('请选择角色',''));
    for (const a of seatChoices()) {
      const option = make('option', a.name);
      option.value = a.value;option.disabled=!!a.disabled;
      agent.append(option);
    }
    if (data) {
      const mapped=state.data.characters?.mappings.find(m=>m.seat_id===data.id);
      agent.value=mapped?.role_id??'';
    }
    agent.onchange=refreshSeatChoices;
    const name = input(data?.label ?? '', '留空使用角色名');
    name.name = 'label';
    name.required = false;
    name.maxLength = 120;
    const role = input(data?.role==='member'?'':data?.role??'','例如：核对证据');role.name='role';role.maxLength=80;
    row.append(
      label('参与角色', agent),
      label('办公室称呼（可选）', name),
      label('职责（可选）',role),
      button('移除', () => {row.remove();refreshSeatChoices();})
    );
    el('officeSeatRows').append(row);
  }
  async function openOffice(id, resumeTab) {
    if ((state.containerDirty||window.MindPondOfficeRules?.hasDraft?.()||window.MindPondOfficeResources?.hasDraft?.()||window.MindPondOfficeGuidedTasks?.hasDraft?.()) && !(await confirmAction('有尚未保存的内容，仍要切换办公室？'))) return;
    state.containerDirty = false;
    replayController.close();state.replayIndexRoom=null;
    const generation = ++state.generation;
    state.opening = true;
    state.loading = false;
    let first;
    try { first = await api('view', { officeId: id }); }
    finally {
      if (generation === state.generation) {
        state.opening = false;
        if(!state.office&&!first)el('officeWorkspaceEmpty').hidden=false;
      }
    }
    if (generation !== state.generation || !state.logged) return;
    el('officeRoomPicker').close();
    el('officeMessageSearch').reset();
    scenePlayer.reset();
    state.office = first;state.mail=null;state.mailGeneration++;
    state.scene.autoFit = true;
    state.scene.zone = null;
    state.itemsCursor = first.nextItemsAfterId;
    state.materialsCursor = first.nextMaterialsAfterId;
    state.itemsPaged = false;
    state.materialsPaged = false;
    state.events = first.events;
    state.cursor = first.nextCursor;
    await closeOfficeDetail(true);
    renderOffice();
    el('officeView').hidden = false;
    el('officeApp').scrollTop = 0;
    el('officeWorkspaceEmpty').hidden=true;
    showAppView('officeRooms');
    // Use the tab's normal activation path, including lazy reads of discussions and scripts.
    const tab=resumeTab && [...document.querySelectorAll('[data-room-tab]')].find(
      t=>t.dataset.roomTab===resumeTab && !t.hidden && !t.disabled
    );
    if(tab)tab.click();
    else setRoomTab('officeCanvas');
    renderRoomChoices();
    requestAnimationFrame(()=>fitScene());
  }
  function seatName(id) {
    return state.office?.seats.find((s) => s.id === id)?.label ?? roleChoices().find(r=>r.id===id)?.name ?? id ?? '用户';
  }
  function fileCondition(seat) {
    const observation = state.office?.access?.find((a) => a.seatId === seat.id);
    if (!observation || Date.now() - observation.observedAt > 86400000) return undefined;
    return observation.report;
  }
  function characterForSeat(seat) {
    const mapping=state.data?.characters?.mappings.find(m=>m.seat_id===seat.id);
    return roleChoices().find(r=>r.id===mapping?.role_id);
  }
  let detailRevision=0;
  function beginDetailRead() {
    const version=++detailRevision;
    const {appView,roomTab,generation,authEpoch}=state;
    return ()=>version===detailRevision && state.logged && generation===state.generation &&
      authEpoch===state.authEpoch && appView===state.appView && roomTab===state.roomTab;
  }
  function openOfficeDetail(title) {
    detailRevision++;
    el('officeDetailTitle').textContent=title;
    const dialog = el('officeDetailDialog');
    el('officeDetail').hidden = false;el('officeDetailStatus').hidden = true;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop=0;
    return el('officeDetail');
  }
  el('officeReplyWaitRoles').onclick=()=>run(async()=>{
    const officeId=state.office?.office.id,generation=state.generation,epoch=state.authEpoch;
    if(!officeId||!await closeOfficeDetail())return;
    if(generation!==state.generation||epoch!==state.authEpoch||!state.logged)return;
    const container=document.createElement('section');
    openOfficeDetail('等待回复').replaceChildren(container);
    await window.MindPondOfficeReplyWait.mountRoles({container,api,officeId,
      current:()=>state.logged&&epoch===state.authEpoch&&generation===state.generation&&container.isConnected&&el('officeDetailDialog').open});
  });
  async function closeOfficeDetail(force = false) {
    if (!force && state.detailSaving) return false;
    if (!force && state.containerDirty && !(await confirmAction('放弃尚未保存的容器修改？'))) return false;
    detailRevision++;
    state.containerDirty = false;el('officeDetailDialog').close();el('officeDetail').hidden = true;
    return true;
  }
  el('officeDetailClose').onclick = () => closeOfficeDetail();
  el('officeDetailDialog').addEventListener('cancel', e => {e.preventDefault();void closeOfficeDetail();});
  async function editContainer(record) {
    if (state.containerDirty && !(await confirmAction('放弃尚未保存的容器修改？'))) return;
    state.containerDirty = false;
    const room=state.office.office.id, box=openOfficeDetail('自定义容器');box.replaceChildren();
    const title=input(record.title??'', '容器名字'), content=make('textarea'), format=make('select');
    title.maxLength=200;content.rows=12;content.maxLength=65536;
    for(const [value,name] of [['text','文本'],['json','JSON']]){const o=make('option',name);o.value=value;format.append(o);}
    format.value=typeof record.content==='string'?'text':'json';
    content.value=typeof record.content==='string'?record.content:JSON.stringify(record.content??{},null,2);
    content.addEventListener('input', () => {state.containerDirty = true;});
    title.addEventListener('input', () => {state.containerDirty = true;});
    format.addEventListener('change', () => {state.containerDirty = true;});
    let attempt;
    const save=button('保存容器',async()=>{
      if(state.detailSaving)return;
      if(state.office?.office.id!==room)throw Error('办公室已切换，请重新打开容器。');
      const value=format.value==='json'?JSON.parse(content.value):content.value;
      if(!title.value.trim())throw Error('请填写容器名字。');
      const payload={action:'save',officeId:room,id:record.id,title:title.value.trim(),content:value,expectedRevision:record.revision??0};
      const raw=JSON.stringify(payload);if(attempt?.raw!==raw)attempt={raw,key:uuid()};
      state.detailSaving = true;el('officeDetailClose').disabled = true;
      const fields = [title, content, format];fields.forEach(n => n.disabled = true);
      try {
        await api('containers',{...payload,key:attempt.key});state.containerDirty=false;await closeOfficeDetail(true);await updateOffice();notice('容器已保存。');
      } finally {state.detailSaving = false;el('officeDetailClose').disabled = false;fields.forEach(n => n.disabled = false);}
    });
    box.append(label('名字',title),label('内容格式',format),label('内容',content),save);
    if(record.revision)box.append(button('归档容器',async()=>{
      if(state.detailSaving)return;
      if(state.office?.office.id!==room)throw Error('办公室已切换。');
      if(!(await confirmAction('归档这个容器？尚未保存的编辑不会写入，历史内容仍保留。')))return;
      state.detailSaving=true;el('officeDetailClose').disabled=true;
      try{await api('containers',{action:'archive',officeId:room,id:record.id,expectedRevision:record.revision,key:uuid()});await closeOfficeDetail(true);await updateOffice();}
      finally{state.detailSaving=false;el('officeDetailClose').disabled=false;}
    }));
    box.append(button('关闭',()=>closeOfficeDetail()));
    box.scrollIntoView({block:'nearest'});
  }
  async function moreContainers(data) {
    if(!state.office)return;
    const room=state.office.office.id,generation=state.generation;
    const page=await api('containers',{action:'list',officeId:room,afterId:data.nextAfterId});
    if(!state.logged||generation!==state.generation||state.office?.office.id!==room)return;
    const current=state.office.facilities;
    // A container page cannot roll back live meetings, message counts or another page.
    if(current?.revision!==data.revision||current.nextAfterId!==data.nextAfterId)return;
    state.office.facilities={...current,containers:[...current.containers,...page.containers],hasMore:page.hasMore,nextAfterId:page.nextAfterId};
    renderFacilities(state.office.facilities);
  }
  function renderFacilities(data) {
    const counts=data?.counts,summary=el('officeMessageCounts');if(summary)summary.textContent=counts?`办公室共 ${counts.total} 条 · 待处理 ${counts.pending} · 处理中 ${counts.processing} · 已处理 ${counts.archived}`:'消息总数同步中…';
    const signature=JSON.stringify([state.office?.office.id,data?.revision,data?.containers,data?.messages]);
    if(state.renderedFacilities===signature)return;
    state.renderedFacilities=signature;
    const box=el('officeContainers');box.replaceChildren();
    for(const c of data?.containers??[]){const row=make('article');row.className='office-item';row.append(make('strong',c.title),make('p','版本 '+c.revision),button('打开 / 编辑',async()=>{const room=state.office.office.id;const record=await api('containers',{action:'get',officeId:room,id:c.id});if(state.office?.office.id===room)editContainer(record);}));box.append(row);}
    if(!data?.containers?.length)box.append(make('p','这里还没有容器。需要时可以自行添加。'));
    if(data?.hasMore)box.append(button('查看更多容器',()=>moreContainers(data)));
    if(!state.mail || state.mail.room!==state.office.office.id){
      state.mail={room:state.office.office.id,messages:data?.messages??[],hasMore:data?.messagesHasMore??false,nextBeforeSeq:data?.nextBeforeSeq??null,query:'',status:'all',threadId:null};
      renderMail();
    }else if(!state.mail.query&&state.mail.status==='all'&&!state.mail.threadId&&!state.mail.correspondent&&!state.mail.since&&!state.mail.until){
      const known=new Map(state.mail.messages.map(m=>[m.id,m]));
      for(const m of data?.messages??[])known.set(m.id,m);
      const merged=[...known.values()].sort((a,b)=>b.seq-a.seq);
      state.mail.messages=merged.slice(0,200);
      if(merged.length>200){state.mail.hasMore=true;state.mail.nextBeforeSeq=state.mail.messages.at(-1).seq;}renderMail();
    }

  }
  function renderMail(){
    const box=el('officeRoomMessages'),existing=new Map([...box.children].filter(n=>n.dataset.message).map(n=>[n.dataset.message,n])),nodes=[],mail=state.mail;
    for(const m of mail?.messages??[]){
      const previous=existing.get(m.id),version=JSON.stringify(m);
      if(previous&&mailRenderVersions.get(previous)===version){nodes.push(previous);continue;}
      const row=make('details');row.className='office-mail';row.dataset.message=m.id;row.dataset.state=m.state;row.open=previous?.open??false;mailRenderVersions.set(row,version);
      const summary=make('summary'),badge=make('span',mailStates[m.state]??m.state);badge.className='office-mail-state';
      summary.append(badge,make('strong',`${m.senderName} → ${m.recipientName}`),make('small',new Date(m.sentAt).toLocaleString()));
      const snippet=make('span',(m.body??'').replace(/\s+/g,' ').trim().slice(0,160));
      snippet.className='mail-snippet';
      summary.append(snippet);
      row.append(summary,window.MindPondUI.markdown(m.body));
      if(m.bodyTruncated)row.append(make('p','此处为摘要。打开完整消息查看全部正文。'));
      if(m.state==='processing')row.append(button('中止 / 重新安排',()=>window.MindPondOfficeOperations?.recover(m)));
      if(m.result)row.append(make('h4','处理反馈'),window.MindPondUI.markdown(m.result));
      if(m.resultTruncated)row.append(make('p','处理反馈为摘要。打开完整消息查看全部反馈。'));
      row.append(button('打开完整消息',async()=>{const current=beginDetailRead();const r=await api('message',{officeId:state.office.office.id,messageId:m.id});if(current())showDetail('消息 · '+(mailStates[r.message.state]??r.message.state),r.message);}));
      row.append(button('查看相关经验',()=>window.MindPondOfficeCollaboration?.openLearning?.(m.id)));
      row.append(button('查看后续回复',()=>loadMail({threadId:m.id,reset:true})));
      row.append(button('回放这段对话',async()=>{const room=state.office.office.id,generation=state.generation;const meta=await api('replay',{action:'index',officeId:room,threadId:m.id});if(generation!==state.generation||!state.logged)return;setRoomTab('officeCanvas');el('officeReplay').open=true;await replayController.load(room,meta.firstSeq,meta.lastSeq,m.id);}));
      nodes.push(row);
    }
    if(!mail?.messages.length)nodes.push(make('p','没有符合条件的消息。'));
    if(mail?.hasMore)nodes.push(button('加载更早消息',()=>loadMail({more:true})));
    for(let i=0;i<nodes.length;i++)if(box.children[i]!==nodes[i])box.insertBefore(nodes[i],box.children[i]??null);
    while(box.children.length>nodes.length)box.lastElementChild.remove();
    const filters=[];
    if(mail?.query)filters.push('“'+mail.query+'”');
    if(mail?.status && mail.status!=='all')filters.push(mailStates[mail.status]??mail.status);
    if(mail?.correspondent)filters.push('已按人物筛选');
    if(mail?.since||mail?.until)filters.push('已按时间筛选');
    if(mail?.threadId)filters.push('后续回复');
    const count=mail?.messages.length??0;
    el('officeMessageStatus').textContent=filters.length||mail?.hasMore?
      [...filters,'已展示 '+count+' 条',...(mail?.hasMore?['最多保留 200 条']:[])].join(' · '):'';
  }
  async function loadMail({more=false,refresh=false,threadId,reset=false}={}){
    if(!state.office)return;
    const room=state.office.office.id,generation=state.generation,request=++state.mailGeneration;
    const previous=state.mail?.room===room?state.mail:null;
    const query=(more||refresh)&&previous?previous.query:reset?'':el('officeMessageQuery').value.trim(),status=(more||refresh)&&previous?previous.status:reset?'all':el('officeMessageFilter').value;
    const correspondent=(more||refresh)&&previous?previous.correspondent:reset?'':el('officeMessagePerson')?.value??'',since=(more||refresh)&&previous?previous.since:reset?null:el('officeMessageSince')?.value,until=(more||refresh)&&previous?previous.until:reset?null:el('officeMessageUntil')?.value;
    const dates={...(since?{since:typeof since==='number'?since:Date.parse(since)}:{}),...(until?{until:typeof until==='number'?until:Date.parse(until)}:{})};
    if(dates.since&&dates.until&&dates.since>dates.until)throw Error('开始时间不能晚于结束时间');
    const thread=threadId===undefined?((more||refresh)?previous?.threadId:null):threadId;
    state.mailLoading=true;
    try{
    const page=await api('messages',{officeId:room,state:status,...(refresh&&previous?{knownIds:previous.messages.map(m=>m.id)}:{}),...dates,...(correspondent?{correspondent}:{}),...(query?{query}:{}),...(thread?{threadId:thread}:{}),...(more&&previous?.nextBeforeSeq?{beforeSeq:previous.nextBeforeSeq}:{})});
    if(generation!==state.generation||request!==state.mailGeneration||!state.logged)return;
    let messages=more?[...previous.messages,...page.messages].slice(-200):page.messages;
    if(refresh&&previous){const updates=new Map(page.knownMessages.map(m=>[m.id,m]));const retained=previous.messages.filter(m=>updates.get(m.id)?.matches).map(m=>({...m,...updates.get(m.id)}));const merged=new Map(retained.map(m=>[m.id,m]));for(const m of page.messages)merged.set(m.id,m);messages=[...merged.values()].sort((a,b)=>b.seq-a.seq).slice(0,200);}
    state.mail={room,query,status,...dates,correspondent,threadId:thread,messages,hasMore:refresh?(previous?.hasMore||page.hasMore):page.hasMore,nextBeforeSeq:refresh?messages.at(-1)?.seq??page.nextBeforeSeq:page.nextBeforeSeq};
    if(reset){el('officeMessageQuery').value='';el('officeMessageFilter').value='all';for(const id of ['officeMessagePerson','officeMessageSince','officeMessageUntil'])if(el(id))el(id).value='';}renderMail();
    }finally{if(request===state.mailGeneration)state.mailLoading=false;}
  }
  el('officeMessageSearch').addEventListener('submit',event=>{event.preventDefault();void run(()=>loadMail());});
  el('officeMessageReset').onclick=()=>run(()=>loadMail({reset:true,threadId:null}));
  el('officeAddContainer').onclick=()=>{if(state.office)editContainer({id:'container-'+uuid(),title:'',content:'',revision:0});};
  function renderOffice() {
    if(replayController.active)return;
    const data = state.office,
      o = data.office;
    el('officeTitle').textContent = o.title;el('officeTitle').title=o.title;el('officeMemoryLink').href='./?office='+encodeURIComponent(o.id);
    el('officeGoal').textContent = o.goal;el('officeGoal').title = o.goal;
    el('officeRoomMeta').textContent =
      `${officeStates[o.state]??o.state} · ${data.seats.filter(s=>s.enabled).length} 位参与者`;
    const archived=['completed','cancelled'].includes(o.state);
    const occupied=data.seats.some(s=>s.enabled);
    el('officeReplyWaitRoles').hidden=archived||!occupied;
    el('officeInviteMembers').hidden=archived||occupied;
    const canInvite=!occupied&&seatChoices().some(choice=>!choice.disabled);
    el('officeInviteText').textContent=canInvite?'邀请角色':pendingRoles()?'查看申请':roleChoices().length?'管理角色':'接入角色';
    const seatItemsTab=el('officeTabTasks');
    seatItemsTab.hidden=!data.items.length;
    if(seatItemsTab.hidden&&state.roomTab===seatItemsTab.dataset.roomTab)setRoomTab('officeCanvas');
    renderFacilities(data.facilities);
    void window.MindPondOfficeResources?.refresh?.();
    if(state.appView==='officeRooms')void window.MindPondOfficeGuidedTasks?.refresh?.();
    el('officeSync').textContent = data.hasMore
      ? '有更多事件，继续同步中'
      : '最近同步 ' + new Date().toLocaleTimeString();
    const controls = el('officeControls');
    controls.replaceChildren();
    if(!['completed','cancelled'].includes(o.state))controls.append(button('办公室守则',()=>window.MindPondOfficeRules?.open?.(o)));
    for (const [value, title] of [
      ['active', '开放办公室'],
      ['paused', '暂停使用'],
      ['cancelled', '归档办公室']
    ])
      if (!['completed', 'cancelled'].includes(o.state) && o.state !== value)
        controls.append(
          button(title, async () => {
            if (
              value === 'cancelled' &&
              !(await confirmAction('归档后停止写入，历史内容保留；远端宿主不会被关闭。继续？'))
            )
              return;
            await api('office', {
              id: o.id,
              title: o.title,
              goal: o.goal,
              acceptance: o.acceptance,
              state: value,
              expectedRevision: o.revision,
              deadline: o.deadline,
              maxRounds: o.max_rounds
            });
            await updateOffice();
          })
        );
    if(!archived)controls.append(button('编辑办公室与参与者',()=>showRoomEditor(data)));
    const removeOffice=button('永久删除办公室',()=>deleteRoom(o));removeOffice.className='office-danger';
    controls.append(button('查看删除影响',()=>window.MindPondOfficeCollaboration?.deleteImpact?.('office',o.id)),removeOffice);
    const people=el('officeMessagePerson');if(people){const selected=people.value;people.replaceChildren(new Option('全部人物',''),...roleChoices().map(r=>new Option(r.name,r.id)));people.value=selected;}
    const deskSnapshot = JSON.stringify([o.id, o.state, canInvite, data.seats, data.access, data.waits, data.items.filter(t => !t.archived && t.status === 'claimed'), data.facilities?.activity, data.facilities?.activity?.map(r=>[Boolean(r.hostSeenAt&&Date.now()-r.hostSeenAt<120000),Boolean(r.presenceAt&&Date.now()-r.presenceAt<120000)]), roleChoices().map(r => [r.id, r.name, r.state])]);
    if (state.deskSnapshot !== deskSnapshot) {
      state.deskSnapshot = deskSnapshot;
      const focusedSeat = document.activeElement?.closest('[data-seat]')?.dataset.seat;
    const desks = el('officeDesks');
    const roster=el('officeLiveSeats');
    const activeSeats=data.seats.filter(s=>s.enabled);
    const focusedMember=roster.contains(document.activeElement)?document.activeElement.dataset.member:null;
    roster.replaceChildren();
    el('officeRosterCount').textContent=activeSeats.length+' 人';
    el('officeLiveRoster').hidden=!activeSeats.length;
    meetingScene.prepareRebuild();scenePlayer.stop();
    desks.replaceChildren();
    for (const seat of activeSeats) {
      const node = button('', () => showSeat(seat));
      node.className = 'office-desk';
      node.dataset.seat = seat.id;
      node.dataset.role = characterForSeat(seat)?.id??'';
      node.dataset.replayKey=node.dataset.role?'role:'+node.dataset.role:'seat:'+seat.id;
      const person = make('span');
      const access = fileCondition(seat);
      person.className='office-person';person.dataset.name=characterForSeat(seat)?.name??seat.name;
      let appearance=0;
      for(const c of node.dataset.role||seat.id)appearance=(appearance*31+c.charCodeAt(0))|0;
      const palette=[158,208,32,266,12],tone=Math.abs(appearance);
      person.style.setProperty('--coat',`hsl(${palette[tone%palette.length]} 32% 64%)`);
      person.style.setProperty('--hair',['#776052','#645a74','#ae815d','#5c736d'][tone%4]);
      person.dataset.appearance=String(tone%4);person.style.setProperty('--blink-delay',`-${tone%50/10}s`);
      const body = make('span'),
        wait = data.waits.find((w) => w.seat_id === seat.id);
      const seatTask = data.items.find((t) => t.owner === seat.id && !t.archived && t.status === 'claimed');
      const activity=data.facilities?.activity?.find(r=>r.seatId===seat.id);
      const processing=Number(activity?.processing??0),taskTitle=activity?.guidedTaskTitle??seatTask?.title;
      const disabled=characterForSeat(seat)?.state==='disabled';
      node.dataset.busy=String(!disabled&&Boolean(taskTitle||processing||activity?.discussionTitle));
      body.className='office-desk-caption';
      const shared = access?.mode === 'shared_worktree';
      body.append(
        make('strong', seat.label),
        make('small', `${characterForSeat(seat)?.name??seat.name} · ${roles[seat.role]??seat.role}`),
        make(
          'small',
          disabled
            ? `角色已停用${processing?' · '+processing+' 条处理中消息待恢复':''}`
            : activity?.discussionTitle
            ? '讨论中：'+activity.discussionTitle+' · 未读 '+activity.discussionUnread+' · 未处理 '+activity.discussionUnprocessed+'（含未读）'
            : processing
            ? `已领取 ${processing} 条消息（待反馈）`
            : taskTitle
              ? '任务进行中 · ' + taskTitle
              : wait
              ? '最近报告：等待回复（窗口内）'
              : '暂无进行中的任务或消息'
        ),
        make(
          'small',
          shared
            ? `自报共享副本 · ${access.group ?? '未分组'}`
            : access?.mode === 'separate_clone'
              ? '自报：独立仓库副本'
              : access?.mode === 'text_only'
                ? '自报：仅文本中转'
                : '文件条件待确认'
        )
      );
      const pending=Number(activity?.pending??0);
      const presence=activity?.presence?JSON.parse(activity.presence):null;
      if(presence){if(Date.now()-activity.presenceAt<120000)node.dataset.phase=presence.phase;body.append(make('small','角色自报（'+new Date(activity.presenceAt).toLocaleTimeString()+'）：'+({working:'处理事情',waiting_reply:'等待对方反馈',needs_user:'需要用户补充信息',learning:'整理经验',resting:'休息',unknown:'状态未确认'})[presence.phase]));}
      body.append(make('small',activity?.hostSeenAt&&Date.now()-activity.hostSeenAt<120000?'服务端观测：最近有通信':'服务端观测：当前宿主运行未知'));
      const station=window.MindPondOfficeScene.props(person);
      if(!disabled&&(taskTitle||processing))person.dataset.facing='desk';
      const papers=station.querySelector('.office-paper-stack');
      papers.style.setProperty('--paper-count',Math.min(12,pending));papers.hidden=!pending;
      if(pending){papers.textContent=String(pending);body.append(make('small',`待处理消息 ${pending} 条`));}
      if(activity?.waitingUntil>Date.now())body.append(make('small','服务端记录：等待消息中'));
      body.title=[...body.children].map(n=>n.textContent).join('\n');
      const member=button('',()=>showSeat(seat));
      member.dataset.member=seat.id;
      member.dataset.busy=node.dataset.busy;
      const initial=make('span',Array.from(seat.label.trim())[0]??'·');
      initial.className='office-initial';
      initial.style.setProperty('--hue',palette[tone%palette.length]);
      const info=make('span');
      const memberLabel=make('strong',seat.label);
      const memberName=characterForSeat(seat)?.name??seat.name;
      if(memberName && memberName!==seat.label){
        const name=make('span',memberName);
        name.className='office-member-role';
        memberLabel.append(name);
      }
      info.append(memberLabel,make('small',activity?.waitingUntil>Date.now()&&!disabled&&!activity.discussionTitle&&!taskTitle&&!processing?'正在等消息':body.children[2].textContent));
      member.append(initial,info);
      if(pending){const count=make('span',String(pending));count.className='office-pending';count.setAttribute('aria-label',pending+' 条待处理消息');member.append(count);}
      member.title=body.title;
      roster.append(member);
      if(focusedMember===seat.id)member.focus({preventScroll:true});
      node.append(station, body);
      desks.append(node);
    }
    if(!occupied)desks.append(make('p',archived?'办公室已归档，暂无在岗角色。':
      canInvite?'点击上方「邀请角色」安排工位。':'暂无空闲角色。先在「角色与申请」准备一位参与者。'));
      if (focusedSeat) [...desks.children].find(n => n.dataset.seat === focusedSeat)?.focus({preventScroll: true});
    }
    layoutScene(data.seats.filter(s => s.enabled).length);
    if (state.scene.autoFit) requestAnimationFrame(()=>fitScene());
    const items = el('officeItems');
    items.replaceChildren();
    for (const item of data.items) {
      const n = make('article');
      n.className = 'office-item';
      n.append(
        make('strong', item.title),
        make(
          'p',
          `${states[item.status] ?? item.status} · ${(item.ownerName??seatName(item.owner))} → ${(item.reviewerName??seatName(item.reviewer))}`
        )
      );
      if (item.code_version)
        n.append(make('p', `第 ${item.round_number} 轮 · ${item.code_version}`));
      if(item.continuationId)n.append(button('打开接续任务',()=>window.MindPondOfficeGuidedTasks.openTask(item.continuationId)));
      else if(!['completed','cancelled'].includes(item.status))n.append(make('p','保留原记录 · 如需继续，请在任务页重新分派。'));
      n.append(button('查看工位档案',()=>showSeatArchive(item.id)));
      items.append(n);
    }
    const materials = el('officeMaterials');
    materials.replaceChildren();
    for (const m of data.materials) {
      const n = make('article');
      n.className = 'office-item';
      n.append(
        make('strong', m.label),
        make(
          'p',
          `${m.state === 'published' ? '正文已发布' : '草稿 · 接收方不可读取'} · ${m.bytes} 字节 · ${m.chunks} 段 · ${m.version==='unversioned'?'未指定版本':m.version}`
        ),
        button('查看材料清单', () => showDetail('材料清单', m))
      );
      if (m.state === 'published') n.append(button('读取正文', () => showMaterial(m.id, 0)));
      materials.append(n);
    }
    if (state.itemsCursor) items.append(button('读取更多工作项', () => more('items')));
    if (state.materialsCursor)
      materials.append(button('读取更多材料清单', () => more('materials')));
    scenePlayer.setActive(state.appView==='officeRooms'&&state.roomTab==='officeCanvas');
    if(el('officeReplay').open&&state.replayIndexRoom!==o.id)void run(refreshReplayIndex);
    renderEvents();
  }
  function showSeat(seat) {
    const detail = openOfficeDetail(seat.label);
    detail.replaceChildren(
      make('p', `${characterForSeat(seat)?.name??seat.name} · ${roles[seat.role]??seat.role}`)
    );
    const caption=[...el('officeDesks').children].find(d=>d.dataset.seat===seat.id)?.querySelector('.office-desk-caption');
    if(caption&&!replayController.active)for(const line of [...caption.children].slice(2))detail.append(make('p',line.textContent));
    const roleId=characterForSeat(seat)?.id;
    if(roleId&&window.MindPondOfficeCollaboration?.inspectRole)detail.append(button('查看消息、材料、权限与运行控制',()=>window.MindPondOfficeCollaboration.inspectRole(roleId)));
    const prompt = `使用已配置的 MindPond HTTP MCP。用 role_sync 读取自己的身份，office_directory 查看有权访问的办公室。这里的办公室编号是 ${seat.office_id}。office_receive 取信，office_message 发信或回复，office_material 存取文本，office_container 存取自定义内容。不要读取或传递认证 token。具体如何开展工作由用户和你决定。`;
    detail.append(
      make(
        'p',
        '下面只说明设施的使用方式，不包含工作安排或凭据。'
      ),
      make('pre', prompt),
      button('下载本工位启动提示词', () => download(prompt, seat.id + '-start.txt'))
    );
    if(roleId)detail.append(button('删除此角色的影响预览',()=>window.MindPondOfficeCollaboration?.deleteImpact?.('role',roleId)));
    const access = fileCondition(seat);
    if (access)
      detail.append(
        make('p', '以下为 agent 自报，MindPond 未读取本地文件验证：'),
        make('pre', JSON.stringify(access, null, 2))
      );
    detail.scrollIntoView({ block: 'nearest' });
  }
  async function showSeatArchive(itemId) {
    const officeId=state.office.office.id,generation=state.generation,epoch=state.authEpoch;
    const {item,rounds}=await api('view',{officeId,itemId});
    if(!state.logged||generation!==state.generation||epoch!==state.authEpoch)return;
    showDetail('工位档案 · '+item.title,{...item,body:'### 验收要求\n\n'+item.acceptance});
    const detail=el('officeDetail');
    for(const round of rounds){
      const row=make('p','第 '+round.number+' 轮 · '+round.code_version+' · '+(states[round.state]??round.state)+' ');
      row.append(button('读取本轮证据',()=>showRecord({roundId:round.id},'本轮验收记录')));
      detail.append(row);
    }
  }
  async function showMaterial(id, number) {
    const current=beginDetailRead();
    const r = await api('material', { materialId: id, number });
    if (!current()) return;
    const n = openOfficeDetail(r.manifest.label);
    n.replaceChildren(
      make('p', `第 ${number + 1} / ${r.manifest.chunks} 段 · 用户观察读取，不替 agent 确认已读`),
      make('pre', r.chunk.content)
    );
    if (r.nextNumber !== null) n.append(button('下一段正文', () => showMaterial(id, r.nextNumber)));
    if (number > 0) n.append(button('上一段正文', () => showMaterial(id, number - 1)));
    n.scrollIntoView({ block: 'nearest' });
  }
  async function showRecord(query, title) {
    const officeId = state.office.office.id, current=beginDetailRead();
    let offset = 0, text = '', digest;
    for (let page = 0; page < 128; page++) {
      const record = await api('view', { officeId, ...query, offset });
      if (!current()) return;
      if (digest && record.sha256 !== digest) throw Error('记录在分页中发生变化，请重新读取。');
      digest = record.sha256;
      if (record.offset !== offset || typeof record.content !== 'string' ||
          (record.nextOffset !== null && (!Number.isInteger(record.nextOffset) ||
            record.nextOffset !== offset + record.content.length || record.nextOffset <= offset)))
        throw Error('记录分页未前进，已停止读取，请刷新后重试。');
      text += record.content;
      if (record.nextOffset === null) { showDetail(title, JSON.parse(text)); return; }
      offset = record.nextOffset;
    }
    throw Error('记录分页超出读取上限，已停止。');
  }
  async function more(kind) {
    const generation = state.generation;
    const cursorKey = kind === 'items' ? 'itemsCursor' : 'materialsCursor';
    const cursor = state[cursorKey];
    if (!cursor) return;
    const result = await api('record-page', {
      officeId: state.office.office.id,
      recordPage: kind,
      afterId: cursor
    });
    if (generation !== state.generation || !state.logged || state[cursorKey] !== cursor) return;
    state.office[kind] = mergeRecords(state.office[kind], result.records);
    state[cursorKey] = result.nextAfterId;
    state[kind === 'items' ? 'itemsPaged' : 'materialsPaged'] = true;
    renderOffice();
  }
  function showDetail(title, data) {
    const n = openOfficeDetail(title);
    const message=typeof data?.body==='string'?data.body:typeof data?.body?.body==='string'?data.body.body:null;
    n.replaceChildren();
    if(message===null){n.append(make('pre',JSON.stringify(data,null,2)));return;}
    n.append(window.MindPondUI.markdown(message));
    const feedback=data.result??data.completion;
    if(typeof feedback==='string'&&feedback.trim())n.append(make('h3','处理反馈'),window.MindPondUI.markdown(feedback));
    if(data.quote?.body){const quote=make('blockquote');quote.append(make('strong','回复原文 · '+(data.quote.senderName??'')),window.MindPondUI.markdown(data.quote.body));n.prepend(quote);}
    const raw=make('details');raw.append(make('summary','原始记录'),make('pre',JSON.stringify(data,null,2)));n.append(raw);
  }
  function mergeRecords(previous, incoming) {
    const records = new Map(previous.map(r => [r.id, r]));
    for (const row of incoming) {
      const old = records.get(row.id);
      if (old && ((old.revision ?? 0) > (row.revision ?? 0) ||
          (old.state === 'published' && row.state === 'draft'))) continue;
      records.set(row.id, row);
    }
    return [...records.values()];
  }
  function renderEvents() {
    const box = el('officeTimeline');
    box.replaceChildren();
    for (const e of [...state.events].reverse()) {
      const n = make('article');
      n.className = 'office-event';
      n.append(
        make('b', `${seatName(e.seat_id??e.body.sender??e.actor?.roleId)} · ${eventLabel(e)}`),
        make('small', ` #${e.seq} / ${new Date(e.ts).toLocaleTimeString()}`)
      );
      const b = e.body;
      n.append(
        make(
          'p',
          b.body ??
            (e.kind==='guided_task'?b.title:null) ??
            b.action ??
            b.summary ??
            b.item?.title ??
            (b.materialId ? '材料 ' + b.materialId : '')
        )
      );
      if (b.why) n.append(make('p', '原因：' + b.why));
      if (b.recipient) n.append(make('p', '→ ' + seatName(b.recipient)));
      n.append(
        button('查看事件与正文', () =>
          e.detailAvailable
            ? showRecord({ eventSeq: e.seq }, '事件 #' + e.seq)
            : showDetail('事件 #' + e.seq, e)
        )
      );
      const from=button('设为回放起点',()=>setReplayBoundary('from',e.seq)),to=button('设为回放终点',()=>setReplayBoundary('to',e.seq));from.className=to.className='office-event-replay';n.append(from,to);
      box.append(n);
    }
    if (!state.events.length) box.append(make('p', '等待第一条真实事件。不会播放模拟工作动画。'));
  }
  function animate(events) {if(state.appView==='officeRooms'&&state.roomTab==='officeCanvas')scenePlayer.present(events);}
  async function updateOffice() {
    if (!state.office || state.loading || state.opening || replayController.active) return;
    const generation = state.generation;
    state.loading = true;
    try {
      const data = await api('view', {
        officeId: state.office.office.id,
        afterSeq: state.cursor,
        facilityRevision: state.office.facilities?.revision
      });
      if (generation !== state.generation || !state.logged || replayController.active) return;
      const isLive = !state.office.hasMore && !data.hasMore;
      const old = state.office;
      state.office = {
        ...data,
        facilities: data.facilities?.unchanged ? {...old.facilities,activity:data.facilities.activity,counts:data.facilities.counts,meetings:data.facilities.meetings} : data.facilities,
        items: mergeRecords(old.items, data.items),
        materials: mergeRecords(old.materials, data.materials)
      };
      if (!state.itemsPaged) state.itemsCursor = data.nextItemsAfterId;
      if (!state.materialsPaged) state.materialsCursor = data.nextMaterialsAfterId;
      state.cursor = data.nextCursor;
      state.events = [...state.events, ...data.events].slice(-500);
      renderOffice();
      if(state.mail?.room===data.office.id&&!state.mailLoading&&old.facilities?.revision!==state.office.facilities?.revision)await loadMail({refresh:true});
      if (isLive) animate(data.events);
    } catch(error){
      if(error.code==='not_found'&&generation===state.generation&&state.logged){const id=state.office.office.id,epoch=state.authEpoch,status=await api('state',{selectedOfficeId:id,directoryThrough:state.directoryThrough,roleAfterSeq:state.data?.characters?.revision});if(generation!==state.generation||epoch!==state.authEpoch)return;if(status.selectedOffice?.id===id&&status.selectedOffice.exists===false){await clearDeletedRoom(id);notice('当前办公室已被删除。');}else throw error;}
      else throw error;
    } finally {
      if (generation === state.generation) state.loading = false;
    }
  }
  function startObserver(){
    if(state.eventStream||!window.EventSource)return;
    const stream=new EventSource('./api/office-admin/events');state.eventStream=stream;
    const changed=()=>{if(state.logged&&!document.hidden){state.observerDirty=true;if(!state.polling)schedule(150);}};
    stream.addEventListener('change',changed);stream.addEventListener('ready',changed);
    stream.onerror=()=>{if(state.logged)schedule(2500);};
  }
  function stopObserver(){state.eventStream?.close();state.eventStream=null;}
  function schedule(delay) {
    delay??=document.hidden?30000:state.pollFailed?Math.min(30000,2500*2**Math.min(state.pollFailures??0,4)):state.eventStream?.readyState===1?15000:2500;
    clearTimeout(state.poll);
    const epoch = state.authEpoch;
    state.poll = setTimeout(async () => {
      if (epoch !== state.authEpoch || !state.logged) return;
      state.polling=true;state.observerDirty=false;
      try {
      if (state.logged && !document.hidden) {
        try {
          const owner = state.data;
          const data = await api('state', { roleAfterSeq: owner?.characters?.revision,roleDirectoryRevision:owner?.characters?.directoryRevision,choicesRevision:owner?.choicesRevision,connectionTemplatesRevision:owner?.connectionTemplatesRevision,directoryThrough:state.directoryThrough,selectedOfficeId:state.office?.office.id });
          if (epoch !== state.authEpoch || !state.logged) return;
          // A manual refresh may have completed while this poll was in flight.
          // Never replace it with a stale response, or erase profile form edits.
          if (state.data !== owner) { state.observerDirty=true;return; }
          restoreProjections(data,owner);
          const changed = data.characters && !data.characters.unchanged;
          const changedRooms = Array.isArray(data.offices) && (JSON.stringify(data.offices)!==JSON.stringify(owner?.offices)||JSON.stringify(data.directory?.offices)!==JSON.stringify(owner?.directory?.offices));
          if (!changed) data.characters = owner?.characters;
          state.data = data;
          if(data.taskRecording)syncRecording(data.taskRecording);
          if (changed) { renderCharacters(data.characters); refreshSeatChoices(); }
          if(JSON.stringify(data.agents)!==JSON.stringify(owner?.agents)||JSON.stringify(data.directory?.agents)!==JSON.stringify(owner?.directory?.agents)||data.connectionTemplatesRevision!==owner?.connectionTemplatesRevision||JSON.stringify(data.credentialPolicies)!==JSON.stringify(owner?.credentialPolicies)||data.credentialPolicyError!==owner?.credentialPolicyError||data.credentialIssuance!==owner?.credentialIssuance){renderAgents();el('officeAgentCount').textContent=(data.directory?.agents.total??data.agents.length)+' 个连接';}
          if (state.office && data.selectedOffice?.id===state.office.office.id && data.selectedOffice.exists===false) {
            await clearDeletedRoom(state.office.office.id);
            notice('当前办公室已在其他页面被删除。');
          }
          if (changedRooms) renderRoomChoices();
          if(JSON.stringify(data.projects)!==JSON.stringify(owner?.projects)||JSON.stringify(data.directory?.projects)!==JSON.stringify(owner?.directory?.projects)||JSON.stringify(data.choices?.agents)!==JSON.stringify(owner?.choices?.agents))renderProjects();
          await updateOffice();
          if(state.appView==='officeSetup'&&(changed||changedRooms||['hostReports','modelChecks','settings','agents'].some(key=>
            JSON.stringify(data[key])!==JSON.stringify(owner?.[key]))))renderDiagnostics();
          if (state.pollFailed) {
            notice('观察连接已恢复。历史记录已继续同步。');
            state.pollFailed = false;state.pollFailures=0;
          }
        } catch (error) {
          if (epoch !== state.authEpoch || !state.logged) return;
          if(error.status===401){clearRecording();state.logged=false;window.MindPondOfficeOperations?.reset?.();state.authEpoch++;el('officeRoleConnection').close();clearConnectionConfig();stopObserver();el('officeLogin').hidden=false;el('officeSettings').hidden=true;el('officeLoginStatus').textContent='管理会话已过期';notice('管理会话已过期，请重新登录。当前编辑草稿仍保留。',true);showAppView('officeSetup',false);return;}
          state.pollFailed = true;state.pollFailures=(state.pollFailures??0)+1;
          el('officeSync').textContent = '观察连接中断 · 正在重试，保留上次状态';
        }
      }
      }finally{state.polling=false;if (epoch === state.authEpoch && state.logged) schedule(state.observerDirty?150:undefined);}
    }, delay);
  }
  function submit(id, fn) {
    el(id).addEventListener('submit', (e) => {
      e.preventDefault();
      run(() => fn(new FormData(e.currentTarget)), e.submitter);
    });
  }
  submit('officeLogin', async (data) => {
    const issue=el('officeAuthIssue');
    issue.hidden=true;
    try {
      await api('login', {...Object.fromEntries(data),cookiePath:new URL('./api/office-admin',location.href).pathname});
    } catch (error) {
      if (error.status===403 && error.message.includes('管理凭据')) {
        issue.textContent='请核对管理密钥。服务启用了 API 密钥时，还需展开「服务密钥与其他凭据」同时填写。';
      } else if (error.status===429) {
        issue.textContent='暂时无法登录。请稍后再试，或请管理员检查登录会话容量。';
      } else {
        issue.textContent=error.message||'连接失败，请检查服务地址与网络。';
      }
      issue.hidden=false;
      issue.scrollIntoView({block:'nearest'});
      return;
    }
    el('officeLogin').reset();
    await refresh();
    syncAppRoute();
    notice('用户管理已连接。');
    schedule();
  });
  submit('officeEndpoint', async (data) => {
    await api('settings', { mcpUrl: data.get('mcpUrl') });
    await refresh();
    notice('接入地址已保存。请确认目标宿主可访问这个地址，并与工作台使用同一数据实例。');
  });
  recordingForm.addEventListener('change',()=>{
    recordingForm.querySelector('button').disabled=recordingForm.elements.mode.value===recordingPolicy?.mode;
  });
  recordingForm.addEventListener('submit',async event=>{
    event.preventDefault();
    const epoch=state.authEpoch,button=recordingForm.querySelector('button'),fields=recordingForm.querySelector('fieldset');
    if(!state.logged||button.disabled||fields.disabled||!recordingPolicy)return;
    const mode=recordingForm.elements.mode.value,expectedRevision=recordingPolicy.revision;
    fields.disabled=button.disabled=true;
    try{
      const updated=await api('task-recording',{mode,expectedRevision});
      if(epoch!==state.authEpoch)return;
      syncRecording(updated);
      notice('当前任务效能记录 · '+modeNames[recordingPolicy.mode]);
    }catch(error){
      if(epoch!==state.authEpoch)return;
      if(error.code==='stale_version'){
        notice('其他管理页面已更改档位，请核对后再设置。',true);
        await refresh().catch(()=>notice('读取最新档位失败，请刷新页面。',true));
      }else notice(error.message,true);
    }finally{
      fields.disabled=false;
      button.disabled=recordingForm.elements.mode.value===recordingPolicy?.mode;
    }
  });
  el('officeAgentForm').elements.accountAccess.addEventListener('change',()=>{state.agentPrincipalEdited=false;renderAccountChoices();});
  el('officeAgentForm').elements.principal.addEventListener('input',()=>{state.agentPrincipalEdited=true;});
  submit('officeAgentForm', async (data) => {
    await api('agent', {
      id: 'ag-' + uuid(),
      name: data.get('name'),
      principal: data.get('principal'),
      accountAccess: data.get('accountAccess'),
      host: data.get('host'),
      state: 'pending',
      expectedRevision: 0
    });
    el('officeAddAgent').open=false;
    el('officeAgentForm').reset();state.agentPrincipalEdited=false;
    await refresh();
    notice('身份已登记，尚未接入。展开该 Agent 的 HTTP MCP 配置继续。');
  });
  submit('officeProjectForm', async (data) => {
    await api('project', {
      id: state.editingProject?.id ?? 'project-' + uuid(),
      title: data.get('title'),
      members: data.getAll('members'),
      enabled: true,
      expectedRevision: state.editingProject?.revision ?? 0
    });
    state.editingProject = null;
    el('officeAddProject').open=false;
    el('officeProjectForm').reset();
    await refresh();
    notice('项目成员已保存，不会自动共享私人记忆或文件。');
  });
  submit('officeRoomForm', async (data) => {
    const seats = [...el('officeSeatRows').children].map((n) => {
      const roleId=n.querySelector('[name=roleId]').value;
      const character=roleChoices().find(r=>r.id===roleId);
      return ({
      id: n.dataset.id,
      roleId,
      label: n.querySelector('[name=label]').value.trim() || character?.name || '',
      role: n.querySelector('[name=role]').value.trim()||'member'
    });});
    if (seats.some((s) => !s.roleId))
      throw Error('请先批准角色，再为每位参与者选择角色。');
    if(roomSaving)return;
    if(new Set(seats.map(s=>s.roleId)).size!==seats.length)throw Error('同一个角色只能安排一次，请移除重复的工位。');
    const firstInvite=state.editing?.empty&&seats.length>0;
    if(state.editing){
      const editing=state.editing;
      const confirmed=firstInvite?await confirmAction(
        '将 '+seats.length+' 位角色加入「'+data.get('title')+'」。加入后可以读取办公室共享记忆，各自的私人记忆不会自动共享。',
        {title:'确认邀请角色？'}
      ):await confirmAction('保存会更新办公室分工，撤销受影响工作项的领取凭据，保留聊天绑定和知识。确认保存？');
      if(!confirmed||editing!==state.editing)return;
    }
    const id = state.editing?.id ?? 'office-' + uuid();
    roomSaving=true;
    roomForm.inert=true;
    try{
      await api('office', {
      id,
      ...(data.get('projectId') ? { projectId: data.get('projectId') } : {}),
      title: data.get('title'),
      goal: data.get('goal'),
      expectedRevision: state.editing?.revision ?? 0,
      state: state.editing?.state ?? 'active',
      seats
      });
    }finally{roomSaving=false;roomForm.inert=false;}
    closeRoomEditor();
    await refresh();
    await openOffice(id);
    notice(firstInvite?'已安排 '+seats.length+' 位参与者。可在「任务」中交办工作。':'办公室已保存。');
  });
  el('officeAddSeat').onclick = () => {
    addSeat();
    refreshSeatChoices();
    el('officeSeatRows').lastElementChild.querySelector('select').focus();
  };
  el('officeRoleRefresh').onclick = () => run(() => refresh(), el('officeRoleRefresh'));
  submit('officeRoleLink', async data => {
    await api('role/link', {sender:data.get('sender'),recipient:data.get('recipient'),enabled:data.get('enabled')==='true'});
    notice('通信权限已保存；记忆与文件权限不会扩大。');
  });
  el('officeRefresh').onclick = () =>
    run(async () => {
      await refresh();
      await updateOffice();
    });
  el('officeConnectionConfigClose').onclick = clearConnectionConfig;
  el('officeConnectionConfig').addEventListener('close', () => {
    if (!el('officeConnectionConfig').open) clearConnectionConfig();
  });
  el('officeLogout').onclick = () =>
    run(async () => {
      if ((state.containerDirty||window.MindPondOfficeRules?.hasDraft?.()||window.MindPondOfficeResources?.hasDraft?.()||window.MindPondOfficeGuidedTasks?.hasDraft?.()) && !(await confirmAction('有尚未保存的修改，仍要退出管理？'))) return;
      if (!(await closeRoleInspector())) return;
      await closeOfficeDetail(true);
      state.containerDirty = false;
      setExpanded(null);
      state.authEpoch++;el('officeRoleConnection').close();clearConnectionConfig();
      await api('logout');rememberRoom(null);clearRecording();stopObserver();
      replayController.close();state.replayIndexRoom=null;
      scenePlayer.reset();
      state.generation++;
      state.logged = false;window.MindPondOfficeOperations?.reset?.();
      clearTimeout(state.poll);
      state.data = null;state.directoryThrough={};state.directoryGeneration++;state.directoryLoading=false;
      state.office = null;
      window.MindPondOfficeCollaboration?.reset?.();window.MindPondOfficeResources?.reset?.();window.MindPondOfficeRules?.reset?.();window.MindPondOfficeGuidedTasks?.reset?.();
      state.events = [];
      el('officeLogin').hidden = false;
      el('officeSettings').hidden = true;
      el('officeView').hidden = true;
      el('officeLoginStatus').textContent = '已退出管理';
      el('officeShellStatus').textContent='尚未登录管理';el('officeNavRoomCount').textContent='0';el('officeNavPending').hidden=true;el('officeWorkspaceEmpty').hidden=false;
      closeRoomEditor();showAppView('officeSetup');
      el('officeAgentList').replaceChildren();
      el('officeRoomList').replaceChildren();
      for(const id of ['officeApplications','officeCharacterList','officeRoleMessages','officeRoleLinks','officeRoleEvents'])el(id).replaceChildren();
      notice('已退出管理。');
    });
  window.addEventListener('pagehide', () => {replayController.close();scenePlayer.reset();state.authEpoch++;el('officeRoleConnection').close();clearConnectionConfig();stopObserver();clearTimeout(state.poll);});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&state.logged)schedule(150);});
  window.addEventListener('pageshow', event => {if(event.persisted && state.logged){startObserver();schedule(0);}});
  if(window.MindPondOfficeCollaboration?.mount){const mounted=window.MindPondOfficeCollaboration.mount({getState:()=>state,api,run,showDetail,showMaterial,setRoomTab,notice,confirmAction,download,fitScene});Object.assign(window.MindPondOfficeCollaboration,mounted);}
  if(window.MindPondOfficeRules?.mount)Object.assign(window.MindPondOfficeRules,window.MindPondOfficeRules.mount({getState:()=>state,api,notice,confirmAction}));
  if(window.MindPondOfficeGuidedTasks?.mount)Object.assign(window.MindPondOfficeGuidedTasks,window.MindPondOfficeGuidedTasks.mount({getState:()=>state,api,run,setRoomTab,notice,memberForSeat:characterForSeat,confirmAction,showMaterial,showSeatArchive,showRecord,download,openRole:async id=>{
    const epoch=state.authEpoch,generation=state.generation;
    const role=await api('role/profile',{roleId:id});
    if(state.logged&&epoch===state.authEpoch&&generation===state.generation)return openRoleInspector(role);
  }}));
  if(window.MindPondOfficeResources?.mount)Object.assign(window.MindPondOfficeResources,window.MindPondOfficeResources.mount({getState:()=>state,api,run,setRoomTab,notice,confirmAction,download}));
  if(window.MindPondOfficeOperations?.mount)Object.assign(window.MindPondOfficeOperations,window.MindPondOfficeOperations.mount({getState:()=>state,api,run,showDetail,notice,confirmAction,download,openOffice,refreshOffice:()=>loadMail({refresh:true})}));
  refresh().then(()=>{
    syncAppRoute();
    schedule();
  }).catch(error=>{
    el('officeShellStatus').textContent='请先登录管理';
    showAppView('officeSetup',false);
    if(error.status!==401)notice('未能读取协作空间。'+(error.message||'请检查网络后重试。'),true);
  }).finally(()=>{
    el('officeApp').setAttribute('aria-busy','false');
    el('officeLoading').hidden=true;
  });
})();
