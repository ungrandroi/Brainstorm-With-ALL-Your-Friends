import {t} from './i18n.js';
// One short local command window. No mixed meeting audio enters this graph.
const $=id=>document.getElementById(id);
let active=null;
export const listening=()=>!!active;

export function cancelCommand(message='') {
  if (!active) return;
  const session=active;
  active=null;
  clearTimeout(session.timer);
  session.track?.stop();
  session.node?.disconnect();
  session.source?.disconnect();
  session.ctx?.close().catch(()=>{});
  session.socket?.close();
  $('commandBox').close();
  session.finish(message);
}

export async function confirmLeave(track,seat,finish,execute) {
  if (active || document.hidden || !track || track.readyState!=='live') return;
  const session=active={finish};
  const current=()=>active===session;
  const prompt=text=>$('commandPrompt').textContent=text;
  const limit=ms=>{
    clearTimeout(session.timer);
    session.timer=setTimeout(()=>cancelCommand(t('语音指令已超时，未执行操作。')),ms);
  };
  const commit=()=>{
    if (!current() || document.hidden) return;
    cancelCommand();
    execute(seat);
  };
  $('commandConfirm').onclick=commit;
  $('commandBox').showModal();
  $('commandStop').onclick=()=>cancelCommand();
  $('commandBox').oncancel=e=>{e.preventDefault();cancelCommand();};
  prompt(t('要移出 ')+seat.name+t(' 吗？正在准备本机语音确认…'));
  limit(12000);
  try {
    session.track=track.clone();
    session.track.enabled=false;
    const ctx=session.ctx=new AudioContext({sampleRate:16000,sinkId:{type:'none'}});
    await ctx.resume();
    if (!current()) return;
    await ctx.audioWorklet.addModule('/command-mic.js');
    if (!current()) return;
    const res=await fetch('/api/state',{headers:{'X-AgentMeet':'local'}});
    if (!res.ok) throw Error();
    const {room}=await res.json();
    if (!current()) return;
    const source=session.source=ctx.createMediaStreamSource(new MediaStream([session.track]));
    const node=session.node=new AudioWorkletNode(ctx,'meeting-mic',{channelCount:1,channelCountMode:'explicit'});
    const socket=session.socket=new WebSocket('ws://'+location.host+'/commands?room='+encodeURIComponent(room));
    socket.onclose=()=>{
      if (current()) cancelCommand(t('本地语音控制已断开，请稍后重试。'));
    };
    node.onprocessorerror=()=>{if (current()) cancelCommand(t('语音采集失败。'));};
    node.port.onmessage=({data})=>{
      if (!current() || socket.readyState!==WebSocket.OPEN) return;
      if (socket.bufferedAmount>32000) return cancelCommand(t('本地识别延迟过高，请重试。'));
      socket.send(data);
    };
    socket.onmessage=({data})=>{
      if (!current()) return;
      const msg=JSON.parse(data);
      if (msg.type==='error') return cancelCommand(t(msg.message));
      if (msg.type==='ready') {
        session.track.enabled=true;
        source.connect(node).connect(ctx.destination);
        prompt(t('要移出 ')+seat.name+t(' 吗？请在 8 秒内说「确认退出」或「取消」。'));
        limit(8000);
        return;
      }
      if (msg.type==='cancel') return cancelCommand(t('已取消语音指令。'));
      if (msg.type==='confirm') commit();
    };
  } catch {
    if (current()) cancelCommand(t('无法启动本机语音识别，请检查音频设备和本地服务。'));
  }
}
