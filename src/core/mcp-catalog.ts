import {z} from 'zod';

// Only hide Zod's standard date/UUID patterns behind their existing format.
// The server still validates the original patterns, including leap days.
// Leave custom patterns and ranges intact for client-side validation.
export const standardPatterns:ReadonlyMap<string,string|undefined>=new Map([
  ['date',z.toJSONSchema(z.iso.date()).pattern],
  ['uuid',z.toJSONSchema(z.uuid()).pattern],
]);
type Schema=z.core.JSONSchema.JSONSchema;
function shorten(schema:Schema,fieldHelp:Record<string,string>,lean:boolean,key?:string){
  if(schema.format&&schema.pattern===standardPatterns.get(schema.format))delete schema.pattern;
  // Opt in per client only. All names, nesting, enums, required keys,
  // formats, defaults, array sizes and business number ranges remain.
  if(lean&&schema.type==='string'){
    delete schema.minLength;
    delete schema.maxLength;
    delete schema.pattern;
  }
  if(lean&&schema.type==='integer'&&schema.maximum===Number.MAX_SAFE_INTEGER)delete schema.maximum;
  if(key&&schema.description&&Object.hasOwn(fieldHelp,key)&&fieldHelp[key].length<schema.description.length){
    if(fieldHelp[key])schema.description=fieldHelp[key];
    else delete schema.description;
  }
  for(const [prop,child] of Object.entries(schema.properties??{}))
    if(typeof child==='object')shorten(child,fieldHelp,lean,prop);
  if(schema.items&&typeof schema.items==='object'&&!Array.isArray(schema.items))shorten(schema.items,fieldHelp,lean);
  for(const child of schema.anyOf??[])if(typeof child==='object')shorten(child,fieldHelp,lean);
}

// Only affect tools/list. Keep Zod's original parser, including refinements,
// strict/strip behavior, optional fields and nested validation.
export function compactInput(schema:z.ZodObject<any>,help:Record<string,string>={},lean=false){
  // Short-lived hint and receipt clients call tools without ever listing
  // them. Project only on discovery and never share metadata across schemas.
  let fields:Schema['properties'];
  return schema.meta({$schema:undefined,get properties(){
    if(!fields){
      const json=z.toJSONSchema(schema,{target:'draft-7',io:'input'});
      shorten(json,help,lean);
      fields=json.properties;
    }
    return fields;
  }});
}
