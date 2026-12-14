const {chromium}=require('playwright-core');
const {spawn}=require('node:child_process');
const {once,EventEmitter}=require('node:events');
const path=require('node:path');
const test=require('node:test');
const assert=require('node:assert/strict');
const {runSession,runBrowser}=require('../adapters/voice_browser.cjs');

for(const [provider,home,prompt] of [
  ['claude','https://claude.ai/new',/人机验证/],
  ['codex','https://chatgpt.com/',/ChatGPT 人机验证/],
  ['gemini','https://gemini.google.com/app',/登录 Google 账号/]
]) test(provider+' manual login launches only isolated stock Chrome and never controls it',async()=>{
  const profile=path.resolve('test profile',provider+'-chrome');
  const command={type:'login',provider};
  for(const cancel of [false,true]){
    const abort=new AbortController(),events=[],child=new EventEmitter();
    let detached=false,opened=0;
    child.unref=()=>detached=true;
    const launch=(file,args,options)=>{
      opened++;
      assert.equal(path.basename(file),'chrome.exe');
      assert.deepEqual(args,['--user-data-dir='+profile,'--no-first-run','--no-default-browser-check',
        '--disable-background-mode','--new-window',home]);
      assert.equal(options.stdio,'ignore');
      assert.equal(options.detached,true);
      return child;
    };
    await assert.rejects(runBrowser(path.resolve('Default'),command,()=>{},abort.signal,launch),/profile/);
    const other=provider==='claude'?'gemini':'claude';
    await assert.rejects(runBrowser(path.resolve(other+'-chrome'),command,()=>{},abort.signal,launch),/profile/);
    const pending=runBrowser(profile,command,event=>events.push(event),abort.signal,launch);
    child.emit('spawn');
    assert.equal(opened,1);
    assert.deepEqual(events.map(e=>e.type),['progress']);
    assert.match(events[0].message,prompt);
    if(cancel)abort.abort();
    else child.emit('close',0);
    await pending;
    assert.equal(detached,cancel);
  }
});

test('Codex web invitations keep the Chrome sandbox and isolate audio',async t=>{
  const profile=path.resolve('test profile','codex-chrome');
  const abort=new AbortController();
  const launch=t.mock.method(chromium,'launchPersistentContext',async (dir,options)=>{
    assert.equal(dir,profile);
    assert.equal(options.chromiumSandbox,true);
    assert.ok(!options.args.includes('--no-sandbox'));
    assert.ok(options.args.includes('--use-fake-device-for-media-stream'));
    assert.ok(options.args.includes('--mute-audio'));
    abort.abort();
    return {close:async()=>{}};
  });
  await runBrowser(profile,{provider:'codex',type:'join'},()=>{},abort.signal);
  assert.equal(launch.mock.callCount(),1);
});

test('ChatGPT Just a moment loop with blank intervals has a single verification deadline',{timeout:20000},async t=>{
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true,headless:true,args:['--use-fake-device-for-media-stream','--mute-audio']});
  t.after(()=>browser.close());
  const ctx=await browser.newContext({serviceWorkers:'block',offline:true});
  let loads=0;
  await ctx.route('**/*',route=>{
    loads++;
    return route.fulfill({contentType:'text/html',body:
      '<title>Just a moment...</title><script>setInterval(()=>document.title=document.title ? "" : "Just a moment...",1100)</script>'});
  });
  const events=[],start=Date.now();
  await assert.rejects(runSession(ctx,{type:'join',provider:'codex'},e=>events.push(e),
    new AbortController().signal),/^Error: verification$/);
  assert.equal(loads,1);
  assert.ok(Date.now()-start<12500);
  assert.equal(events.filter(e=>e.message?.includes('验证')).length,1);
  assert.ok(events.every(e=>e.type==='progress'));
});

test('ChatGPT recognizes verification inside a visible frame and ignores a hidden remnant',{timeout:15000},async t=>{
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true,headless:true,args:['--use-fake-device-for-media-stream','--mute-audio']});
  t.after(()=>browser.close());
  const ctx=await browser.newContext({serviceWorkers:'block',offline:true});
  await ctx.route('**/*',route=>route.fulfill({contentType:'text/html',body:
    route.request().url().startsWith('https://chatgpt.com/')?
      '<iframe src="https://challenges.cloudflare.com/test"></iframe>':
      '<input type="checkbox">Verify you are human'}));
  const events=[],abort=new AbortController();
  const page=await ctx.newPage();
  const pending=runSession(ctx,{type:'join',provider:'codex'},e=>events.push(e),abort.signal);
  await page.waitForSelector('iframe');
  await t.test('frame triggers the pause without negotiating audio',async()=>{
    for(let i=0;i<40 && !events.some(e=>e.message?.includes('验证'));i++) await new Promise(r=>setTimeout(r,100));
    assert.ok(events.some(e=>e.message?.includes('验证')));
    assert.ok(events.every(e=>e.type==='progress'));
  });
  await page.evaluate(()=>{
    document.querySelector('iframe').hidden=true;
    window.agentMeetVoice.connect=async()=>{throw Error('voiceControlReady');};
    const button=document.createElement('button');
    button.textContent='Start voice';
    document.body.append(button);
  });
  await assert.rejects(pending,/voiceControlReady/);
});

test('Gemini stops on Google redirect or sign-in link before audio negotiation',{timeout:20000},async t=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--use-fake-device-for-media-stream','--mute-audio']});
  t.after(()=>browser.close());
  for(const redirect of [true,false]){
    const ctx=await browser.newContext({serviceWorkers:'block',offline:true});
    const url='https://accounts.google.com/signin';
    await ctx.route('**/*',route=>{
      if(redirect && route.request().url()==='https://gemini.google.com/app')
        return route.fulfill({contentType:'text/html',body:
          '<script>setTimeout(()=>location.replace("'+url+'"),150)</script>'});
      return route.fulfill({contentType:'text/html; charset=utf-8',body:redirect?
        '<h1>Couldn’t sign you in</h1>':'<a href="'+url+'">Sign in</a><button>Gemini Live</button>'});
    });
    const events=[];
    await assert.rejects(runSession(ctx,{type:'join',provider:'gemini'},e=>events.push(e),
      new AbortController().signal),/^Error: googleLogin$/);
    assert.ok(events.every(e=>e.type==='progress'));
    await ctx.close();
  }
});

test('Gemini Dictate with a keyboard shortcut is never used for a live call',{timeout:20000},async t=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,chromiumSandbox:true,
    args:['--use-fake-device-for-media-stream','--mute-audio']});
  t.after(()=>browser.close());
  const ctx=await browser.newContext({serviceWorkers:'block',offline:true});
  const page=await ctx.newPage();
  await ctx.route('**/*',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:
    '<div contenteditable="true"> </div><button aria-label="Dictate (^⇧D)" onclick="window.clicked=true">Mic</button>'}));
  const events=[];
  await assert.rejects(runSession(ctx,{type:'join',provider:'gemini'},e=>events.push(e),
    new AbortController().signal),/^Error: geminiDictate$/);
  assert.equal(await page.evaluate(()=>!!window.clicked),false);
  assert.ok(events.every(e=>e.type==='progress'));
});

test('Muse chat without a call control never clicks the avatar or message actions',{timeout:29000},async t=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--use-fake-device-for-media-stream','--mute-audio']});
  t.after(()=>browser.close());
  const ctx=await browser.newContext({serviceWorkers:'block',offline:true});
  const page=await ctx.newPage();
  await ctx.route('**/*',route=>route.fulfill({contentType:'text/html',body:
    '<button data-testid="hatch-chat-switcher-trigger">Chats</button>'+
    '<div role="button">Avatar</div><textarea></textarea><button>Dictate</button>'+
    '<script>document.onclick=()=>window.clicked=true</script>'}));
  const events=[];
  await assert.rejects(runSession(ctx,{type:'join',provider:'muse'},e=>events.push(e),
    new AbortController().signal),/^Error: museNoCall$/);
  assert.equal(await page.evaluate(()=>!!window.clicked),false);
  assert.ok(events.every(e=>e.type==='progress'));
  assert.ok(events.some(e=>e.message.includes('聊天页已打开')));
});

for(const provider of ['claude','codex']) test(provider+' verification page pauses then stops without dial, reload or SDP',{timeout:20000},async t=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--use-fake-device-for-media-stream','--mute-audio']});
  t.after(()=>browser.close());
  const ctx=await browser.newContext({serviceWorkers:'block'});
  const page=await ctx.newPage();
  let loads=0;
  await ctx.route('**/*',route=>{
    if (route.request().isNavigationRequest()) loads++;
    return route.fulfill({contentType:'text/html; charset=utf-8',body:
      (provider==='codex'?'<h2>Verify you are human</h2>':'<h2>Verifying you are human. This may take a few seconds.</h2>')+
      '<button onclick="window.clicked=true">'+(provider==='codex'?'Start voice':'Use voice mode')+'</button>'});
  });
  const events=[];
  await assert.rejects(runSession(ctx,{type:'join',provider},e=>events.push(e),
    new AbortController().signal),/^Error: verification$/);
  assert.equal(loads,1);
  assert.equal(await page.evaluate(()=>!!window.clicked),false);
  assert.ok(events.every(e=>e.type==='progress'));
  assert.ok(events.some(e=>e.message.includes('验证')));
});

async function fixture(t){
  const proc=spawn('.venv/Scripts/python.exe',['-B','-u','-c',
    "import sys; sys.path.insert(0,'tests');from test_codex_voice import serve_echo;serve_echo()"],
    {stdio:['ignore','pipe','inherit'],windowsHide:true});
  t.after(()=>proc.kill());
  const [line]=await once(proc.stdout,'data');
  const base=line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser=await chromium.launch({channel:'chrome',headless:true,args:[
    '--use-fake-device-for-media-stream','--mute-audio','--autoplay-policy=no-user-gesture-required']});
  t.after(()=>browser.close());
  const host=await browser.newPage();
  host.setDefaultTimeout(12000);
  const errors=[];
  host.on('pageerror',e=>errors.push(e.message));
  await host.addInitScript(require('./rtc-fixture.cjs'),true);
  await host.addInitScript(()=>{
    const media=navigator.mediaDevices;
    const devices=[{kind:'audioinput',deviceId:'mic',label:'Microphone Array (test)'},
      {kind:'audiooutput',deviceId:'phones',label:'Headphones (Realtek)'}];
    media.enumerateDevices=async()=>devices;
    media.getUserMedia=async()=>{
      const ctx=new AudioContext({sinkId:{type:'none'}});
      const dest=ctx.createMediaStreamDestination();
      const track=dest.stream.getAudioTracks()[0];
      track.getSettings=()=>({deviceId:'mic'});
      window.speak=()=>{
        const osc=ctx.createOscillator();
        osc.connect(dest);
        osc.start();osc.stop(ctx.currentTime+1);
      };
      await ctx.resume();
      return dest.stream;
    };
    media.getDisplayMedia=()=>{throw Error('unexpected tab capture')};
    const Audio=window.AudioContext;
    window.digitalContexts=[];
    window.AudioContext=class extends Audio {
      constructor(opts) {
        super({...opts,sinkId:{type:'none'}});
        if(opts?.sinkId?.type==='none' && opts.sampleRate===48000)window.digitalContexts.push(this);
        if (opts?.sinkId==='phones') Object.defineProperty(this,'sinkId',{value:'phones'});
      }
    };
  });
  const briefings=[];
  await host.route('**/api/briefing',async route=>{
    briefings.push(route.request().postDataJSON());
    const wav=Buffer.alloc(32044);
    wav.write('RIFF');wav.writeUInt32LE(32036,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
    wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);
    wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
    wav.write('data',36);wav.writeUInt32LE(32000,40);
    for(let i=0;i<16000;i++)wav.writeInt16LE(Math.round(12000*Math.sin(i*.21)),44+i*2);
    await route.fulfill({body:wav,contentType:'audio/wav'});
  });
  return {base,host,browser,errors,briefings};
}

test('ChatGPT verification offers one explicit RTC invitation without replacing the saved web mode',{timeout:30000},async t=>{
  const {host,base,errors}=await fixture(t);
  let attempts=0;
  await host.routeWebSocket(/\/web-voice\/codex/,socket=>{
    socket.onMessage(()=>{
      attempts++;
      socket.send(JSON.stringify({type:'error',message:'ChatGPT 网页需要人机验证，未拨号。'}));
    });
  });
  await host.goto(base);
  await host.click('#codexAccess');
  await host.selectOption('#codexMethod','chrome');
  await host.click('#closeAccounts');
  await host.check('.picker.codex input');
  await host.click('#startMeeting');
  await host.waitForSelector('#codexInvite .inviteError:visible');
  assert.match(await host.innerText('#codexInvite'),/人机验证/);
  assert.equal(await host.locator('.seat.codex').count(),0);
  await host.click('#manualCodex');
  assert.equal(await host.getAttribute('#guestSite','href'),'https://chatgpt.com/');
  await host.waitForFunction(()=>document.querySelector('#guestHint').textContent.includes('空闲线路不足'));
  assert.ok(await host.isDisabled('#guestConfirm'));
  await host.click('#guestCancel');
  await host.click('#codexUseRtc');
  await host.waitForSelector('.seat.codex');
  assert.match(await host.innerText('.seat.codex .role'),/RTC/);
  assert.equal(attempts,1);
  await host.click('#end');
  await host.reload();
  assert.equal(await host.inputValue('#codexMethod'),'chrome');
  assert.deepEqual(errors,[]);
});

test('ChatGPT web enables only the virtual microphone at startup and respects later mute',{timeout:35000},async t=>{
  const {host,base,browser,errors}=await fixture(t);
  let guest,starts=0,hangups=0;
  await host.routeWebSocket(/\/web-voice\/codex/,socket=>{
    const abort=new AbortController();
    socket.onClose(()=>abort.abort());
    socket.onMessage(async raw=>{
      const ctx=await browser.newContext({serviceWorkers:'block'});
      try {
        guest=await ctx.newPage();
        guest.on('pageerror',e=>errors.push(e.message));
        guest.on('console',msg=>{
          if (msg.text()==='hangup') hangups++;
          if (msg.text()==='unmute') starts++;
          if (msg.text()==='wrong') errors.push('unrelated control clicked');
        });
        await ctx.route('**/*',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:`
          <button onclick="console.log('wrong')">Dictate</button>
          <button onclick="console.log('wrong')">Microphone</button>
          <button id="dial">Start voice</button>
          <button id="toggle" hidden aria-label="Turn on microphone">Mic</button>
          <script>
            dial.onclick=()=>{
              if (!toggle.hidden) return console.log('hangup');
              dial.textContent='Exit voice';
              toggle.hidden=false;
            };
            toggle.onclick=async()=>{
              console.log('unmute');
              const original=await navigator.mediaDevices.getUserMedia({audio:true});
              window.input=original.clone();
              original.getAudioTracks()[0].stop();
              // Real ChatGPT can retain the old accessible name with a live input.
              toggle.textContent='Mute microphone';
              window.ctx=new AudioContext();
              await ctx.resume();
              const dest=ctx.createMediaStreamDestination(), tone=ctx.createOscillator();
              tone.connect(dest);tone.start();
              window.player=new Audio();player.srcObject=dest.stream;
              await player.play();
            };
          </script>`}));
        await runSession(ctx,{...JSON.parse(raw),provider:'codex'},e=>socket.send(JSON.stringify(e)),abort.signal);
      } catch(e) {errors.push(e.message);socket.close();}
      finally {await ctx.close();}
    });
  });
  await host.goto(base);
  await host.click('#codexAccess');
  await host.selectOption('#codexMethod','chrome');
  await host.click('#closeAccounts');
  await host.check('.picker.codex input');
  await host.click('#startMeeting');
  await host.waitForSelector('.seat.codex',{timeout:16000}).catch(async error=>{
    console.log(errors,starts,await host.innerText('#codexInvite'),await guest?.evaluate(()=>window.agentMeetVoice?.status()).catch(()=>null));
    throw error;
  });
  await host.waitForFunction(()=>document.querySelector('.seat.codex meter').value>.1);
  assert.equal(starts,1);
  assert.equal(await host.innerText('#mute'),'开麦');
  const target=await host.evaluate(()=>window.localPeer.getReceivers()[0].jitterBufferTarget);
  if (target!==undefined) assert.equal(target,160);
  const states=await guest.evaluate(async()=>{
    const before=window.agentMeetVoice.status();
    const copy=new Audio();
    copy.srcObject=player.srcObject;
    await copy.play();
    const during=window.agentMeetVoice.status();
    copy.pause();
    await new Promise(r=>setTimeout(r,150));
    return [before,during,window.agentMeetVoice.status()];
  });
  assert.ok(states.every(s=>s.direct && s.switches===states[0].switches));
  assert.equal(states[2].players,1);
  // One stream and two separate Web Audio graphs, as observed on ChatGPT.
  const mixed=await guest.evaluate(async()=>{
    window.effects=[];
    for(let i=0;i<2;i++){
      const context=new AudioContext();
      await context.resume();
      const source=context.createConstantSource();
      source.offset.value=0;
      source.connect(context.destination);
      source.start();
      effects.push({context,source});
    }
    return window.agentMeetVoice.status();
  });
  assert.equal(mixed.graphs,2);
  assert.equal(mixed.streams,1);
  assert.equal(mixed.switches,states[0].switches);
  assert.ok(mixed.direct);
  await host.waitForFunction(()=>document.querySelector('.seat.codex meter').value>.1);
  const audible=await host.evaluate(async()=>{
    const meter=document.querySelector('.seat.codex meter');
    let count=0;
    for(let i=0;i<20;i++){
      await new Promise(resolve=>setTimeout(resolve,100));
      if(meter.value>.1)count++;
    }
    return count;
  });
  assert.ok(audible>=18,'direct ChatGPT return should stay audible');
  assert.equal(await guest.evaluate(()=>window.agentMeetVoice.status().direct),true);
  await guest.evaluate(()=>{effects[0].source.offset.value=.08;});
  await guest.waitForFunction(()=>!window.agentMeetVoice.status().direct);
  assert.equal(await guest.evaluate(()=>window.agentMeetVoice.status().switches),mixed.switches+1);
  await guest.evaluate(()=>{effects[0].source.offset.value=0;});
  await guest.evaluate(()=>{
    input.getAudioTracks()[0].enabled=false;
    toggle.ariaLabel='取消静音';
  });
  await host.waitForTimeout(3500);
  assert.equal(starts,1);
  assert.equal(await host.locator('.seat.codex').count(),1);
  await host.click('#end');
  for(let i=0;i<40 && !hangups;i++) await host.waitForTimeout(100);
  assert.equal(hangups,1);
  assert.deepEqual(errors,[]);
});

test('Muse private login, invitation, two-way WebRTC, opening and hangup', {timeout:65000},async t=>{
  const {base,host,browser,errors,briefings}=await fixture(t);
  let guest,dials=0,hangups=0,login=false;
  await host.routeWebSocket(/\/web-voice\/muse\?room=/,socket=>{
    const abort=new AbortController();
    socket.onClose(()=>abort.abort());
    socket.onMessage(async raw=>{
      const cmd=JSON.parse(raw);
      const context=await browser.newContext({serviceWorkers:'block'});
      try {
        guest=await context.newPage();
        guest.on('pageerror',e=>errors.push(e.message));
        guest.on('console',msg=>{
          if(msg.text()==='dial') dials++;
          if(msg.text()==='hangup') hangups++;
        });
        await context.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:
          '<button id="dial" aria-label="Call">Call</button><script>'+
          'dial.onclick=async()=>{if(dial.ariaLabel==="Hang up"){console.log("hangup");return;}console.log("dial");'+
          'const mic=await navigator.mediaDevices.getUserMedia({audio:true});'+
          'const ctx=new AudioContext();await ctx.resume();window.meter=ctx.createAnalyser();'+
          'ctx.createMediaStreamSource(mic).connect(meter);window.heard=()=>{const a=new Float32Array(512);meter.getFloatTimeDomainData(a);return a.some(x=>Math.abs(x)>.05)};'+
          'const osc=ctx.createOscillator();osc.frequency.value=623;'+
          (dials===0?
            'osc.connect(ctx.destination);osc.disconnect(ctx.destination);osc.connect(ctx.destination);':
            'const out=ctx.createMediaStreamDestination();osc.connect(out);window.player=new Audio();'+
            'player.srcObject=out.stream;player.srcObject=null;player.srcObject=out.stream;await player.play();')+
          'osc.start();'+
          'dial.ariaLabel="Hang up"};</script>'}));
        await runSession(context,{...cmd,provider:"muse"},event=>{
          if (cmd.type==='login' && event.message?.includes('登录成功')) {login=true;abort.abort();}
          socket.send(JSON.stringify(event));
        },abort.signal);
        if(cmd.type==='login')socket.send(JSON.stringify({type:'closed'}));
      } catch(e) {errors.push(e.stack); console.log(e);socket.close();}
      finally {await context.close();}
    });
  });
  await host.goto(base);
  await host.click('#museAccess');
  await host.click('#museWebLogin');
  await host.waitForFunction(()=>document.querySelector('#museLoginStatus').textContent.includes('窗口已关闭'));
  assert.ok(login);
  assert.equal(dials,0);
  await host.click('#closeAccounts');
  await host.check('.picker.muse input');
  await host.click('#startMeeting');
  await host.waitForSelector('.seat.muse').catch(async err=>{console.log(await host.innerText('#notice'),errors);throw err});
  assert.ok(await host.isHidden('#guestDialog'));
  await guest.waitForFunction(()=>window.heard(),null,{timeout:6000});
  await host.waitForSelector('.seat.muse .introStatus',{state:'hidden'});
  assert.deepEqual(briefings.map(b=>[b.target,b.briefing.kickoff]),[['muse',true]]);
  await host.waitForFunction(()=>document.querySelector('.seat.muse meter').value>.1);
  await guest.waitForFunction(()=>!window.heard());
  assert.equal(await host.innerText('#mute'),'开麦');
  await host.click('#mute');
  await host.evaluate(()=>window.speak());
  await guest.waitForFunction(()=>window.heard(),null,{timeout:4000});
  await host.click('.seat.muse .leave');
  await host.waitForSelector('#joinMuse');
  for(let i=0;i<30 && !hangups;i++)await host.waitForTimeout(100);
  assert.equal(hangups,1);
  await host.click('#joinMuse');
  await host.waitForSelector('.seat.muse');
  await host.waitForSelector('.seat.muse .introStatus',{state:'hidden'});
  assert.equal(briefings.at(-1).briefing.kickoff,false);
  await host.waitForFunction(()=>document.querySelector('.seat.muse meter').value>.1);
  const changes=await guest.evaluate(async()=>{
    const before=window.agentMeetVoice.status();
    const copies=Array.from({length:4},()=>new Audio());
    for(const copy of copies){
      copy.srcObject=window.player.srcObject;
      await copy.play();
    }
    const during=window.agentMeetVoice.status();
    copies.forEach(copy=>copy.pause());
    await new Promise(resolve=>setTimeout(resolve,200));
    return [before,during,window.agentMeetVoice.status()];
  });
  assert.ok(changes.every(s=>s.direct && s.switches===changes[0].switches));
  assert.equal(changes[1].players,5);
  assert.equal(changes[2].players,1);
  await host.click('#quality summary');
  await host.waitForFunction(()=>document.querySelector('#qualityRows').textContent.includes('音轨直传 · 回传更新'));
  await host.click('#quality summary');
  const quality=await host.evaluate(async()=>{
    const receiver=window.localPeer.getReceivers()[0];
    const meter=document.querySelector('.seat.muse meter');
    let audible=0;
    for(let i=0;i<15;i++) {
      await new Promise(resolve=>setTimeout(resolve,100));
      if (meter.value>.1) audible++;
    }
    return {audible,target:receiver.jitterBufferTarget};
  });
  assert.ok(quality.audible>=12,'continuous return should remain audible');
  if (quality.target!==undefined) assert.equal(quality.target,80);
  await host.click('#end');
  for(let i=0;i<30 && hangups!==2;i++)await host.waitForTimeout(100);
  assert.equal(dials,2);
  assert.equal(hangups,2);
  assert.deepEqual(errors,[]);
});

test('four isolated browser calls, independent rejoin and no physical audio routes',{timeout:110000},async t=>{
  const {base,host,browser,errors,briefings}=await fixture(t);
  const joins=[];
  await host.route('**/api/speakers/join-*',async route=>{
    joins.push(route.request().url().split('/').at(-1));
    const wav=Buffer.alloc(8044);
    wav.write('RIFF');wav.writeUInt32LE(8036,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
    wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);
    wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
    wav.write('data',36);wav.writeUInt32LE(8000,40);
    await route.fulfill({body:wav,contentType:'audio/wav'});
  });
  await host.addInitScript(()=>{
    window.joinSinks=[];
    const connect=AudioBufferSourceNode.prototype.connect;
    AudioBufferSourceNode.prototype.connect=function(node,...args){
      if (this.buffer?.duration===.25)
        window.joinSinks.push(node===this.context.destination?this.context.sinkId:'digital');
      return connect.call(this,node,...args);
    };
  });
  const ui={
    claude:['https://claude.ai/new','Use voice mode','Stop voice'],
    codex:['https://chatgpt.com/','Start voice','Exit voice'],
    gemini:['https://gemini.google.com/app','开启 Live 实时对话','结束实时对话'],
    muse:['https://muse.ai/','Call','Hang up']
  };
  const dials=[],ends=[],logins=[],keys=Object.keys(ui);
  const active=new Set();
  await host.routeWebSocket(/\/web-voice\//,socket=>{
    const abort=new AbortController();
    const provider=new URL(socket.url()).pathname.split('/').pop();
    const [url,start,namedEnd]=ui[provider];
    const end=provider==='claude' && dials.includes('claude')?'Stop':namedEnd;
    socket.onClose(()=>abort.abort());
    socket.onMessage(async raw=>{
      const cmd=JSON.parse(raw);
      const ctx=await browser.newContext({serviceWorkers:'block'});
      try {
        const guest=await ctx.newPage();
        guest.on('pageerror',e=>errors.push(e.message));
        guest.on('console',msg=>{
          if(msg.text()==='dial')dials.push(provider);
          if(msg.text()==='end')ends.push(provider);
          if(msg.text()==='wrong')errors.push(provider+' clicked dictation');
        });
        await ctx.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:
          '<button onclick="console.log(\'wrong\')">Dictate</button>'+
          '<button id="dial" aria-label="'+start+'">start</button><script>'+
          'dial.onclick=async()=>{if(dial.ariaLabel==="'+end+'"){console.log("end");return;}console.log("dial");'+
          'const mic=await navigator.mediaDevices.getUserMedia({audio:true});'+
          'const ctx=new AudioContext();await ctx.resume();const out=ctx.createOscillator();'+
          'out.connect(ctx.destination);out.start();dial.ariaLabel="'+end+'";'+
          (end==='Stop'?'const toggle=document.createElement("button");toggle.ariaLabel="Turn off microphone";document.body.append(toggle);':'')+
          '};</script>'}));
        await runSession(ctx,{...cmd,provider},event=>{
          if (event.type==='ready') active.add(provider);
          if(cmd.type==='login' && event.message?.includes('登录成功')){
            logins.push(provider);
            abort.abort();
          }
          socket.send(JSON.stringify(event));
        },abort.signal);
        assert.equal(guest.url(),url);
        if(cmd.type==='login')socket.send(JSON.stringify({type:'closed'}));
      } catch(error) {errors.push(error.stack);socket.close();}
      finally {active.delete(provider);await ctx.close();}
    });
  });
  await host.goto(base);
  for(const key of keys){
    await host.click('#'+key+'Access');
    assert.ok(await host.isVisible('#accounts[open]'));
    if (key!=='muse') {
      assert.equal(await host.locator('#'+key+'Method option').count(),2);
      await host.selectOption('#'+key+'Method','chrome');
    }
    assert.equal(await host.locator('#'+key+'WebLogin').count(),1);
    await host.click('#'+key+'WebLogin');
    await host.waitForFunction(key=>document.getElementById(key+'LoginStatus').textContent.includes('窗口已关闭'),key);
    await host.click('#closeAccounts');
  }
  assert.deepEqual(logins,keys);
  assert.deepEqual(dials,[]);
  assert.match(await host.textContent('#geminiLoginStatus'),/等待网页 App 开放 Live/);
  await host.reload();
  for(const key of keys)assert.equal(await host.inputValue('#'+key+'Method'),'chrome');
  await host.check('.picker.gemini input');
  assert.match(await host.innerText('#selectionHint'),/等待网页 App 开放 Live/);
  assert.doesNotMatch(await host.innerText('#selectionHint'),/自动拨号/);
  await host.click('#selectAll');
  await host.click('#startMeeting');
  await host.waitForSelector('.seat:nth-child(5)',{timeout:23000}).catch(async e=>{
    console.log(errors,await host.innerText('#notice'),await host.innerText('#availableAgents'));throw e;
  });
  assert.ok(await host.isHidden('#guestDialog'));
  assert.deepEqual([...active].sort(),keys.slice().sort());
  assert.deepEqual(dials.slice().sort(),keys.slice().sort());
  await host.waitForFunction(()=>![...document.querySelectorAll('.introStatus')].some(el=>!el.hidden));
  assert.deepEqual(briefings.map(b=>b.target).sort(),['chatgpt','claude','gemini','muse']);
  assert.deepEqual(joins,[]);
  assert.match(await host.innerText('.seat.codex .role'),/ChatGPT/);
  await host.click('.seat.claude .leave');
  await host.waitForSelector('#joinClaude');
  for(let i=0;i<30 && !ends.length;i++)await host.waitForTimeout(100);
  assert.deepEqual(ends,['claude']);
  assert.equal(await host.locator('.seat').count(),4);
  await host.click('.seat.muse .isolate');
  await host.click('.seat.codex .agentMute');
  await host.click('.seat.gemini .agentMute');
  await host.click('#joinClaude');
  await host.waitForSelector('.seat.claude');
  await host.click('.seat.claude .agentMute');
  await host.waitForSelector('.seat.claude .introStatus',{state:'hidden'});
  await host.waitForFunction(()=>window.joinSinks.length>=3);
  assert.deepEqual(joins,['join-claude']);
  assert.deepEqual(await host.evaluate(()=>window.joinSinks.sort()),['digital','digital','phones']);
  assert.equal(briefings.at(-1).briefing.kickoff,false);
  assert.equal(dials.length,5);
  await host.click('#end');
  for(let i=0;i<50 && ends.length<5;i++)await host.waitForTimeout(100);
  assert.deepEqual(ends.sort(),dials.sort());
  // Repeat with the recommended pair of web calls + RTC + Gemini Live.
  // The only available hardware is a synthetic mic and headphones.
  await host.click('#directPreset');
  assert.equal(await host.inputValue('#codexMethod'),'rtc');
  assert.equal(await host.inputValue('#geminiMethod'),'live');
  await host.reload();
  assert.ok(await host.isHidden('#directPreset'));
  await host.click('#selectAll');
  await host.click('#defaults');
  await host.click('#checkAudio');
  await host.waitForFunction(()=>document.querySelector('#notice').textContent.includes('48 kHz'));
  assert.equal(dials.length,5);
  assert.ok(await host.evaluate(()=>digitalContexts.every(c=>c.state==='closed')));
  await host.click('#startMeeting');
  await host.waitForSelector('.seat:nth-child(5)',{timeout:24000}).catch(async err=>{
    console.log(errors,await host.innerText('#notice'),await host.innerText('#availableAgents'));throw err;
  });
  assert.deepEqual(dials.slice(5).sort(),['claude','muse']);
  assert.equal(await host.evaluate(()=>digitalContexts.filter(c=>c.state==='running').length),1);
  assert.match(await host.innerText('.seat.codex .role'),/RTC/);
  assert.match(await host.innerText('.seat.gemini .role'),/Live/);
  await host.waitForFunction(()=>![...document.querySelectorAll('.introStatus')].some(el=>!el.hidden));
  await host.click('#quality summary');
  await host.waitForFunction(()=>document.querySelector('#qualityRows').textContent.includes('起播目标'));
  assert.equal(await host.locator('#qualityRows strong').count(),4);
  const paths=await host.locator('#qualityRows span').allTextContents();
  assert.equal(paths.filter(p=>p.includes('网页专用麦克风') && p.includes('网页语音回传')).length,2);
  assert.equal(paths.filter(p=>p.includes('RTC 送话音轨') && p.includes('RTC 回传音轨')).length,1);
  assert.equal(paths.filter(p=>p.includes('Live 送话流') && p.includes('Live 回传流')).length,1);
  assert.deepEqual(await host.evaluate(async()=>{
    const pc=window.lastPeer;
    const enabled=()=>[pc.getSenders()[0].track.enabled,pc.getReceivers()[0].track.enabled];
    const before=enabled();
    Object.defineProperty(pc,'connectionState',{value:'disconnected',configurable:true});
    pc.dispatchEvent(new Event('connectionstatechange'));
    const during=enabled();
    await new Promise(resolve=>setTimeout(resolve,150));
    delete pc.connectionState;
    pc.dispatchEvent(new Event('connectionstatechange'));
    return [before,during,enabled(),window.lastPeer===pc];
  }),[[true,true],[false,false],[true,true],true]);
  await host.click('.seat.gemini .focus');
  await host.click('#mute');
  await host.evaluate(()=>window.speak());
  await host.waitForFunction(()=>document.querySelector('.seat.gemini meter').value>.1);
  await host.click('.seat.gemini .leave');
  await host.waitForSelector('#joinGemini');
  await host.click('#share');
  await host.waitForFunction(()=>['muse','claude'].every(k=>document.querySelector('.seat.'+k+' meter').value>.1));
  await host.evaluate(()=>{
    Object.defineProperty(window.lastPeer,'connectionState',{value:'disconnected',configurable:true});
    window.lastPeer.dispatchEvent(new Event('connectionstatechange'));
  });
  await host.waitForSelector('#joinCodex');
  assert.match(await host.innerText('#codexInvite'),/中断超过 3 秒/);
  assert.equal(await host.locator('.seat').count(),3);
  await host.click('#end');
  await host.waitForFunction(()=>digitalContexts.every(c=>c.state==='closed'));
  for(let i=0;i<50 && ends.length<7;i++)await host.waitForTimeout(100);
  assert.deepEqual(ends.sort(),dials.sort());
  console.log('Driver-free four-party preset, Gemini echo, shared clock lifecycle and self-test verified');
  assert.deepEqual(errors,[]);
});
