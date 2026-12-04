import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8'),html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const code=source.slice(source.indexOf('let providerSaving=false;'),source.indexOf("$('#manage-model-refresh').addEventListener"));
function setup(){
 const nodes=new Map();for(const match of html.matchAll(/id="([^"]+)"/g))nodes.set('#'+match[1],{value:'',textContent:'',hidden:false,disabled:false,checked:false,handlers:{},addEventListener(event,fn){this.handlers[event]=fn;},focus(){this.focused=true;},querySelectorAll(){return [...nodes].filter(([id])=>id.startsWith('#provider-')&&!['#provider-settings','#provider-fields','#provider-status','#provider-key-hint'].includes(id)).map(([,node])=>node);}});
 const role={id:'a',name:'role-a',engine:'opencode',busy:false,provider:{available:true,mode:'custom',revision:3,provider:'test',baseURL:'https://example.test/v1',api:'openai-chat',modelId:'test-model',keyConfigured:true}},calls=[];
 const context={$:id=>{assert.ok(nodes.has(id),'known HTML control '+id);return nodes.get(id);},manageRole:role,manageInfo:r=>r.name,async loadManagedModels(){},async state(){},async api(route,body){calls.push({route,body:structuredClone(body)});return{role};}};
 vm.createContext(context);vm.runInContext(code,context);context.renderProvider(role);return{nodes,context,calls,role,node:id=>nodes.get('#'+id)};
}
test('provider form never fills a saved key, clears successful submissions and sends only to the managed role',async()=>{
 const f=setup();assert.equal(f.node('provider-key').value,'');assert.match(f.node('provider-key').placeholder,/留空保留/);
 f.node('provider-key').value='dummy-new-secret';f.node('provider-context').value='128000';f.node('provider-output').value='8192';await f.node('provider-save').handlers.click();
 assert.equal(f.calls[0].route,'/provider');assert.equal(f.calls[0].body.id,'a');assert.equal(f.calls[0].body.expectedRevision,3);assert.equal(f.calls[0].body.settings.apiKey,'dummy-new-secret');assert.equal(f.node('provider-key').value,'');assert.equal(f.node('provider-save').disabled,false);
 f.node('provider-key').value='another-unsaved-dummy';f.node('manage-dialog').handlers.close();assert.equal(f.node('provider-key').value,'');
});
test('closing/reopening management during a save cannot overwrite another role or leave its controls locked',async()=>{
 const f=setup();let release;f.context.api=async()=>{await new Promise(r=>release=r);return{role:f.role};};f.node('provider-key').value='dummy-key';const pending=f.node('provider-save').handlers.click();
 const other={...f.role,id:'b',name:'role-b'};f.context.manageRole=other;f.context.renderProvider(other);assert.equal(f.node('provider-save').disabled,true);release();await pending;
 assert.equal(f.context.manageRole.id,'b');assert.equal(f.node('provider-save').disabled,false);assert.equal(f.node('provider-key').value,'');
});
test('Ark presets fill service details without retaining a key and default mode hides custom fields',()=>{
 const f=setup();f.node('provider-key').value='dummy-existing';f.node('provider-preset').value='ark-plan';f.node('provider-preset').handlers.change();assert.equal(f.node('provider-id').value,'volcengine-agent-plan');assert.equal(f.node('provider-model').value,'deepseek-v4.1-flash');assert.equal(f.node('provider-key').value,'');
 f.node('provider-mode').value='default';f.node('provider-mode').handlers.change();assert.equal(f.node('provider-fields').hidden,true);
});

test('a default role has direct Key actions and one click opens a prefilled role-specific Key form',()=>{
 const f=setup();f.context.renderProvider({...f.role,provider:{...f.role.provider,mode:'default',keyConfigured:false}});assert.equal(f.node('provider-default-actions').hidden,false);assert.equal(f.node('provider-fields').hidden,true);
 f.node('provider-role-key').handlers.click();assert.equal(f.node('provider-mode').value,'custom');assert.equal(f.node('provider-fields').hidden,false);assert.equal(f.node('provider-url').value,'https://example.test/v1');assert.equal(f.node('provider-key').focused,true);
});
