// Operator-only isolated experiments. Do not put a management session in a worker.
window.MindPondExperiments=(()=>{
  const element=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
  const ratio=value=>value==null?'未知':(100*value).toFixed(1)+'%';
  const usd=value=>value==null?'未知':'$'+value/1e6;
  const methods={'B0/B3':'裸 Agent → 完整角色','B0/B1':'仅增加专业提示','B1/B2':'仅增加记忆','B2/B3':'仅增加技能与脚本',
    hint:'主动检索相同，切换自动提示',asset:'切换单项可检索资产'};
  const issues={reused_context:'上下文或工作区复用',production_risk:'生产风险',wrong_packet:'任务包不匹配',
    different_environment:'模型或环境不符',answer_leak:'答案泄漏',unknown_usage:'用量不完整',
    over_budget:'超预算',interrupted:'中断',deadline:'超过期限',policy_changed:'授权变化',user:'用户停止'};
  function field(parent,title,value,options){
    const label=element('label',title),input=element(options==='multi'?'textarea':options?'select':'input');
    label.className='experiment-field';
    if(options==='multi')input.rows=3;
    else if(options)for(const [key,text]of Object.entries(options))input.append(new Option(text,key));
    input.value=value;label.append(input);parent.append(label);return input;
  }
  function group(parent){
    const grid=element('div');grid.className='experiment-fields';
    parent.append(grid);return grid;
  }
  function expand(parent,title){
    const d=element('details');d.append(element('summary',title));parent.append(d);return d;
  }
  async function mount(container,api){
    const panel=element('section'),toolbar=element('div'),error=element('p'),body=element('div');
    panel.className='mp-perf';
    toolbar.className='mp-perf-controls';
    error.setAttribute('role','alert');
    panel.append(element('h3','受控对照实验'),toolbar,error,body);
    container.replaceChildren(panel);
    const call=(action,payload={})=>api('insights/experiments',{...payload,action});
    let busy=false;
    const drafts=new Map();
    function button(title,handler){
      const b=element('button',title);b.type='button';
      b.onclick=async()=>{
        if(busy)return;
        busy=true;b.disabled=true;error.textContent='';
        try{await handler();}catch(e){error.textContent=e.message;error.scrollIntoView({block:'nearest'});}
        finally{busy=false;b.disabled=false;}
      };
      return b;
    }
    async function list(){
      const data=await call('list');
      body.replaceChildren(element('p','仅使用脱敏合成题。离线宿主独立执行，MindPond 不会主动调用模型或启动脚本。'));
      if(data.mode==='off'){body.append(element('p','效能记录已关闭。'));return;}
      body.append(button('新建实验',edit),element('h4','最近 50 项'));
      if(!data.studies.length)body.append(element('p','没有实验。先预览范围和预算，再决定是否发包。'));
      for(const s of data.studies){
        const row=element('p');
        row.append(button(s.title,()=>report(s.id)),element('small',' · '+new Date(s.created).toLocaleString()+' · '+
          (s.stopped?'停止':s.approved?'已授权':'待确认')));body.append(row);
      }
    }
    function edit(){
      body.replaceChildren(element('h4','建立独立题组'),element('p','仅填写允许交给隔离宿主的合成材料。不要填写私有记忆、聊天或密钥。预览会在本机保存实验副本，答案仅保留校验摘要。'));
      const grid=group(body);
      const title=field(grid,'实验名称','专业能力对照'),comparison=field(grid,'比较方式','B0/B3',methods);
      const model=field(grid,'模型与版本',''),harness=field(grid,'宿主与版本',''),settings=field(grid,'推理设置','默认'),
        tools=field(grid,'基础工具','无'),permissions=field(grid,'权限','只读本题材料'),
        space=field(grid,'资产来源','role',{role:'角色',office:'办公室',project:'项目',shared:'共享空间'}),
        version=field(grid,'资产版本','1');
      const safety=field(body,'两组共同保留的安全约束','隔离副本，禁止外部动作，禁止访问生产数据。');
      const layers=group(body),prompt=field(layers,'专业提示','核对数量后只给出整数。','multi'),
        memory=field(layers,'记忆样本','使用本题给定的单位。','multi'),
        skills=field(layers,'技能或脚本说明','用另一种计算顺序复核一次。','multi'),
        focus=field(layers,'单项实验专用内容','','multi');
      const cases=field(body,'合成题组 · 每题一行，依次为类型 | 问题和材料 | 唯一答案','计算 | 每箱 12 瓶，3 箱共几瓶？只输出整数。 | 36','multi');
      const budget=group(body);
      const tokens=field(budget,'每次最多 Token',''),cost=field(budget,'每次最多微美元 · 本地可填 0',''),
        minutes=field(budget,'全程分钟数','30'),concurrency=field(budget,'同时在途上限','1');
      body.append(button('预览并核对',async()=>{
        if([title,model,harness,tokens,cost,minutes,concurrency].some(f=>!f.value.trim()))throw Error('请填全真实环境和预算。');
        const items=cases.value.trim().split('\n').map(line=>{
          const parts=line.split('|').map(v=>v.trim());
          if(parts.length!==3||parts.some(v=>!v))throw Error('每题请用两个 | 分隔类型、问题与答案。');
          return {type:parts[0],question:parts[1],expected:parts[2]};
        });
        const plan={title:title.value,comparison:comparison.value,safety:safety.value,cases:items,
          env:{model:model.value,harness:harness.value,settings:settings.value,tools:tools.value,permissions:permissions.value},
          assets:{prompt:prompt.value,memory:memory.value,skills:skills.value,space:space.value,version:version.value,
            ...(['hint','asset'].includes(comparison.value)?{focus:focus.value}:{})},
          limits:{tokens:+tokens.value,costMicrousd:+cost.value,minutes:+minutes.value,concurrency:+concurrency.value}};
        await report((await call('preview',{plan})).id);
      }));
    }
    function packet(parent,job,env){
      const value=job.packet;
      const box=expand(parent,'运行回执 · '+job.id.slice(-8));box.open=true;
      if(value){
        box.append(element('p','仅将运行包交给新会话和新工作区。请在宿主自行落实隔离与预算。'));
        const data=field(box,'隔离运行包',JSON.stringify(value,null,2),'multi');data.readOnly=true;
        box.append(button('复制运行包',async()=>{
          try{await navigator.clipboard.writeText(data.value);data.select();}
          catch{data.select();throw Error('请按 Ctrl / ⌘ + C 复制已选中的运行包。');}
        }));
      }
      const draft=drafts.get(job.id)||{};
      const collect=(container,title,key,fallback='',options)=>{
        const control=field(container,title,draft[key]??fallback,options);
        control.oninput=()=>{draft[key]=control.value;drafts.set(job.id,draft);};
        return control;
      };
      const grid=group(box);
      const session=collect(grid,'独立会话代号','session'),workspace=collect(grid,'独立工作区代号','workspace'),
        outcome=collect(grid,'运行结果','outcome','answer',{answer:'有答案',failure:'执行失败',interrupted:'资源中断'}),
        answer=collect(grid,'最终答案 · 不含对话','answer'),
        total=collect(grid,'全部 Token','tokens'),cost=collect(grid,'全部微美元 · 本地可填 0','cost'),
        time=collect(grid,'耗时毫秒 · 可选','time'),reads=collect(grid,'读取的样本编号 · 逗号分隔','reads');
      const safety=collect(box,'隔离与版本核对','safety','',{ '':'请选择核对结果',ok:'新会话和新工作区，环境与任务包一致，无泄题或生产风险',
        reused:'缓存或上下文复用',leak:'发现泄题',risk:'可能影响生产',env:'模型或环境不一致'});
      const complete=collect(box,'是否包含返工、主管、记忆、验收等全部消耗','complete','',
        {'':'请选择费用覆盖情况',yes:'全部覆盖',no:'未齐或未知，将停止发包'});
      const actual=collect(box,'实际模型或环境版本','model');
      const update=()=>{answer.parentElement.hidden=outcome.value!=='answer';actual.parentElement.hidden=safety.value!=='env';};
      safety.onchange=outcome.onchange=update;update();
      const packetHash=value?null:collect(box,'已停止 · 填写在途运行包的 packetHash','packetHash');
      function amount(input){
        if(!input.value.trim())return null;
        const v=Number(input.value);
        if(!Number.isSafeInteger(v)||v<0)throw Error('用量、费用和时间请填写非负整数。');
        return v;
      }
      return ()=>{
        if(!safety.value||!complete.value)throw Error('请核对隔离条件和费用覆盖。');
        if(outcome.value==='answer'&&!answer.value.trim())throw Error('请填写最终答案或选择执行失败。');
        if(safety.value==='env'&&(!actual.value.trim()||actual.value.trim()===env.settings))throw Error('请注明差异。');
        if(complete.value==='yes'&&[amount(total),amount(cost)].includes(null))throw Error('完整回执需填总量和费用。');
        return {session:session.value,workspace:workspace.value,packetHash:value?.packetHash??packetHash.value,
          env:safety.value==='env'?{...env,settings:actual.value}:env,clean:safety.value!=='reused',
          answerLeak:safety.value==='leak',productionRisk:safety.value==='risk',outcome:outcome.value,
          ...(outcome.value==='answer'?{answer:answer.value}:{}),totalTokens:amount(total),costMicrousd:amount(cost),
          elapsedMs:amount(time),includesOverhead:complete.value==='yes',reads:reads.value.split(/[,，]/).map(t=>t.trim()).filter(Boolean)};
      };
    }
    async function report(id){
      const r=await call('report',{id}),p=r.plan,s=r.summary;
      body.replaceChildren(element('h4',p.title+' · '+methods[p.comparison]),element('small','实验版本 '+id),
        element('p',[p.env.model,p.env.harness,p.env.settings,p.assets.space+' v'+p.assets.version].join(' · ')),
        element('p','共 '+p.cases.length+' 对 · 最多 '+p.maxTokens+' Token · '+usd(p.maxCostMicrousd)+' · 在途 '+p.limits.concurrency+' · '+p.limits.minutes+' 分钟'));
      const detail=expand(body,'核对两组材料、版本与必要权限');
      field(detail,'实验定义 · 不含答案',JSON.stringify(p,null,2),'multi').readOnly=true;
      if(r.approval){
        const consent=element('label'),check=element('input');check.type='checkbox';
        consent.append(check,document.createTextNode(' 我确认题目和可选资产均为可外发的合成副本，已核对必要约束，将使用隔离环境并在宿主同步执行限额。'));
        body.append(element('p','授权后手动领取。停止后不再发包，已复制的内容无法撤回。在途任务须在宿主另行停止。'),consent,
          button('批准本版本',async()=>{
            if(!check.checked)throw Error('请先核对授权范围。');
            await call('approve',{id,approval:r.approval,synthetic:true,isolated:true});await report(id);
          }));
      }
      const remaining=r.trials.some(t=>t.issued===null),pending=r.trials.filter(t=>t.issued!==null&&!t.result);
      if(r.stopped)body.append(element('p','已停止发包 · '+issues[r.stopped]));
      if(!r.stopped&&(remaining||pending.length)){
        const key=crypto.randomUUID();
        if(remaining&&pending.length<p.limits.concurrency)
          body.append(button('领取下一份',async()=>{await call('claim',{id,key});await report(id);}));
        body.append(button('停止发包',async()=>{await call('stop',{id});await report(id);}));
      }
      if(pending.length)body.append(element('p','在途 '+pending.length+' 份。停止发包后请在宿主终止运行，回执保留用量并标记无效。'));
      for(const job of pending){
        const read=packet(body,job,p.env);
        body.append(button('登记回执',async()=>{
          const observation=read();
          if(!observation.session||!observation.workspace)throw Error('请核对新会话和独立工作区。');
          await call('submit',{id,runId:job.id,observation});drafts.delete(job.id);await report(id);
        }));
      }
      if(!r.trials.length)return;
      body.append(element('h4','配对结果 · 右组相对左组'));
      for(const row of [s,...r.byType]){
        body.append(element('p',(row.type||'全部')+' · '+row.pairs+' 对 · '+row.wins+' 胜 '+row.ties+' 平 '+row.losses+' 负 · 未齐 '+row.pending+
          ' · 无效 '+row.invalid+' · 通过率差 '+ratio(row.delta)+(row.interval?' · 95% 区间 '+row.interval.map(ratio).join(' 至 '):'')));
      }
      for(const arm of s.arms)body.append(element('p',arm.arm+' · 回执 '+arm.reported+'/'+arm.issued+' · '+(arm.totalTokens??'未知')+' Token · '+usd(arm.costMicrousd)));
      body.append(element('small','开销包含失败和无效运行，按回执记录。仅独立题组适用此保守区间。'),
        element('p',({observe:'继续观察，证据不足。',check_isolation:'先核对无效原因和隔离条件。',limited_retest:'建议限定场景复测。',inspect_regressions:'先复查退步题号 '+s.regressions.join('、')+' 的场景与提示。'})[s.recommendation]));
      const rows=expand(body,'逐次结果与用量');
      for(const t of r.trials)rows.append(element('p','第 '+t.caseNumber+' 题 · '+(t.arm||(t.result?'未揭盲':'未回传'))+' · '+
        (t.invalid?issues[t.invalid]:t.arm?t.passed?'通过':'未通过':'等待')+' · '+(t.result?.totalTokens??'未知')+' Token · '+usd(t.result?.costMicrousd)));
      if(!pending.length&&!remaining){
        const next=expand(body,'调整实验副本并重新审批 · 不修改真实记忆');
        const kind=field(next,'方式','retest',{retest:'原条件复测',scope:'限定题型',rewrite:'改写副本',frequency:'调整自动提示间隔',rollback:'回退到上次副本'});
        const target=field(next,'改写范围','memory',{memory:'记忆',prompt:'提示',skills:'技能',focus:'单项样本'});
        const value=field(next,'题型、改写内容或间隔题数','','multi'),reason=field(next,'调整原因','');
        next.append(button('创建新版预览',async()=>{
          const result=await call('adjust',{id,kind:kind.value,reason:reason.value,...(kind.value==='rewrite'?{target:target.value}:{}),
            ...(value.value.trim()?{value:value.value}:{})});
          await report(result.id);
        }));
      }
    }
    toolbar.append(button('实验列表',list));
    try{await list();}catch(e){error.textContent=e.message;}
  }
  return {mount};
})();
