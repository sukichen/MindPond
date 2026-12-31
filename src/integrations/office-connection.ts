import {MindPondError} from '../core/errors.js';
/** One public configuration contract for the workbench and native CLI bundles.
 * Inputs contain secret variable names only; this module never reads credentials. */
import { createHash } from 'node:crypto';
import {z} from 'zod';
import {renderOpenCodeSessionPlugin,renderOpenCode2Compaction} from './host-correlation.js';
import {codexCompactHooks,compactEndpoint} from './compact-host.js';
import {renderOpenCodeContextPlugin} from './opencode-context.js';
import { OFFICE_WAIT_MS, OFFICE_TOOL_TIMEOUT_MS, OFFICE_TOOL_TIMEOUT_SECONDS, officeWaitCapacity } from '../core/office-wait-policy.js';

/** Ordinary MCP needs no harness-specific chat metadata. Native chat isolation
 * is an explicit enhancement, never inferred from a client product name. */
export const codexApprovalProfile=z.enum(['inspection','reviewer','supervisor']);

export const DEFAULT_OFFICE_IDENTITY='connection' as const;

export const OFFICE_CAPABILITIES = {
  version: 'mindpond.office.v1',
  wait: { defaultMs: OFFICE_WAIT_MS, maxMs: OFFICE_WAIT_MS, toolTimeoutMs: OFFICE_TOOL_TIMEOUT_MS, wakesStoppedHost: false, capacity:officeWaitCapacity() },
  messages: { defaultPageSize: 10, maxPageSize: 20, defaultContextBytes: 16384, maxContextBytes: 65536 },
  discussions:{maxParticipants:8,maxRoomsPerOffice:16,temporary:true,oneActiveRoomPerRole:true},
  scripts:{rolePrivate:true,officeShared:true,maxBytes:131072,executesCode:false},
  correlation: 'Standard connection identity pairs Office/Memory with no host changes; shared configuration shares one role. Use native chat identity for separate roles per chat; colleague accounts require it. Missing identity is an error, never a human fallback.',
  memory: 'Separate Memory MCP binds to this chat’s approved role. Humans see all knowledge; roles read their own knowledge, human-assigned independent copies and member-office knowledge. Office entries may be human-locked against role changes; inherited clone memories are read-only.'
} as const;

/** Both endpoints share a public prefix. Reject ambiguous paths instead of
 * exporting an apparently valid configuration for the wrong service. */
export function memoryMcpEndpoint(value:string) {
  const url=new URL(value);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||! /\/mcp\/?$/.test(url.pathname)||/\/memory\/mcp\/?$/.test(url.pathname))throw new Error('Office MCP address must end in /mcp and contain no credentials, query or fragment');
  url.pathname=url.pathname.replace(/\/mcp\/?$/,'/memory/mcp');return url.href;
}

export function officeConnection(o: {
  host:string;id:string;url:string;tokenEnv?:string;sessionLabel?:string;name?:string;
  identityMode?:'connection'|'native';accountAccess?:'personal'|'collaborator';
  leanCatalog?:boolean;contextPlugin?:boolean;approvalProfile?:z.infer<typeof codexApprovalProfile>;
  compactResume?:boolean;openCode2?:boolean;
}): {
  env: string; name: string;identityMode:'connection'|'native'; leanCatalog?:boolean; warnings: string[]; capabilities: typeof OFFICE_CAPABILITIES;
  place: string; text: string; docs: string | null; config?: Record<string, unknown>;files?:Record<string,string>;
  contextPlugin?:{filename:string;source:string};
} {
  if(o.approvalProfile&&o.host!=='codex')throw new MindPondError('invalid_input','逐工具审批模板仅适用于 Codex。');
  const url = new URL(o.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Use an HTTP MCP endpoint without credentials, query or fragment');
  const compact=(s:string)=>s.length<=90?s:s.slice(0,64)+'_'+createHash('sha256').update(s).digest('hex').slice(0,16);
  const env = o.tokenEnv ?? 'MINDPOND_' + compact(o.id.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()) + '_TOKEN';
  const name = o.name ?? 'mindpond_' + compact(o.id.replace(/[^A-Za-z0-9_]/g, '_'));
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(env) || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) throw new Error('Invalid public configuration identifier');
  if (o.sessionLabel && !/^[A-Za-z0-9_.:-]{1,128}$/.test(o.sessionLabel)) throw new Error('Invalid session label');
  const colleague=o.accountAccess==='collaborator';
  if(colleague&&o.identityMode==='connection')throw new MindPondError('invalid_input','同事账户须使用逐聊天身份。');
  const connectionScoped=(o.identityMode??(colleague?'native':DEFAULT_OFFICE_IDENTITY))==='connection';
  if(o.compactResume&&(connectionScoped||!['opencode','codex'].includes(o.host)||o.approvalProfile))
    throw new MindPondError('invalid_input','自动接续需要 OpenCode 或 Codex 的逐聊天连接，不能与受限审批模板合用。');
  if(o.openCode2&&(!o.compactResume||o.host!=='opencode'))
    throw new MindPondError('invalid_input','请选择 OpenCode 的逐聊天自动接续模板。');
  const handoff=o.compactResume?{url:url.href,tokenEnv:env}:undefined;
  if(handoff)try{compactEndpoint(handoff);}catch{throw new MindPondError('invalid_input','自动接续需要 HTTPS 或本机回环地址。');}
  if(o.contextPlugin&&(o.host!=='opencode'||!connectionScoped))
    throw new MindPondError('invalid_input','独立正文去重插件只适用于 OpenCode 通用连接。');
  const headers:Record<string,string> = connectionScoped?{'X-MindPond-Identity':'connection'}:o.sessionLabel&&!['codex','opencode'].includes(o.host) ? { 'X-MindPond-Session': o.sessionLabel } : {};
  if(o.leanCatalog)headers['X-MindPond-Catalog']='lean';
  const warnings = [
    ...(url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? ['远程明文 HTTP 会暴露凭据，请改用 HTTPS。'] : []),
    ...(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? ['这是本机地址，其他机器需要可达的中心地址。'] : [])
  ];
  const memoryName=o.name==='mindpond_office'?'mindpond_memory':compact('mindpond_memory_'+o.id.replace(/[^A-Za-z0-9_]/g,'_'));
  const memoryUrl=memoryMcpEndpoint(o.url);
  if(handoff)warnings.push('会把已绑定角色的压缩摘要发到此 MindPond 服务，供下次接续。摘要可能包含私密内容。仅在信任的工作区启用。');
  warnings.push(connectionScoped?'通用连接身份：共享这份配置的聊天共享一个角色；需要不同角色时创建独立连接。无需插件，Office 和 Memory 身份一致。':'逐聊天身份：需要宿主提供可靠聊天标识，请在实际客户端验证。支持的 Codex 可提供 threadId，OpenCode 可选会话插件。'+(colleague?'同事账户缺少聊天标识时无法使用，请检查宿主配置。':'不支持时可为个人账户使用通用连接身份。'));
  const base = { env, name,...(o.leanCatalog?{leanCatalog:true}:{}),identityMode:connectionScoped?'connection' as const:'native' as const, warnings, capabilities: OFFICE_CAPABILITIES };
  if (o.host === 'codex') {
    const officeTools=['role_sync','office_guided_task_read','office_model_check','office_context'];
    if(o.approvalProfile&&o.approvalProfile!=='inspection')officeTools.push('office_guided_task','office_material');
    if(o.approvalProfile==='supervisor')officeTools.push('office_directory');
    const text=[name,memoryName].map((entry,i)=>{
      // These presets do not grant memory_action, even for describe.
      // Pin the Memory constraints even on a server defaulting to lean.
      // Office presets already include office_context for schema reads.
      const selected=i===1&&o.approvalProfile?{...headers,'X-MindPond-Catalog':'compact'}:headers;
      const codexHeaders=Object.entries(selected).map(([k,v])=>JSON.stringify(k)+' = '+JSON.stringify(v)).join(', ');
      const connection=`[mcp_servers.${entry}]\nurl = ${JSON.stringify(i===0?o.url:memoryUrl)}\nbearer_token_env_var = ${JSON.stringify(env)}\ntool_timeout_sec = ${OFFICE_TOOL_TIMEOUT_SECONDS}\n${codexHeaders?'http_headers = { '+codexHeaders+' }\n':''}`;
      if(!o.approvalProfile)return connection;
      const tools=i===0?officeTools:['memory_identity','memory_brief','memory_get'];
      return connection+`default_tools_approval_mode = "prompt"\nenabled_tools = ${JSON.stringify(tools)}\n`+
        tools.map(tool=>`\n[mcp_servers.${entry}.tools.${tool}]\napproval_mode = "approve"\n`).join('');
    }).join('\n');
    return {...base,text,...(handoff?{files:{'.codex/hooks.json':codexCompactHooks(handoff)}}:{}),place:'Codex 的 ~/.codex/config.toml（或可信项目的 .codex/config.toml）',
      docs:'https://learn.chatgpt.com/docs/config-file/config-reference'};
  }
  const config = o.host === 'opencode' ? { mcp: { [name]: { type: 'remote', url: o.url, oauth: false, headers: { Authorization: `Bearer {env:${env}}`, ...headers }, timeout: OFFICE_TOOL_TIMEOUT_MS },[memoryName]:{type:'remote',url:memoryUrl,oauth:false,headers:{Authorization:`Bearer {env:${env}}`,...headers},timeout:OFFICE_TOOL_TIMEOUT_MS} } }
    : { mcpServers: { [name]: { type: 'http', url: o.url, headers: { Authorization: 'Bearer ${' + env + '}', ...headers }, timeout: OFFICE_TOOL_TIMEOUT_MS },[memoryName]:{type:'http',url:memoryUrl,headers:{Authorization:'Bearer ${'+env+'}',...headers},timeout:OFFICE_TOOL_TIMEOUT_MS} } };
  if(o.openCode2&&handoff){
    const server=(target:string)=>({type:'remote',url:target,oauth:false,codemode:false,protocol:'legacy',
      headers:{Authorization:`Bearer {env:${env}}`,...headers},timeout:{execution:OFFICE_TOOL_TIMEOUT_MS}});
    const v2={mcp:{servers:{[name]:server(o.url),[memoryName]:server(memoryUrl)}}};
    return {...base,config:v2,text:JSON.stringify(v2,null,2)+'\n',place:'OpenCode 2.x 的 opencode.json 与项目插件目录',
      files:{['.opencode/plugins/mindpond-compact-'+name+'/index.ts']:renderOpenCode2Compaction(handoff)},
      docs:'https://opencode.ai/docs/build/plugins/server'};
  }
  if (o.host === 'opencode' || o.host === 'claude') return { ...base, config,
    ...(o.contextPlugin?{contextPlugin:{filename:'mindpond-context-'+name+'.js',
      source:renderOpenCodeContextPlugin([name+'_',memoryName+'_'])}}:{}),
    ...(o.host==='opencode'&&!connectionScoped?{files:{['.opencode/plugins/mindpond-session-'+o.id.replace(/[^A-Za-z0-9_-]/g,'_')+'.js']:renderOpenCodeSessionPlugin({tokenEnv:env,prefixes:[name+'_',memoryName+'_'],compactResume:handoff})}}:{}),
    place: o.host === 'opencode' ? (connectionScoped?'OpenCode 的 ~/.config/opencode/opencode.json（或项目的 opencode.json）':'OpenCode 的 opencode.json（同时安装会话插件）') : 'Claude Code .mcp.json', text: JSON.stringify(config, null, 2) + '\n',
    docs: o.host === 'opencode' ? 'https://opencode.ai/docs/mcp-servers/' : 'https://code.claude.com/docs/en/mcp',
    warnings: [...warnings, ...(o.host === 'opencode' ? ['OpenCode 不同版本对 timeout 的执行范围有差异；配置后请用实际长等待验证，工具发现成功不代表长调用已验证。'] : [])] };
  return { ...base, place: '宿主原生 HTTP MCP 设置（语法需按客户端验证）', docs: null,
    text: `Office Streamable HTTP MCP URL: ${o.url}\nMemory Streamable HTTP MCP URL: ${memoryUrl}\nAuthentication: Bearer supplied by host secret setting\nSecret reference: ${env}\n${Object.entries(headers).map(([k,v])=>'Header: '+k+': '+v+'\n').join('')}Tool timeout: at least ${OFFICE_TOOL_TIMEOUT_SECONDS} seconds\n` };
}

/** One-time secret download for the role's actual current host. Server names
 * match the host template, including its installed OpenCode session plugin. */
export function roleConnectionDownload(o:{host:string;connectorId:string;roleId:string;url:string;token:string}){
  return credentialConnectionDownload({host:o.host,id:o.connectorId,url:o.url,token:o.token,tokenEnv:'MINDPOND_ROLE_TOKEN',identityMode:'native',filename:'mindpond-role-'+o.roleId.slice(0,8)+'-'+o.host});
}
/** Human-requested one-time download; never write the credential into source or logs. */
export function credentialConnectionDownload(o:{host:string;id:string;url:string;token:string;tokenEnv?:string;identityMode?:'connection'|'native';leanCatalog?:boolean;filename?:string}){
  const template=officeConnection(o);
  let text:string,extension:string,mime:string;
  if(o.host==='codex'){
    text=template.text.replace(/^http_headers = .*\n/gm,'').replaceAll('bearer_token_env_var = '+JSON.stringify(template.env),'http_headers = { Authorization = '+JSON.stringify('Bearer '+o.token)+(template.identityMode==='connection'?', "X-MindPond-Identity" = "connection"':'')+(o.leanCatalog?', "X-MindPond-Catalog" = "lean"':'')+' }');
    extension='toml';mime='application/toml';
  }else if(template.config){
    const config=JSON.parse(JSON.stringify(template.config));
    for(const server of Object.values(config.mcp??config.mcpServers) as any[])server.headers.Authorization='Bearer '+o.token;
    text=JSON.stringify(config,null,2)+'\n';extension='json';mime='application/json';
  }else{
    text=template.text+'Credential: '+o.token+'\n';extension='txt';mime='text/plain';
  }
  return {text,mime,filename:(o.filename??'mindpond-'+o.id)+'.'+extension,host:o.host};
}
