import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {open} from 'sqlite';
import sqlite3 from 'sqlite3';
import {inventory} from './insights-preflight.mjs';

const dir = await mkdtemp(join(tmpdir(), 'mp-insights-'));
const file = join(dir, 'fixture.db');
const cli = fileURLToPath(new URL('./insights-preflight.mjs', import.meta.url));
const run = name => execFileSync(process.execPath, [cli,'--db', name], {stdio:'pipe',encoding:'utf8'});
try {
  assert.throws(() => run(file), e => e.status === 1);
  assert.deepEqual(await readdir(dir), []);
  const db = await open({filename:file,driver:sqlite3.Database});
  try {
    await db.exec(`
      CREATE TABLE offices(id,state);
      CREATE TABLE character_roles(id,state);
      CREATE TABLE role_seats(role_id,seat_id);
      CREATE TABLE office_seats(id,office_id,enabled);
      CREATE TABLE role_clones(role_id,parent_id,state);
      CREATE TABLE role_clone_returns(role_id,archived_at);
      CREATE TABLE office_guided_tasks(owner_id,office_id,status);
      CREATE TABLE office_guided_usage(entry);
      INSERT INTO offices VALUES ('a','active'),('b','paused'),('c','completed'),('d','cancelled');
      INSERT INTO character_roles VALUES ('solo','active'),('worker','disabled'),('x','merged'),('copy','active');
      INSERT INTO office_seats VALUES ('s1','a',1),('s2','b',1),('s3','c',1),('s4','d',1),('s5','b',0);
      INSERT INTO role_seats VALUES ('worker','s1'),('worker','s3'),('worker','s4'),('solo','s5');
      INSERT INTO role_clones VALUES ('copy','worker','active'),('old','copy','revoked'),('removed','copy','purged');
      INSERT INTO role_clone_returns VALUES ('old',11);
      INSERT INTO office_guided_tasks VALUES ('worker','a','review'),('x','c','done'),('x','d','cancelled');
      INSERT INTO office_guided_usage VALUES ('private-data');
    `);
    const initial = {independent:2,singleOffice:1,multipleOffices:0,nestedUnarchived:0,returnsPendingArchive:0,
      unfinishedGuided:1,unfinishedWithoutCurrentSeat:0,legacyUsageEntries:1,unknownOfficeStates:0};
    assert.deepEqual(JSON.parse(run(file)), initial);
    await db.exec(`
      INSERT INTO role_seats VALUES ('worker','s2');
      INSERT INTO offices VALUES ('e','future');
      INSERT INTO role_clones VALUES ('child','copy','revoked');
      INSERT INTO role_clone_returns VALUES ('child',NULL);
      INSERT INTO office_guided_tasks VALUES ('solo','b','working');
    `);
    const expected = {...initial,singleOffice:0,multipleOffices:1,nestedUnarchived:1,returnsPendingArchive:1,
      unfinishedGuided:2,unfinishedWithoutCurrentSeat:1,unknownOfficeStates:1};
    const before = await readFile(file);
    assert.deepEqual(await inventory(file), expected);
    assert.throws(() => run(file), e => {
      assert.equal(e.status, 2);
      assert.deepEqual(JSON.parse(e.stdout), expected);
      return true;
    });
    assert.deepEqual(await readFile(file), before);
    await db.exec('DROP TABLE role_seats');
    assert.throws(() => run(file), e => e.status === 1);
  } finally { await db.close(); }
} finally { await rm(dir,{recursive:true,force:true}); }
console.log('PASS read-only role inventory, historical records, migration conflicts and schema errors');
