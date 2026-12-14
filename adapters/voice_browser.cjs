// Dedicated Chrome window only. Never attach to a user's existing browser.
const {spawn}=require('node:child_process');
const {existsSync}=require('node:fs');
const path=require('node:path');
const {createInterface}=require('node:readline');
const museStart=/^(?:call|通话|start (?:a )?(?:voice (?:call|chat|mode|conversation)|call with muse)|voice (?:mode|call|chat)|talk to muse|call muse|(?:开启|打开|开始|进入|发起)?语音(?:聊天|模式|对话|通话)|与\s*Muse\s*(?:通话|语音聊天))$/i;
const museEnd=/^(?:hang up(?: call)?|end call with muse|end (?:voice |the )?(?:call|chat|conversation|mode)|leave (?:voice mode|call)|stop voice (?:chat|mode|conversation)|挂断(?:通话)?|(?:结束|退出|关闭)(?:语音)?(?:通话|聊天|对话|模式))$/i;
// Only named hands-free controls. Dictate, Record and individual microphone
// buttons must never be mistaken for starting or ending a conversation.
const voiceEnd=/^(?:exit voice|end voice|stop voice|(?:end|leave|exit|stop) (?:voice )?(?:chat|call|mode|conversation)|hang up|(?:结束|退出|停止|关闭)(?:语音(?:模式|通话|对话|聊天)?|通话)|結束語音對話|退出語音模式|結束通話)$/i;
const providers={
  muse:{home:'https://muse.ai/',name:'Muse',account:'Meta',start:museStart,end:museEnd,
    origins:['https://muse.ai','https://www.muse.ai']},
  codex:{home:'https://chatgpt.com/',name:'ChatGPT',account:'ChatGPT',
    start:/^(?:(?:start|use|open|enter) (?:a )?voice(?: mode| chat| conversation)?|voice(?: mode| chat)?|(?:开始|开启|使用|进入|启动|打开)语音(?:模式|对话|通话|聊天)?|语音模式|開始語音模式)$/i,
    end:voiceEnd},
  claude:{home:'https://claude.ai/new',name:'Claude',account:'Claude',
    start:/^(?:(?:use|start|enter|open) voice (?:mode|conversation|chat)|voice mode|(?:使用|开启|开始|进入|打开)语音(?:模式|对话|通话)|使用語音模式|開始語音對話)$/i,
    end:voiceEnd},
  gemini:{home:'https://gemini.google.com/app',name:'Gemini',account:'Google',
    start:/^(?:(?:go|start|open|launch|try|use) (?:gemini )?live(?: conversation)?|gemini live|(?:开启|打开|开始|进入|使用)\s*(?:Gemini\s*)?Live(?:\s*实时对话)?|开始实时对话)$/i,
    end:/^(?:(?:end|exit|close|leave|stop) (?:gemini )?live(?: conversation)?|end call|hang up|(?:结束|退出|关闭)\s*(?:Gemini\s*)?Live(?:\s*实时对话)?|结束实时对话|结束通话)$/i}
};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const geminiDictate=/^(?:dictate|start dictation|voice input|听写|语音输入|聽寫|語音輸入)(?:\s*[(（][^）)]{1,32}[)）])?$/i;

const claudeStop=/^(?:stop|停止)$/i;
const claudeMic=/^(?:(?:turn (?:off|on)|mute|unmute) microphone|(?:关闭|打开|开启)麦克风|(?:關閉|開啟)麥克風)$/i;
// Only the explicit off -> on action in a call started by this invitation.
// Never use the generic microphone, dictate or mute buttons as toggles.
const chatUnmute=/^(?:(?:click to |tap to )?(?:unmute(?: (?:your )?(?:mic|microphone|audio|yourself))?|(?:turn on|enable|open) (?:(?:the|your) )?(?:mic|microphone))|(?:点击|點擊)?(?:(?:打开|开启|启用|開啟|打開|啟用)(?:麦克风|麥克風|话筒)|(?:取消|解除)(?:麦克风|麥克風)?(?:静音|靜音)(?:麦克风|麥克風)?|开麦|開麥))(?:\s*[(（][^)）]{1,30}[)）])?$/i;
async function chatMicControl(page,end) {
  const controls=page.getByRole('button');
  const button=page.getByRole('button',{name:chatUnmute})
    .or(controls.and(page.getByTitle(chatUnmute)))
    .or(controls.and(page.getByTestId(/^(?:voice[-_]mode[-_])?unmute(?:[-_](?:mic|microphone))?[-_]button$/i)));
  if (await button.count()!==1 || !await button.isVisible() || !await button.isEnabled()) return;
  if (await button.locator('xpath=ancestor::article | ancestor::*[@data-message-author-role] | ancestor::video | ancestor::audio').count()) return;
  const label=await button.getAttribute('aria-label') || await button.getAttribute('title') || '';
  if (label && !chatUnmute.test(label)) return;
  if (/microphone|\bmic\b|麦克风|麥克風|话筒|开麦|開麥/i.test(label)) return button;
  const [a,b]=await Promise.all([button.boundingBox(),end.boundingBox()]);
  if (a && b && Math.abs(a.y-b.y)<Math.max(70,b.height)) return button;
}
const dictating=/^(?:(?:stop|cancel) (?:dictation|recording)|(?:停止|取消)(?:听写|录音|聽寫|錄音))$/i;

// A verification widget may render entirely inside a cross-origin frame.
// Observe the page shell only. Never click, reload or submit a challenge.
async function verifying(page) {
  const title=await page.title();
  if (/^(?:just a moment|请稍候|请稍等|請稍候)[.。…\s]*$/i.test(title.trim())) return true;
  // Ignore hidden widgets left behind on an otherwise usable chat page.
  for (const frame of page.frames()) {
    if (!frame.url().startsWith('https://challenges.cloudflare.com/') || !frame.parentFrame()) continue;
    const element=await frame.frameElement().catch(()=>null);
    if (!element) continue;
    try {
      if (await element.isVisible()) return true;
    } finally { await element.dispose(); }
  }
  const prompt=page.getByText(/^(?:verifying (?:that )?you are human|verify (?:that )?you are human|please verify you are human|确认您是人类|(?:正在验证|请验证|请确认)您?(?:是否)?是?(?:真人|人类)|人机验证)/i).first();
  return await prompt.isVisible() || await page.locator('iframe[src^="https://challenges.cloudflare.com/"]:visible').first().isVisible();
}

// Only consider a generic Stop after our own dial with an active meeting
// track, a unique nearby mic toggle and no composer voice or dictation action.
async function claudeHangup(page,start) {
  const button=name=>page.getByRole('button',{name});
  const stop=button(claudeStop), mic=button(claudeMic);
  if (await stop.count()!==1 || await mic.count()!==1 || await button(start).count() ||
      await button(dictating).count() || !await stop.isEnabled() || !await mic.isEnabled()) return;
  if (await stop.locator('xpath=ancestor::article | ancestor::*[@data-message-author-role]').count()) return;
  const [a,b]=await Promise.all([stop.boundingBox(),mic.boundingBox()]);
  if (a && b && Math.abs(a.y-b.y)<48 && Math.abs(a.x-b.x)<275) return stop;
}

// Human sign-in uses stock Chrome, with no automation connection, audio
// injection or access to the user's regular profile. Only wait for exit.
function openManualLogin(key,profile,send,signal,launch) {
  if (!path.isAbsolute(profile) || path.basename(profile)!==key+'-chrome') throw Error('profile');
  const {home,name}=providers[key];
  const action=key==='gemini'?'登录 Google 账号':'完成 '+name+' 人机验证和登录';
  const chrome=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
    .filter(root=>root && path.isAbsolute(root))
    .map(root=>path.join(root,'Google','Chrome','Application','chrome.exe')).find(file=>existsSync(file));
  if (!chrome) throw Error('chrome');
  const child=launch(chrome,['--user-data-dir='+profile,'--no-first-run','--no-default-browser-check',
    '--disable-background-mode','--new-window',home],{stdio:'ignore',detached:true});
  return new Promise((resolve,reject)=>{
    // Closing AgentMeet must not kill an interactive login or any other window.
    const detach=()=>{child.unref();resolve();};
    signal.addEventListener('abort',detach,{once:true});
    child.once('error',reject);
    child.once('spawn',()=>{
      if (!signal.aborted) send({type:'progress',message:'请在独立的 Chrome 窗口'+action+'。看到对话页后关闭所有 '+name+' 专用窗口，再邀请。此步骤不会拨号。'});
    });
    child.once('close',code=>{
      signal.removeEventListener('abort',detach);
      if (code===0) resolve();
      else reject(Error('chrome'));
    });
  });
}

// Installed only on the invited top-level page. The meeting feeds a dedicated
// audio track. Chrome is also launched with no physical input and muted output.
function installAudio(origins) {
  if (top!==window || !origins.includes(location.origin)) return;
  const RTC=window.RTCPeerConnection;
  const microphones=new Set(), outputs=new Map(), players=new WeakMap();
  const connect=AudioNode.prototype.connect;
  const disconnect=AudioNode.prototype.disconnect;
  let pc,ctx,mic,mix,sender,armed=false,hold;
  const sources=new Set();
  const preferStream=origins.includes('https://muse.ai') || origins.includes('https://chatgpt.com');
  const chat=origins.includes('https://chatgpt.com');
  let sampling,playerTicks=0,graphTicks=0;
  const samples=new Float32Array(2048);
  function activity(){
    let player=false,graph=false,changed=false;
    for(const source of sources) if(source.meter) {
      source.meter.getFloatTimeDomainData(samples);
      let energy=0;
      for (let i=0;i<samples.length;i++) energy+=samples[i]*samples[i];
      const audible=energy>samples.length*.004**2;
      if (audible) {
        if(source.player)player=true;
        else graph=true;
      }
      // A persistent silent effects graph is not a second voice. Fall
      // back to mixing if that graph actually starts producing audio.
      if (!source.player && !source.audible) {
        source.ticks=audible?(source.ticks||0)+1:0;
        if (source.ticks>=2) source.audible=changed=true;
      }
    }
    if(player)playerTicks++;
    if(graph)graphTicks++;
    if(changed)updateReturn();
  }
  let revision=0,selected=null,switches=0;
  // One native return is the common case. Avoid clocking the page's audio through
  // a second, silent AudioContext just to send it to the local peer.
  function updateReturn() {
    if (!armed) return;
    revision++;
    const fallback=mix.stream.getAudioTracks()[0];
    const live=[...sources].filter(s=>s.track.readyState==='live');
    // ChatGPT and Muse can create UI sounds alongside a live call. A short
    // effect must not switch a live voice track onto a different render clock.
    const streams=preferStream ? live.filter(s=>s.player && !s.player.paused && !s.player.ended &&
      !s.player.muted && s.player.volume>0 && s.track.enabled && !s.track.muted) : [];
    const distinct=new Set(streams.map(s=>s.track));
    // An independent Web Audio graph may carry speech even with a native player.
    const graphs=live.filter(s=>!s.player && s.track!==fallback);
    const direct=distinct.size===1 && !graphs.some(s=>!chat || s.audible);
    const track=direct ? streams[0].track : live.length===1 ? live[0].track : fallback;
    const mixAll=(entries=live)=>{
      const mixed=new Set();
      for (const s of entries) {
        if (s.track===fallback || mixed.has(s.track)) continue;
        mixed.add(s.track);
        if (s.src) continue;
        s.src=ctx.createMediaStreamSource(new MediaStream([s.track]));
        connect.call(s.src,mix);
        if (chat) {
          s.meter=ctx.createAnalyser();
          connect.call(s.src,s.meter);
          sampling??=setInterval(activity,50);
        }
      }
    };
    if (track===fallback) mixAll();
    else if (chat && direct) mixAll(graphs);
    // Track the requested identity (not sender.track, which updates async).
    if (preferStream && selected===track) return;
    selected=track;
    const version=++switches;
    sender.replaceTrack(track).then(()=>{
      if (armed && version===switches && track!==fallback) {
        for (const s of sources) {
          if (chat && direct && !s.player) continue;
          s.src?.disconnect();s.src=s.meter=null;
        }
        if (![...sources].some(s=>s.meter)) {
          clearInterval(sampling);
          sampling=null;
        }
      }
    }).catch(()=>{
      if (!armed || version!==switches) return;
      // Browsers may reject a remote track with a different channel count.
      selected=fallback;
      revision++;
      mixAll();
      sender.replaceTrack(fallback).catch(()=>pc.close());
    });
  }
  function addReturn(track,player) {
    if (track===mic || microphones.has(track)) return ()=>{};
    const entry={track,player};
    sources.add(entry);
    const release=()=>{
      if (!sources.delete(entry)) return;
      track.removeEventListener('ended',release);
      if (preferStream && player) {
        for (const type of ['playing','volumechange']) player.removeEventListener(type,updateReturn);
        for (const type of ['pause','emptied','ended']) player.removeEventListener(type,stop);
        for (const type of ['mute','unmute']) track.removeEventListener(type,updateReturn);
      }
      entry.src?.disconnect();
      updateReturn();
    };
    const stop=()=>{
      if (player && (player.paused || player.ended) && players.get(player)?.release===release) {
        players.delete(player);
        release();
      }
    };
    if (preferStream && player) {
      for (const type of ['playing','volumechange']) player.addEventListener(type,updateReturn);
      for (const type of ['pause','emptied','ended']) player.addEventListener(type,stop);
      for (const type of ['mute','unmute']) track.addEventListener(type,updateReturn);
    }
    track.addEventListener('ended',release);
    updateReturn();
    return release;
  }
  // Route only this page's audio graph and media elements, not system audio.
  AudioNode.prototype.connect=function(destination,...args) {
    if (armed && this.context!==ctx && destination===this.context.destination &&
        this.context instanceof AudioContext) {
      let out=outputs.get(this.context);
      if (!out) {
        const target=this.context.createMediaStreamDestination();
        const release=addReturn(target.stream.getAudioTracks()[0]);
        out={target,release};
        const sourceCtx=this.context;
        sourceCtx.addEventListener('statechange',()=>{
          if(sourceCtx.state==='closed') {
            outputs.delete(sourceCtx);
            release();
          }
        });
        outputs.set(this.context,out);
      }
      connect.call(this,out.target,args[0]||0,0);
      return destination;
    }
    return connect.call(this,destination,...args);
  };
  AudioNode.prototype.disconnect=function(...args) {
    const out=outputs.get(this.context);
    if (out && args[0]===this.context.destination) args[0]=out.target;
    return disconnect.apply(this,args);
  };
  const play=HTMLMediaElement.prototype.play;
  function capture(player) {
    if (!armed || !(player instanceof HTMLAudioElement || player instanceof HTMLVideoElement)) return;
    if (preferStream && player instanceof HTMLVideoElement && (player.muted || player.volume===0)) return;
    const last=players.get(player);
    if (last && last.stream===player.srcObject) {
      if (!last.stream && !last.active) {
        last.active=true;
        last.releaseTrack=addReturn(mix.stream.getAudioTracks()[0]);
      }
      return;
    }
    last?.release();
    players.delete(player);
    try {
      const stream=player.srcObject;
      if (stream) {
        const track=stream.getAudioTracks()[0];
        if (!track) return;
        players.set(player,{stream,release:addReturn(track,player)});
      } else {
        const src=ctx.createMediaElementSource(player);
        connect.call(src,mix);
        const entry={stream,active:true,releaseTrack:addReturn(mix.stream.getAudioTracks()[0])};
        const ended=()=>{
          entry.active=false;
          entry.releaseTrack();
        };
        entry.release=()=>{
          player.removeEventListener('ended',ended);
          player.removeEventListener('pause',ended);
          src.disconnect();
          ended();
        };
        players.set(player,entry);
        player.addEventListener('ended',ended);
        if(preferStream) player.addEventListener('pause',ended);
      }
    } catch {} // A source already in the app's Web Audio graph is routed there.
  }
  HTMLMediaElement.prototype.play=function(...args) {
    capture(this);
    return play.apply(this,args);
  };
  document.addEventListener('playing',event=>capture(event.target),true);
  const srcObject=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'srcObject');
  Object.defineProperty(HTMLMediaElement.prototype,'srcObject',{...srcObject,set(stream){
    srcObject.set.call(this,stream);
    if(stream) capture(this);
    else {players.get(this)?.release();players.delete(this);}
  }});
  // Some voice clients clone the meeting input for their RTC sender, then
  // release the original. Only descendants of our synthetic mic qualify.
  if (chat) {
    const cloneTrack=MediaStreamTrack.prototype.clone,cloneStream=MediaStream.prototype.clone;
    MediaStreamTrack.prototype.clone=function(){
      const track=cloneTrack.call(this);
      if (microphones.has(this)) microphones.add(track);
      return track;
    };
    MediaStream.prototype.clone=function(){
      const stream=cloneStream.call(this);
      const audio=this.getAudioTracks();
      if (audio.length===1 && microphones.has(audio[0])) microphones.add(stream.getAudioTracks()[0]);
      return stream;
    };
  }
  const meetingInput=navigator.mediaDevices.getUserMedia=async constraints=>{
    if (!armed || !constraints?.audio || constraints.video || mic?.readyState!=='live')
      throw new DOMException('No meeting input','NotAllowedError');
    const input=mic.clone();
    microphones.add(input);
    return new MediaStream([input]);
  };
  window.agentMeetVoice={
    async connect(sdp) {
      ctx=new AudioContext({sinkId:{type:'none'},sampleRate:48000,latencyHint:'balanced'});
      await ctx.resume();
      mix=ctx.createMediaStreamDestination();
      pc=new RTC({iceServers:[]});
      pc.ontrack=({track})=>{
        mic=track;
        hold=new Audio();
        hold.muted=true;
        hold.srcObject=new MediaStream([track]);
        hold.play().catch(()=>{});
      };
      sender=pc.addTrack(mix.stream.getAudioTracks()[0],mix.stream);
      selected=sender.track;
      await pc.setRemoteDescription({type:'offer',sdp});
      await pc.setLocalDescription(await pc.createAnswer());
      if (pc.iceGatheringState!=='complete') await new Promise(resolve=>{
        pc.addEventListener('icegatheringstatechange',()=>{if(pc.iceGatheringState==='complete') resolve();});
        setTimeout(resolve,3000);
      });
      return pc.localDescription.sdp;
    },
    arm(){armed=true;},
    status(){
      return {state:pc.connectionState,changes:revision,players:sources.size,graphs:outputs.size,
        playerTicks,graphTicks,clockMs:Math.round(ctx.currentTime*1000),inputs:microphones.size,
        streams:[...sources].filter(s=>s.player).length,switches,direct:sender.track!==mix.stream.getAudioTracks()[0],
        meetingInput:armed && mic?.readyState==='live' && navigator.mediaDevices.getUserMedia===meetingInput,
        active:[...microphones].some(t=>t.readyState==='live' && t.enabled)};
    },
    stop(){
      armed=false;
      clearInterval(sampling);
      for (const t of microphones) t.stop();
      pc?.close();
      ctx?.close();
    }
  };
}

async function runSession(context,command,send,signal) {
  const key=command.provider;
  if (!Object.hasOwn(providers,key)) throw Error('provider');
  const {home,name,account,start,end,origins=[new URL(home).origin]}=providers[key];
  const site=url=>origins.includes(new URL(url).origin);
  const page=context.pages()[0] || await context.newPage();
  const login=command.type==='login';
  if (!login) {
    await page.addInitScript(installAudio,origins);
    // Dedicated instance exposes only synthetic devices. This temporary
    // permission keeps the site's pre-call check away from physical devices.
    for (const origin of origins) await context.grantPermissions(['microphone'],{origin});
  }
  const stopped=()=>signal.aborted || page.isClosed();
  const check=()=>{if(stopped()) throw Error('closed');};
  const buttons=pattern=>page.getByRole('button',{name:pattern});
  const single=async loc=>await loc.count()===1 && await loc.isVisible() && await loc.isEnabled();
  const hangupControl=async active=>{
    const named=buttons(end);
    if (await single(named)) return named;
    if (key==='claude' && active && !await named.count()) return claudeHangup(page,start);
  };
  const canDial=async dial=>{
    if (key==='claude' && (await buttons(claudeStop).count() || await buttons(dictating).count())) return false;
    if (!await single(dial)) return false;
    if (await dial.locator('xpath=ancestor::article | ancestor::*[@data-message-author-role]').count()) return false;
    if (key!=='muse') return true;
    // Accept only a named voice control in the header, never a message action.
    const rect=await dial.boundingBox();
    return !!rect && rect.y>=0 && rect.y<115 && rect.height<=90;
  };
  const hint=key==='gemini'?'等待网页 App 开放 Live。现在可改用「Live 直连」。':
    '请确认专用窗口已登录、账号支持语音。';
  let clicked=false,ready=false;
  try {
    send({type:'progress',message:'正在打开 '+name+' 专用 Chrome…'});
    await page.goto(home,{waitUntil:'domcontentloaded',timeout:30000});
    check();
    if (login) {
      send({type:'progress',message:'请在专用 Chrome 登录 '+account+'，登录成功后关闭该窗口。此步骤不会拨号。'});
      while(!stopped()) await sleep(300);
      return;
    }
    const started=Date.now(),deadline=started+90000;
    let announced=false,connectedAt=0,lostAt=0,attempted=0,diagnosed=false,verifyingSince=0;
    let museChatSince=0,dictationSince=0,returnRevision=-1,micAttempted=false;
    while(!stopped()) {
      if(!ready && Date.now()>deadline) throw Error('timeout');
      const currentUrl=page.url();
      if (!clicked && (key==='claude' || key==='codex')) {
        // One deadline per invitation. A blank document between challenges
        // must not reset the timer. A usable voice control may still proceed.
        const pending=await verifying(page);
        if (pending || (verifyingSince && !await canDial(buttons(start)))) {
          if (!verifyingSince) send({type:'progress',message:name+' 网页正在验证，暂未拨号。持续 8 秒将停止邀请。'});
          verifyingSince ||= Date.now();
          if (Date.now()-verifyingSince>=8000) throw Error('verification');
          await sleep(400);
          continue;
        }
        if(key==='codex' && new URL(currentUrl).origin==='https://auth.openai.com') throw Error('chatLogin');
      }
      if (!site(currentUrl)) {
        museChatSince=0;
        if (clicked) throw Error('navigation');
        if (key==='gemini' && new URL(currentUrl).origin==='https://accounts.google.com') throw Error('googleLogin');
        if (!announced) send({type:'progress',message:'请先在专用窗口登录 '+name+'。'});
        announced=true;
        await sleep(400);
        continue;
      }
      if (!clicked) {
        if (key==='gemini' && await page.locator('a[href^="https://accounts.google.com/"]')
          .filter({hasText:/^\s*(?:sign in|登录|登入)\s*$/i}).first().isVisible()) throw Error('googleLogin');
        if (await buttons(end).count()) throw Error('existing');
        const dial=buttons(start);
        if (!await canDial(dial)) {
          if (key==='gemini') {
            const dictateOnly=!await dial.count() && await buttons(geminiDictate).first().isVisible() &&
              await page.locator('[contenteditable="true"]:visible,textarea:visible').count()>0;
            if (!dictateOnly) dictationSince=0;
            else {
              dictationSince ||= Date.now();
              if (Date.now()-dictationSince>=8000) throw Error('geminiDictate');
              if (!announced && Date.now()-dictationSince>=2000) {
                send({type:'progress',message:'Gemini 网页已显示听写，正在确认是否还有 Live 通话入口…'});
                announced=true;
              }
            }
          }
          if (key==='muse') {
            // The chat shell can be fully loaded without a voice entry.
            // Never substitute the assistant avatar, text composer or a contact.
            const chat=await page.locator('[data-testid="hatch-chat-switcher-trigger"]').first().isVisible() &&
              await page.locator('[contenteditable="true"],textarea').first().isVisible();
            if (chat && !await dial.count()) {
              museChatSince ||= Date.now();
              if (Date.now()-museChatSince>=15000) throw Error('museNoCall');
              if (Date.now()-museChatSince>=3500 && !announced) {
                send({type:'progress',message:'Muse 聊天页已打开，正在检查语音入口…'});
                announced=true;
              }
            } else museChatSince=0;
          }
          if (!announced && Date.now()-started>6000) {
            send({type:'progress',message:'等待 '+name+' 语音按钮。'+hint});
            announced=true;
          }
          await sleep(400);
          continue;
        }
        check();
        const sdp=await page.evaluate(offer=>window.agentMeetVoice.connect(offer),command.sdp);
        check();
        send({type:'answer',sdp});
        await page.waitForFunction(()=>window.agentMeetVoice.status().state==='connected',null,{timeout:12000});
        check();
        if ((key==='codex' || key==='claude') && await verifying(page)) throw Error('verification');
        if (!site(page.url()) || await buttons(end).count() || !await canDial(dial)) throw Error('existing');
        await page.evaluate(()=>window.agentMeetVoice.arm());
        check();
        await dial.click({timeout:4000});
        clicked=true;
        attempted=Date.now();
        send({type:'progress',message:'正在等待 '+name+' 接听…'});
      }
      const status=await page.evaluate(()=>window.agentMeetVoice.status());
      if (['failed','disconnected','closed'].includes(status.state)) throw Error('disconnected');
      if((key==='muse' || key==='codex') && (status.changes!==returnRevision || key==='codex') &&
          [status.changes,status.players,status.graphs].every(Number.isSafeInteger)){
        returnRevision=status.changes;
        send({type:'returnStats',changes:status.changes,players:status.players,graphs:status.graphs,
          streams:status.streams,switches:status.switches,direct:status.direct===true,
          playerTicks:status.playerTicks,graphTicks:status.graphTicks,clockMs:status.clockMs,inputs:status.inputs});
      }
      const endControl=await hangupControl(status.active);
      const chatCall=key==='codex' && clicked && endControl;
      const unmute=chatCall && !status.active && await chatMicControl(page,endControl);
      const age=Date.now()-attempted;
      if (!ready && unmute && !micAttempted && !connectedAt && age>=4000 && age<15000 &&
          status.meetingInput && status.state==='connected' && site(page.url())) {
        check();
        // Wait out the startup overlay. A trial click sends no input.
        if (!await unmute.click({trial:true,timeout:1200}).then(()=>true,()=>false)) continue;
        // The UI can lag a successful audio request. Don't toggle a live input.
        const fresh=await page.evaluate(()=>window.agentMeetVoice.status());
        if (fresh.active || !fresh.meetingInput || fresh.state!=='connected') continue;
        check();
        micAttempted=true;
        send({type:'progress',message:'ChatGPT 接通时处于静音，正在启用会议虚拟麦克风…'});
        await unmute.click({timeout:2500}).catch(()=>{throw Error('chatMic');});
        await sleep(300);
        continue;
      }
      // The page can retain "Turn on microphone" after enabling the track.
      // A later deliberate in-call mute is not a hangup. Never toggle it again.
      const talking=!!endControl && (status.active || (ready && unmute && status.meetingInput));
      if (!ready && chatCall && !talking && age>20000) throw Error('chatMic');
      if (!ready && !talking && !diagnosed && Date.now()-attempted>6500) {
        diagnosed=true;
        const hasEnd=!!endControl;
        send({type:'progress',message:chatCall?
          'ChatGPT 仍未启用会议音轨，请在专用通话窗口点「取消静音」。':status.active?
          name+' 已使用会议音轨，正在等待挂断按钮。':hasEnd?
          name+' 已显示通话，等待它使用会议音轨。':'请查看 '+name+' 窗口是否提示语音权限或首次使用确认。'});
      }
      if (talking) {
        lostAt=0;
        connectedAt ||= Date.now();
        if (!ready && Date.now()-connectedAt>800) {
          ready=true;
          send({type:'ready'});
        }
      } else {
        connectedAt=0;
        lostAt ||= Date.now();
        if (ready && Date.now()-lostAt>1500) throw Error('disconnected');
      }
      await sleep(ready?1000:300);
    }
  } finally {
    if (clicked && !page.isClosed() && site(page.url())) {
      const active=await page.evaluate(()=>window.agentMeetVoice?.status().active).catch(()=>false);
      const hangup=await hangupControl(active).catch(()=>null);
      if (hangup && site(page.url())) await hangup.click({timeout:1400}).catch(()=>{});
      await page.evaluate(()=>window.agentMeetVoice?.stop()).catch(()=>{});
    }
  }
}

async function runBrowser(profile,command,send,signal,launch=spawn) {
  if (signal.aborted) return;
  if (!Object.hasOwn(providers,command.provider)) throw Error('provider');
  if (command.type==='login' && ['claude','gemini','codex'].includes(command.provider)) {
    return openManualLogin(command.provider,profile,send,signal,launch);
  }
  const {chromium}=require('playwright-core');
  const context=await chromium.launchPersistentContext(profile,{
    channel:'chrome',headless:false,viewport:null,chromiumSandbox:true,
    args:['--use-fake-device-for-media-stream','--mute-audio','--autoplay-policy=no-user-gesture-required']
  });
  const stop=()=>setTimeout(()=>context.close().catch(()=>{}),2200).unref();
  signal.addEventListener('abort',stop,{once:true});
  try {
    if (!signal.aborted) await runSession(context,command,send,signal);
  } catch(e) {
    const {name}=providers[command.provider];
    if (!signal.aborted) send({type:'error',message:
      e.message==='museNoCall'?'Muse 聊天页已加载，未找到通话按钮，未拨号。请在 Muse 专用窗口确认网页是否提供语音通话。':
      e.message==='geminiDictate'?'Gemini 独立网页版仅检测到听写（Dictate），未拨号。等待网页 App 开放 Live 期间，可点「Live 直连」入会。':
      e.message==='googleLogin'?'Gemini 需要登录 Google，未拨号。请在 Gemini 设置中点「打开专用 Chrome 登录」，登录后关闭该窗口再邀请。':
      e.message==='chatMic'?'ChatGPT 未启用会议虚拟麦克风，已停止本次邀请。可重新邀请或改用 RTC。':
      command.provider==='codex' && ['verification','chatLogin'].includes(e.message)?
        (e.message==='verification'?'ChatGPT 网页验证未通过，已停止自动拨号。可点「手动接入」分享普通浏览器的通话标签页，需一条虚拟线路。':
          'ChatGPT 网页需要登录，未拨号。请在 Codex 设置中打开专用 Chrome 登录。'):
      e.message==='verification'?'Claude 网页仍需人机验证，未拨号。请从 Claude 设置打开专用 Chrome 登录。若仅邀请时反复验证，请改用桌面版或手动分享通话标签页。':
      e.message==='existing'?'检测到已有通话或按钮不明确，未自动拨号。':
      e.message==='timeout'?(name==='Gemini'?'未确认 Gemini 网页通话。等待网页 App 开放 Live 期间，可点「Live 直连」入会。':
        '未确认 '+name+' 接通，请检查专用窗口登录状态和语音权限。'):
      name+' 语音窗口或音频连接已中断，请检查接入设置。'});
  } finally {
    signal.removeEventListener('abort',stop);
    await context.close().catch(()=>{});
  }
}

async function main() {
  const send=data=>process.stdout.write(JSON.stringify(data)+'\n');
  const lines=createInterface({input:process.stdin});
  const controller=new AbortController();
  let command;
  lines.on('close',()=>controller.abort());
  try {
    command=JSON.parse((await lines[Symbol.asyncIterator]().next()).value);
    await runBrowser(process.argv[2],command,send,controller.signal);
  } catch {
    const name=providers[command?.provider]?.name || '网页';
    if (!controller.signal.aborted) send({type:'error',message:
      '请安装 Chrome，或关闭已打开的 '+name+' 专用窗口后重试。'});
  } finally {
    send({type:'closed'});
    lines.close();
  }
}
if(require.main===module) main().finally(()=>process.exit());
module.exports={runSession,runBrowser};
