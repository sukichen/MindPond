import test from 'node:test';
import assert from 'node:assert/strict';
import {dockerArguments} from '../src/sandbox.mjs';
test('container compatibility runner keeps role writes, offline networking and commands inside the boundary',()=>{
 const command='echo ok; docker --privileged /var/run/docker.sock',args=dockerArguments('/tmp/owned-role',command,'sha256:local-fixture','pondbridge-role-fixture');
 assert.deepEqual(args.slice(0,5),['create','--rm','--pull','never','--name']);
 const value=flag=>args[args.indexOf(flag)+1];assert.equal(value('--network'),'none');assert.ok(args.includes('--read-only'));assert.equal(value('--cap-drop'),'ALL');assert.equal(value('--security-opt'),'no-new-privileges');assert.equal(value('--entrypoint'),'/usr/bin/timeout');assert.equal(value('--user'),`${process.getuid()}:${process.getgid()}`);
 const mounts=args.flatMap((a,i)=>a==='--mount'?[args[i+1]]:[]);assert.deepEqual(mounts.filter(m=>!m.endsWith(',readonly')),['type=bind,source=/tmp/owned-role,target=/workspace']);assert.ok(mounts.every(m=>!m.includes('docker.sock')));assert.equal(args.includes('--privileged'),false);assert.match(args.at(-1),/^mkdir -p \/home\/agent;/);assert.ok(args.at(-1).endsWith(command));assert.equal(args.filter(a=>a===command).length,0);
 assert.throws(()=>dockerArguments('/tmp/owned,role','id','fixture','test'),/格式/);
});
