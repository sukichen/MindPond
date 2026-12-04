import {marked} from './vendor/marked.js';
// Render parser tokens into new DOM nodes. Raw HTML never enters the live DOM.
export function renderMarkdown(container,text){
  const doc=container.ownerDocument;
  function safeURL(value){try{const u=new URL(value,doc.baseURI);return ['http:','https:'].includes(u.protocol)?u.href:null;}catch{return null;}}
  function inline(parent,tokens){for(const token of tokens||[]){
    let node;
    if(['strong','em','del'].includes(token.type)){node=doc.createElement({strong:'strong',em:'em',del:'del'}[token.type]);inline(node,token.tokens);}
    else if(token.type==='codespan'){node=doc.createElement('code');node.textContent=token.text;}
    else if(token.type==='br')node=doc.createElement('br');
    else if(token.type==='link'||token.type==='image'){
      const href=safeURL(token.href);node=doc.createElement(href?'a':'span');if(href){node.href=href;node.target='_blank';node.rel='noopener noreferrer';}
      if(token.type==='image')node.textContent='图片：'+(token.text||'查看');else inline(node,token.tokens);
    }else if(token.tokens){node=doc.createElement('span');inline(node,token.tokens);}
    else node=doc.createTextNode(token.text??token.raw??'');
    parent.append(node);
  }}
  function blocks(parent,tokens){for(const token of tokens){let node;
    if(token.type==='space')continue;
    if(token.type==='heading'){node=doc.createElement('h'+token.depth);inline(node,token.tokens);}
    else if(token.type==='paragraph'||token.type==='text'){node=doc.createElement('p');inline(node,token.tokens||[{type:'text',text:token.text}]);}
    else if(token.type==='code'){node=doc.createElement('pre');const code=doc.createElement('code');code.textContent=token.text;node.append(code);}
    else if(token.type==='blockquote'){node=doc.createElement('blockquote');blocks(node,token.tokens);}
    else if(token.type==='list'){node=doc.createElement(token.ordered?'ol':'ul');if(token.ordered&&token.start!==1)node.start=token.start;for(const item of token.items){const li=doc.createElement('li');if(item.task)li.append(doc.createTextNode(item.checked?'☑ ':'☐ '));blocks(li,item.tokens);node.append(li);}}
    else if(token.type==='table'){node=doc.createElement('div');node.className='markdown-table';const table=doc.createElement('table'),head=doc.createElement('thead'),body=doc.createElement('tbody');for(const [cells,target,tag] of [[token.header,head,'th'],...token.rows.map(row=>[row,body,'td'])]){const row=doc.createElement('tr');for(const cell of cells){const td=doc.createElement(tag);inline(td,cell.tokens);row.append(td);}target.append(row);}table.append(head,body);node.append(table);}
    else if(token.type==='hr')node=doc.createElement('hr');
    else{node=doc.createElement('p');node.textContent=token.raw||token.text||'';}
    parent.append(node);
  }}
  const fragment=doc.createDocumentFragment();try{blocks(fragment,marked.lexer(text,{gfm:true,breaks:true}));container.replaceChildren(fragment);container.classList.add('markdown');}catch{container.textContent=text;}
}
