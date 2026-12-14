import {t, english, speakerName, languageFields, productName} from './i18n.js';
// History stays local unless explicitly refined. Invitations can opt into a live excerpt.
import {backgroundPaused} from './mixer.js';
const $=id=>document.getElementById(id);
const prefix='agentmeet.notes.v1.';
const fields={summary:'notesSummary',decisions:'notesDecisions',tasks:'notesTasks'};
const records=new Map();
let current, live, selected, refining=false;
// Consent belongs to this meeting only. Never restore it from browser history.
const record=$('notesStart');
let requested=false;
const help=$('notesHelp'), tip=$('notesTip');
function showHelp(open) {
  tip.hidden=!open;
  help.setAttribute('aria-expanded',String(open));
  if (!open) return;
  const anchor=help.getBoundingClientRect();
  const left=Math.min(Math.max(12,anchor.left-tip.offsetWidth/2),document.documentElement.clientWidth-tip.offsetWidth-12);
  tip.style.left=(left-help.parentElement.getBoundingClientRect().left)+'px';
}
help.addEventListener('pointerenter',e=>{if (e.pointerType==='mouse') showHelp(true);});
help.addEventListener('focus',()=>{if (help.matches(':focus-visible')) showHelp(true);});
help.addEventListener('click',e=>showHelp(e.pointerType==='touch'?tip.hidden:true));
help.parentElement.addEventListener('pointerleave',e=>{if (e.pointerType==='mouse') showHelp(false);});
help.addEventListener('blur',()=>showHelp(false));
document.addEventListener('keydown',e=>{if (e.key==='Escape') showHelp(false);});
document.addEventListener('pointerdown',e=>{if (!tip.hidden && !help.parentElement.contains(e.target)) showHelp(false);});
window.addEventListener('resize',()=>{if (!tip.hidden) showHelp(true);});
const error=message=>$('notesError').textContent=t(message);
const date=doc=>new Date(doc.created).toLocaleString(english?'en-US':'zh-CN',{hour12:false});
const stamp=ms=>{
  const seconds=Math.floor(ms/1000);
  return [Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
};
const lineText=line=>'['+stamp(line.ms)+'] '+speakerName(line.name)+t('　')+line.text;

function persist(doc) {
  records.set(doc.id,doc);
  try { localStorage.setItem(prefix+doc.id,JSON.stringify(doc)); }
  catch { error(t('浏览器无法继续保存，请在关闭页面前导出记录。')); }
}

function load() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      try {
        const doc=JSON.parse(localStorage.getItem(key));
        if (key===prefix+doc.id && Array.isArray(doc.lines) && !records.has(doc.id)) records.set(doc.id,doc);
      } catch {}
    }
  } catch { error(t('当前浏览器无法保存历史记录，请在会后导出。')); }
}

export function draft(lines) {
  const decisions=[],tasks=[],topics=[],seen=new Set();
  for (const {ms,name,text} of lines) {
    for (const part of text.split(/(?<=[。！？；!?])|\.\s+/)) {
      const fragment=part.trim();
      if (fragment.length<3 || seen.has(fragment)) continue;
      seen.add(fragment);
      const entry=fragment+t('（')+speakerName(name)+' '+stamp(ms)+t('）');
      const uncertain=/[?？]|建议|要不要|是否|考虑|还没|尚未|没有决定|暂不决定|待定|如果|可能|不确定|取消了|不用再|无需|不需要|也许|不打算|\b(if|maybe|propose|suggest|not|never|no|undecided|pending|might|could|should|cancelled|canceled|haven[’']t|didn[’']t|won[’']t)\b/i.test(fragment);
      const decision=!uncertain && /决定|敲定|达成一致|最终确定|确定采用|就这么定|一致同意|就按.+(?:办|做|执行)|\b(we (?:have )?(?:agreed|decided)|decision|approved|we settled on)\b/i.test(fragment);
      const task=!uncertain && /待办|行动项|负责|我来|我会|请你|请.{0,12}(完成|提交|跟进|检查|确认|发送|准备|整理)|下周.{0,15}(交付|完成)|截止|\b(action item|follow up|i will|i[’']ll|assigned to|todo|please (?:send|prepare|check|finish|review)|due by)\b/i.test(fragment);
      if (decision) decisions.push(entry);
      if (task) tasks.push(entry);
      if (fragment.length>=6 && !/^(你好|听得见|好的|谢谢|没问题|hello|thank you|thanks|okay|yes|sounds good)[。！!.]*$/i.test(fragment)) topics.push({entry,decision,task,t:fragment});
    }
  }
  // Pick a substantive excerpt from each part of the meeting, in time order.
  const summary=[];
  const sections=Math.min(5,topics.length);
  for (let i=0;i<sections;i++) {
    const group=topics.slice(Math.floor(i*topics.length/sections),Math.floor((i+1)*topics.length/sections));
    const score=x=>Math.min(60,x.t.length)+(/主题|问题|原因|风险|重点|目标|方案|结论|分歧|\b(topic|problem|issue|goal|risk|plan|decision)\b/i.test(x.t)?35:0);
    summary.push(group.sort((a,b)=>score(b)-score(a))[0].entry);
  }
  return {summary:summary.join('\n'),decisions:decisions.join('\n'),tasks:tasks.join('\n')};
}

function show(open) {
  $('notesPanel').hidden=!open;
  $('notesShow').setAttribute('aria-expanded',String(open));
}
function controls() {
  record.disabled=!!live?.ending || refining;
  if (!current) $('language').disabled=record.disabled;
  record.checked=live ? !live.ending : !current && requested;
  const label=live?.ending?t('整理中…'):live?.ready?t('记录中'):live?t('准备记录…'):t('会议记录');
  if ($('notesLabel').textContent!==label) $('notesLabel').textContent=label;
  $('notesLabel').classList.toggle('recording',!!live?.ready && !live.ending);
  $('notesShow').textContent=current?t('查看记录'):t('历史记录');
  $('notesHistory').disabled=!!live || refining;
  $('notesDelete').disabled=!!live || refining;
  $('notesRefine').disabled=!!current || refining;
  $('notesRefine').textContent=refining?t('正在整理…'):current?t('会后可用 Codex 整理'):t('用 Codex 整理');
  for (const id of Object.values(fields)) $(id).readOnly=refining;
}

function render() {
  controls();
  const history=$('notesHistory');
  const list=[...records.values()].sort((a,b)=>b.created-a.created);
  if (!selected) selected=list[0];
  const doc=selected;
  history.replaceChildren(...list.map(item=>new Option(date(item),item.id)));
  history.hidden=!doc;
  if (doc) history.value=doc.id;
  $('notesDelete').hidden=!doc;
  $('notesExport').disabled=!doc?.lines.length || !!live?.ending;
  $('minutesDraft').hidden=!!live || !doc?.lines.length;
  $('notesBody').hidden=!doc;
  $('notesStatus').textContent=!doc?t('暂无记录。勾选「会议记录」后，会在本机转写发言并标注时间和发言人。'):
    live?.ending?t('正在处理最后的发言…'):live?!live.ready?t('准备本地语音识别…'):
    t('正在记录开麦发言和你能听到的助手回复。开麦指令也可能被记录，移出确认语音不记入。开启「后台保持通话」时，切换标签页会继续记录。'):
    [doc.interrupted?t('记录曾中断，请核对末尾发言。'):'',doc.source==='codex'?t('Codex 整理稿'):
      doc.source==='edited'?t('已编辑'):t('本地摘录草稿'),doc.lines.length?t('可直接修改三栏，修改自动保存。'):t('未识别到发言。')].filter(Boolean).join(' · ');
  if (!doc) return;
  if (!live && !doc.summary && !doc.source) Object.assign(doc,draft(doc.lines));
  for (const [key,id] of Object.entries(fields)) $(id).value=doc[key] || '';
  $('notesLines').replaceChildren();
  for (const line of doc.lines) addRow(line);
  $('notesCount').textContent=doc.lines.length+(english && doc.lines.length===1?' entry':t(' 条'));
  latest();
}

function latest() {
  const list=$('notesLines');
  list.scrollTop=list.scrollHeight;
}
function addRow(line,before=null) {
  const row=document.createElement('li');
  for (const [tag,text] of [['time',stamp(line.ms)],['strong',speakerName(line.name)],['span',line.text]]) {
    const item=document.createElement(tag);
    item.textContent=text;
    row.append(item);
  }
  $('notesLines').insertBefore(row,before);
}
function transcriptChanged() { document.dispatchEvent(new Event('agentmeet:transcript')); }
function append(session,msg) {
  const name=session.names.get(msg.speaker);
  if (!name || !msg.text) return;
  const doc=session.doc, list=$('notesLines');
  const follow=list.scrollHeight-list.scrollTop-list.clientHeight<48;
  const line={name,ms:msg.ms,text:msg.text};
  let pos=doc.lines.length;
  while (pos>0 && doc.lines[pos-1].ms>line.ms) pos--;
  doc.lines.splice(pos,0,line);
  transcriptChanged();
  addRow(line,list.children[pos] || null);
  $('notesCount').textContent=doc.lines.length+(english && doc.lines.length===1?' entry':t(' 条'));
  $('notesExport').disabled=session.ending;
  persist(doc);
  if (follow) latest();
}

function detach(session,seat) {
  const track=session.tracks.get(seat);
  if (!track) return;
  session.tracks.delete(seat);
  track.node.port.close();
  track.node.disconnect();
  track.source.disconnect();
  if (session.ws?.readyState===WebSocket.OPEN) session.ws.send('release '+track.id);
}
function syncTracks() {
  const s=live;
  if (!s?.ready || s.ending || !current) return;
  const {mixer,seats,policy,command}=current;
  const streams=new Map();
  if (!backgroundPaused() && !mixer.closed && !$('live').inert && mixer.contexts.length && mixer.edges.length) {
    seats.forEach((seat,i)=>{
      if (i===0) {
        if (command || policy.muted || (policy.floor==='named' && !policy.focus) || !mixer.streams[0].getAudioTracks()[0]?.enabled) return;
      } else if (seat.silenced || seat.intro || policy.isolated.has(i)) return;
      if (i && policy.floor==='named' && policy.focus!==i) return;
      const stream=mixer.audible?.[i];
      if (stream?.active) streams.set(seat,stream);
    });
  }
  for (const [seat,t] of s.tracks) if (streams.get(seat)!==t.stream) detach(s,seat);
  for (const [seat,stream] of streams) {
    if (s.tracks.has(seat)) continue;
    const id=++s.sequence;
    s.names.set(id,seat.name);
    const source=s.ctx.createMediaStreamSource(stream);
    const node=new AudioWorkletNode(s.ctx,'meeting-mic',{channelCount:1,channelCountMode:'explicit'});
    s.tracks.set(seat,{stream,source,node,id});
    node.onprocessorerror=()=>complete(s,t('本机音频处理失败，已停止记录。'));
    node.port.onmessage=({data})=>{
      if (live!==s || s.ending || backgroundPaused() || s.tracks.get(seat)?.id!==id ||
          s.ws.readyState!==WebSocket.OPEN) return;
      if (s.ws.bufferedAmount>512000) return complete(s,t('转写速度跟不上通话，已保留现有记录。'));
      const packet=new Uint8Array(1032), view=new DataView(packet.buffer);
      view.setUint32(0,id,true);
      view.setUint32(4,Math.floor(performance.now()-s.start),true);
      packet.set(new Uint8Array(data),8);
      s.ws.send(packet);
    };
    source.connect(node).connect(s.ctx.destination);
  }
}

function disconnect(s) {
  for (const seat of s.tracks.keys()) detach(s,seat);
  s.ctx?.close().catch(()=>{});
  s.ctx=null;
}
function complete(s,message='') {
  if (live!==s) return;
  live=null;
  requested=false;
  transcriptChanged();
  clearTimeout(s.timeout);
  disconnect(s);
  s.ws?.close();
  if (s.doc.lines.length) {
    Object.assign(s.doc,draft(s.doc.lines),{interrupted:!!message,source:'local'});
    persist(s.doc);
  } else {
    records.delete(s.doc.id);
    selected=null;
  }
  render();
  if (message || s.ready) show(true);
  if (message) error(message);
  else if (s.ready && !s.doc.lines.length) error(t('这次没有识别到发言，未生成新记录。'));
}

function finish() {
  const s=live;
  if (!s || s.ending) return;
  if (!s.ready) return complete(s);
  s.ending=true;
  transcriptChanged();
  disconnect(s);
  render();
  if (s.ws.readyState!==WebSocket.OPEN) return complete(s,t('转写连接中断，末尾可能缺少发言。'));
  s.ws.send('finish');
  s.timeout=setTimeout(()=>complete(s,t('等待转写超时，已保留识别完成的内容。')),30000);
}

async function startRecording() {
  if (!current || live || refining) return;
  const doc={id:crypto.randomUUID(),created:Date.now(),lines:[],interrupted:true};
  const s=live={doc,start:current.start,tracks:new Map(),names:new Map(),sequence:0};
  records.set(doc.id,doc);
  selected=doc;
  error('');
  render();
  s.timeout=setTimeout(()=>complete(s,t('本地转写启动超时。')),20000);
  try {
    s.ctx=new AudioContext({sampleRate:16000,sinkId:{type:'none'}});
    await s.ctx.resume();
    if (live!==s) return;
    await s.ctx.audioWorklet.addModule('/command-mic.js');
    const res=await fetch('/api/state',{headers:{'X-AgentMeet':'local'}});
    const {room}=await res.json();
    if (live!==s) return;
    const ws=s.ws=new WebSocket('ws://'+location.host+'/minutes?room='+encodeURIComponent(room));
    ws.onclose=()=>complete(s,t('本地转写已断开，已保留识别完成的文字。'));
    ws.onmessage=({data})=>{
      if (live!==s) return;
      const msg=JSON.parse(data);
      if (msg.type==='ready') {
        clearTimeout(s.timeout);
        s.ready=true;
        render();
        syncSafe();
      } else if (msg.type==='line') append(s,msg);
      else if (msg.type==='done') complete(s);
      else if (msg.type==='error') complete(s,msg.message);
    };
  } catch { complete(s,t('无法启动本地转写，请检查语音服务。')); }
}

function syncSafe() {
  try { syncTracks(); }
  catch { if (live) complete(live,t('记录音轨不可用，已停止记录。')); }
}

export const meetingNotes={
  processing:()=>!!live?.ending || refining,
  recent() {
    if (!live?.ready || live.ending || current?.start!==live.start) return [];
    const result=[];
    let left=90;
    for (const {name,text} of live.doc.lines.slice(-3).reverse()) {
      const chars=Array.from(text.trim());
      if (!chars.length) continue;
      const excerpt=chars.length<=left?chars.join(''):'…'+chars.slice(1-left).join('');
      result.unshift({name,text:excerpt});
      left-=Math.min(left,chars.length);
      if (left<5) break;
    }
    return result;
  },
  sync(mixer,seats,policy,start,command) {
    const begin=!current && requested;
    current={mixer,seats,policy,start,command};
    if (begin) startRecording();
    controls();
    syncSafe();
  },
  end() {
    current=null;
    requested=false;
    finish();
    controls();
  }
};
document.addEventListener('visibilitychange',syncSafe);
record.onchange=()=>{
  requested=record.checked;
  if (current && requested) startRecording();
  else if (!requested) finish();
  controls();
};
$('notesShow').onclick=()=>{
  const opening=$('notesPanel').hidden;
  show(opening);
  if (opening) {
    if (!live) {load(); render();}
    else latest();
  }
};
$('notesHide').onclick=()=>show(false);
$('notesLatest').onclick=latest;
$('notesHistory').onchange=e=>{selected=records.get(e.target.value);error('');render();};
$('notesDelete').onclick=()=>{
  if (live || refining || !selected || !confirm(t('从当前浏览器删除这份纪要和发言原文？'))) return;
  try { localStorage.removeItem(prefix+selected.id); }
  catch { return error(t('无法删除本地记录。')); }
  records.delete(selected.id);
  selected=null;
  error('');
  render();
};
for (const [key,id] of Object.entries(fields)) $(id).oninput=()=>{
  if (!selected || live || refining) return;
  selected[key]=$(id).value;
  selected.source='edited';
  persist(selected);
  $('notesStatus').textContent=t('已编辑 · 修改自动保存。');
};

$('notesExport').onclick=()=>{
  const doc=selected;
  if (!doc?.lines.length) return;
  const notes=live?draft(doc.lines):doc;
  const markdown=['# '+productName+' · '+t('会议记录'),date(doc),t('## 讨论要点'),notes.summary || t('待补充'),
    t('## 决定'),notes.decisions || t('暂无明确决定'),t('## 待办'),notes.tasks || t('暂无明确待办'),
    t('## 发言原文'),...doc.lines.map(lineText)].join('\n\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([markdown],{type:'text/markdown;charset=utf-8'}));
  a.download=productName+' - '+date(doc).replace(/\D+/g,'-')+'.md';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
};

$('notesRefine').onclick=async()=>{
  const doc=selected;
  if (!doc || current || live || refining || !confirm(t('将这份发言原文发送给已绑定的 Codex 整理？可能消耗账号额度，成功后将替换三栏纪要，原文会保留。'))) return;
  refining=true;
  controls();
  error('');
  try {
    const response=await fetch('/api/minutes/refine',{method:'POST',
      headers:{'Content-Type':'application/json','X-AgentMeet':'local'},
      body:JSON.stringify({sendToCodex:true,...languageFields,lines:doc.lines.map(lineText)})});
    const result=await response.json();
    if (!response.ok) throw Error(result.error || t('整理未完成。'));
    Object.assign(doc,result,{source:'codex'});
    persist(doc);
  } catch (err) { error(err.message); }
  finally { refining=false;render(); }
};
load();
controls();
