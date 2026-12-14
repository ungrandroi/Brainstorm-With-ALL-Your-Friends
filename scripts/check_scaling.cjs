// Windows, offline. No live mode, saved profiles, system audio or real providers.
// Exercise the web adapter, local WebRTC, mixer and smart floor in Chrome.
const {chromium}=require('playwright-core');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {runSession}=require('../adapters/voice_browser.cjs');
const root=path.resolve(__dirname,'..');
const ui={
  codex:['Start voice','End Voice'],claude:['Use voice mode','Stop voice'],
  muse:['Call','Hang up'],gemini:['Start Live','End Live']
};
const keys=Object.keys(ui);
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// The continuous pilot distinguishes a gap from a natural pause in the sentence.
async function respond(clip,layered) {
  window.input=await navigator.mediaDevices.getUserMedia({audio:true});
  const ctx=new AudioContext({sinkId:{type:'none'},sampleRate:48000});
  await ctx.resume();
  const voice=ctx.createBufferSource();
  voice.buffer=await ctx.decodeAudioData(Uint8Array.from(atob(clip),c=>c.charCodeAt(0)).buffer);
  voice.loop=true;
  const pilot=ctx.createOscillator(), gain=ctx.createGain();
  pilot.frequency.value=417;
  gain.gain.value=.045;
  const out=ctx.createMediaStreamDestination();
  pilot.connect(gain).connect(out);
  voice.connect(out);
  window.player=new Audio();
  player.srcObject=out.stream;
  await player.play();
  voice.start();pilot.start();
  // Reproduce the additional Web Audio graphs observed on ChatGPT web.
  window.effects=[];
  if (layered) for(let i=0;i<2;i++) {
    const effect=new AudioContext({sinkId:{type:'none'}});
    await effect.resume();
    const silence=effect.createConstantSource();
    silence.offset.value=0;
    silence.connect(effect.destination);silence.start();
    effects.push(effect);
  }
}

async function init() {
  const {Mixer,applyMix}=await import('/mixer.js');
  const {Floor}=await import('/floor.js');
  const {BrowserLine}=await import('/browser-line.js');
  let problem,owner,handoffs=0;
  const fail=message=>{problem=message;};
  const mixer=new Mixer(fail);
  const ctx=new AudioContext({sinkId:{type:'none'},sampleRate:48000,latencyHint:'balanced'});
  await Promise.all([ctx.resume(),mixer.virtualAudio().resume(),ctx.audioWorklet.addModule('/floor-worklet.js')]);
  mixer.streams=[ctx.createMediaStreamDestination().stream];
  mixer.contexts=[ctx];
  mixer.Floor=Floor;
  mixer.onFloor=data=>{
    if(data.type!=='state')return;
    if(data.owner && owner && owner!==data.owner)handoffs++;
    if(data.owner)owner=data.owner;
  };
  // Track >=20 ms of missing signal in the post-floor audio, in render time.
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([`
    class Monitor extends AudioWorkletProcessor {
      constructor(){
        super();this.reset();
        this.port.onmessage=({data})=>{
          if (data==='stop') { this.closed=true;return; }
          this.port.postMessage({gaps:this.gaps,gapMs:this.missing/48,frames:this.frames,
            rms:Math.sqrt(this.energy/this.frames)});
          this.reset();
        };
      }
      reset(){this.gaps=this.quiet=this.missing=this.frames=this.energy=0;}
      process(inputs){
        if (this.closed)return false;
        const x=inputs[0][0];
        let power=0;
        if(x)for(let i=0;i<x.length;i++)power+=x[i]*x[i];
        this.frames+=128;
        this.energy+=power;
        if(power<128*.002*.002){
          this.quiet+=128;
          if(this.quiet===1024){this.gaps++;this.missing+=this.quiet;}
          else if(this.quiet>1024)this.missing+=128;
        }else this.quiet=0;
        return true;
      }
    }
    registerProcessor('monitor',Monitor);`],{type:'text/javascript'})));
  const probe=new AudioWorkletNode(ctx,'monitor');
  probe.connect(ctx.destination);
  const read=probe=>new Promise(resolve=>{
    probe.port.onmessage=({data})=>resolve(data);
    probe.port.postMessage('read');
  });
  const legs=[];
  let monitors=[];
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const stats=()=>Promise.all(legs.map(async leg=>{
    const report=await leg.pc.getStats();
    return [...report.values()].find(row=>row.type==='inbound-rtp' && row.kind==='audio');
  }));
  window.resizeRoom=async (keys,beforeWire)=>{
    while(legs.length>keys.length) legs.pop().close();
    for(const key of keys.slice(legs.length)){
      const leg=new BrowserLine(mixer.digital,key,key,fail,()=>{});
      await leg.open();
      if(!leg.bufferControl?.adjustable)throw Error('No adjustable WebRTC jitter buffer');
      leg.base=leg.bufferControl.target;
      legs.push(leg);
    }
    if(problem)throw Error(problem);
    for(const node of monitors) {
      if (mixer.floor.sources.includes(node.source)) node.source.disconnect(node);
      node.port.postMessage('stop');
      node.disconnect();
    }
    if(beforeWire)await beforeWire();
    owner=0;
    mixer.wire(legs);
    const floor=mixer.floor;
    monitors=floor.sources.slice(1).map(source=>{
      const meter=new AudioWorkletNode(ctx,'monitor');
      meter.source=source;
      source.connect(meter);
      meter.connect(ctx.destination);
      return meter;
    });
    // Tap the whole host mix. Gaps can trigger a legitimate floor handoff.
    mixer.edges.find(edge=>edge.to===0).limiter.connect(probe);
    // Give the first seat the floor initially. Do not run recognition on pilots.
    const policy={floor:legs.length>1?'smart':'solo',shared:true,muted:true,
      isolated:new Set(),introducing:new Set(),silenced:new Set(legs.slice(1).map((_,i)=>i+2))};
    for(let i=0;i<=legs.length;i++)
      floor.node.port.postMessage({type:'label',id:floor.slots[i],pcm:new Float32Array(2400)});
    floor.sync(policy,false,false);
    applyMix(mixer.edges,policy);
    await wait(650);
    policy.silenced.clear();
    floor.sync(policy,false,false);
    applyMix(mixer.edges,policy);
  };
  window.measure=async({extra,seconds})=>{
    for(const leg of legs){
      const b=leg.bufferControl;
      b.stable=0;b.last=null;
      b.setTarget(Math.min(b.max,leg.base+extra));
    }
    await wait(3000);
    const before=await stats();
    await Promise.all([probe,...monitors].map(read));
    handoffs=0;
    const start=performance.now();
    await wait(seconds*1000);
    const [output,...inputs]=await Promise.all([probe,...monitors].map(read));
    const wallMs=Math.round(performance.now()-start),renderMs=Math.round(output.frames/48);
    const after=await stats();
    if(problem || !output.frames)throw Error(problem || 'Missing render clock');
    const rows=after.map((end,i)=>{
      const d=k=>end[k]-before[i][k];
      const total=d('totalSamplesReceived');
      if(!(total>0 && d('jitterBufferEmittedCount')>0) || !(inputs[i].rms>.005) || !(output.rms>.005))throw Error('Missing receiver audio '+JSON.stringify({
        key:legs[i].key,total,energy:d('totalAudioEnergy'),duration:d('totalSamplesDuration'),
        packets:d('packetsReceived'),route:legs[i].returnStats,output,input:inputs[i]}));
      return {key:legs[i].key,target:legs[i].bufferControl.target,
        buffer:Math.round(1000*d('jitterBufferDelay')/d('jitterBufferEmittedCount')),
        lost:d('packetsLost'),repairMs:Math.round(Math.max(0,d('concealedSamples')-d('silentConcealedSamples'))/48),
        samples:total,gaps:inputs[i].gaps,gapMs:Math.round(inputs[i].gapMs)};
    });
    return {count:legs.length,extra,wallMs,renderMs,clockSlow:renderMs<.95*wallMs,
      highLoad:mixer.load.overloaded,priority:legs.filter(leg=>leg.renderPriority).map(leg=>leg.key),
      lastSpeaker:legs[(owner||1)-1].key,handoffs,gaps:output.gaps,gapMs:Math.round(output.gapMs),rows};
  };
  window.transitions=async keys=>{
    await window.resizeRoom(keys.slice(0,1));
    // Keep this tap connected to the first receiver across mixer rewiring.
    const raw=new AudioWorkletNode(ctx,'monitor');
    const original=mixer.floor,primary=mixer.edges.find(edge=>edge.to===0 && edge.from===1);
    ctx.createMediaStreamSource(legs[0].stream).connect(raw);
    raw.connect(ctx.destination);
    await wait(3000);
    const events=[];
    for(const to of [2,3,4,3,2,1]){
      const from=legs.length;
      let before,start;
      await window.resizeRoom(keys.slice(0,to),async()=>{
        [before]=await stats();
        await Promise.all([raw,probe].map(read));
        start=performance.now();
      });
      const [input,output]=await Promise.all([raw,probe].map(read));
      const wallMs=Math.round(performance.now()-start),renderMs=Math.round(output.frames/48);
      if (original!==mixer.floor || !mixer.edges.includes(primary))
        throw Error('First speaker lost its original playback path');
      const [after]=await stats();
      if(problem || !input.frames || !output.frames)throw Error(problem || 'Missing transition clock');
      const d=k=>after[k]-before[k];
      events.push({from,to,wallMs,renderMs,rawGapMs:Math.round(input.gapMs),outputGapMs:Math.round(output.gapMs),
        hasInput:input.rms>.005,hasOutput:output.rms>.005,
        lost:d('packetsLost'),repairMs:Math.round((d('concealedSamples')-d('silentConcealedSamples'))/48)});
      await wait(1600);
    }
    return events;
  };
  window.finish=()=>{for(const leg of legs)leg.close();mixer.close();};
}

async function main(){
  const joins=process.argv[2]==='--joins';
  if(process.argv.length>(joins?3:2))throw Error('Usage: check_scaling.cjs [--joins]');
  const clip=execFileSync(path.join(root,'.venv/Scripts/python.exe'),['-B','-c',`
import asyncio, sys
from conference.speech import Speech
sys.stdout.buffer.write(asyncio.run(Speech().synthesize('briefing','请测试会议里的语音是否清楚，今天我们讨论新的工作计划。')))`],
    {cwd:root,windowsHide:true}).toString('base64');
  const browser=await chromium.launch({channel:'chrome',headless:true,chromiumSandbox:true,
    args:['--use-fake-device-for-media-stream','--mute-audio','--autoplay-policy=no-user-gesture-required']});
  try{
    const page=await browser.newPage({serviceWorkers:'block'});
    const origin='http://127.0.0.1:8721';
    await page.route('**/*',route=>{
      const {origin:src,pathname}=new URL(route.request().url());
      if(src!==origin)return route.abort();
      if(pathname==='/')return route.fulfill({contentType:'text/html',body:'<title>Local audio test</title>'});
      if(pathname==='/api/state')return route.fulfill({json:{room:'offline'}});
      if(/^\/[a-z-]+\.js$/.test(pathname))return route.fulfill({
        path:path.join(root,'frontend',pathname.slice(1)),contentType:'text/javascript'});
      return route.abort();
    });
    await page.routeWebSocket('**/*',socket=>{
      const key=new URL(socket.url()).pathname.split('/').pop();
      const abort=new AbortController();
      socket.onClose(()=>abort.abort());
      socket.onMessage(async raw=>{
        const context=await browser.newContext({serviceWorkers:'block'});
        try{
          const [start,end]=ui[key];
          await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:
            '<button id="dial">'+start+'</button><script>dial.onclick=async()=>{'+
            'if(dial.textContent==="'+end+'")return;await ('+respond.toString()+')("'+clip+'",'+(key==='codex')+');'+
            'dial.textContent="'+end+'"};</script>'}));
          await runSession(context,{...JSON.parse(raw),provider:key},
            event=>socket.send(JSON.stringify(event)),abort.signal);
        }catch(error){if(!abort.signal.aborted){console.error(error.message);socket.close();}}
        finally{await context.close().catch(()=>{});}
      });
    });
    await page.goto(origin);
    await page.evaluate(init);
    if(joins){
      const rows=await page.evaluate(keys=>window.transitions(keys),keys);
      console.log(JSON.stringify(rows));
      if (rows.some(row=>!row.hasInput || !row.hasOutput)) process.exitCode=1;
      await page.evaluate(()=>window.finish());
      await wait(1200);
      return;
    }
    let reverse=false;
    for(const n of [1,2,3,4,4,3,2,1]){
      await page.evaluate(keys=>window.resizeRoom(keys),keys.slice(0,n));
      const added=20*(n-1);
      const order=n===1?[0]:[0,added];
      if((n%2===0)!==reverse)order.reverse();
      for(const extra of order) {
        const row=await page.evaluate(args=>window.measure(args),{extra,seconds:9});
        console.log(JSON.stringify(row));
      }
      if(n===4)reverse=true;
    }
    await page.evaluate(()=>window.finish());
    await wait(1200);
  }finally{await browser.close();}
}
if (require.main===module) main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={respond,ui};
