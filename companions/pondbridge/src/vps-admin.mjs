import {createHash,randomBytes} from 'node:crypto';

export const adminTool={name:'pond_vps_plan',description:'在已配置的 VPS 运行 shell 命令。主机模式直接执行；沙箱模式生成待确认预览。以 executed 字段及真实退出码区分。',inputSchema:{
  type:'object',properties:{purpose:{type:'string'},script:{type:'string'}},required:['purpose','script'],additionalProperties:false,
}};

export class CommandPlans {
  constructor(store,{roleId,target,label,command,execute},initialize=true){
    this.db=store.db;Object.assign(this,{roleId,target,label,command,execute});
    this.table=command==='host'?'host_command_plans':'vps_admin_plans';
    if(initialize)CommandPlans.initialize(this.db,this.table);
  }
  static initialize(db,table){
    db.exec(`CREATE TABLE IF NOT EXISTS ${table}(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, role_id TEXT NOT NULL, host TEXT NOT NULL,
      run_id TEXT NOT NULL UNIQUE, purpose TEXT NOT NULL, script TEXT NOT NULL,
      status TEXT NOT NULL, created INTEGER NOT NULL, result TEXT
    );
    UPDATE ${table} SET status='unknown' WHERE status='running';`);
  }
  create(owner,runId,{purpose='',script=''}={}){
    if(typeof purpose!=='string'||!purpose.trim()||purpose.length>120||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069`]/.test(purpose)||
       typeof script!=='string'||!script.trim()||Buffer.byteLength(script)>1200||
       /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069`]/.test(script)){
      throw Error('请提交一段可在 QQ 完整预览的命令，最多 1200 字节，避免控制字符及反引号。');
    }
    if(this.db.prepare(`SELECT 1 FROM ${this.table} WHERE run_id=?`).get(runId))throw Error('本轮已经有一份命令方案。');
    const row={id:randomBytes(6).toString('hex').toUpperCase(),purpose:purpose.trim(),script,status:'pending'};
    this.db.prepare(`INSERT INTO ${this.table} VALUES(?,?,?,?,?,?,?,?,?,NULL)`).run(row.id,owner,this.roleId,this.target,runId,row.purpose,row.script,row.status,Date.now());
    return {id:row.id,preview:this.describe(row)};
  }
  describe(row){
    return `${this.label} ${this.target} · ${row.id}\n${row.purpose}\n\n\`\`\`sh\n${row.script}\n\`\`\`\n${row.status==='pending'?'核对后回复「确认执行 '+row.id+'」':'状态 '+row.status}`;
  }
  forRun(owner,runId){
    return this.db.prepare(`SELECT * FROM ${this.table} WHERE owner=? AND run_id=? AND role_id=? AND host=? AND status='pending'`).get(owner,runId,this.roleId,this.target);
  }
  async runDirect(owner,runId,args,signal){
    const key=runId+':direct:'+createHash('sha256').update(args.script).digest('hex');
    const old=this.db.prepare(`SELECT id,status,result FROM ${this.table} WHERE run_id=? AND owner=? AND role_id=? AND host=?`).get(key,owner,this.roleId,this.target);
    if(old)return {id:old.id,status:old.status,result:old.result||'此命令已受理，请查看回执。'};
    const {id}=this.create(owner,key,args);
    const result=await this.apply(owner,id,signal);
    return {id,status:this.get(owner,id).status,result};
  }
  get(owner,id){
    const row=this.db.prepare(`SELECT * FROM ${this.table} WHERE id=? AND owner=? AND role_id=? AND host=?`).get(id,owner,this.roleId,this.target);
    if(!row)throw Error('当前私聊没有这份命令方案。');
    if(row.status==='pending'&&Date.now()-row.created>15*60*1000)throw Error('命令方案已过期，请让当前角色重新准备。');
    return row;
  }
  invalidatePending(){this.db.prepare(`UPDATE ${this.table} SET status='cancelled' WHERE role_id=? AND status='pending'`).run(this.roleId);}
  async apply(owner,id,signal){
    const row=this.get(owner,id);
    if(row.status!=='pending')return row.result||'方案已处理，未再次执行。';
    if(this.db.prepare(`SELECT 1 FROM ${this.table} WHERE host=? AND status='running'`).get(row.host))throw Error('该设备正在执行另一项操作。');
    signal.throwIfAborted();
    const claim=this.db.prepare(`UPDATE ${this.table} SET status='running' WHERE id=? AND status='pending'`).run(id);
    if(claim.changes!==1)throw Error('方案已经受理。');
    let status='unknown',result='执行结果未确认，请先核对实际状态。';
    try{
      const receipt=await this.execute(row.script,signal);
      if(receipt&&Number.isInteger(receipt.code)){
        status=receipt.code===0?'completed':'failed';
        const output=Array.from(receipt.output||'');
        result=`${this.label} ${id} · 退出码 ${receipt.code}`+(output.length?'\n'+output.slice(0,3000).join('')+(output.length>3000?'\n（输出已截断）':''):'');
      }
    }catch(error){
      result+='\n'+error.message;
    }finally{
      this.db.prepare(`UPDATE ${this.table} SET status=?,result=? WHERE id=?`).run(status,result,id);
    }
    return result;
  }
}

export class VpsAdmin extends CommandPlans{
  constructor(store,ssh){
    super(store,{roleId:ssh.roleId,target:ssh.host,label:'VPS',command:'vps',execute:async(script,signal)=>{
      const command='pondbridge-admin-run '+Buffer.from(script).toString('base64');
      const reply=await ssh.remote(command,signal,{write:true});
      const match=/^pondbridge-admin-v1:(\d{1,3})(?:\n([\s\S]*))?$/.exec(reply);
      return match?{code:Number(match[1]),output:match[2]}:null;
    }});
  }
}

export function directVpsCommand(script,request){
  if(typeof script!=='string'||typeof request!=='string')return false;
  const check=/^(?:systemctl (?:is-active|is-enabled|status) (?:xray|wstunnel-wg0|wg-quick@wg0|wg-quick@wg-pond)(?: --no-pager)?|journalctl -u xray -n (?:[1-9]|[1-4][0-9]|50) --no-pager|ss -ltn|ss -lun|xray run -test -config \/usr\/local\/etc\/xray\/config\.json)$/;
  if(check.test(script)&&!/[\r\n]/.test(script))return true;
  const action=/^systemctl (start|restart|stop) xray$/.exec(script)?.[1];
  if(!action||/[\r\n]/.test(script))return false;
  const verb={start:'启动',restart:'重启',stop:'停止'}[action];
  return new RegExp('^(?:请|帮我|请帮我)?(?:在\\s*VPS\\s*上)?'+verb+'\\s*Xray(?:\\s*服务)?[。！!]?$', 'i').test(request.trim());
}
