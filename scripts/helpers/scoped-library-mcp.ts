/** Exercise the actual trusted library catalog. Public agent sessions use the role catalog. */
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import type {GraphMemory} from '../../src/core/graph-memory.js';
import {createMemoryMcpServer} from '../../src/mcp-service.js';
import {readNetworkConfiguration,tokenDigest} from '../../src/integrations/network-config.js';

export const decode=(result:any)=>JSON.parse(result.content.find((c:any)=>c.type==='text').text);

export async function call(client:Client,name:string,args:Record<string,unknown>={}) {
  const result=await client.callTool({name,arguments:args});
  assert(!result.isError,JSON.stringify(result));
  return decode(result);
}

export async function denied(client:Client,name:string,args:Record<string,unknown>) {
  const result=await client.callTool({name,arguments:args});
  assert(result.isError,name+' unexpectedly succeeded');
  return decode(result);
}

export async function libraryMcp(graph:GraphMemory,principal:string,sessionId:string,personalId=principal) {
  const service=createMemoryMcpServer(graph,{toolProfile:'work',trusted:{
    v:1,principal,domains:[{kind:'personal',id:personalId}],sessionId,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER,
  }});
  const client=await connect(service);
  return {
    call:(name:string,args?:Record<string,unknown>)=>call(client,name,args),
    denied:(name:string,args:Record<string,unknown>)=>denied(client,name,args),
    async [Symbol.asyncDispose](){await service.close();await client.close();},
  };
}

type Service=ReturnType<typeof createMemoryMcpServer>;
async function connect(service:Service) {
  const client=new Client({name:'library-fixture',version:'1'});
  const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([service.server.connect(serverTransport),client.connect(clientTransport)]);
  return client;
}

export class GrantedClients {
  private readonly connections=new Map<Client,Service>();
  readonly tokens=new Map<string,string>();
  constructor(private configFile:string) {}

  async connect(graph:GraphMemory,principal:string) {
    const tokenHash=tokenDigest(this.tokens.get(principal)!);
    const grant=async()=>(await readNetworkConfiguration(this.configFile)).grants.find(g=>g.principal===principal&&g.tokenHash===tokenHash);
    const initial=await grant();
    if(!initial)throw Error('Fixture grant missing');
    const service=createMemoryMcpServer(graph,{
      toolProfile:initial.toolProfile,trusted:{v:1,principal,domains:initial.domains,sessionId:'fixture:'+principal,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER},
      authorizeWait:async()=>{if(!await grant())throw Error('scope_denied: fixture grant revoked');},
    });
    const client=await connect(service);
    this.connections.set(client,service);
    return client;
  }

  beginShutdown(){for(const service of this.connections.values())service.beginShutdown();}
  async close(){
    this.beginShutdown();
    await Promise.all([...this.connections].map(async ([client,service])=>{await service.close();await client.close();}));
    this.connections.clear();
  }
}
