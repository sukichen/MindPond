/** Query-independent, extractive conversation organization. All generated
 * fields are ordinary, scoped MindPond anchors. Nothing is written here. */
import type {MemoryAnchor, MemoryDetail} from './anchors.js';
import {MindPondError} from './errors.js';

export type ConversationTurn = {role:'user'|'assistant'; content:string};
export type ConversationInput = {
  date:string;
  turns:readonly ConversationTurn[];
  /** Optional host-authored search phrases, indexed by zero-based turn.
   * They are retrieval cues only, never quotations or evidence. */
  cues?:readonly {turn:number; text:string}[];
};
export type ConversationPlacement = {spaceId:string; memoryType:string};

function check(ok:unknown, field:string):asserts ok {
  if(!ok)throw new MindPondError('invalid_input','Invalid conversation '+field,{field});
}

const segmenter=new Intl.Segmenter('und',{granularity:'word'});
/** Match complete labels, including multiword names. Callers choose
 * whether to normalize text or require the original spelling. */
export function topicMentions(text:string){
  const edges=new Set<number>([text.length]);
  for(const part of segmenter.segment(text))edges.add(part.index);
  return (key:string)=>{
    if(!key)return false;
    for(let at=text.indexOf(key);at!==-1;at=text.indexOf(key,at+1)){
      if(edges.has(at)&&edges.has(at+key.length))return true;
    }
    return false;
  };
}

export const conversationKey=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
const oneLine=(s:string)=>s.replace(/\s+/gu,' ').trim();
const singleLine=(s:unknown,max:number):s is string=>typeof s==='string'&&s.trim().length>0&&s.length<=max&&!/[\u0000-\u001f\u007f\u2028\u2029]/u.test(s);
function prefix(text:string,n:number) {
  if(text.length<=n)return text;
  const end=/[\uD800-\uDBFF]/.test(text[n-1])?n-1:n;
  return text.slice(0,end).trimEnd();
}

/** Split long turns into contiguous quotes. Prefer sentence/word boundaries.
 * A prefix used as a search title never replaces the stored original. */
export function passages(text:string,maxChars=500):string[]{
  check(Number.isInteger(maxChars)&&maxChars>=8,'passage length');
  const parts:string[]=[];
  let start=0;
  while(start<text.length){
    const remaining=text.length-start;
    let end=Math.min(start+maxChars,text.length);
    if(remaining>maxChars){
      const min=start+Math.floor(maxChars*.55);
      let space=-1;
      for(let i=end-1;i>=min;i--){
        if(/[。！？\n]/u.test(text[i])||(/[.?!]/.test(text[i])&&/\s/.test(text[i+1]))){
          end=i+1;space=-1;break;
        }
        if(space===-1&&/\s/.test(text[i]))space=i+1;
      }
      if(space>start)end=space;
      if(/[\uD800-\uDBFF]/.test(text[end-1]))end--;
    }
    const piece=text.slice(start,end).trim();
    if(piece)parts.push(piece);
    start=end;
  }
  return parts;
}

export function organizeConversation(input:ConversationInput,placement:ConversationPlacement) {
  check(singleLine(input?.date,96),'date');
  check(singleLine(placement?.spaceId,128)&&singleLine(placement.memoryType,128),'placement');
  check(Array.isArray(input.turns)&&input.turns.length>0&&input.turns.length<=2048,'turns');
  const date=input.date.trim();
  const body=['Session date: '+date];
  const pieces:{turn:number;role:ConversationTurn['role'];basis:string}[]=[];
  let size=body[0].length;
  for(const [turn,item] of input.turns.entries()){
    check(item&&(item.role==='user'||item.role==='assistant')&&typeof item.content==='string','turns');
    // Indent embedded newlines so a copied "user:" or "assistant:" in a
    // message can never start a new speaker record on readback.
    const text=item.content.trim().replace(/\r\n?|\n/g,'\n  ');
    size+=text.length+item.role.length+3;
    check(size<=1_000_000,'turns');
    body.push(item.role+': '+text);
    for(const basis of passages(text))pieces.push({turn,role:item.role,basis});
  }
  check(pieces.length,'turns');
  const cues=new Map<number,string>();
  if(input.cues!==undefined){
    check(Array.isArray(input.cues)&&input.cues.length<=32,'cues');
    for(const c of input.cues){
      check(c&&Number.isInteger(c.turn)&&c.turn>=0&&c.turn<input.turns.length&&singleLine(c.text,240)&&
        !cues.has(c.turn)&&input.turns[c.turn].content.trim(),'cues');
      cues.set(c.turn,c.text.trim());
    }
  }
  // Give different turns a chance before taking additional excerpts of one
  // long turn. Preserve the original order in the displayed digest.
  const turns=new Set<number>();
  const ranked=pieces.map((p,i)=>{
    const first=!turns.has(p.turn);
    turns.add(p.turn);
    const cue=first?cues.get(p.turn):undefined;
    return {...p,i,first,cued:cue!==undefined,topic:cue??oneLine(p.basis)};
  }).sort((a,b)=>Number(b.cued)-Number(a.cued)||Number(b.first)-Number(a.first)||a.i-b.i);
  const content=body.join('\n').trimEnd();
  const seenTitles=new Set<string>(), seenBasis=new Set<string>();
  const anchors:MemoryAnchor[]=[],details:MemoryDetail[]=[];
  const summary=new Map<number,string>();
  const hasUser=ranked.some(p=>p.role==='user');
  let remaining=1600-body[0].length;
  for(const part of ranked){
    const text=prefix(part.topic,240),key=conversationKey(text);
    // Only repeated excerpts need an explicit turn. The speaker and raw text
    // are resolved again against the actual version when expanding a ref.
    const newTitle=anchors.length<6&&key&&!seenTitles.has(key);
    const bind=(newTitle||details.length<32)&&content.indexOf(part.basis)!==content.lastIndexOf(part.basis)&&
      // Skip the generated "speaker: " prefix when testing uniqueness within a message.
      body[part.turn+1].indexOf(part.basis,part.role.length+2)===body[part.turn+1].lastIndexOf(part.basis);
    const where=bind?{turn:part.turn}:{};
    if(newTitle){
      seenTitles.add(key);
      anchors.push({spaceId:placement.spaceId.trim(),memoryType:placement.memoryType.trim(),text,basis:part.basis,...where});
    }
    const detailKey=JSON.stringify([where.turn,part.basis]);
    if(details.length<32&&!seenBasis.has(detailKey)){
      seenBasis.add(detailKey);
      details.push({topic:prefix(part.topic,96),basis:part.basis,...where});
    }
    const row='\n'+part.role+': '+part.basis;
    if(row.length<=remaining&&(!summary.size||part.role==='user'||!hasUser)){
      summary.set(part.i,row);
      remaining-=row.length;
    }
    if(anchors.length===6&&details.length===32&&remaining<12)break;
  }
  check(anchors.length,'turns');
  anchors[0].summary=body[0]+[...summary].sort(([a],[b])=>a-b).map(([,s])=>s).join('');
  anchors[0].details=details;
  return {content,anchors,
    memberships:[{spaceId:placement.spaceId.trim(),memoryType:placement.memoryType.trim()}]};
}

/** Parse only the explicit transcript format. Ordinary notes retain their
 * own provenance and must not silently become first-person assertions. */
export function parseConversation(content:string) {
  const lines=content.split('\n');
  if(!lines[0].startsWith('Session date: '))return;
  const date=lines[0].slice(14);
  if(!singleLine(date,96))return;
  const turns:ConversationTurn[]=[];
  const positions:Array<{start:number;end:number;role:ConversationTurn['role']}>=[];
  let at=lines[0].length+1;
  for(let i=1;i<lines.length;i++){
    const line=lines[i];
    const label=/^(user|assistant):(?: |$)/.exec(line);
    if(label){
      const role=label[1] as ConversationTurn['role'];
      turns.push({role,content:line.slice(label[0].length)});
      positions.push({start:at+label[0].length,end:at+line.length,role});
    }else if(line.startsWith('  ')&&turns.length){
      turns[turns.length-1].content+='\n'+line.slice(2);
      positions[positions.length-1].end=at+line.length;
    }else return;
    at+=line.length+1;
  }
  if(turns.length)return {date,turns,positions};
}

export function readConversation(content:string){
  const chat=parseConversation(content);
  if(chat)return {date:chat.date,turns:chat.turns};
}

/** Exact raw JS string offsets. A position is meaningful only against this
 * body revision. Never infer a speaker from a repeated phrase or a quote of
 * another speaker's label in the middle of a message. */
export function sourceLocator(body:string){
  let chat:ReturnType<typeof parseConversation>|null;
  return (basis:string,turn?:number)=>{
    if(!basis)return;
    if(turn!==undefined&&(!Number.isSafeInteger(turn)||turn<0))return;
    if(chat===undefined&&(turn!==undefined||body.startsWith('Session date: ')))chat=parseConversation(body)??null;
    const position=turn===undefined?undefined:chat?.positions[turn];
    if(turn!==undefined&&!position)return;
    const start=body.indexOf(basis,position?.start??0);
    const end=start+basis.length;
    const stop=position?.end??body.length;
    if(start<0||end>stop)return;
    const again=body.indexOf(basis,start+1);
    if(again>=0&&again+basis.length<=stop)return;
    const index=turn??chat?.positions.findIndex(p=>start>=p.start&&end<=p.end);
    const resolved=index===undefined||index<0?undefined:chat?.positions[index];
    return {start,end,...(resolved?{turn:index,role:resolved.role,turnStart:body.lastIndexOf('\n',resolved.start-1)+1,turnEnd:resolved.end}:{})};
  };
}
