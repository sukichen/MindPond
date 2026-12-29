import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {MindPondError} from './errors.js';

/** Bound serialized UTF-8, including JSON escaping. Never silently drop records. */
export function jsonBytes(value: unknown) { return Buffer.byteLength(JSON.stringify(value)); }

type Page={id:string;text:string;offset:number;totalCharacters:number};
// An upper bound for reads. fitOfficePage still accounts for UTF-8
// and all layers of escaped MCP framing in the caller's byte budget.
export const MAX_OFFICE_PAGE_CHARACTERS=8192;
/** Fit a *read* of an already scoped snapshot. Account for the identity badge
 * and both layers of JSON escaping. Never cache another pointer to a page. */
export function fitOfficePage(result:CallToolResult,page:Page,budget:number,characters=1024){
  const wrap=(count:number)=>{
    const offset=page.offset+count;
    const more=offset<page.totalCharacters;
    const nextPage=more?{action:'page',id:page.id,offset,characters,
      ...(budget===16384?{}:{responseBudgetBytes:budget})}:null;
    const text=JSON.stringify({...page,text:page.text.slice(0,count),nextOffset:more?offset:null,nextPage});
    return {...result,content:[{type:'text' as const,text},...result.content.slice(1)]};
  };
  // A final page has no continuation, so test it before the monotone search.
  const full=wrap(page.text.length);
  if(jsonBytes(full)<=budget)return full;
  let lo=0,hi=page.text.length-1;
  const boundary=(n:number)=>n&&/[\uD800-\uDBFF]/.test(page.text[n-1])?n-1:n;
  while(lo<hi){
    const mid=Math.ceil((lo+hi)/2);
    if(jsonBytes(wrap(boundary(mid)))<=budget)lo=mid;
    else hi=mid-1;
  }
  if(!boundary(lo))throw new MindPondError('material_over_budget','Page envelope exceeds the response budget.',
    {nextAction:'Increase responseBudgetBytes for this page. Do not repeat the original operation.'});
  return wrap(boundary(lo));
}
export function previewText(text: string, maxBytes: number) {
  let used=0, result='';
  for(const point of text){const n=Buffer.byteLength(point);if(used+n>maxBytes)break;result+=point;used+=n;}
  return result;
}
export function boundedMessage(message: Record<string, any>, budget: number) {
  if(jsonBytes(message)<=budget)return message;
  const result:Record<string,any>={...message,body:previewText(message.body,Math.max(64,Math.floor(budget/8))),result:message.result?previewText(message.result,128):null,resultTruncated:Boolean(message.result&&Buffer.byteLength(message.result)>128),bodyTruncated:true,bodyBytes:Buffer.byteLength(message.body),metadata:{},metadataOmitted:jsonBytes(message.metadata??{})>2,
    bodyNextAction:{tool:'office_message',action:'get',messageId:message.id,offset:0}};
  while(jsonBytes(result)>budget&&result.body.length)result.body=previewText(result.body,Math.floor(Buffer.byteLength(result.body)/2));
  if(jsonBytes(result)>budget){result.senderName=previewText(result.senderName,64);result.recipientName=previewText(result.recipientName,64);}
  result.bodyTruncated=result.body!==message.body;
  return result;
}
