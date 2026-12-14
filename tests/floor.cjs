const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {repetition}=require('../frontend/repetition.js');

test('local text checks reject agreement and restatement, preserving changes',()=>{
  const history=['我们先把会议记录保存在本地，之后再整理成纪要。','我们周五上线。','周五把会议记录交给小李。'];
  for(const text of ['对，我也是这个意思。','我也同意克劳德的观点。','我觉得你说得很对。','完全同意！','好的，收到。'])
    assert.equal(repetition(text,history),'附和',text);
  for(const text of ['正如 Claude 刚才说的，我们周五上线。','也就是说，先把会议记录存在本地，然后再整理成纪要。'])
    assert.equal(repetition(text,history),'复述',text);
  for(const text of ['我同意，但是先检查权限','我们周四上线','我们周五不上线','周五上线吗？','周五把会议记录交给小王。',
      '我们周五上线，还要安排值班。','对，先把会议记录保存在本地，之后再整理成纪要。由小李负责。','好的，那我补充一点。'])
    assert.equal(repetition(text,history),'',text);
  assert.equal(repetition('先把会议记录存在本地',[]),'');
});

test('light filtering requires whole statements and preserves decisions and qualifications',()=>{
  const history=['先备份数据库，再更新服务。','我们周五上线。','温度调到+5度。','先检查权限？','费用控制在1.5万元。'];
  for (const text of ['对，先备份数据库，再更新服务。','换句话说，我们周五上线。'])
    assert.equal(repetition(text,history),'复述',text);
  for (const text of ['是的，我完全赞同。','我同意 Claude 的建议。','I agree.'])
    assert.equal(repetition(text,history),'附和',text);
  for (const text of ['先备份数据库','我同意，先验证备份能否恢复。','先更新服务，再备份数据库。',
      '我也同意，不过上线要推迟。','可以。','就这么定了。','温度调到-5度。','费用控制在15万元。',
      '先检查权限。','我们周五上线？','周五上线了。','是的，周五上线由我负责。'])
    assert.equal(repetition(text,history),'',text);
});

test('smart filter drops only the repeated utterance before playback and permits another turn',()=>{
  const {floor,sync,run,events}=setup();
  sync({filter:true,shared:true,reset:true});
  assert.ok(run(300,[1])[1]>0);
  run(1600);
  assert.equal(events.filter(e=>e.type==='reference').length,1);
  assert.equal(run(350,[2])[2],0);
  run(710);
  const check=events.find(e=>e.type==='review');
  assert.ok(check.pcm.length>0);
  floor.command({type:'verdict',token:check.token,reason:'复述'});
  assert.equal(run(100)[2],0);
  assert.equal(events.filter(e=>e.type==='filtered').length,1);
  assert.equal(floor.owner,0);
  run(470,[2]);run(700);
  const next=events.findLast(e=>e.type==='review');
  floor.command({type:'verdict',token:check.token,reason:'附和'});
  floor.command({type:'verdict',token:next.token,reason:''});
  assert.ok(run(800)[2]>=.47*48000-128);
  assert.equal(floor.owner,2);
});

test('a repeated opening with more to say is checked again and played from the beginning',()=>{
  const {floor,sync,run,events}=setup(44100);
  sync({filter:true,shared:true,reset:true});
  run(250,[1]);run(1700);
  run(2450,[2]);
  const first=events.findLast(e=>e.type==='review');
  floor.command({type:'verdict',token:first.token,reason:'复述'});
  assert.equal(run(700,[2])[2],0);
  run(750);
  const whole=events.findLast(e=>e.type==='review');
  assert.ok(whole.pcm.length>first.pcm.length);
  floor.command({type:'verdict',token:whole.token,reason:''});
  assert.ok(run(3500)[2]>=3.15*44100-128);
  assert.ok(!events.some(e=>e.type==='filtered'));
});

test('long speech plays without waiting for a second check of a repeated opening',()=>{
  const {floor,sync,run,events}=setup();
  sync({filter:true,shared:true,reset:true});
  run(300,[1]);run(1700);run(2500,[2]);
  const check=events.findLast(e=>e.type==='review');
  floor.command({type:'verdict',token:check.token,reason:'附和'});
  assert.ok(run(1800,[2])[2]>0);
  assert.equal(floor.owner,2);
  assert.ok(!events.some(e=>e.type==='filtered'));
});

test('host preempts review, old results are ignored and missing reviews fail open',()=>{
  const {floor,sync,run,events}=setup();
  sync({filter:true,shared:true,reset:true});
  run(300,[1]);run(1700);run(300,[2]);run(700);
  const check=events.find(e=>e.type==='review');
  run(400,[0]);run(500);
  floor.command({type:'verdict',token:check.token,reason:'复述'});
  assert.ok(run(200,[2])[2]>0);
  run(1700);run(300,[3]);
  assert.ok(run(2700)[3]>0);
  sync({filter:true,shared:true,mode:'free',reset:true});
  const out=run(250,[1,2],false);
  assert.ok(out[1] && out[2]);
});

function setup(rate=48000) {
  let Processor;
  const events=[];
  vm.runInNewContext(fs.readFileSync('frontend/floor-worklet.js','utf8'),{
    sampleRate:rate,AudioWorkletProcessor:class {
      constructor(){this.port={postMessage:event=>events.push(event)};}
    },
    registerProcessor:(name,cls)=>{Processor=cls;}
  });
  const floor=new Processor({numberOfInputs:5});
  const sync=overrides=>floor.command({mode:'smart',allowed:[false,true,true,true,true],listen:true,...overrides});
  sync();
  const run=(ms,active=[],exclusive=true)=>{
    const inputs=Array.from({length:5},(_,i)=>[new Float32Array(128).fill(active.includes(i)?.08*(i+1):0)]);
    const outputs=inputs.slice(1).map(()=>[new Float32Array(128)]);
    const samples=[0,0,0,0,0];
    for(let j=0;j<ms*rate/1000;j+=128) {
      for(const [out] of outputs) out.fill(0);
      floor.process(inputs,outputs);
      let count=0;
      for(let i=0;i<4;i++){
        const out=outputs[i][0];
        if(out.some(x=>x)){
          count++;
          samples[i+1]+=out.filter(x=>x).length;
        }
      }
      if(exclusive)assert.ok(count<=1,'overlapping agent outputs');
    }
    return samples;
  };
  return {floor,sync,run,events};
}

test('roster changes retain the speaker and retire only the departed slot under pressure',()=>{
  const {run,floor,sync}=setup();
  floor.command({type:'pressure',high:true});
  run(250,[3]);run(200,[1,2,3,4]);
  assert.deepEqual([...floor.queue],[1,2,4]);
  floor.command({type:'roster',revision:1,removed:[2]});
  sync();
  assert.equal(floor.owner,3);
  assert.deepEqual([...floor.queue],[1,4]);
  assert.equal(floor.lanes[2].size,0);
  assert.equal(run(80,[3])[3],3840);
  run(120,[2,3]);
  assert.deepEqual([...floor.queue],[1,4,2]);
  run(120,[0]);
  assert.equal(floor.owner,0);
});

test('solo and smart transitions keep an active stream and drain queued audio',()=>{
  const {run,floor,sync}=setup();
  sync({mode:'solo'});
  run(250,[1]);
  floor.command({type:'roster',revision:1,removed:[]});
  sync({shared:true});
  assert.equal(run(80,[1])[1],3840);
  run(500,[1,2]);
  sync({shared:true,allowed:[false,false,true,true,true]});
  run(100,[2]);
  assert.equal(floor.owner,2);
  floor.command({type:'roster',revision:2,removed:[1]});
  sync({mode:'solo',allowed:[false,false,true,false,false]});
  assert.equal(run(400)[2],19200);
  sync({mode:'solo',allowed:[false,false,false,false,false]});
  assert.equal(run(200)[2],0);
});

for(const rate of [44100,48000])test('FIFO and complete queued fragments at '+rate,()=>{
  const {run,floor}=setup(rate);
  run(100,[2]);
  run(50,[2,1]);
  run(250,[2,1,4]);
  assert.equal(floor.owner,2);
  assert.deepEqual([...floor.queue],[1,4]);
  assert.equal(run(1450)[1],0);
  assert.equal(floor.owner,2);
  const next=run(600);
  assert.equal(floor.owner,1);
  assert.ok(next[1]>=rate*.3-128);
  assert.equal(next[4],0);
  assert.ok(run(2100)[4]>=rate*.25-128);
  assert.equal(floor.owner,4);
  run(1800);
  assert.equal(floor.owner,0);
});

for(const rate of [44100,48000]) test('short microphone clicks never cancel continuous speech at '+rate,()=>{
  const {run,floor,events}=setup(rate);
  run(200,[1]);
  for (let i=0;i<8;i++) {
    const pulse=run(16,[0,1,2]);
    assert.ok(pulse[1]>=rate*.016);
    assert.equal(floor.owner,1);
    assert.ok(run(170,[1])[1]>=rate*.17);
  }
  assert.equal(events.filter(msg=>msg.type==='interrupt').length,0);
  assert.deepEqual([...floor.queue],[2]);
  run(55,[0,1]);
  assert.equal(floor.owner,0);
  assert.equal(events.filter(msg=>msg.type==='interrupt').length,1);
});

test('sustained interruption fades out without a step in the speaker waveform',()=>{
  const {floor,run}=setup();
  run(200,[1]);
  const inputs=Array.from({length:5},(_,i)=>[new Float32Array(128).fill(i===0?.08:i===1?.16:0)]);
  const outputs=inputs.slice(1).map(()=>[new Float32Array(128)]);
  let last=Math.fround(.16);
  for (let block=0;block<20;block++) {
    for (const [out] of outputs) out.fill(0);
    floor.process(inputs,outputs);
    for (const sample of outputs[0][0]) {
      assert.ok(sample<=last && last-sample<.001);
      last=sample;
    }
  }
  assert.equal(last,0);
  assert.equal(floor.hosting,true);
});

test('host preempts, cancels stale replies, local target jumps queue once',()=>{
  const {run,floor,sync,events}=setup();
  sync({recognize:true});
  run(250,[1,2]);
  run(50,[0,1,2]);
  assert.equal(floor.owner,0);
  assert.deepEqual([...events.find(e=>e.type==='interrupt').ids].sort(),[1,2]);
  assert.deepEqual(run(650,[0]),[0,0,0,0,0]);
  run(160);
  run(250,[3,2]);
  const name=events.find(e=>e.type==='name');
  assert.ok(name.pcm.byteLength<=128000);
  floor.command({type:'target',turn:name.turn-1,id:3});
  assert.equal(floor.priority,0);
  floor.command({type:'target',turn:name.turn,id:3});
  const next=run(400);
  assert.ok(next[3]>0);
  assert.equal(next[2],0);
  assert.equal(floor.owner,3);
  floor.command({type:'endRound'});
  run(100);
  assert.equal(floor.owner,0);
  assert.equal(floor.queue.length,0);
});

test('mute deletes pending PCM, mode switch drops queue, free can overlap, named cannot',()=>{
  const {floor,sync,run}=setup();
  run(100,[1,2,3]);
  sync({allowed:[false,true,false,true,true]});
  assert.deepEqual([...floor.queue],[3]);
  assert.equal(floor.lanes[2].size,0);
  sync({mode:'named',allowed:[false,false,false,false,true]});
  assert.equal(floor.queue.length,0);
  const named=run(200,[1,2,3,4]);
  assert.deepEqual(named.slice(1,4),[0,0,0]);
  assert.ok(named[4]>0);
  sync({mode:'free'});
  assert.ok(run(150,[1,2,3,4],false).slice(1).every(x=>x>0));
});

test('muted host never captures names and queue memory is capped',()=>{
  const {floor,sync,run,events}=setup();
  sync({listen:false,recognize:false});
  run(30500,[0,1,2]);
  assert.equal(floor.owner,1);
  assert.ok(floor.lanes[2].size<=30*48000);
  assert.equal(events.filter(e=>e.type==='limit').length,1);
  assert.ok(!events.some(e=>e.type==='name'));
  sync({reset:true});
  assert.equal(floor.lanes[2].size,0);
});

for(const rate of [44100,48000])test('smart discussion labels each speaker and accepts follow-ups at '+rate,()=>{
  const {floor,sync}=setup(rate);
  const name = i=>new Float32Array(Math.round(rate*.25)).fill(.4+i*.05);
  for(let i=0;i<5;i++) floor.command({type:'label',id:i,pcm:name(i)});
  sync({shared:true,reset:true});
  const inputs=Array.from({length:5},()=>[new Float32Array(128)]);
  const output=Array.from({length:9},()=>[new Float32Array(128)]);
  function feed(ms,active) {
    const values=Array.from({length:9},()=>[]);
    inputs.forEach(([x],i)=>x.fill(active.includes(i)?.05*(i+1):0));
    for(let j=0;j<rate*ms/1000;j+=128) {
      for(const [x] of output)x.fill(0);
      floor.process(inputs,output);
      output.forEach(([x],i)=>{
        for(const v of x) if(v)values[i].push(Math.round(v*100));
      });
    }
    return values;
  }
  feed(200,[]);
  const question=feed(600,[0]);
  assert.equal(question[4][0],40);
  assert.equal(question[4].at(-1),5);
  assert.ok(question.slice(0,4).every(x=>!x.length));
  const tail=feed(800,[]);
  const words=question[4].concat(tail[4]).filter(v=>v===5);
  assert.ok(words.length>=rate*.6 && words.length<rate*.6+128);
  const reply=feed(150,[1,2]);
  assert.equal(floor.owner,1);
  assert.deepEqual([...floor.queue],[2]);
  assert.ok(reply[0].length && reply[0].every(x=>x===10));
  assert.ok(reply[5].length && reply[5].every(x=>x===45));
  const continued=feed(2100,[1]);
  assert.ok(continued[5].includes(10));
  // A third assistant reacts after hearing the first. It queues behind seat 2.
  const follow=feed(300,[3]);
  assert.equal(follow[1].length+follow[2].length,0);
  assert.deepEqual([...floor.queue],[2,3]);
  const second=feed(3100,[]);
  assert.ok(second[1].length>=rate*.15-128 && second[1].length<rate*.16);
  assert.equal(second[6][0],50);
  assert.ok(second[6].includes(15));
  const third=feed(2400,[]);
  assert.ok(third[2].includes(20));
  assert.ok(third[7].includes(55) && third[7].includes(20));
  // No new host input. A previous speaker can respond again with a fresh label.
  const again=feed(650,[1]);
  assert.equal(floor.owner,1);
  assert.ok(again[0].length && again[0].every(v=>v===10));
  assert.equal(again[5][0],45);
  assert.ok(again[5].includes(10));
  // A missing label never lets an anonymous answer through to the peers.
  floor.labels[3]=undefined;
  feed(600,[0]);feed(800,[]);
  const anonymous=feed(500,[3]);
  assert.ok(anonymous[2].length);
  assert.equal(anonymous[7].length,0);
  sync({mode:'free',reset:true,shared:true});
  const free=feed(120,[0,1,2]);
  assert.equal(free[4][0],5);
  assert.equal(free[5][0],10);
  assert.equal(free[6][0],15);
});

for (const rate of [44100,48000]) test('end round stops all playback and holds late replies until host speech at '+rate,()=>{
  const {floor,sync,run,events}=setup(rate);
  sync({listen:false,shared:true,filter:true,reset:true});
  run(200,[1,2,3]);run(1700,[1]);run(250,[1,2]);
  assert.ok(floor.lanes[2].breaks.length);
  assert.equal(floor.owner,1);
  assert.deepEqual([...floor.queue],[2,3]);
  floor.command({type:'endRound'});
  floor.command({type:'endRound'});
  assert.equal(events.filter(e=>e.type==='interrupt').length,1);
  assert.deepEqual([...events.find(e=>e.type==='interrupt').ids],[1,2,3,4]);
  assert.equal(floor.peerFeed.size,0);
  assert.equal(floor.owner,0);
  assert.equal(floor.queue.length,0);
  assert.equal(events.at(-1).roundEnded,true);
  const silent=[0,0,0,0,0];
  assert.deepEqual(run(2100,[0,1,2]),silent);
  sync({listen:true,shared:true,filter:true});
  assert.deepEqual(run(20,[0,4]),silent);
  assert.deepEqual(run(1100,[4]),silent);
  assert.ok(floor.lanes.slice(1).every(l=>!l.size && !l.breaks.length));
  assert.equal(floor.roundEnded,true);
  assert.deepEqual(run(500,[0,4]),silent);
  assert.equal(floor.roundEnded,false);
  assert.deepEqual(run(550,[4]),silent);
  assert.ok(run(200,[2,4])[2]>0);
  assert.equal(floor.owner,2);
  assert.equal(floor.queue.length,0);
});

test('ending a round flushes delayed peer labels and cancels priority',()=>{
  const {floor,sync}=setup();
  sync({listen:false,shared:true,reset:true});
  floor.command({type:'label',id:1,pcm:new Float32Array(12000).fill(.2)});
  const inputs=Array.from({length:5},(_,i)=>[new Float32Array(128).fill(i?.1:0)]);
  const outputs=Array.from({length:9},()=>[new Float32Array(128)]);
  for(let block=0;block<20;block++)floor.process(inputs,outputs);
  assert.ok(outputs[5][0].some(x=>x>0));
  assert.ok(floor.peerFeed.size>0);
  floor.command({type:'endRound'});
  for (const [out] of outputs) out.fill(0);
  floor.process(inputs,outputs);
  assert.equal(floor.peerFeed.size,0);
  assert.ok(outputs.every(([out])=>out.every(x=>x===0)));
  floor.command({type:'startRound'});
  floor.waitUntil=floor.clock+48000;
  const turn=floor.turn;
  floor.command({type:'target',id:2,turn});
  assert.equal(floor.priority,2);
  floor.command({type:'endRound'});
  floor.command({type:'target',id:2,turn});
  assert.equal(floor.priority,0);
  assert.equal(floor.waitUntil,0);
});

test('ending during review cancels stale results and manual restart preserves mute and isolation',()=>{
  const {floor,sync,run,events}=setup();
  const policy={listen:false,shared:true,filter:true,allowed:[false,true,true,false,false]};
  sync(policy);
  run(300,[1]);run(1700);run(300,[2]);run(700);
  const check=events.find(e=>e.type==='review');
  assert.ok(check);
  floor.command({type:'endRound'});
  floor.command({type:'verdict',token:check.token,reason:''});
  assert.equal(floor.review,null);
  assert.deepEqual(run(2600,[1,2,3,4]),[0,0,0,0,0]);
  sync({...policy,reset:true});
  assert.equal(floor.roundEnded,true);
  floor.command({type:'startRound'});
  assert.equal(floor.listen,false);
  assert.deepEqual(run(600,[1,2]),[0,0,0,0,0]);
  run(400);
  assert.deepEqual(run(200,[3,4]),[0,0,0,0,0]);
  assert.ok(run(200,[1])[1]>0);
  floor.command({type:'endRound'});
  sync({mode:'free',reset:true});
  assert.ok(run(200,[2])[2]>0);
  assert.equal(floor.roundEnded,false);
});

test('mute and pause discard pending audio without blocking later speech',()=>{
  const {floor,sync,run}=setup();
  sync({shared:true,reset:true});
  run(400,[0]);run(500);
  run(200,[1,2]);
  assert.equal(floor.owner,1);
  sync({shared:true,allowed:[false,false,true,true,true]});
  sync({shared:true});
  run(500);
  assert.equal(floor.owner,2);
  run(2000);
  assert.ok(run(500,[1])[1]>0);
  sync({shared:false,listen:false,reset:true});
  sync({shared:true,reset:true});
  assert.equal(floor.owner,0);
  assert.ok(run(500,[1])[1]>0);
});

test('smart discussion works after long pauses and without host input',()=>{
  const {sync,run}=setup();
  sync({shared:true,reset:true});
  run(300,[0]);run(100);run(80,[2]);
  run(450,[0]);run(500);
  assert.ok(run(150,[2])[2]>0);
  run(2000);run(300,[0]);run(12100);
  assert.ok(run(250,[3])[3]>0);
  sync({shared:true,listen:false,reset:true});
  assert.ok(run(250,[4])[4]>0);
});

test('a second comment from a waiting speaker gets another turn after its peers',()=>{
  const {floor,run,sync}=setup();
  sync({shared:true,listen:false,reset:true});
  run(180,[1,2]);
  run(1800,[1]);
  run(200,[1,3]);
  run(240,[1,2]);
  assert.deepEqual([...floor.queue],[2,3]);
  const first=run(3300);
  assert.ok(first[2]>=48000*.18 && first[2]<48000*.19);
  assert.deepEqual([...floor.queue],[2]);
  assert.equal(floor.owner,3);
  const rest=run(3800);
  assert.ok(first[3]+rest[3]>=48000*.2);
  assert.ok(rest[2]>=48000*.24);
  assert.equal(floor.owner,0);
});
