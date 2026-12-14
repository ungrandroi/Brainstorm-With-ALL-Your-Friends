// Offline integration test with two locally synthesized WAVs, no real devices or provider.
const {chromium}=require('playwright-core');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const test=require('node:test');

const fixtures=process.env.AGENTMEET_NOTES_FIXTURES || path.join(__dirname,'fixtures');
test('local minutes, privacy, export and history',{timeout:55000,skip:process.platform!=='win32'||!fs.existsSync('.models/silero_vad.onnx')},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agentmeet-notes-'));
  const server=spawn('.venv/Scripts/python.exe',['-B','-u','-m','server.app','--port','0'],{
    env:{...process.env,AGENTMEET_HOME:dir,PYTHONUTF8:'1'},windowsHide:true,stdio:['ignore','pipe','inherit']});
  t.after(()=>server.kill());
  const [line]=await once(server.stdout,'data');
  const base=line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--use-fake-device-for-media-stream','--mute-audio']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1150,height:880}});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let frames=0, calls=0;
  page.on('websocket',sock=>{
    if(!sock.url().includes('/minutes?'))return;
    calls++;
    sock.on('framesent',({payload})=>{if(typeof payload!=='string')frames++;});
  });
  const wav=who=>fs.readFileSync(path.join(fixtures,'notes-mock-'+who+'.wav')).toString('base64');
  await page.addInitScript(({a,b})=>{
    const ctx=new AudioContext({sinkId:{type:'none'}});
    const devices=['麦克风阵列 (本机模拟)','Voicemeeter Out B1','Voicemeeter Out B2','耳机 (Realtek test)',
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
    window.say=async id=>{
      const src=ctx.createBufferSource();
      src.buffer=await ctx.decodeAudioData(Uint8Array.from(atob(id===0?a:b),c=>c.charCodeAt(0)).buffer);
      src.connect(outputs[id]);
      src.start();
      return new Promise(done=>src.onended=()=>done(true));
    };
    window.AudioContext=class extends AudioContext{
      constructor(opts){
        super({...opts,sinkId:{type:'none'}});
        if(typeof opts?.sinkId==='string')Object.defineProperty(this,'sinkId',{value:opts.sinkId});
      }
    };
  },{a:wav('a'),b:wav('b')});
  await page.goto(base);
  assert.ok(!await page.isChecked('#notesStart'));
  await page.hover('#notesHelp');
  assert.ok(await page.isVisible('#notesTip'));
  assert.match(await page.innerText('#notesTip'),/不勾选.*历史记录/);
  await page.keyboard.press('Escape');
  assert.ok(await page.isHidden('#notesTip'));
  await page.check('#notesStart');
  await page.uncheck('#notesStart');
  assert.equal(calls,0);
  await page.click('#briefSettings summary');
  await page.uncheck('#briefEnabled');
  await page.click('#claudeAccess');
  await page.selectOption('#claudeMethod','desktop');
  await page.click('#manualGuide summary');
  await page.check('#desktopManual');
  await page.click('#closeAccounts');
  await page.click('.picker.claude');
  await page.click('#startMeeting');
  await page.waitForSelector('.seat.claude');
  assert.equal(calls,0);
  await page.click('.seat.claude .agentMute');
  await page.check('#notesStart');
  await page.waitForFunction(()=>document.querySelector('#notesLabel').textContent==='记录中');
  assert.equal(calls,1);
  assert.ok(await page.isChecked('#notesStart'));
  assert.ok(await page.isHidden('#notesPanel'));
  await page.click('#notesShow');
  await page.waitForTimeout(400);
  assert.equal(frames,0);
  await page.click('.seat.claude .agentMute');
  await page.click('#mute');
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.evaluate(()=>Promise.all([window.say(0),window.say(2)]));
  assert.ok(frames>0,'explicitly started transcription continues in background');
  await page.evaluate(()=>{
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(()=>document.querySelectorAll('#notesLines li').length>=1);
  await page.check('#briefEnabled');
  const nextInvite=()=>page.evaluate(async()=>{
    const {briefingFor}=await import('/briefing.js');
    return briefingFor('gemini',[{name:'我'},{name:'Claude'}]);
  });
  assert.deepEqual((await nextInvite()).recent,[]);
  await page.check('#briefRecent');
  assert.ok((await nextInvite()).recent.length>0);
  assert.match(await page.innerText('#briefPreview'),/下一次邀请/);
  await page.click('#end');
  assert.ok(!await page.isChecked('#notesStart'));
  assert.ok(!await page.isChecked('#briefRecent'));
  assert.deepEqual((await nextInvite()).recent,[]);
  await page.waitForSelector('#minutesDraft:not([hidden])').catch(async e=>{console.log(await page.innerText('#notesPanel'),errors);throw e;});
  console.log(await page.innerText('#notesLines'));
  assert.match(await page.inputValue('#notesDecisions'),/决定/);
  assert.match(await page.inputValue('#notesTasks'),/负责/);
  assert.equal(await page.locator('#notesLines li').count(),2);
  assert.match(await page.innerText('#notesLines'),/Claude/);
  assert.match(await page.innerText('#notesLines'),/我/);
  const result=await page.evaluate(async()=>{
    const {draft}=await import('/minutes.js');
    return draft([{name:'甲',ms:1500,text:'我建议下次开会。我们还没决定。请问谁负责？'}]);
  });
  assert.equal(result.decisions+result.tasks,'');
  await page.fill('#notesTasks','周五前完成测试报告');
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#notesExport')]);
  const md=fs.readFileSync(await download.path(),'utf8');
  assert.ok(md.startsWith('# Brainstorm With ALL Your Friends · 会议记录'));
  assert.ok(['## 发言原文','## 决定','Claude','周五前完成测试报告'].every(s=>md.includes(s)));
  await page.reload();
  await page.click('#notesShow');
  assert.equal(await page.inputValue('#notesTasks'),'周五前完成测试报告');
  await page.setViewportSize({width:375,height:800});
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=375));
  page.once('dialog',d=>d.dismiss());
  await page.click('#notesRefine');
  assert.equal(await page.inputValue('#notesTasks'),'周五前完成测试报告');
  page.once('dialog',d=>d.accept());
  await page.click('#notesDelete');
  assert.ok(await page.isHidden('#minutesDraft'));
  await page.click('#notesHide');
  await page.check('#notesStart');
  assert.equal(calls,1);
  await page.click('#startMeeting');
  await page.waitForFunction(()=>document.querySelector('#notesLabel').textContent==='记录中');
  assert.equal(calls,2);
  await page.uncheck('#notesStart');
  await page.waitForSelector('#notesStart:enabled');
  assert.ok(!await page.isChecked('#notesStart'));
  await page.click('#end');
  await page.waitForSelector('#setup');
  await page.click('#startMeeting');
  await page.waitForSelector('#live');
  assert.ok(!await page.isChecked('#notesStart'));
  assert.equal(calls,2);
  await page.check('#notesStart');
  await page.uncheck('#notesStart');
  await page.waitForSelector('#notesStart:enabled');
  assert.ok(!await page.isChecked('#notesStart'));
  await page.click('#end');
  assert.deepEqual(errors,[]);
});
