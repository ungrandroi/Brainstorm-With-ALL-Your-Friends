import {t, languageFields} from './i18n.js';
import {ReceiveBuffer} from './audio-quality.js';
// The CLI signs the WebRTC session. Only the mixer can feed its outbound track.
export class CodexLine {
  constructor(context,disconnected) {
    this.disconnected=disconnected;
    this.context=context;
    this.sink=this.context.createMediaStreamDestination();
    this.track=this.sink.stream.getAudioTracks()[0];
    this.track.enabled=false;
    this.stream=new MediaStream();
  }

  async open(briefing) {
    await this.context.resume();
    if (this.closed) return;
    const res=await fetch('/api/state',{headers:{'X-AgentMeet':'local'}});
    if (!res.ok) throw Error(t('无法读取会议账号。'));
    const state=await res.json();
    if (this.closed) return;
    const account=state.agents.codex;
    if (!account.saved) throw Error(t('请先在「账号设置」里绑定 Codex。'));
    if (account.busy || account.joined) throw Error(t('Codex 正在使用中，请稍后重试。'));

    const pc=this.pc=new RTCPeerConnection();
    pc.addTrack(this.track,this.sink.stream);
    const channel=this.channel=pc.createDataChannel('oai-events');
    const offer=await pc.createOffer();
    if (this.closed) return;
    await pc.setLocalDescription(offer);
    if (this.closed) return;

    await new Promise((resolve,reject)=>{
      this.cancel=()=>reject(Error(t('已取消邀请。')));
      const ws=this.ws=new WebSocket('ws://'+location.host+'/codex-voice?room='+state.room);
      let failed=false;
      const fail=message=>{
        if (this.closed || failed) return;
        failed=true;
        clearTimeout(this.disconnectTimer);
        this.track.enabled=false;
        if (this.ready) this.disconnected(message);
        else reject(Error(message));
      };
      const updateTracks=()=>{
        const connected=pc.connectionState==='connected' && !this.hold && !failed && !this.closed;
        this.track.enabled=this.ready && connected;
        for(const track of this.stream.getTracks()) track.enabled=connected;
      };
      const check=()=>{
        if (failed || this.closed || this.ready || this.hold || pc.connectionState!=='connected' ||
            !this.stream.getAudioTracks().some(track=>track.readyState==='live')) return;
        clearTimeout(this.timeout);
        this.track.enabled=this.ready=true;
        resolve();
      };
      this.timeout=setTimeout(()=>fail(pc.remoteDescription?
        t('Codex 已应答，但 WebRTC 音频连接超时。请检查网络是否允许实时通话。'):
        t('等待 Codex 语音服务应答超时。')),35000);
      pc.ontrack=({track,receiver})=>{
        if (track.kind!=='audio' || this.closed) return;
        this.bufferControl?.close();
        if (receiver) this.bufferControl=new ReceiveBuffer(receiver);
        this.stream.addTrack(track);
        track.onended=()=>fail(t('Codex 音轨已结束。'));
        // Prime Chrome’s WebRTC receiver without playing through the default device.
        this.player=new Audio();
        this.player.muted=true;
        this.player.srcObject=this.stream;
        this.player.play().catch(()=>{});
        check();
      };
      pc.onconnectionstatechange=()=>{
        if(this.closed || failed)return;
        if (['failed','closed'].includes(pc.connectionState))
          return fail(t('Codex 的 WebRTC 音频连接中断，请检查网络后重新邀请。'));
        // A temporary ICE interruption is not a new invitation. Silence both
        // directions until this exact peer recovers, with a bounded deadline.
        if (pc.connectionState==='disconnected' && !this.disconnectTimer) {
          this.disconnectTimer=setTimeout(()=>{
            if(pc.connectionState!=='connected')fail(t('Codex 音频中断超过 3 秒，请重新邀请。'));
          },3000);
        } else if(pc.connectionState==='connected') {
          clearTimeout(this.disconnectTimer);
          this.disconnectTimer=null;
        }
        updateTracks();
        check();
      };
      channel.onmessage=({data})=>{
        try {
          const event=JSON.parse(data);
          if (event.type==='response.created') this.response=event.response?.id;
          if (event.type==='response.done' && event.response?.id===this.response) this.response=null;
          if (event.type==='error' && this.cancelId && event.error?.event_id===this.cancelId) return;
          if (event.type==='error') fail(t('Codex 语音服务报告会话错误，已停止转发。'));
        } catch {}
      };
      ws.onopen=()=>ws.send(JSON.stringify({type:'join',sdp:offer.sdp,briefing,...languageFields}));
      ws.onclose=()=>fail(t('Codex 本地连接已关闭，请检查其他会议窗口。'));
      ws.onmessage=async ({data})=>{
        if (this.closed) return;
        try {
          const msg=JSON.parse(data);
          if (msg.type==='error') return fail(t(msg.message));
          if (msg.type==='answer') await pc.setRemoteDescription({type:'answer',sdp:msg.sdp});
          if (msg.type==='hold' || msg.type==='resume') {
            this.hold=msg.type==='hold';
            updateTracks();
            check();
          }
        } catch { fail(t('Codex 的 WebRTC 音频协商失败。')); }
      };
    });
  }

  interrupt() {
    if (!this.response || this.channel?.readyState!=='open' || this.closed) return;
    this.cancelId='floor-'+crypto.randomUUID();
    try {
      this.channel.send(JSON.stringify({type:'response.cancel',response_id:this.response,event_id:this.cancelId}));
      this.response=null;
    } catch {} // Audio arbitration is local even when the control channel closes.
  }

  close() {
    if (this.closed) return;
    this.closed=true;
    clearTimeout(this.timeout);
    clearTimeout(this.disconnectTimer);
    this.cancel?.();
    this.track.stop();
    this.stream.getTracks().forEach(t=>t.stop());
    if (this.player) this.player.srcObject=null;
    this.pc?.close();
    this.ws?.close();
    this.bufferControl?.close();
  }
}
