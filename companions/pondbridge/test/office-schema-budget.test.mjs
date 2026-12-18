import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {Office} from '../src/office.mjs';

test('Office consults the actual paged schema before adding a response budget, including after reconnect',async t=>{
  const tools=['role_sync','office_guided_task','office_artifact','office_discussion','office_script','office_clone'];
  const budgeted=new Set(['role_sync','office_guided_task','office_artifact']);
  const received=[],ids=new Set();let listing=0,reconnect=false,epoch=0;
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const data of req)raw+=data;const body=JSON.parse(raw);
    if(body.method==='notifications/initialized'){res.writeHead(204).end();return;}
    assert(!ids.has(body.id),'concurrent requests need distinct JSON-RPC IDs');ids.add(body.id);
    const reply=result=>res.writeHead(200,{'Content-Type':'application/json','Mcp-Session-Id':'fixture-'+epoch}).end(JSON.stringify({jsonrpc:'2.0',id:body.id,result}));
    if(body.method==='initialize'){epoch++;reply({});return;}
    if(body.method==='tools/list'){
      listing++;const start=body.params.cursor?3:0;
      reply({tools:tools.slice(start,start+3).map(name=>({name,inputSchema:{type:'object',properties:budgeted.has(name)?{responseBudgetBytes:{type:'integer'}}:{},additionalProperties:false}})),...(start===0?{nextCursor:'second-page'}:{})});return;
    }
    if(reconnect){reconnect=false;res.writeHead(404).end();return;}
    const {name,arguments:args}=body.params;
    const unknown=Object.keys(args).filter(key=>key!=='responseBudgetBytes');
    assert.deepEqual(unknown,[]);
    if(!budgeted.has(name)&&args.responseBudgetBytes!==undefined){reply({isError:true,content:[{type:'text',text:JSON.stringify({error:{code:'invalid_input'}})}]});return;}
    received.push({name,budget:args.responseBudgetBytes??null});reply({content:[{type:'text',text:'{"ok":true}'}]});
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  const office=new Office({mcpURL:'http://127.0.0.1:'+server.address().port});office.connector=async()=> 'fixture-connector';
  const role={engine:'codex',session:'fixture-current-thread'};
  for(const name of tools)assert.equal((await office.call(role,name,{})).ok,true);
  assert.equal(listing,2);
  assert.deepEqual(received.map(r=>r.budget),[65536,65536,65536,null,null,null]);
  // A replaced MCP session must load its current schema rather than retaining
  // the budget grants of the former session.
  assert.deepEqual(await Promise.all(['role_sync','office_guided_task','office_clone'].map(name=>office.call(role,name,{}))),Array(3).fill({ok:true}));
  budgeted.delete('office_guided_task');reconnect=true;
  assert.equal((await office.call(role,'office_guided_task',{})).ok,true);
  assert.equal(listing,4);assert.equal(received.at(-1).budget,null);
});
