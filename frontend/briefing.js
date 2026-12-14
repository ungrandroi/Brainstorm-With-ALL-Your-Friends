import {t, languageFields, speakerQuery, speakerName} from './i18n.js';
// One snapshot per invitation. Never use the selected (possibly historical) document.
import {backgroundPaused} from './mixer.js';
import {meetingNotes} from './minutes.js';
const $=id=>document.getElementById(id);
const panel=$('briefSettings');
const enabled=$('briefEnabled'), share=$('briefRecent'), topic=$('briefTopic');

function preview() {
  $('briefFields').hidden=!enabled.checked;
  $('topicCount').textContent=t('选填 · ')+topic.value.length+' / '+topic.maxLength;
  const recent=enabled.checked && share.checked ? meetingNotes.recent() : [];
  $('briefPreview').hidden=!enabled.checked || !share.checked;
  $('briefPreview').textContent=recent.length
    ? t('下一次邀请会附上  ·  ')+recent.map(row=>speakerName(row.name)+t('「')+row.text+t('」')).join('  ')
    : t('暂无正在转写的发言。勾选「会议记录」，识别出文字后会在这里预览。');
  $('briefSummary').textContent=!enabled.checked?t('已关闭'):
    [t('参会名单'),t('发言规则'),topic.value.trim()?t('讨论背景'):'',share.checked?t('最近发言'):''].filter(Boolean).join(' · ');
}
panel.addEventListener('input',preview);
document.addEventListener('agentmeet:transcript',preview);
preview();

export function showBriefing(inMeeting) {
  if (inMeeting) $('moreGuests').before(panel);
  else {
    $('meetingOptions').prepend(panel);
    topic.value='';
    share.checked=false;
    panel.open=false;
  }
  preview();
}

export function briefingFor(target,seats,chosen) {
  if (!enabled.checked) return;
  const keys=chosen?[...chosen]:seats.slice(1).map(s=>s.name.toLowerCase());
  return {
    ...languageFields, kickoff:!!chosen, others:keys.filter(key=>key!==target),
    topic:topic.value.trim(), recent:!chosen && share.checked?meetingNotes.recent():[]
  };
}

export class IntroductionError extends Error {}

// Snapshot seat objects, not indices. A late Claude can move other seats,
// and a replacement call with the same name must not inherit a queued notice.
export class JoinAnnouncements {
  pending=[];
  playing=new Map();

  enqueue(entrant,existing,ctx,failed) {
    if (existing.length<2) return;
    const job={entrant,targets:new Set(existing),after:performance.now()+500,
      expires:performance.now()+90000,request:new AbortController()};
    this.pending.push(job);
    fetch('/api/speakers/join-'+entrant.name.toLowerCase()+speakerQuery,{
      headers:{'X-AgentMeet':'local'},signal:job.request.signal
    }).then(response=>{
      if (!response.ok) throw Error();
      return response.arrayBuffer();
    }).then(bytes=>ctx.decodeAudioData(bytes)).then(buffer=>{job.buffer=buffer;})
      .catch(()=>{
        if (!job.request.signal.aborted) {
          job.targets.clear();
          failed();
        }
      });
  }

  clear() {
    for (const job of this.pending) job.request.abort();
    this.pending=[];
    for (const {source} of this.playing.values()) {
      source.stop();
      source.disconnect();
    }
    this.playing.clear();
  }

  update(seats,policy,hostContext,busy) {
    if (!this.pending.length && !this.playing.size) return;
    if (policy.resume || backgroundPaused()) return this.clear();
    const eligible=seat=>seats.includes(seat) && !policy.isolated.has(seats.indexOf(seat));
    const now=performance.now();
    const talking=busy || seats.some(s=>now-s.lastSound<550);
    for (const [seat,{source,entrant}] of this.playing) {
      if (!eligible(seat) || !eligible(entrant) || seat.intro || talking) {
        source.stop();
        source.disconnect();
        this.playing.delete(seat);
      }
    }
    this.pending=this.pending.filter(job=>{
      if (!eligible(job.entrant) || now>=job.expires) {
        job.request.abort();
        return false;
      }
      for (const seat of job.targets) {
        if (!eligible(seat)) { job.targets.delete(seat); continue; }
        if (!job.buffer || now<job.after || talking || seat.intro || this.playing.has(seat)) continue;
        const leg=seat.leg;
        const ctx=seat===seats[0]?hostContext:leg?.context;
        if (!ctx || ctx.state!=='running') continue;
        const digital=seat.native || seat.gemini || seat.web;
        const sink=digital ? leg.ready && !leg.closed && !leg.hold && leg.sink :
          seat.output && ctx.sinkId===seat.output && ctx.destination;
        if (!sink) continue;
        job.targets.delete(seat);
        // Send directly to each checked output. No feed into the mic,
        // the speaker attribution worklet, or the meeting recorder.
        const source=ctx.createBufferSource();
        source.buffer=job.buffer;
        source.connect(sink);
        source.onended=()=>{
          source.disconnect();
          if (this.playing.get(seat)?.source===source) this.playing.delete(seat);
        };
        this.playing.set(seat,{source,entrant:job.entrant});
        source.start();
      }
      if (!job.targets.size) job.request.abort();
      return !!job.targets.size;
    });
  }
}

// A retry may omit previously shared information, but must never add newer
// comments or silently attach a different topic to the original invitation.
export function retryBriefing(original) {
  if (!enabled.checked || !original) return;
  const preview=share.checked?meetingNotes.recent():[];
  const recent=original.recent.filter(row=>preview.some(item=>item.name===row.name && item.text===row.text));
  return {...original,recent,topic:topic.value.trim()===original.topic?original.topic:''};
}

async function audioFor(seat,signal) {
  const headers={'X-AgentMeet':'local'};
  const state=await fetch('/api/state',{headers,signal});
  if (!state.ok) throw new IntroductionError(t('无法读取本机会议状态'));
  const {room}=await state.json();
  const response=await fetch('/api/briefing',{
    method:'POST',signal,headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({room,target:(seat.web || seat.guest)==='codex'?'chatgpt':seat.name.toLowerCase(),briefing:seat.leg.briefing})
  });
  if (!response.ok) {
    const reason={
      400:t('入会说明格式有误'),403:t('本机服务拒绝了说明请求'),
      404:t('本机服务缺少入会说明接口'),409:t('会议已变更，说明未发送'),
      503:t('本机语音合成失败')
    }[response.status];
    throw new IntroductionError(reason || t('说明请求失败（')+response.status+t('）'));
  }
  return response.arrayBuffer();
}

// Local audio goes straight to this leg's verified device or PCM sender.
// Never route to the host context, a shared bus or an unverified default device.
export async function speakIntroduction(seat,signal,onPlay=()=>{}) {
  const {leg}=seat, ctx=leg.context;
  let bytes;
  try { bytes=await audioFor(seat,signal); }
  catch (error) {
    if (error instanceof IntroductionError) throw error;
    throw new IntroductionError(t('无法从本机服务获取说明音频'));
  }
  signal.throwIfAborted();
  if (!ctx || ctx!==leg.context || ctx.state==='closed')
    throw new IntroductionError(t('说明未发送，音频线路已变化'));
  let buffer;
  try { buffer=await ctx.decodeAudioData(bytes); }
  catch { throw new IntroductionError(t('浏览器无法解码说明音频')); }
  signal.throwIfAborted();
  if (backgroundPaused()) throw new IntroductionError(t('会议页在后台，说明未发送'));
  if (ctx!==leg.context || ctx.state!=='running' ||
      (seat.gemini || seat.web ? !leg.ready || !leg.sink : !seat.output || ctx.sinkId!==seat.output))
    throw new IntroductionError(t('说明未发送，音频线路未就绪'));
  const source=ctx.createBufferSource();
  source.buffer=buffer;
  source.connect(seat.gemini || seat.web?leg.sink:ctx.destination);
  try {
    await new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      source.onended=resolve;
      source.start();
      onPlay();
    });
  } finally {
    source.onended=null;
    source.disconnect();
    source.stop();
  }
}
