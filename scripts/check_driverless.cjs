// Windows smoke test for the four default digital paths. No live calls without
// --live. Only the synthetic phrase goes to a send sink. Returns end at meters.
const {chromium}=require('playwright-core');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const origin='http://127.0.0.1:8721';

function prepare(live,keys,counting) {
  const code=`
import asyncio, sys
from conference.speech import Speech
if sys.argv[1] in ('live','count'):
    import psutil, os
    from pathlib import Path
    if any(c.laddr.port==8721 and c.status=='ESTABLISHED' for c in psutil.net_connections('tcp')):
        sys.exit('AgentMeet has active connections')
    profiles=[('codex' if key=='chatgpt' else key)+'-chrome' for key in sys.argv[2:] if key in ('claude','muse','chatgpt')]
    if not all((Path(os.environ['LOCALAPPDATA'])/'AgentMeet'/p).is_dir() for p in profiles):
        sys.exit('Missing dedicated login profile')
    for p in psutil.process_iter(['name']):
        try:
            if p.name().lower() in ('chrome.exe','node.exe') and any(
                    name in arg for arg in p.cmdline() for name in profiles):
                sys.exit('Dedicated browser is busy')
        except psutil.NoSuchProcess:
            pass
phrase='请用中文从一连续数到二十，匀速数，不要停顿，不说别的。' if sys.argv[1]=='count' else '请只回答一句，语音测试成功。'
wav=asyncio.run(Speech().synthesize('codex',phrase))
sys.stdout.buffer.write(wav)`;
  return execFileSync(path.join(root,'.venv/Scripts/python.exe'),['-B','-c',code,counting?'count':live?'live':'local',...keys],
    {cwd:root,windowsHide:true,timeout:15000,stdio:['ignore','pipe','inherit']}).toString('base64');
}

async function probe({live,wav,keys,counting,roomTest}) {
  const [{Mixer},{CodexLine},{GeminiLine},{BrowserLine}]=await Promise.all(
    ['/mixer.js','/codex-line.js','/gemini-line.js','/browser-line.js'].map(file=>import(file)));
  const state=await (await fetch('/api/state',{headers:{'X-AgentMeet':'local'}})).json();
  if (live && Object.values(state.agents).some(a=>a.busy || a.joined)) throw Error('Meeting busy');
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const mixer=new Mixer(()=>{throw Error('Digital clock failed');});
  const clock=mixer.virtualAudio(), lines=[];
  const simulated=[];
  try {
    await clock.resume();
    if(clock.sinkId.type!=='none' || clock.sampleRate!==48000 || clock.state!=='running')
      throw Error('Silent digital clock unavailable');
    const clip=await clock.decodeAudioData(Uint8Array.from(atob(wav),ch=>ch.charCodeAt(0)).buffer);
    if(clip.duration<1 || clip.duration>12)throw Error('Invalid test phrase');
    if(roomTest){
      const {Floor}=await import('/floor.js');
      const host=new AudioContext({sinkId:{type:'none'},sampleRate:48000,latencyHint:'balanced'});
      mixer.contexts=[host];
      await Promise.all([host.resume(),host.audioWorklet.addModule('/floor-worklet.js')]);
      mixer.streams=[host.createMediaStreamDestination().stream];
      mixer.Floor=Floor;
      mixer.onFloor=()=>{};
      for(const key of ['claude','muse']){
        const leg=new BrowserLine(clock,key,key,()=>{},()=>{});
        simulated.push(leg);
        await leg.open();
      }
    }
    const zero=clock.createGain();
    zero.gain.value=0;
    zero.connect(clock.destination);
    const start=performance.now();
    const elapsed=()=>Math.round(performance.now()-start);
    const results={};
    let maximum=0;
    const active=()=>lines.filter(l=>l.ready && !l.closed).length;
    async function open(key) {
      const result=results[key]={sent:false,peak:0,activeBlocks:0};
      const progress=msg=>{
        result.status=msg;
        if(key==='chatgpt') (result.steps??=[]).push(msg);
      };
      const fail=msg=>{result.error=msg;result.disconnectedMs=elapsed();line.close();};
      const line= !live ? {sink:clock.createMediaStreamDestination(),ready:false,close(){this.closed=true;}} :
        key==='codex'?new CodexLine(clock,fail):
        key==='gemini'?new GeminiLine(clock,fail,progress):
        key==='chatgpt'?new BrowserLine(clock,'codex','ChatGPT',fail,progress):
        new BrowserLine(clock,key,key==='claude'?'Claude':'Muse',fail,progress);
      const measure=live && (key==='muse' || key==='chatgpt');
      lines.push(line);
      try {
        if(live) {
          const opening=line.open();
          const observed=()=>{
            const pc=line.pc;
            if(!pc)return;
            result.rtc??=[];
            const states=[pc.connectionState,pc.iceConnectionState,pc.iceGatheringState];
            if(result.rtc.at(-1)?.states.join()!==states.join() && result.rtc.length<20)
              result.rtc.push({ms:elapsed(),states});
          };
          const sample=setInterval(observed,200);
          try {
            await Promise.race([opening,wait(40000).then(()=>{throw Error('连接超时');})]);
            observed();
            line.pc?.addEventListener('connectionstatechange',observed);
            line.pc?.addEventListener('iceconnectionstatechange',observed);
          } finally { clearInterval(sample); }
        }
        else {
          // A slower simulated invitation must not block an earlier test phrase.
          if(key==='muse')await wait(2100);
          line.ready=true;
        }
        if(line.closed || !line.ready)throw Error('未就绪');
        result.readyMs=elapsed();
        maximum=Math.max(maximum,active());
        const render=roomTest?mixer.contexts[0]:clock;
        const meter=render.createAnalyser();
        meter.fftSize=1024;
        const input=render.createMediaStreamSource(live?line.stream:line.sink.stream);
        if(roomTest){
          // Build all three incoming paths. Only the host output gate for
          // ChatGPT opens. No peer receives any audio from another peer.
          mixer.wire([line,...simulated]);
          const policy={floor:'smart',shared:false,muted:true,isolated:new Set(),
            introducing:new Set(),silenced:new Set([2,3])};
          mixer.floor.sync(policy,false,false);
          const {applyMix}=await import('/mixer.js');
          applyMix(mixer.edges,policy);
          if(mixer.edges.some(e=>e.enabled && e.to!==0))throw Error('Unexpected outgoing route');
          mixer.edges.find(e=>e.to===0).limiter.connect(meter);
        }else input.connect(meter).connect(zero);
        const samples=new Float32Array(meter.fftSize);
        const read=()=>{
          meter.getFloatTimeDomainData(samples);
          let total=0;
          for(const sample of samples)total+=sample*sample;
          return Math.sqrt(total/samples.length);
        };
        // Probe each line as soon as it settles. Only the closed-loop
        // simulation sends to a single line to measure cross-talk.
        await wait(1200);
        if(line.closed)return;
        const counters=async()=>{
          if(!measure || !line.pc)return;
          const stats=await line.pc.getStats();
          return [...stats.values()].find(s=>s.type==='inbound-rtp' && s.kind==='audio');
        };
        const before=await counters();
        const wallStart=performance.now(),renderStart=render.currentTime;
        if(before && line.returnStats)result.before=line.returnStats;
        let lastActive=0;
        if(measure)result.pausesMs=[];
        const when=clock.currentTime+.1;
        if(live || key==='claude'){
          const src=clock.createBufferSource();
          src.buffer=clip;
          src.connect(line.sink);
          src.start(when);
          result.sent=true;
          result.scheduledMs=elapsed();
          result.concurrentAtSend=active();
        }
        const from=when+(live?clip.duration:0);
        const deadline=performance.now()+(counting?28000:live?18500:6500);
        while(!line.closed && performance.now()<deadline){
          const now=clock.currentTime;
          if(now<from && measure)result.earlyPeak=Math.max(result.earlyPeak||0,Math.round(read()*10000)/10000);
          if(now>=from){
            const rms=read();
            result.peak=Math.max(result.peak,Math.round(rms*10000)/10000);
            if(rms>.004){
              if(result.pausesMs && lastActive && now-lastActive>=.08)result.pausesMs.push(Math.round((now-lastActive)*1000));
              lastActive=now;
              result.activeBlocks++;
              result.firstMs??=Math.round((now-from)*1000);
              result.lastMs=Math.round((now-from)*1000);
            }
            if(!live && now>from+clip.duration+.4)break;
            if(live && now>from+2 && result.activeBlocks>=12 &&
                (now-from)*1000-result.lastMs>1000)break;
          }
          await wait(20);
        }
        const after=await counters();
        if(roomTest) result.clocks={wallMs:Math.round(performance.now()-wallStart),
          renderMs:Math.round(1000*(render.currentTime-renderStart)),digitalMs:Math.round(1000*(clock.currentTime-when+.1)),
          simulated:simulated.filter(s=>s.ready && s.pc.connectionState==='connected').length};
        if(before && after){
          const delta=k=>after[k]-before[k];
          const repaired=delta('concealedSamples')-delta('silentConcealedSamples');
          result.audio={
            packets:delta('packetsReceived'),lost:delta('packetsLost'),
            jitterMs:Math.round(after.jitter*1000),targetMs:line.bufferControl?.target,
            averageBufferMs:Math.round(delta('jitterBufferDelay')*1000/delta('jitterBufferEmittedCount')),
            repairs:delta('concealmentEvents'),nonSilentRepairMs:Math.round(repaired/48),
            silenceRepairMs:Math.round(delta('silentConcealedSamples')/48),
            removedMs:Math.round(delta('removedSamplesForAcceleration')/48),
            addedMs:Math.round(delta('insertedSamplesForDeceleration')/48),
            route:line.returnStats
          };
        }
        input.disconnect();
      } catch(error) {
        result.error=error.message;
        if (roomTest) result.route=line.returnStats;
        line.close();
      }
    }
    await Promise.all(keys.map(open));
    return {live,maximum,phraseMs:Math.round(clip.duration*1000),results};
  } finally {
    for(const line of lines)line.close();
    for(const line of simulated)line.close();
    mixer.close();
  }
}

async function main(){
  const args=process.argv.slice(2);
  const live=args[0]==='--live';
  if(args.length && (!live || args.length>2 || (args.length===2 && !['--diagnose','--muse','--muse-count','--chatgpt-count','--chatgpt-room'].includes(args[1]))))
    throw Error('Usage: check_driverless.cjs [--live [--diagnose | --muse | --muse-count | --chatgpt-count | --chatgpt-room]]');
  const roomTest=args[1]==='--chatgpt-room';
  const counting=roomTest || args[1]==='--muse-count' || args[1]==='--chatgpt-count';
  const keys=roomTest || args[1]==='--chatgpt-count'?['chatgpt']:counting || args[1]==='--muse'?['muse']:
    args[1]==='--diagnose'?['claude','codex','muse']:['claude','codex','gemini','muse'];
  const wav=prepare(live,keys,counting);
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true,headless:true,args:[
    '--use-fake-device-for-media-stream','--mute-audio','--autoplay-policy=no-user-gesture-required']});
  try{
    const page=await browser.newPage();
    if(roomTest){
      const {respond,ui}=require('./check_scaling.cjs');
      const {runSession}=require('../adapters/voice_browser.cjs');
      await page.routeWebSocket('**/*',socket=>{
        const key=new URL(socket.url()).pathname.split('/').pop();
        if(key==='codex') {socket.connectToServer();return;}
        if(!['claude','muse'].includes(key)) {socket.close();return;}
        const abort=new AbortController();
        socket.onClose(()=>abort.abort());
        socket.onMessage(async raw=>{
          const context=await browser.newContext({serviceWorkers:'block'});
          try{
            const [start,end]=ui[key];
            await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:
              '<button id="dial">'+start+'</button><script>dial.onclick=async()=>{'+
              'if(dial.textContent==="'+end+'")return;await ('+respond.toString()+')("'+wav+'",false);'+
              'dial.textContent="'+end+'"};</script>'}));
            await runSession(context,{...JSON.parse(raw),provider:key},event=>socket.send(JSON.stringify(event)),abort.signal);
          }catch(error){
            if (!abort.signal.aborted) console.error('Simulated '+key,error.message.slice(0,180));
            socket.close();
          }finally{await context.close().catch(()=>{});}
        });
      });
    }
    await page.addInitScript(()=>{
      for(const method of ['getUserMedia','getDisplayMedia'])
        Object.defineProperty(navigator.mediaDevices,method,{value:()=>Promise.reject(Error('No capture allowed'))});
    });
    await page.goto(origin,{waitUntil:'domcontentloaded',timeout:8000});
    if(new URL(page.url()).origin!==origin)throw Error('Unexpected origin');
    const report=await page.evaluate(probe,{live,wav,keys,counting,roomTest});
    console.log(JSON.stringify(report,null,2));
    const legs=Object.values(report.results);
    const blocked=!live && !(report.results.claude.scheduledMs<report.results.muse.readyMs);
    if(blocked || report.maximum!==legs.length || legs.some((r,i)=>r.error ||
        (live || i===0 ? !r.sent || r.activeBlocks<12 : r.peak!==0)))process.exitCode=1;
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
