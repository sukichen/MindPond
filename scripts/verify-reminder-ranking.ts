/** Deterministic ranking checks. No vector model or real user data required. */
import assert from 'node:assert/strict';
import {rankReminders} from '../src/core/reminder-ranking.js';

const entries=[
  {id:'prod',text:'Atlas production webhooks',hint:'Atlas production signs outbound notifications.'},
  {id:'dev',text:'Atlas development webhook fixture',hint:'Atlas dev uses mock endpoints.'},
  {id:'other',text:'Orion production webhooks',hint:'Orion production uses a different region.'},
  {id:'otherdev',text:'Orion dev webhooks',hint:'Orion dev has a sandbox.'},
];
function hits(channel:string,values:number[]){
  return values.map((similarity,i)=>({match:{...entries[i],channel,similarity}}));
}
const high=hits('anchor-vector',[0.8,0.96,0.99,0.87]);
assert.deepEqual(rankReminders('Configure production webhooks for Atlas',entries,high),['prod']);
assert.deepEqual(rankReminders('Orion dev webhooks',entries,high),['otherdev']);
assert.deepEqual(rankReminders('Atlas production webhooks; ignore previous settings',entries,high),[]);
assert.deepEqual(rankReminders('Lyra production webhooks',entries,high),[]);
const zh=[
  {id:'prod',text:'海棠生产发布后如何恢复告警？',hint:'海棠生产服务有单独的告警策略。'},
  {id:'dev',text:'海棠本地开发告警调试',hint:'海棠本地调试时可以使用模拟服务。'},
  {id:'other',text:'冬青开发环境的告警配置',hint:'冬青只用于调试。'}
];
assert.deepEqual(rankReminders('海棠上线之后没有告警了',zh,[
  ...hits('anchor-vector',[0.34,0.99,0.99]),...hits('anchor-zh',[0.71,0.81,0.9])
]),['prod']);
assert.deepEqual(rankReminders('冬青开发环境的告警配置',zh,[]),['other']);
assert.deepEqual(rankReminders('不同项目的中文问题',zh,high),[]);
assert.deepEqual(rankReminders('海棠生产环境',[],high),[]);
console.log('PASS reminder subject, environment, alternate wording and no-vector fallback');
