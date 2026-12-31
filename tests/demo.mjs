import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(),'arcade-demo-'));
const listen = srv => new Promise((resolve,reject)=>srv.once('error',reject).listen(0,'127.0.0.1',()=>resolve(srv.address().port)));
const mock = http.createServer((req,res)=>{
 if(req.url==='/api/chat'){
  req.resume();
  res.writeHead(200,{'Content-Type':'application/x-ndjson'});
  res.end(JSON.stringify({message:{role:'assistant',content:'Sort books by title.'},done:false})+'\n'+JSON.stringify({done:true,done_reason:'stop',eval_count:5,eval_duration:1000000000})+'\n');
 }else{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({models:req.url==='/api/tags'?[{name:'demo-model',size:1000000000}]:[]}));}
});
const ollama = await listen(mock);
const reservation = net.createServer();
const port = await listen(reservation);
await new Promise(r=>reservation.close(r));
const base = 'http://127.0.0.1:'+port;
const server = spawn(process.execPath,[path.join(ROOT,'server/index.js')],{env:{...process.env,APC_DATA:DATA,APC_PORT:String(port),APC_HOST:'127.0.0.1',APC_REQUIRE_PASSCODE:'0',APC_ENABLE_KOKORO:'0',OLLAMA_URL:'http://127.0.0.1:'+ollama},stdio:'ignore'});
const api = async (url,body,profile='general')=>{
 const r=await fetch(base+url,{headers:{'X-APC':'1','X-Profile':profile,'Content-Type':'application/json'},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
 assert.equal(r.status,200,url);return r;
};
try{
 let ready=false;
 for(let i=0;i<60;i++){try{await api('/api/state');ready=true;break;}catch{await new Promise(r=>setTimeout(r,100));}}
 assert.ok(ready,'server ready');
 assert.match(await (await api('/')).text(),/AI Arcade/i);
 const fixture=fs.readFileSync(path.join(ROOT,'examples/archive-guide.json'));
 const {id}=await (await api('/api/import',{filename:'archive-guide.json',data:fixture.toString('base64')})).json();
 assert.ok(id);console.log('PASS synthetic character card imports');
 const {id:chat}=await (await api('/api/chats',{character_id:id,model:'demo-model',voice:'none'})).json();
 const events=(await (await api('/api/chats/'+chat+'/send',{text:'How should I organize books?',speak:false})).text()).trim().split('\n').map(JSON.parse);
 assert.equal(events.filter(x=>x.t==='d').map(x=>x.v).join(''),'Sort books by title.');
 const stored=await (await api('/api/chats/'+chat)).json();
 assert.equal(stored.messages.at(-1).content,'Sort books by title.');
 console.log('PASS mock model streaming and SQLite chat persistence');
 await api('/api/memory',{character_id:id,content:'Fictional book club meets Tuesday.'});
 const memories=await (await api('/api/memory?character='+id)).json();
 assert.equal(memories.memories[0].content,'Fictional book club meets Tuesday.');
 const exported=await (await api('/api/chats/'+chat+'/export')).json();
 assert.ok(exported.messages.length>=2);
 console.log('PASS synthetic memory and chat export');
 assert.deepEqual(await (await api('/api/characters',undefined,'sandbox')).json(),[]);
 console.log('PASS isolated workspace starts empty');
} finally {
 server.kill();await new Promise(r=>server.once('exit',r));mock.closeAllConnections();await new Promise(r=>mock.close(r));fs.rmSync(DATA,{recursive:true,force:true});
}

