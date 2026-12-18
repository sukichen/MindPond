import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, open, stat } from 'node:fs/promises';
import { delimiter, extname, isAbsolute, resolve } from 'node:path';
import type { OfficeToolchain } from '../core/office-toolchain.js';

const MAX_DIGEST_BYTES=256*1024*1024;
const readFlags=constants.O_RDONLY|(constants.O_NONBLOCK??0);
const errorCode=(error:unknown)=>(error as NodeJS.ErrnoException)?.code??'IO_ERROR';

export async function readToolchainFile(path:string,limit:number) {
    const file=await open(path,readFlags);
    try{
        const info=await file.stat();
        if(!info.isFile()||info.size>limit)throw Error('Manifest must be a regular JSON file within 8192 bytes.');
        const contents=Buffer.alloc(limit+1);
        let size=0;
        while(size<contents.length){
            const {bytesRead}=await file.read(contents,size,contents.length-size,size);
            if(!bytesRead)break;
            size+=bytesRead;
        }
        if(size!==info.size||(await file.stat()).ctimeMs!==info.ctimeMs)throw Error('Manifest changed during the check.');
        return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(contents.subarray(0,size))) as unknown;
    }finally{await file.close();}
}

async function hashFile(path:string,expected:string) {
    const file=await open(path,readFlags);
    try{
        const before=await file.stat();
        if(!before.isFile())return {digestStatus:'not_regular_file'};
        if(before.size>MAX_DIGEST_BYTES)return {digestStatus:'size_limit',limitBytes:MAX_DIGEST_BYTES};
        const hash=createHash('sha256');
        let bytes=0;
        if(before.size>0){
            for await(const chunk of file.createReadStream({start:0,end:before.size-1,autoClose:false})){
                hash.update(chunk);bytes+=chunk.length;
            }
        }
        const after=await file.stat();
        const current=await stat(path);
        if(bytes!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||
            current.dev!==after.dev||current.ino!==after.ino||current.ctimeMs!==after.ctimeMs)
            return {digestStatus:'file_changed'};
        const actualSha256=hash.digest('hex');
        return {digestStatus:actualSha256===expected?'matched':'mismatch',actualSha256};
    }finally{await file.close();}
}

async function checkTool(tool:NonNullable<OfficeToolchain['tools']>[number]) {
    const {name,path,version}=tool;
    const versionReport=version?{declaredVersion:version,versionStatus:'not_checked'}:{};
    if(path&&!isAbsolute(path))return {name,path,status:'path_for_different_host',...versionReport};
    const nativeExtensions=process.platform==='win32'?(process.env.PATHEXT??'.EXE;.CMD;.BAT;.COM').toUpperCase().split(';').filter(Boolean):[];
    const extensions=nativeExtensions.length&&!extname(name)?nativeExtensions:[''];
    const directories=process.env.PATH?.split(delimiter)??[];
    const candidates=path?[path]:directories
        .flatMap(directory=>extensions.map(extension=>resolve(directory,name+extension)));
    for(const target of candidates){
        if(nativeExtensions.length&&!nativeExtensions.includes(extname(target).toUpperCase())){
            if(path)return {name,path,status:'not_executable',...versionReport};
            continue;
        }
        try{
            if(!(await stat(target)).isFile()){
                if(path)return {name,path,status:'not_regular_file',...versionReport};
                continue;
            }
            await access(target,constants.X_OK);
            return {name,path:target,status:'available',...versionReport};
        }catch(error){
            if(path)return {name,path,status:'unavailable',code:errorCode(error),...versionReport};
        }
    }
    return {name,status:'not_on_path',...versionReport};
}

async function checkFile(file:NonNullable<OfficeToolchain['files']>[number],verifyDigests:boolean) {
    const {path,access:mode,sha256}=file;
    const expected=sha256?{expectedSha256:sha256}:{};
    if(!isAbsolute(path))return {path,access:mode,status:'path_for_different_host',...expected};
    try{
        const info=await stat(path);
        if(!info.isFile()&&!info.isDirectory())return {path,access:mode,status:'unsupported_file_type',...expected};
        await access(path,constants.R_OK|(mode==='read_write'?constants.W_OK:0)|(info.isDirectory()?constants.X_OK:0));
    }catch(error){return {path,access:mode,status:'unavailable',code:errorCode(error),...expected};}
    let digest={};
    if(sha256){
        if(!verifyDigests)digest={digestStatus:'not_checked'};
        else try{digest=await hashFile(path,sha256);}catch(error){digest={digestStatus:'read_failed',code:errorCode(error)};}
    }
    return {path,access:mode,status:'available',...expected,...digest};
}

export async function checkOfficeToolchain(manifest:OfficeToolchain,verifyDigests:boolean) {
    const tools=await Promise.all((manifest.tools??[]).map(checkTool));
    const files=await Promise.all((manifest.files??[]).map(file=>checkFile(file,verifyDigests)));
    return {
        protocol:'mindpond.office-toolchain.v1',
        scope:'Current process environment and OS permissions. Declared tool versions require independent verification.',
        ok:tools.every(tool=>tool.status==='available')&&files.every(file=>file.status==='available'&&
            (!verifyDigests||!file.expectedSha256||('digestStatus' in file&&file.digestStatus==='matched'))),
        tools,files
    };
}
