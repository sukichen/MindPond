/** One version source in source checkouts, npm installs and offline releases. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=new URL('../../',import.meta.url);
const pkg=JSON.parse(fs.readFileSync(new URL('package.json',root),'utf8')) as {version:string;engines:{node:string}};
const digest=(file:string)=>{try{return createHash('sha256').update(fs.readFileSync(new URL(file,root))).digest('hex');}catch{return null;}};
export const RELEASE_VERSION=pkg.version;
// Different deployments can share a package version and dependency lock.
// Hash only the runtime and UI files, once per reporting process.
function fingerprint() {
  const hash=createHash('sha256');
  const runtime=import.meta.url.endsWith('.ts')?'src/':'dist/';
  for (const directory of [runtime,'web/']) {
    const dir=new URL(directory,root);
    const files=fs.readdirSync(dir,{recursive:true,withFileTypes:true})
      .filter(entry=>entry.isFile() && (directory===runtime ? /\.(js|ts)$/.test(entry.name) && !entry.name.endsWith('.d.ts') : /\.(js|css|html)$/.test(entry.name)))
      .map(entry=>path.relative(fileURLToPath(dir),path.join(entry.parentPath,entry.name)).split(path.sep).join('/')).sort();
    for (const name of files) {
      const file=directory+name;
      hash.update(file).update('\0').update(createHash('sha256').update(fs.readFileSync(new URL(file,root))).digest());
    }
  }
  return hash.digest('hex');
}
let buildId:string|undefined;
const build={version:pkg.version,nodeRequirement:pkg.engines.node,lockSha256:digest('npm-shrinkwrap.json'),frontendSha256:digest('web/office.js')};
export function releaseInfo(){
  return {...build,buildId:buildId??=fingerprint(),node:process.version,platform:process.platform,arch:process.arch};
}
