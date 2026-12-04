import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const code=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const node=()=>({value:'',textContent:'',disabled:false,options:[],replaceChildren(...options){this.options=options;this.value=options[0]?.value||'';},add(option){this.options.push(option);}});
test('management loads the other engine catalog and saves the exact selected engine/model',async()=>{
 const elements=Object.fromEntries(['manage-engine','manage-model','model-save','model-status','model-hint','engine-recover'].map(id=>[id,node()]));
 const role={id:'r',engine:'opencode',model:'test/flash',status:'active',modelRevision:4},calls=[];
 const context={manageRole:role,manageModelLoad:0,managedModels:new Set(),modelSaving:false,$:s=>elements[s.slice(1)],Option:class{constructor(text,value){Object.assign(this,{text,value});}},state:async()=>{},currentState:{roles:[role]},api:async(path,body)=>{calls.push({path,body});return body?{role:{...role,engine:body.engine,model:body.model},reused:false}:{models:['gpt-6.1-terra'],previousModel:'gpt-6.1-terra',previousSession:true};}};
 context.manage=r=>{context.manageRole=r;};vm.createContext(context);
 vm.runInContext(code.slice(code.indexOf('function modelBlocked'),code.indexOf('let providerSaving='))+'\n'+code.slice(code.indexOf('async function saveManagedEngine'),code.indexOf("$('#model-save').addEventListener('click',()=>saveManagedEngine())")),context);
 elements['manage-engine'].value='codex';await context.loadManagedModels();assert.equal(elements['manage-model'].value,'gpt-6.1-terra');assert.match(elements['model-hint'].textContent,/接回/);
 await context.saveManagedEngine();assert.equal(calls[1].path,'/engine');assert.deepEqual(JSON.parse(JSON.stringify(calls[1].body)),{id:'r',engine:'codex',model:'gpt-6.1-terra',expectedRevision:4});assert.equal(context.manageRole.engine,'codex');assert.match(elements['model-status'].textContent,/下一条 QQ/);
});
