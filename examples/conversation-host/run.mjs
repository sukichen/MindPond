/**
 * Example adapter for a single authorized archive. No provider SDK, file
 * access or transport. The caller supplies MindPond's SDK and an isolated
 * invoke(stage, userMessage) function. Use a new, tool-free session per call.
 */
import assert from 'node:assert/strict';
import {curation,review,rankingFormat,reading,replyFormat,inspection,selectionFormat} from './instructions.mjs';

export function prepareSourceText(sessions){
  const rows=[];
  for(const [s,session] of sessions.entries()){
    const entries=session.turns.flatMap(({role,content},t)=>
      role==='user'&&content.trim()?[[t,content.trim()]]:[]);
    if(entries.length)rows.push(JSON.stringify([s,entries]));
  }
  return rows.length?curation+rows.join('\n'):null;
}

export function parseTopics(sessions,answer){
  const found=new Map();
  if(typeof answer!=='string'||answer.length>1000000)return found;
  for(const line of answer.split('\n')){
    let row;
    try{row=JSON.parse(line);}catch{continue;}
    if(!Array.isArray(row)||row.length!==3)continue;
    const [id,turn,phrase]=row;
    if(!Number.isInteger(id)||!Number.isInteger(turn)||found.has(id))continue;
    const original=sessions[id]?.turns[turn];
    if(original?.role!=='user'||!original.content.trim())continue;
    if(typeof phrase!=='string'||!phrase.trim()||phrase.length>240||/[\x00-\x1f\x7f\u2028\u2029]/u.test(phrase))continue;
    found.set(id,{turn,text:phrase.trim()});
  }
  return found;
}

function current(day,question){
  assert(typeof question==='string'&&question.trim()&&typeof day==='string'&&day.trim());
  return '\nCurrent request: '+JSON.stringify({date:day,question});
}

export function makeRankingText(day,question,rows){
  const data=JSON.stringify(rows);
  assert(Buffer.byteLength(data)<=30000);
  return review+'Directory: '+data+current(day,question)+rankingFormat;
}

export function makeInspectionText(day,question,rows){
  return inspection+'Passages: '+JSON.stringify(rows)+current(day,question)+selectionFormat;
}

export function readPositions(answer){
  if(typeof answer!=='string'||answer.length>65536)throw Error('No ranking');
  const positions=JSON.parse(answer);
  if(!Array.isArray(positions)||!positions.every(Number.isInteger))throw Error('Invalid index list');
  return positions;
}

export function makeAnswerText(day,question,results){
  const sources=results.map(({date,quotes},k)=>({
    source:'S'+(k+1),date:date??null,
    quotes:quotes.map(({role,turn,text})=>({role,turn,text})),
  }));
  const evidence=JSON.stringify(sources);
  assert(results.length<=10&&Buffer.byteLength(evidence)<=30000);
  return reading+'Excerpts: '+evidence+current(day,question)+replyFormat;
}

// The caller retains control of permissions, idempotency and writes.
// Validate the batch before invoking a host callback. Extraction receives
// only the user's own statements. There is no question during organization.
export async function organizeBatch({sdk,sessions,scope,invoke}){
  const snapshot=structuredClone(sessions);
  const placement={spaceId:scope.spaceId,memoryType:scope.memoryType};
  const baseline=snapshot.map(({date,turns})=>sdk.organizeConversation({date,turns},placement));
  if(!invoke)return baseline;
  const input=prepareSourceText(snapshot);
  if(!input)return baseline;
  const topics=parseTopics(snapshot,await invoke('curate',input));
  return snapshot.map(({date,turns},n)=>{
    const cue=topics.get(n);
    return cue?sdk.organizeConversation({date,turns,cues:[cue]},placement):baseline[n];
  });
}

const contains=(session,q)=>{
  const turn=session.turns[q.turn];
  return turn?.role===q.role&&turn.content.replace(/\r\n?/g,'\n').includes(q.text);
};

// The SDK validates scope and current versions before calling either reader.
// Hosts with a fixed archive may also restrict excerpts to that snapshot.
export function makeReviewer({sdk,day,sessions,invoke}){
  const snapshot=sessions&&structuredClone(sessions);
  return async(question,topics)=>{
    if(snapshot){
      for(const t of topics)assert(snapshot.some(s=>s.date===t.date&&contains(s,t.quote)&&
        (!t.context||contains(s,t.context))),'Review is outside this archive');
    }
    const panel=sdk.prepareConversationDirectory(topics,30000);
    const prompt=makeRankingText(day,question,panel.rows);
    return panel.resolve(readPositions(await invoke('route',prompt)));
  };
}

export function makeInspector({day,sessions,invoke}){
  const snapshot=sessions&&structuredClone(sessions);
  return async(question,rows)=>{
    if(snapshot){
      const records=new Map();
      for(const [,record,date,turn,role,text] of rows){
        const candidates=records.get(record)??snapshot;
        const matching=candidates.filter(s=>s.date===date&&contains(s,{turn,role,text}));
        assert(matching.length,'Inspection is outside this archive');
        records.set(record,matching);
      }
    }
    return readPositions(await invoke('inspect',makeInspectionText(day,question,rows)));
  };
}

export async function readBrief({day,question,brief,invoke}){
  return invoke('answer',makeAnswerText(day,question,brief.results));
}
