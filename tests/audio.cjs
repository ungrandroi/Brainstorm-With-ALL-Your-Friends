const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {ReceiveBuffer,RenderHealth}=require('../frontend/audio-quality.js');

test('render clock checks use elapsed time, tolerate isolated stalls and wait for recovery',()=>{
  const health=new RenderHealth();
  health.sample(0,0,0);
  health.sample(1900,1.9,1.9);
  assert.equal(health.overloaded,false);
  health.sample(2900,2.91,2.8);
  assert.equal(health.overloaded,false);
  health.sample(3900,3.91,3.7);
  assert.equal(health.overloaded,true);
  for(let i=1;i<=3;i++)health.sample(3900+i*1000,3.91+i,3.7+i);
  assert.equal(health.overloaded,true);
  health.sample(7900,7.91,7.7);
  assert.equal(health.overloaded,false);
  health.sample(20000,8,8);
  assert.equal(health.speed,undefined);
  health.sample(21000,8.7,9);
  assert.equal(health.overloaded,true);
});

test('pressure allocates headroom to the speaker first and avoids piling up playout delay',()=>{
  const speaker=new ReceiveBuffer({jitterBufferTarget:0}),peer=new ReceiveBuffer({jitterBufferTarget:0});
  speaker.priority=true;
  let samples=0,delay=0,concealed=0;
  function observe(ms,repair=0,jitter=.012) {
    samples+=96000;delay+=ms*96;concealed+=repair;
    for(const b of [speaker,peer])b.observe({id:'test',packetsLost:0,jitter,
      totalSamplesReceived:samples,concealedSamples:concealed,silentConcealedSamples:0,
      jitterBufferEmittedCount:samples,jitterBufferDelay:delay,totalAudioEnergy:samples*.001});
  }
  speaker.overloaded=peer.overloaded=true;
  observe(90);observe(90);
  assert.deepEqual([speaker.target,peer.target],[100,80]);
  observe(90,1500);
  assert.deepEqual([speaker.target,peer.target],[120,90]);
  observe(300,2000);
  assert.deepEqual([speaker.target,peer.target],[110,80]);
  speaker.overloaded=peer.overloaded=false;
  observe(80,0,.05);
  assert.deepEqual([speaker.target,peer.target],[130,100]);
});

test('Gemini pressure margin applies at refill without interrupting the current answer',()=>{
  const {send,tick}=processor('gemini-playback');
  const frame=new Int16Array(4800).fill(20000).buffer;
  send(frame);tick(4800);
  assert.ok(tick(128).every(x=>x>0));
  send({type:'pressure',boost:true});
  assert.ok(tick(128).every(x=>x>0));
  send('interrupt');send(frame);
  assert.ok(tick(5760).every(x=>x===0));
  assert.ok(tick(128).every(x=>x>0));
});

function processor(file) {
  let Type;
  const messages=[];
  vm.runInNewContext(fs.readFileSync('frontend/'+file+'.js','utf8'),{
    AudioWorkletProcessor:class {
      constructor(){ this.port={postMessage:x=>messages.push(x)}; }
    },
    registerProcessor:(name,cls)=>{assert.equal(name,file);Type=cls;}
  });
  const node=new Type();
  const send=data=>node.port.onmessage({data});
  const tick=(n=128)=>{
    const out=new Float32Array(n);
    node.process([[]],[[out]]);
    return out;
  };
  return {node,messages,send,tick};
}

test('Gemini 10 s: 20 ms PCM packets with repeated 80 ms delivery stalls',()=>{
  const {send,tick}=processor('gemini-playback');
  const input=new Int16Array(480).fill(12000);
  let next=0, first=-1, last=-1, audible=0;
  for (let pos=0;pos<11*48000;pos+=128) {
    // Later packets in a burst wait for the delayed packet, like a WebSocket.
    while (next<500 && pos>=next*960+(next%25===20?3840:0)) {
      send(input.buffer);
      next++;
    }
    const out=tick();
    out.forEach((v,i)=>{
      if (!v) return;
      if (first<0) first=pos+i;
      audible++;
      last=pos+i;
    });
  }
  console.log({firstMs:first/48,gapSamples:last-first+1-audible,audibleSamples:audible});
  assert.equal(first,4800);
  assert.equal(audible,480000);
  assert.equal(last-first+1,audible);
});

test('Gemini preserves short final packets, fades edges and clears pending speech on interrupt',()=>{
  const {node,send,tick}=processor('gemini-playback');
  const frame=new Int16Array(480).fill(20000).buffer;
  send(frame);
  const out=tick(5800);
  assert.equal(out.filter(x=>x!==0).length,960);
  assert.ok(out[4800]<.01 && out[5759]<.01);
  send(frame);
  assert.equal(node.gaps,1);
  assert.equal(node.target,120);
  tick(5900);
  send('interrupt');
  assert.ok(tick(20000).every(x=>x===0));
  send(frame);
  tick(40000);
  send(frame);
  assert.equal(node.gaps,1,'a normal pause is not a brief refill');
  send('stop');
  assert.equal(node.process([],[]),false);
});

test('Gemini playback wraps and caps its per-call allocation',()=>{
  const {node,send,tick,messages}=processor('gemini-playback');
  const frame=new Int16Array(24000).fill(12345).buffer;
  send(frame);tick(4800);
  for (let i=0;i<19;i++) {
    send(frame);
    assert.ok(tick(48000).every(x=>x>0));
  }
  assert.equal(node.size,24000);
  for (let i=0;i<15;i++) send(frame);
  assert.match(messages.at(-1).error,/积压/);
  assert.equal(node.size,0);
});

test('Gemini input stays mono 16 kHz, 20 ms even with mixed render block sizes',()=>{
  const {node,tick,messages,send}=processor('gemini-mic');
  for(let i=0;i<5;i++){tick(64);tick(128);tick(192);}
  assert.deepEqual(messages.map(x=>x.byteLength),[640,640]);
  send('stop');
  assert.equal(node.process([],[]),false);
});

test('RTC jitter targets track non-silent repairs, back off slowly and stay bounded',()=>{
  const receiver={jitterBufferTarget:0};
  const control=new ReceiveBuffer(receiver);
  assert.equal(receiver.jitterBufferTarget,80);
  let packetsLost=0,concealedSamples=0,silentConcealedSamples=0,totalSamplesReceived=0;
  function interval(bad=false,silent=false) {
    if(bad) {
      concealedSamples+=1200;
      if (silent) silentConcealedSamples+=1200;
      packetsLost+=1;
    }
    totalSamplesReceived+=96000;
    control.observe({id:'audio',packetsLost,concealedSamples,silentConcealedSamples,totalSamplesReceived,
      jitterBufferEmittedCount:totalSamplesReceived,jitterBufferDelay:totalSamplesReceived*.085,
      totalAudioEnergy:totalSamplesReceived*.01,jitter:.004});
  }
  interval();interval(true,true);
  assert.equal(control.target,80);
  assert.equal(Math.round(control.metrics.delay),85);
  interval(true);assert.equal(control.target,100);
  for (let i=0;i<10;i++) interval(true);
  assert.equal(control.target,160);
  for (let i=0;i<9;i++) interval();
  assert.equal(control.target,160);
  interval();assert.equal(control.target,150);
  for (let i=0;i<150;i++) interval();
  assert.equal(control.target,60);
  assert.equal(receiver.jitterBufferTarget,60);
  control.close();
  const unsupported=new ReceiveBuffer({});
  assert.equal(unsupported.target,undefined);
  unsupported.close();
});

test('mixed web return keeps headroom during non-silent starvation without packet loss',()=>{
  const receiver={jitterBufferTarget:0};
  const control=new ReceiveBuffer(receiver,{initial:160,min:100,max:240});
  let total=0,energy=0,concealed=0,silent=0;
  function tick(repaired=0,quiet=false) {
    total+=96000;
    concealed+=repaired;
    if (quiet) silent+=repaired;
    else energy+=.01;
    control.observe({id:'web',packetsLost:0,jitter:.012,totalSamplesReceived:total,
      totalAudioEnergy:energy,concealedSamples:concealed,silentConcealedSamples:silent,
      jitterBufferEmittedCount:total,jitterBufferDelay:total*.091});
  }
  tick();
  for (let i=0;i<12;i++)tick(2400,true);
  assert.equal(receiver.jitterBufferTarget,160);
  for (let i=0;i<6;i++)tick(5040);
  assert.equal(receiver.jitterBufferTarget,240);
  assert.equal(Math.round(control.metrics.delay),91);
  for (let i=0;i<12;i++)tick(0,true);
  assert.equal(receiver.jitterBufferTarget,240);
  for (let i=0;i<150;i++)tick();
  assert.equal(receiver.jitterBufferTarget,100);
  control.close();
});
