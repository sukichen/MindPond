/** SQLite files contain private memory and credentials. Do not rely on umask. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {Database} from 'sqlite';

/** Two first openers can both hold read locks before the WAL switch. SQLite
 * may return BUSY immediately for a lock upgrade even with a busy timeout.
 * Retry only this idempotent pragma, never a partially applied migration. */
export async function configureSQLite(db:Pick<Database,'exec'>){
  const timeout=5000;
  await db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0;');
  const deadline=performance.now()+timeout;
  for(let wait=5;;wait=Math.min(100,wait*2)){
    try{
      await db.exec('PRAGMA journal_mode=WAL');
      break;
    }catch(error){
      const left=deadline-performance.now();
      if((error as NodeJS.ErrnoException)?.code!=='SQLITE_BUSY'||left<=0)throw error;
      await delay(Math.min(left,wait));
    }
  }
  await db.exec(`PRAGMA busy_timeout=${timeout}`);
}

export async function preparePrivateDatabase(filename:string){
  if(filename===':memory:')return;
  await fs.mkdir(path.dirname(filename),{recursive:true,mode:0o700});
  const file=await fs.open(filename,'a',0o600);
  try{
    if(!(await file.stat()).isFile())throw new Error('Database must be a regular file');
    if(process.platform!=='win32')await file.chmod(0o600);
  }finally{await file.close();}
  if(process.platform==='win32')return;
  // SQLite may canonicalize an explicitly selected symlink. Protect existing
  // sidecars at both names before opening the connection.
  for(const base of new Set([filename,await fs.realpath(filename)])){
    for(const suffix of ['-wal','-shm']){
      try{await fs.chmod(base+suffix,0o600);}
      catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    }
  }
}

/** VACUUM INTO accepts an empty file. Reserve it privately before any data. */
export async function reservePrivateBackup(filename:string){
  const file=await fs.open(filename,'wx',0o600);await file.close();
}
