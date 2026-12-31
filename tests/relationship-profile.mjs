import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {normalizeRelationshipProfile,suggestedRelationship,relationshipPreset} from '../public/relationship-profile.js';
import {normalizeCard,toV2,solidPng,writePngCard,readPngCard} from '../server/cards.js';
import {profileText} from '../server/context.js';
const root=path.resolve(import.meta.dirname,'..');
const data=fs.mkdtempSync(path.join(os.tmpdir(),'arcade-boundary-test-'));
const profile={...relationshipPreset('Intellectual'),appearance:'Tall with a relaxed wardrobe.',confidence:'Proud of her smile.',attraction:'Kindness and curiosity.',affection:'Quality time.',dialogue:'Warm, dry wit.',yes:'Discuss astronomy and enjoy friendly company.',maybe:'Discuss new shared activities first.',no:'Do not interrupt a requested pause.',continuity:'Retain dry humor and independent judgment.'};
assert.equal(suggestedRelationship('Fictional Example').archetype,'Unspecified');
assert.notEqual(relationshipPreset('Intellectual').style,relationshipPreset('Playful').style);
assert.equal(normalizeRelationshipProfile({yes:'x'.repeat(10000)}).yes.length,600);
const card=normalizeCard({name:'Mira Example',description:'Neutral test persona',relationship_profile:profile});
const v2=toV2(card,'kokoro:af_heart');
assert.deepEqual(normalizeCard(readPngCard(writePngCard(solidPng(5,5,[20,40,50]),v2))).relationship_profile,profile);
assert.ok(profileText({...card,relationship_mode:true},'User').includes(profile.continuity));
for(const key of ['appearance','confidence','attraction','affection','dialogue']){assert.ok(profileText({...card,relationship_mode:true},'User').includes(profile[key]));assert.ok(!profileText({...card,relationship_mode:false},'User').includes(profile[key]));}
assert.ok(!profileText({...card,relationship_mode:false},'User').includes(profile.continuity));
console.log('PASS distinct suggestions, length limits, portable PNG/JSON profile, prompt visibility');
let captured=[];
const mock=http.createServer(async(req,res)=>{
 if(req.url==='/api/chat'){
   let body='';for await(const c of req)body+=c;
   const j=JSON.parse(body);captured.push(j.messages);
   res.writeHead(200,{'Content-Type':'application/x-ndjson'});
   res.write(JSON.stringify({message:{role:'assistant',content:'A reasonable conversation.'},done:false})+'\n');
   res.end(JSON.stringify({message:{role:'assistant',content:''},done:true,prompt_eval_count:50,prompt_eval_duration:1000000,eval_count:5,eval_duration:1000000})+'\n');
 }else if(req.url==='/api/tags'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({models:[{name:'gpt-oss:20b',size:1}]}))}
 else {res.setHeader('Content-Type','application/json');res.end(JSON.stringify({models:[]}))}
});
await new Promise(r=>mock.listen(0,'127.0.0.1',r));
const port=8049,base='http://127.0.0.1:'+port;
const env={...process.env,APC_DATA:data,APC_PORT:String(port),APC_HOST:'127.0.0.1',APC_REQUIRE_PASSCODE:'0',APC_MODEL_CACHE:path.join(root,'data/models'),OLLAMA_URL:'http://127.0.0.1:'+mock.address().port};
const srv=spawn(process.execPath,[path.join(root,'server/index.js')],{env,stdio:'ignore'});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const req=(p,prof='sandbox',method='GET',body)=>fetch(base+p,{method,headers:{'X-APC':'1','X-Profile':prof,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
async function call(p,prof='sandbox',method='GET',body){const r=await req(p,prof,method,body);assert.ok(r.ok,'API '+r.status+' '+p);return r.json()}
try{
 let state;
 for(let i=0;i<60;i++){try{state=await call('/api/state');break}catch{await wait(150)}}
 assert.ok(state.passwordless);
 const dataCard={name:'Mira Example',description:'A lighthouse keeper.',personality:'Dry sense of humor',first_mes:'Hello.'};
 const source=await call('/api/characters','sandbox','POST',{card:dataCard,voice:'kokoro:af_heart'});
 const p='/api/characters/'+source.id;
 const before=await call(p);
 assert.equal((await req(p+'/relationship','general','PUT',{profile})).status,403);
 assert.ok((await call(p+'/relationship','sandbox','PUT',{profile})).ok);
 const after=await call(p);
 assert.equal(after.relationshipConfigured,true);
 const without={...after.card};delete without.relationship_profile;
 const prior={...before.card};delete prior.relationship_profile;assert.deepEqual(without,prior);assert.equal(after.voice,before.voice);
 const skipped=await call(p+'/relationship','sandbox','PUT',{profile:relationshipPreset('Platonic'),onlyIfUnset:true});assert.equal(skipped.existing,true);
 assert.deepEqual((await call(p)).card.relationship_profile,profile);
 const exportJSON=await call(p+'/export?format=json');
 assert.deepEqual(normalizeCard(exportJSON).relationship_profile,profile);
 console.log('PASS Sandbox-only save, unchanged original persona and voice, bulk skip and export');
 const chat=await call('/api/chats','sandbox','POST',{character_id:source.id,model:'demo-model'});
 const reply=await req('/api/chats/'+chat.id+'/send','sandbox','POST',{text:'Tell me about the lighthouse.',speak:false});
 assert.ok(reply.ok);await reply.text();
 assert.ok(captured.some(m=>m.some(x=>x.role==='system'&&x.content.includes(profile.continuity)&&x.content.includes(profile.no))));
 assert.ok(captured.some(m=>m.some(x=>x.role==='system'&&x.content.includes('without personal attacks, degrading labels, or unsupported judgments'))));
 const gen=await call('/api/characters','general','POST',{card:{...dataCard,relationship_profile:profile}});
 const geChat=await call('/api/chats','general','POST',{character_id:gen.id,model:'demo-model'});
 captured=[];
 const ordinary=await req('/api/chats/'+geChat.id+'/send','general','POST',{text:'Tell me about the lighthouse.',speak:false});
 assert.ok(ordinary.ok);await ordinary.text();
 assert.ok(captured.length>0);
 assert.ok(captured.every(m=>m.every(x=>!x.content.includes(profile.continuity))));
 assert.ok(captured.some(m=>m.some(x=>x.role==='system'&&x.content.includes('without personal attacks, degrading labels, or unsupported judgments'))));
 console.log('PASS model requests contain saved boundaries in Sandbox only; Everyday unaffected');
}finally{
 srv.kill();await new Promise(r=>srv.once('exit',r));mock.close();fs.rmSync(data,{recursive:true,force:true});
}
