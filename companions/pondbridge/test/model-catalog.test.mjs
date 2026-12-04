import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,readFileSync,statSync} from 'node:fs';
import {CodexEngine} from '../src/engines/codex.mjs';
function fixture(t){
 const dir=mkdtempSync('/tmp/pondbridge-model-catalog-'),home=dir+'/isolated',source=dir+'/desktop';for(const p of [home,source])mkdirSync(p);
 const write=(p,n,value)=>writeFileSync(p+'/'+n,JSON.stringify(value));
 const account={auth_mode:'chatgpt',tokens:{account_id:'test-account'}};write(home,'auth.json',account);write(source,'auth.json',account);
 const local={identity:'test-catalog-identity',fetched_at:new Date(Date.now()-3600000).toISOString(),models:[{slug:'old',visibility:'list'}]};
 const current={...local,fetched_at:new Date().toISOString(),models:[{slug:'gpt-6.1-terra',display_name:'GPT-6.1 Terra',visibility:'list',supported_in_api:true,input_modalities:['text','image']},{slug:'hidden-reserve',visibility:'hide',supported_in_api:true}]};
 write(home,'models_cache.json',local);write(source,'models_cache.json',current);
 const engine=new CodexEngine({directory:dir,home,catalogHome:source});engine.ready=async()=>{};engine.rpc=async()=>({data:[{model:'old'}],nextCursor:null});
 t.after(()=>rmSync(dir,{recursive:true,force:true}));return{engine,home,source,write,local,current};
}
test('newer native desktop catalog exposes Terra for the same account and excludes hidden or retired models',async t=>{const f=fixture(t);assert.deepEqual(await f.engine.models(),['gpt-6.1-terra']);assert.equal(await f.engine.supportsImages('gpt-6.1-terra'),true);assert.equal((await f.engine.catalog())[0].displayName,'GPT-6.1 Terra');});
test('another account, mismatched identity, or stale cache can never supply model choices',async t=>{const f=fixture(t);
 f.write(f.source,'auth.json',{auth_mode:'chatgpt',tokens:{account_id:'someone-else'}});assert.deepEqual(await f.engine.models(),['old']);
 f.write(f.source,'auth.json',{auth_mode:'chatgpt',tokens:{account_id:'test-account'}});f.write(f.source,'models_cache.json',{...f.current,identity:'other-identity'});assert.deepEqual(await f.engine.models(),['old']);
 f.write(f.source,'models_cache.json',{...f.current,fetched_at:new Date(Date.now()-48*3600000).toISOString()});assert.deepEqual(await f.engine.models(),['old']);
});
test('native model catalog paginates completely and filters hidden entries without a shared login',async t=>{const f=fixture(t);f.engine.catalogHome=null;const calls=[];f.engine.rpc=async(method,args)=>{calls.push(args);return args.cursor?{data:[{model:'gpt-6.1-terra'}],nextCursor:null}:{data:[{model:'first'},{model:'secret',hidden:true}],nextCursor:'next'};};assert.deepEqual(await f.engine.models(),['first','gpt-6.1-terra']);assert.equal(calls[0].includeHidden,false);assert.equal(calls[1].cursor,'next');});
test('expired isolated sign-in is refreshed only from the same native account, atomically and privately',t=>{
 const f=fixture(t),jwt=exp=>'test.'+Buffer.from(JSON.stringify({exp})).toString('base64url')+'.test';
 const old={auth_mode:'chatgpt',tokens:{account_id:'test-account',access_token:jwt(Math.floor(Date.now()/1000)-1000)}},fresh={auth_mode:'chatgpt',tokens:{account_id:'test-account',access_token:jwt(Math.floor(Date.now()/1000)+7200)}};
 f.write(f.home,'auth.json',old);f.write(f.source,'auth.json',fresh);assert.equal(f.engine.syncNativeLogin(),true);assert.deepEqual(JSON.parse(readFileSync(f.home+'/auth.json','utf8')),fresh);assert.equal(statSync(f.home+'/auth.json').mode&0o777,0o600);
 f.write(f.home,'auth.json',old);f.write(f.source,'auth.json',{...fresh,tokens:{...fresh.tokens,account_id:'different-account'}});assert.equal(f.engine.syncNativeLogin(),false);assert.deepEqual(JSON.parse(readFileSync(f.home+'/auth.json','utf8')),old);
});
