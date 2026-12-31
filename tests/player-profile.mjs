import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {normalizeCard,readPngCard,solidPng} from '../server/cards.js';
const root=path.resolve(import.meta.dirname,'..'),data=fs.mkdtempSync(path.join(os.tmpdir(),'arcade-player-test-'));
fs.mkdirSync(path.join(data,'player'));fs.writeFileSync(path.join(data,'player/portrait.png'),solidPng(10,10,[30,50,80]));
const captured=[];const mock=http.createServer(async(req,res)=>{
 if(req.url==='/api/chat'){let b='';for await(const c of req)b+=c;const j=JSON.parse(b);captured.push(j.messages);res.writeHead(200,{'Content-Type':'application/x-ndjson'});res.write(JSON.stringify({message:{content:'Welcome, founder.'},done:false})+'\n');res.end(JSON.stringify({message:{content:''},done:true,prompt_eval_count:50,prompt_eval_duration:1000000,eval_count:5,eval_duration:1000000})+'\n');}
 else{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({models:[]}));}
});
await new Promise(r=>mock.listen(0,'127.0.0.1',r));
const port=8051,base='http://127.0.0.1:'+port;
const srv=spawn(process.execPath,[path.join(root,'server/index.js')],{env:{...process.env,APC_DATA:data,APC_PORT:String(port),APC_HOST:'127.0.0.1',APC_REQUIRE_PASSCODE:'0',APC_MODEL_CACHE:path.join(root,'data/models'),OLLAMA_URL:'http://127.0.0.1:'+mock.address().port},stdio:'ignore'});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const req=(p,profile='general',method='GET',body)=>fetch(base+p,{method,headers:{'X-APC':'1','X-Profile':profile,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
async function call(p,profile='general',method='GET',body){const r=await req(p,profile,method,body);assert.ok(r.ok,'API '+r.status+' '+p);return r.json()}
try{
 for(let i=0;i<60;i++){try{await call('/api/state');break}catch{await wait(150)}}
 const p=await call('/api/player','general','PUT',{name:'Test Founder',role:'Creator',bio:'Enjoys astronomy and made the test universe.',shared:true});
 assert.equal(p.name,'Test Founder');assert.deepEqual(p,await call('/api/player','sandbox'));
 const card=normalizeCard(readPngCard(Buffer.from(await (await req('/api/player/export')).arrayBuffer())));assert.equal(card.name,'Test Founder');assert.ok(card.description.includes('Enjoys astronomy'));
 console.log('PASS shared player identity, editable bio and portable PNG export');
 for(const profile of ['general','sandbox']){
  const char=await call('/api/characters',profile,'POST',{card:{name:'Test Companion',description:'A friendly fictional colleague.'}});
  const chat=await call('/api/chats',profile,'POST',{character_id:char.id,model:'demo-model'});
  captured.length=0;const r=await req('/api/chats/'+chat.id+'/send',profile,'POST',{text:'Hello!',speak:false});assert.ok(r.ok);await r.text();
  assert.ok(captured.some(ms=>ms.some(m=>m.role==='system'&&m.content.includes(p.bio))));
 }
 await call('/api/player','general','PUT',{shared:false});
 const chat=await call('/api/chats','general','POST',{model:'demo-model'});
 captured.length=0;const reply=await req('/api/chats/'+chat.id+'/send','general','POST',{text:'Hello again.',speak:false});assert.ok(reply.ok);await reply.text();
 assert.ok(captured.length&&captured.every(ms=>ms.every(m=>!m.content.includes(p.bio))));
 console.log('PASS both libraries receive shared context only when opted in; disabling sharing removes bio');
}finally{srv.kill();await new Promise(r=>srv.once('exit',r));mock.close();fs.rmSync(data,{recursive:true,force:true});}
