import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Auth } from '../server/auth.js';
const ROOT=path.resolve(import.meta.dirname,'..');
const DATA=fs.mkdtempSync(path.join(os.tmpdir(),'arcade-passwordless-'));
const PORT=8046, base='http://127.0.0.1:'+PORT;
const auth=new Auth(DATA);
const token=auth.setup('test-legacy-main');
auth.setupSandbox(auth.session(token),'test-legacy-sandbox',true);
auth.lockSandbox(auth.session(token));
const original=fs.readFileSync(path.join(DATA,'auth.json'));
const env={...process.env, APC_DATA:DATA, APC_PORT:String(PORT), APC_MODEL_CACHE:path.join(ROOT,'data/models'), APC_HOST:'127.0.0.1', APC_REQUIRE_PASSCODE:'0'};
const srv=spawn(process.execPath,[path.join(ROOT,'server/index.js')],{env,stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
try {
 let state;
 for(let i=0;i<60;i++){try{state=await (await fetch(base+'/api/state')).json();break}catch{await sleep(150)}}
 assert.equal(state.passwordless,true); assert.equal(state.authed,true); assert.equal(state.sandboxOpen,true);
 console.log('PASS existing locked credentials do not block local access');
 for(const profile of ['general','sandbox']){
  for(const endpoint of ['/api/characters','/api/chats','/api/settings']){
   assert.equal((await fetch(base+endpoint,{headers:{'X-Profile':profile}})).status,200);
  }
 }
 console.log('PASS both profile libraries, conversations and settings accessible without cookies');
 assert.equal((await fetch(base+'/api/state',{headers:{'X-Forwarded-For':'192.0.2.1'}})).status,403);
 assert.equal((await fetch(base+'/api/characters',{headers:{Origin:'https://example.invalid'}})).status,403);
 assert.equal((await fetch(base+'/api/characters',{headers:{'Sec-Fetch-Site':'same-site'}})).status,403);
 const host=await new Promise((res,rej)=>http.get(base+'/api/state',{headers:{Host:'example.invalid'}},r=>{r.resume();res(r.statusCode)}).on('error',rej));
 assert.equal(host,403);
 assert.equal((await fetch(base+'/api/passcode',{method:'POST',headers:{'X-APC':'1','Content-Type':'application/json'},body:'{}'})).status,409);
 assert.equal((await fetch(base+'/api/stop',{method:'POST'})).status,403);
 console.log('PASS proxy, foreign origin, DNS rebinding, password changes and unmarked writes blocked');
 assert.deepEqual(fs.readFileSync(path.join(DATA,'auth.json')),original);
 console.log('PASS existing authentication record unchanged');
 const refused=spawnSync(process.execPath,[path.join(ROOT,'server/index.js')],{env:{...env,APC_HOST:'0.0.0.0'},encoding:'utf8',timeout:3000});
 assert.notEqual(refused.status,0); assert.match(refused.stderr,/must bind to loopback/);
 console.log('PASS passwordless server refuses non-loopback binding');
}finally{
 srv.kill(); await new Promise(r=>srv.once('exit',r)); fs.rmSync(DATA,{recursive:true,force:true});
}
