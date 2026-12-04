import {execFile,spawn} from 'node:child_process';
import {existsSync,fstatSync,readSync} from 'node:fs';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const env={LANG:'C',LC_ALL:'C',CUPS_SERVER:'/run/cups/cups.sock'};
const queueName=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,126}$/;
const optionName=/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const optionValue=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const orientations={portrait:3,landscape:4,'reverse-landscape':5,'reverse-portrait':6};
const numberUp=['1','2','4','6','9','16'];
const driverLabels={
  PageSize:'纸张尺寸',MediaType:'纸张类型',ColorModel:'色彩模式',Duplex:'单双面（NoTumble 长边，Tumble 短边）',
  InputSlot:'进纸来源',OutputBin:'出纸位置',cupsPrintQuality:'打印质量','print-scaling':'页面缩放（none 原尺寸，fit 适合页面）',
};
const jobOptions=[
  {name:'copies',label:'份数',default:'1',range:'1–99'},
  {name:'page-ranges',label:'页码范围（如 1,3-5）',default:null},
  {name:'orientation',label:'方向（默认使用 PDF 方向）',choices:Object.keys(orientations),default:null},
  {name:'number-up',label:'每面合印页数',choices:numberUp,default:'1'},
];

const usage={
  lookup:{action:'printers'},
  capabilities:{action:'printers',printer:'X1'},
  submit:{action:'print',printer:'X1',path:'作业/练习.pdf',options:{Duplex:'DuplexNoTumble','print-scaling':'none',copies:'2'}},
  rules:'path 使用角色目录中的 PDF 相对路径（最多 25 MB）。printer 用队列名或唯一短名。options 可省略，提供时用字符串键值对，选项名和可用值由 printers 返回。',
  commands:'/printers X1 查看选项。/print X1 作业/练习.pdf | Duplex=DuplexNoTumble print-scaling=none copies=2 提交。',
};

export const printHelp=`打印用法\n${usage.rules}\n${usage.commands}\n也可直接对角色说“用黑白 X1 双面长边打印刚才的练习，按原尺寸打两份”。`;

export class PrintError extends Error {
  constructor(code,message,{field,expected,submission='not_submitted',job,status=400}={}){
    super(message);
    Object.assign(this,{code,field,expected,submission,job,status});
  }

  response(){
    const {code,message,field,expected,submission,job}=this;
    const retry=submission==='unknown'?'check_queue':submission==='submitted'?'none':this.status===403?'request_owner':this.status===503?'after_recovery':'after_correction';
    return {ok:false,error:{code,message,field,expected,submission,job,retry},usage};
  }
}

export function describePrintFailure(error){
  if(!(error instanceof PrintError))return '打印状态待核对，请先检查 CUPS 队列。\n\n'+printHelp;
  const state=error.submission==='unknown'?'':error.submission==='submitted'?'\n已提交的作业 '+error.job+'。':'\n本次未提交打印。';
  const expected=Array.isArray(error.expected)?'\n可用项 '+error.expected.join('、'):'';
  return `${error.message}${expected}${state}\n\n${printHelp}`;
}

export function validatePrintCall(args){
  const {action,printer}=args;
  const allowed=action==='print'?['action','printer','path','options','source']:['action','printer'];
  const extra=Object.keys(args).find(name=>!allowed.includes(name));
  if(extra)throw new PrintError('UNEXPECTED_FIELD',`此动作不接受 ${extra} 参数。`,{field:extra,expected:allowed});
  if(printer!==undefined&&(typeof printer!=='string'||!queueName.test(printer)))throw new PrintError('INVALID_PRINTER','printer 须为队列名或短名，例如 X1。',{field:'printer',expected:'X1'});
  if(args.source!==undefined&&args.source!=='workspace')throw new PrintError('INVALID_SOURCE','只能打印角色目录中的 PDF。',{field:'source',expected:'workspace'});
}

const printModifiers=/^(?:(?:请你|请|麻烦你|麻烦|劳驾|能不能|可不可以|能否|可以|能|帮我|给我|替我|直接|现在|再|也|顺便)\s*)+/;
const printAction='打印(?!机|选项|设置|权限|功能|队列|驱动|效果|原理|指令|教程|成本|能力|会|时|失败|不出|不了)|印(?:一下|一份|出来)|打(?:出来|[一两二三四五六七八九十\\d]+份)';
const printCommand=new RegExp(`^(?:${printAction}|(?:用|拿|通过|在|把|将)[^，,。！？?；;：:]{1,100}?(?:${printAction}))`);

export function printRequested(message){
  // Inspect the owner's message header only. Quoted examples, pasted articles,
  // attachment contents, recalled memory and role replies cannot authorize a job.
  const firstLine=message.trim().split(/[\r\n]/,1)[0];
  const unquoted=firstLine.replace(/“[^”]*”|「[^」]*」|『[^』]*』|`[^`]*`|"[^"]*"/g,' 文档 ');
  const header=unquoted.split(/[：:]/,1)[0];
  const negative=/(?:别|不要|不用|无需|暂不|不必|不想|禁止)\s*(?:(?:再|先|实际|真的|帮我|给我|去|直接|提交)\s*)*(?:打印(?!机)|出纸|打出来|印出来)/;
  if(negative.test(header)||/^(?:只|仅)(?:需要|想|要)?\s*(?:查|问|了解|看看|确认|预览|列出)/.test(header))return false;
  if(/^(?:请|帮我)?打印[：:]/.test(firstLine))return /^(?:请|帮我)?打印[：:]\s*\S/.test(message.trim())&&!negative.test(unquoted.slice(header.length+1));
  return header.split(/[。！!？?；;，,]/).some(sentence=>{
    const command=sentence.trim().replace(printModifiers,'');
    const question=/(?:怎么|如何|为什么|是否|会不会|能不能|能否|可不可以|支持|什么区别|什么意思)/.test(command)||/(?:打印|印|打)(?:一下)?(?:吗|么|行吗|可以吗)$/.test(command);
    return !question&&printCommand.test(command);
  });
}

export function driverPrintOptions(stdout){
  const result=[];
  for(const line of stdout.split(/\r?\n/)){
    const [,name,label,tokens]=/^([^/\s:]+)\/([^:]+):\s*(.*)$/.exec(line)||[];
    if(!optionName.test(name??''))continue;
    const values=tokens.trim().split(/\s+/).filter(token=>optionValue.test(token.replace(/^\*/,'')));
    const choices=[...new Set(values.map(token=>token.replace(/^\*/,'')).filter(value=>!value.startsWith('Custom.')))];
    const initial=values.find(token=>token.startsWith('*'))?.slice(1);
    if(choices.length)result.push({name,label:Object.hasOwn(driverLabels,name)?driverLabels[name]:label,choices,default:choices.includes(initial)?initial:null});
  }
  return result;
}

export function printOptions(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length>20)throw new PrintError('INVALID_OPTIONS','options 须为最多 20 项的字符串键值对象。',{field:'options',expected:usage.submit.options});
  return Object.fromEntries(Object.entries(input).sort(([a],[b])=>a.localeCompare(b)).map(([name,value])=>{
    if(!optionName.test(name))throw new PrintError('INVALID_OPTION_NAME','打印选项名称格式无效。',{field:'options',expected:'使用 printers 返回的选项名称'});
    if(typeof value!=='string'||!value||value.length>100)throw new PrintError('INVALID_OPTION_VALUE',`${name} 须为 1–100 字符的字符串。`,{field:`options.${name}`,expected:'string'});
    return [name,value];
  }));
}

export function printJobArgs(options,driverOptions){
  const {copies='1','page-ranges':pages,orientation,'number-up':nup,...driver}=options;
  if(!/^[1-9][0-9]?$/.test(copies))throw new PrintError('INVALID_OPTION_VALUE','copies 请选择 1–99 份。',{field:'options.copies',expected:'1–99'});
  const args=['-n',copies];
  if(pages!==undefined){
    if(!/^[1-9]\d{0,4}(?:-[1-9]\d{0,4})?(?:,[1-9]\d{0,4}(?:-[1-9]\d{0,4})?)*$/.test(pages)||pages.split(',').some(range=>{const [first,last]=range.split('-');return last&&Number(last)<Number(first);}))throw new PrintError('INVALID_OPTION_VALUE','page-ranges 请填页码或顺序正确的范围，例如 1,3-5。',{field:'options.page-ranges',expected:'1,3-5'});
    args.push('-P',pages);
  }
  if(orientation!==undefined){
    if(!Object.hasOwn(orientations,orientation))throw new PrintError('INVALID_OPTION_VALUE','orientation 的值不支持。',{field:'options.orientation',expected:Object.keys(orientations)});
    args.push('-o',`orientation-requested=${orientations[orientation]}`);
  }
  if(nup!==undefined){
    if(!numberUp.includes(nup))throw new PrintError('INVALID_OPTION_VALUE','number-up 的值不支持。',{field:'options.number-up',expected:numberUp});
    args.push('-o',`number-up=${nup}`);
  }
  for(const [name,value] of Object.entries(driver)){
    const option=driverOptions.find(option=>option.name===name);
    if(!option)throw new PrintError('UNSUPPORTED_OPTION',`这台打印机没有提供 ${name}。`,{field:`options.${name}`,expected:[...driverOptions,...jobOptions].map(option=>option.name)});
    if(!option.choices.includes(value))throw new PrintError('INVALID_OPTION_VALUE',`${name} 的值不受这台打印机支持。`,{field:`options.${name}`,expected:option.choices});
    args.push('-o',`${option.name}=${value}`);
  }
  return args;
}

export function describePrintOptions({printer,options}){
  const lines=options.map(({name,label,choices,range,default:initial})=>`${name} · ${label}${initial!==null?' · 默认 '+initial:''}${choices?'\n'+choices.join('、'):range?' · '+range:''}`);
  return [printer,...lines,usage.commands].join('\n\n');
}

export function parsePrintCommand(input){
  const args=/^(\S+)\s+([^\r\n]+)$/.exec(input);
  if(!args)throw new PrintError('INVALID_COMMAND','/print 需要打印机和 PDF 相对路径。',{expected:usage.commands});
  const [,printer,target]=args;
  const separator=/\.pdf\s+\|\s+/i.exec(target);
  if(!separator)return {printer,path:target,options:{}};
  const path=target.slice(0,separator.index+4),tail=target.slice(separator.index+separator[0].length);
  const options=new Map();
  for(const entry of tail.split(/\s+/)){
    const pair=/^([A-Za-z][A-Za-z0-9_.-]{0,63})=([^=\s]+)$/.exec(entry);
    if(!pair||options.has(pair[1]))throw new PrintError('INVALID_OPTIONS','每项打印选项请用 选项=值，多个选项用空格分开，名称不能重复。',{field:'options',expected:usage.submit.options});
    options.set(pair[1],pair[2]);
  }
  return {printer,path,options:printOptions(Object.fromEntries(options))};
}

export class LocalPrinter {
  static available(){return ['/usr/bin/lpstat','/usr/bin/lp'].every(existsSync);}

  async list(signal){
    try{
      const {stdout}=await exec('/usr/bin/lpstat',['-e'],{env,signal,timeout:5000,maxBuffer:16384});
      return {ok:true,printers:[...new Set(stdout.split(/\r?\n/).filter(name=>queueName.test(name)))],usage};
    }catch{throw new PrintError('CUPS_UNAVAILABLE','无法读取本机 CUPS 打印机，请检查打印服务。',{status:503});}
  }

  async #queue(printer,signal){
    const {printers}=await this.list(signal);
    const alias=typeof printer==='string'&&queueName.test(printer)?printer.toLowerCase():'';
    const matches=alias?printers.filter(name=>name.toLowerCase()===alias||name.toLowerCase().split('_').includes(alias)):[];
    const queue=printer?printers.find(name=>name===printer)||(matches.length===1?matches[0]:null):printers.length===1?printers[0]:null;
    if(!printers.length)throw new PrintError('NO_PRINTERS','本机 CUPS 暂无可用打印机。',{status:503});
    if(!queue)throw new PrintError(printer?'UNKNOWN_PRINTER':'PRINTER_REQUIRED',printer?'这个队列或短名无法唯一匹配打印机。':'有多台打印机，请指定一台。',{field:'printer',expected:printers});
    return queue;
  }

  async #driverOptions(queue,signal){
    try{
      const {stdout}=await exec('/usr/bin/lpoptions',['-p',queue,'-l'],{env,signal,timeout:6000,maxBuffer:32768});
      return driverPrintOptions(stdout);
    }catch{throw new PrintError('CAPABILITIES_UNAVAILABLE','无法读取这台打印机的驱动选项，请检查 CUPS。',{field:'printer',status:503});}
  }

  async options(printer,signal){
    const queue=await this.#queue(printer,signal);
    return {ok:true,printer:queue,options:[...await this.#driverOptions(queue,signal),...jobOptions],usage};
  }

  async submit(fd,printer,signal,input){
    const stat=fstatSync(fd),header=Buffer.alloc(5);
    if(!stat.isFile()||stat.nlink!==1||stat.size>25*1024*1024||readSync(fd,header,0,5,0)!==5||header.toString()!=='%PDF-')throw new PrintError('INVALID_PDF','请选择角色目录内不超过 25 MB 的有效 PDF。',{field:'path'});
    const options=printOptions(input),queue=await this.#queue(printer,signal);
    const driver=Object.keys(options).some(name=>!jobOptions.some(option=>option.name===name))?await this.#driverOptions(queue,signal):[];
    const args=printJobArgs(options,driver);
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(12000)]);
    if(deadline.aborted)throw new PrintError('PRINT_CANCELLED','打印请求已停止。',{status:409});
    return new Promise((resolve,reject)=>{
      const child=spawn('/usr/bin/lp',['-d',queue,...args,'-t','Pondbridge PDF','-'],{env,signal:deadline,killSignal:'SIGKILL',stdio:[fd,'pipe','pipe']});
      let output='',diagnostic='';
      child.stdout.setEncoding('utf8').on('data',chunk=>{output=(output+chunk).slice(0,1024);});
      child.stderr.setEncoding('utf8').on('data',chunk=>{diagnostic=(diagnostic+chunk).slice(0,300);});
      const uncertain=()=>{
        const reason=diagnostic.replace(/\s+/g,' ').trim();
        reject(new PrintError('SUBMISSION_UNKNOWN','CUPS 接单未确认，请先检查打印队列。'+(reason?' CUPS '+reason:''),{submission:'unknown',status:502}));
      };
      child.on('error',error=>{
        if(['ENOENT','EACCES'].includes(error.code))reject(new PrintError('CUPS_UNAVAILABLE','本机无法启动 CUPS 打印命令。',{status:503}));
        else uncertain();
      });
      child.on('close',code=>{
        const job=/^request id is (\S+-\d+)(?:\s|$)/.exec(output)?.[1];
        if(code===0&&job)resolve({ok:true,queued:true,submission:'submitted',printer:queue,job,options:{copies:'1',...options}});else uncertain();
      });
    });
  }
}
