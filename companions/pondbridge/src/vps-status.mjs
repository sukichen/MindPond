import {execFile} from 'node:child_process';
import {lstatSync,readFileSync} from 'node:fs';
import {isIP} from 'node:net';
import path from 'node:path';
import {promisify} from 'node:util';

const execute=promisify(execFile);
const publicKey=/^[A-Za-z0-9+/]{43}=$/;
const failures={
  busy:'VPS 正在处理另一条 VPN 命令。',
  old_config_missing:'VPS 没有可启动的旧 wg0 配置。',
  old_start_failed:'VPS 上的旧 wg0 未能启动。',
  tools_missing:'VPS 缺少 WireGuard 或防火墙命令。',
  forwarding_disabled:'VPS 未开启 IPv4 转发。本轮未部署新隧道。',
  existing_config:'VPS 已有同名 WireGuard 接口或配置，本轮未覆盖。',
  different_peer:'新隧道已经绑定另一个手机公钥，本轮未替换。',
  port_in_use:'VPS 的 UDP 45100 已占用。',
  route_conflict:'新隧道的 10.87.80.0/24 与 VPS 路由重叠。',
  no_uplink:'未确认 VPS 的 IPv4 出口。',
  new_start_failed:'新隧道未能启动。已尝试清理相应防火墙规则，配置保留供重试。',
  new_unverified:'VPS 回报启动，但 WireGuard 监听或公钥未核验。请检查状态。',
};
export const vpsTool={name:'pond_vps_status',description:'只读检查已配置 VPS 的 WireGuard 接口、手机握手和 UDP 转发。无需参数。',inputSchema:{type:'object',properties:{},additionalProperties:false}};

export class VpsStatus{
  constructor({roleId,host,user,identityFile,knownHostsFile},runner=execute){
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(roleId??'')||!isIP(host??'')||!/^[a-z_][a-z0-9_-]{0,31}$/.test(user??''))throw Error('无效的 VPS 检查配置');
    for(const file of [identityFile,knownHostsFile]){
      if(typeof file!=='string'||!path.isAbsolute(file)||/[\r\n\0]/.test(file))throw Error('VPS SSH 文件路径无效');
      const info=lstatSync(file);
      if(!info.isFile()||info.uid!==process.getuid()||info.mode&0o077)throw Error('VPS SSH 文件必须仅供宿主用户读取');
    }
    Object.assign(this,{roleId,host,user,identityFile,knownHostsFile,runner});
  }
  static load(file){
    let contents;
    try{contents=readFileSync(file,'utf8');}catch(e){if(e.code==='ENOENT')return null;throw e;}
    return new VpsStatus(JSON.parse(contents));
  }
  async remote(command,signal,{write=false}={}){
    signal.throwIfAborted();
    let stdout;
    try{
      ({stdout}=await this.runner('/usr/bin/ssh',[
        '-nT','-F','/dev/null','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
        '-o','GlobalKnownHostsFile=/dev/null','-o','UpdateHostKeys=no','-o','IdentityAgent=none',
        '-o','IdentitiesOnly=yes','-o','ClearAllForwardings=yes','-o','ConnectTimeout=6',
        '-o',`UserKnownHostsFile=${this.knownHostsFile}`,'-i',this.identityFile,`${this.user}@${this.host}`,command,
      ],{env:{PATH:'/usr/bin:/bin',LANG:'C'},signal,timeout:write?45000:12000,maxBuffer:4096}));
    }catch(e){
      signal.throwIfAborted();
      const error=String(e.stderr||'');
      if(/Permission denied/i.test(error))throw Error('VPS SSH 端口已响应，但专用密钥尚未获授权。请从 VPS 控制台运行配套的 WireGuard 安装脚本。');
      if(/host key/i.test(error))throw Error('VPS SSH 主机身份无法验证。');
      if(write)throw Error('VPS 未返回可核验的写操作结果。可能需要升级 VPS 上的处理脚本。请先查状态再重试。');
      throw Error('VPS SSH 检查失败或超时，未读取服务器状态。');
    }
    return stdout.trim();
  }
  async check(signal){
    const stdout=await this.remote('pondbridge-wg-status',signal);
    const result=/^pondbridge-wg-v1\nport=(\d{1,5}|unknown)\npeer=(present|absent|unknown)\nhandshake=(\d{1,12}|unknown)\nudp45000=(\d{1,5}|direct|absent|unknown)(?:\nwgpond=(active|inactive|unknown)(?:\nwgpond_handshake=(\d{1,12}|unknown))?)?$/.exec(stdout);
    if(!result)throw Error('VPS 未返回预期的诊断报告，请检查诊断命令是否已安装。');
    const [,port,peer,handshake,forward,managed,managedHandshake]=result;
    return {checkedAt:new Date().toISOString(),listenPort:port==='unknown'?null:Number(port),phonePeer:peer,phoneLastHandshakeUnix:handshake==='unknown'?null:Number(handshake),udp45000:/^\d+$/.test(forward)?Number(forward):forward,managedTunnel:managed||'unknown',managedLastHandshakeUnix:managedHandshake&&managedHandshake!=='unknown'?Number(managedHandshake):null};
  }
  async change(action,key,signal){
    if(action!=='restore'&&(action!=='deploy'||!publicKey.test(key??'')))throw Error('请提供手机 WireGuard 公钥。');
    const command=action==='restore'?'pondbridge-wg-restore':'pondbridge-wg-deploy '+key;
    const response=await this.remote(command,signal,{write:true});
    const failure=/^pondbridge-vpn-error:([a-z_]+)$/.exec(response);
    if(failure)throw Error(failures[failure[1]]||'VPS 拒绝执行这项 VPN 操作。');
    if(action==='restore'){
      const restored=/^pondbridge-vpn-restored:(\d{1,5})$/.exec(response);
      if(restored)return `旧 WireGuard 接口 wg0 已运行，监听 UDP ${restored[1]}。请用原来的手机配置重连。`;
    }else{
      const deployed=/^pondbridge-vpn-deployed:([A-Za-z0-9+/]{43}=)$/.exec(response);
      if(deployed)return [
        '服务器已启动并启用新的手机 WireGuard 隧道。请在生成该公钥的手机隧道中填写以下参数。',
        '本机地址 10.87.80.2/32 · DNS 1.1.1.1',
        `对端公钥 ${deployed[1]}`,
        `端点 ${this.host}:45100 · 允许的 IP 0.0.0.0/0 · 持续保活 25 秒`,
        '手机握手和雨云外部 UDP 放行需在连接后核对。',
      ].join('\n');
    }
    throw Error('VPS 未返回可核验的写操作结果。请先查状态再重试。');
  }
}
