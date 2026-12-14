// Exercise the real Web Audio graph, then the UI with synthetic devices only.
const {chromium}=require('playwright-core');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const test=require('node:test');

test('English meeting, local history and language preference',{timeout:45000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agentmeet-call-'));
  const proc=spawn(process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python',
    ['-B','-u','-c',"import sys; sys.path.insert(0,'tests');from test_codex_voice import serve_echo;serve_echo()"],{
    env:{...process.env,AGENTMEET_HOME:dir,ANTHROPIC_API_KEY:'',PYTHONUTF8:'1'},stdio:['ignore','pipe','inherit']});
  t.after(()=>proc.kill());
  const [line]=await once(proc.stdout,'data');
  const base=line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--use-fake-device-for-media-stream','--mute-audio']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1250,height:920}});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(require('./rtc-fixture.cjs'),false);
  await page.addInitScript(()=>{
    const ctx=new AudioContext({sinkId:{type:'none'}});
    const devices=['Microphone Array (mock)','Voicemeeter Out B1','Voicemeeter Out B2','Headphones (Realtek test)',
      'Voicemeeter Input','Voicemeeter AUX Input'].map((label,i)=>({deviceId:String(i),label,kind:i<3?'audioinput':'audiooutput'}));
    const outputs={};
    Object.defineProperties(navigator.mediaDevices,{
      enumerateDevices:{value:async()=>devices},
      getUserMedia:{value:async({audio})=>{
        await ctx.resume();
        const dest=ctx.createMediaStreamDestination(), id=audio.deviceId?.exact;
        outputs[id]=dest;
        dest.stream.getAudioTracks()[0].getSettings=()=>({deviceId:id});
        return dest.stream;
      }}
    });
    window.AudioContext=class extends AudioContext{
      constructor(opts){
        super({...opts,sinkId:{type:'none'}});
        if(typeof opts?.sinkId==='string')Object.defineProperty(this,'sinkId',{value:opts.sinkId});
      }
    };
  });
  await page.goto(base);
  await page.click('#language');
  await page.waitForSelector('html[lang=en] .picker');
  await page.goto(base);
  await page.waitForSelector('html[lang=en] .picker');
  const brand='Brainstorm With ALL Your Friends';
  assert.equal(await page.textContent('#productName'),brand);
  assert.equal(await page.title(),'Voice meeting · '+brand);
  assert.equal(await page.innerText('h1'),'Voice meeting');
  await page.hover('#notesHelp');
  assert.match(await page.innerText('#notesTip'),/account history/);
  await page.keyboard.press('Escape');
  await page.click('#geminiAccess');
  assert.match(await page.innerText('#accounts'),/Google account/);
  await page.click('#closeAccounts');
  for (const width of [320,375,560,561,621,768,801,1200]) {
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  }
  const lines=[{ms:0,name:'我',text:'We decided to ship on Friday.'},
    {ms:3000,name:'Claude',text:'I will prepare release notes.'},
    {ms:5000,name:'Codex',text:'We have not decided on pricing.'}];
  const draft=await page.evaluate(async lines=>{
    const {draft}=await import('/minutes.js');
    localStorage.setItem('agentmeet.notes.v1.demo',JSON.stringify({id:'demo',created:Date.now(),lines}));
    return draft(lines);
  },lines);
  assert.match(draft.decisions,/Friday.*You/);
  assert.doesNotMatch(draft.decisions,/pricing/);
  assert.match(draft.tasks,/release notes/);
  await page.click('#notesShow');
  const pending=page.waitForEvent('download');
  await page.click('#notesExport');
  const download=await pending;
  assert.ok(download.suggestedFilename().startsWith(brand+' - '));
  const md=fs.readFileSync(await download.path(),'utf8');
  assert.ok(md.startsWith('# '+brand+' · Meeting notes'));
  assert.match(md,/## Decisions/);
  assert.match(md,/## Action items/);
  assert.match(md,/## Transcript/);
  assert.doesNotMatch(md,/\p{Script=Han}/u);
  await page.click('#notesHide');
  await page.click('#startMeeting');
  await page.waitForSelector('#live .host');
  assert.ok(await page.isDisabled('#language'));
  assert.ok((await page.title()).endsWith(brand));
  assert.equal(await page.innerText('#live .host h2'),'You');
  assert.equal(await page.innerText('#joinCodex'),'Invite Codex');
  assert.doesNotMatch((await page.innerText('#live')),/\p{Script=Han}/u);
  const briefing=await page.evaluate(async()=>{
    const {briefingFor}=await import('/briefing.js');
    return briefingFor('codex',[],new Set(['codex','claude']));
  });
  assert.equal(briefing.lang,'en');
  assert.deepEqual(briefing.others,['claude']);
  const signals=[];
  page.on('websocket',ws=>{
    if (ws.url().includes('/codex-voice?')) ws.on('framesent',({payload})=>{
      if (typeof payload==='string' && payload.startsWith('{')) signals.push(JSON.parse(payload));
    });
  });
  await page.click('#joinCodex');
  await page.waitForSelector('.seat.codex',{timeout:14000});
  assert.equal(signals[0].lang,'en');
  assert.equal(signals[0].briefing.lang,'en');
  const intros=[];
  await page.route('**/api/briefing',route=>{
    intros.push(route.request().postDataJSON());
    return route.fulfill({status:503,body:''});
  });
  await page.click('#joinGemini');
  await page.waitForSelector('.seat.gemini .retryIntro',{timeout:9000});
  assert.match(await page.innerText('.seat.gemini'),/Local speech synthesis failed/);
  assert.equal(intros[0].briefing.lang,'en');
  assert.deepEqual(intros[0].briefing.others,['codex']);
  await page.click('#named');
  await page.click('.seat.codex .focus');
  assert.match(await page.innerText('#mode'),/Selected.*Codex/);
  assert.doesNotMatch(await page.innerText('#live'),/\p{Script=Han}/u);
  for (const width of [320,375,560,561,621,768,801,1200]) {
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  }
  await page.click('#end');
  await page.click('#language');
  await page.waitForSelector('html[lang=zh-CN] .picker');
  await page.click('#notesShow');
  assert.match(await page.innerText('#notesLines'),/ship on Friday/);
  assert.deepEqual(errors,[]);
});
