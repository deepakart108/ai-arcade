import assert from 'node:assert/strict';
import {Player} from '../public/audio.js';
import {toWav,encodeBase64} from '../public/mic.js';
const wav=toWav(new Float32Array(48000).fill(.5),48000);
assert.equal(wav.length,32044);
const b=Buffer.from(encodeBase64(wav),'base64');
assert.equal(b.toString('ascii',0,4),'RIFF');
assert.equal(b.readUInt32LE(24),16000);
assert.equal(b.readInt16LE(44),16384);
console.log('PASS PCM WAV browser serialization');
class MockAudioContext {
 constructor(){this.state='running';this.destination={};}
 createBuffer(){return {};}
 createBufferSource(){return {connect(){},start(){},stop(){this.stopped=true;}};}
 decodeAudioData(){return this.late ? new Promise(r=>{this.resolveDecode=r;}) : Promise.resolve({});}
 suspend(){this.state='suspended';return Promise.resolve();}
 resume(){this.state='running';return Promise.resolve();}
}
globalThis.window={AudioContext:MockAudioContext};
const p=new Player();
p.unlock();
await p.add('AAAA','one');await p.add('AAAA','two');
assert.equal(p.current,'one');assert.equal(p.queue.length,1);
p.pause();assert.equal(p.paused,true);assert.equal(p.ctx.state,'suspended');
p.resume();assert.equal(p.paused,false);assert.equal(p.ctx.state,'running');
p.src.onended();assert.equal(p.current,'two');
p.ctx.late=true;const late=p.add('AAAA','three');
p.stop();assert.equal(p.active,false);assert.equal(p.current,null);assert.equal(p.queue.length,0);
p.ctx.resolveDecode({});await late;assert.equal(p.active,false);
console.log('PASS ordered voice playback, pause/resume, immediate stop, discard late decode');
