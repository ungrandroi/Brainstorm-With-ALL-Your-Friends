import {t} from './i18n.js';
import {ReceiveBuffer} from './audio-quality.js';
// ChatGPT web can mix several render clocks. Start with extra headroom
// before its first reply rather than waiting for several concealment events.
const chatPlayback={initial:160,min:100,max:240};
// Browser-to-browser audio. The local server relays only the offer/answer
// and controls the lifetime of the dedicated Chrome window.
async function connect(key,roomAction,signal) {
  const res=await fetch('/api/state',{headers:{'X-AgentMeet':'local'},signal});
  if (!res.ok) throw Error(t('无法读取会议状态。'));
  const {room}=await res.json();
  signal.throwIfAborted();
  const ws=new WebSocket('ws://'+location.host+'/web-voice/'+key+'?room='+encodeURIComponent(room));
  signal.addEventListener('abort',()=>ws.close(),{once:true});
  ws.onopen=()=>ws.send(JSON.stringify(roomAction));
  return ws;
}

export async function loginWeb(key,signal,progress) {
  const ws=await connect(key,{type:'login'},signal);
  return new Promise((resolve,reject)=>{
    ws.onmessage=({data})=>{
      const event=JSON.parse(data);
      if (event.type==='progress') progress(t(event.message));
      if (event.type==='closed') resolve();
      if (event.type==='error') reject(Error(t(event.message)));
    };
    ws.onclose=()=>signal.aborted?resolve():reject(Error(t('专用窗口不可用，请确认没有另一个专用窗口正在使用。')));
  });
}

export class BrowserLine {
  constructor(context,key,name,failed,progress) {
    this.key=key;
    this.name=name;
    this.failed=failed;
    this.progress=progress;
    this.controller=new AbortController();
    this.context=context;
    this.sink=this.context.createMediaStreamDestination();
    this.track=this.sink.stream.getAudioTracks()[0];
    this.track.enabled=false;
    this.stream=new MediaStream();
  }

  async open() {
    const signal=this.controller.signal;
    const pc=this.pc=new RTCPeerConnection({iceServers:[]});
    pc.addTrack(this.track,this.sink.stream);
    pc.ontrack=({track,receiver})=>{
      if (this.closed || track.kind!=='audio') return;
      this.bufferControl?.close();
      if (receiver) this.bufferControl=new ReceiveBuffer(receiver,this.key==='codex'?chatPlayback:undefined);
      this.stream.addTrack(track);
      this.player=new Audio();
      this.player.muted=true;
      this.player.srcObject=this.stream;
      this.player.play().catch(()=>{});
    };
    await this.context.resume();
    await pc.setLocalDescription(await pc.createOffer());
    if (pc.iceGatheringState!=='complete') await new Promise(resolve=>{
      pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')resolve();};
      setTimeout(resolve,3000);
    });
    signal.throwIfAborted();
    const ws=this.ws=await connect(this.key,{type:'join',sdp:pc.localDescription.sdp},signal);
    await new Promise((resolve,reject)=>{
      const fail=message=>{
        if(this.closed)return;
        this.track.enabled=false;
        if(this.ready)this.failed(message);
        else reject(Error(message));
      };
      const check=()=>{
        if (this.closed || this.ready || !this.answered || pc.connectionState!=='connected' ||
            !this.stream.active) return;
        this.ready=this.track.enabled=true;
        clearTimeout(this.timer);
        resolve();
      };
      this.cancel=()=>reject(Error(t('已取消 ')+this.name+t(' 邀请。')));
      this.timer=setTimeout(()=>fail(this.name+t(' 未接通，请检查专用窗口和网页语音权限。')),125000);
      pc.onconnectionstatechange=()=>{
        if (['closed','failed','disconnected'].includes(pc.connectionState)) return fail(this.name+t(' 本地音频已断开。'));
        check();
      };
      ws.onclose=()=>fail(this.ready?this.name+t(' 专用窗口已断开。'):this.name+t(' 专用窗口不可用，请关闭登录窗口后重试。'));
      ws.onmessage=async ({data})=>{
        if (this.closed) return;
        try {
          const msg=JSON.parse(data);
          if (msg.type==='error') return fail(t(msg.message));
          if (msg.type==='closed') return fail(this.name+t(' 通话已结束。'));
          if (msg.type==='returnStats') this.returnStats={changes:msg.changes,players:msg.players,
            graphs:msg.graphs,streams:msg.streams,switches:msg.switches,direct:msg.direct,
            playerTicks:msg.playerTicks,graphTicks:msg.graphTicks,clockMs:msg.clockMs,inputs:msg.inputs};
          if (msg.type==='progress') this.progress(t(msg.message));
          if (msg.type==='answer') await pc.setRemoteDescription({type:'answer',sdp:msg.sdp});
          if (msg.type==='ready') this.answered=true;
          check();
        } catch { fail(this.name+t(' 语音协商失败，请重试。')); }
      };
    });
  }

  close() {
    if (this.closed) return;
    this.closed=true;
    clearTimeout(this.timer);
    this.track.enabled=false;
    this.cancel?.();
    this.controller.abort();
    this.pc?.close();
    this.track.stop();
    this.stream.getTracks().forEach(t=>t.stop());
    if (this.player) this.player.srcObject=null;
    this.bufferControl?.close();
  }
}
