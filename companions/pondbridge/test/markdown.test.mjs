import test from 'node:test';
import assert from 'node:assert/strict';
import {renderMarkdown} from '../public/markdown.js';
class Node{
 constructor(tag,doc,text=''){Object.assign(this,{tag,ownerDocument:doc,text,children:[],classList:{add(){}}});}
 append(...nodes){this.children.push(...nodes);}
 replaceChildren(...nodes){this.children=nodes;}
 set textContent(text){this.text=text;this.children=[];}
}
const doc={baseURI:'https://example.test/pondbridge/',createElement(tag){return new Node(tag,this);},createTextNode(text){return new Node('#text',this,text);},createDocumentFragment(){return new Node('#fragment',this);}};
function tree(node){return[node,...node.children.flatMap(tree)];}
test('Markdown renders headings, lists, code and tables without interpreting raw HTML or unsafe links',()=>{
 const container=new Node('div',doc);renderMarkdown(container,'# 作业\n\n**重点** 与 `文件.pdf`\n\n- 一\n- 二\n\n|科目|文件|\n|---|---|\n|语文|PDF|\n\n<script>alert(1)</script>\n\n[坏链接](javascript:alert%281%29) [好链接](https://example.test/a) ![远程图](https://example.test/track.png)');
 const nodes=tree(container);for(const tag of ['h1','strong','code','ul','li','table'])assert.ok(nodes.some(n=>n.tag===tag),tag);
 assert.ok(!nodes.some(n=>['script','img','iframe'].includes(n.tag)));
 assert.ok(nodes.filter(n=>n.href).every(n=>n.href.startsWith('https:')));assert.ok(nodes.some(n=>n.text.includes('<script>')));
});
