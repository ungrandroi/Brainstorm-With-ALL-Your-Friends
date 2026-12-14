import {t} from './i18n.js';
import {backgroundPaused} from './mixer.js';

// Gemini gets a normal mix-minus destination. Its own audio only enters via stream.
export class GeminiLine {
  constructor(context,failed,progress) {
    this.failed=failed;
    this.progress=progress;
    this.context=context;
    this.output=this.context.createMediaStreamDestination();
    this.stream=this.output.stream;
  }

  async open() {
    const ctx=this.context;
    const [res]=await Promise.all([fetch('/api/state',{headers:{'X-AgentMeet':'local'}}),
      ctx.resume(),ctx.audioWorklet.addModule('/gemini-mic.js'),
      ctx.audioWorklet.addModule('/gemini-playback.js')]);
    if (!res.ok) throw Error(t('无法读取会议状态。'));
    const {room}=await res.json();
    if (this.closed) return;
    if (ctx.sampleRate!==48000) throw Error(t('无法启动 Gemini 语音采样。'));
    this.sink=new AudioWorkletNode(ctx,'gemini-mic',{channelCount:1,channelCountMode:'explicit'});
    this.sink.connect(ctx.destination); // silent processing clock
    this.playback=new AudioWorkletNode(ctx,'gemini-playback',{
      numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1]
    });
    this.playback.connect(this.output);
    await new Promise((resolve,reject)=>{
      const ws=this.ws=new WebSocket('ws://'+location.host+'/gemini-voice?room='+encodeURIComponent(room));
      ws.binaryType='arraybuffer';
      this.cancel=()=>reject(Error(t('已取消 Gemini 邀请。')));
      const fail=(message,retryable=false)=>{
        if (this.closed) return;
        if (this.ready) this.failed(message,retryable);
        else reject(Error(message));
      };
      this.timeout=setTimeout(()=>fail(t('Gemini 接听超时，请检查 Google 登录及语音权限。')),60000);
      this.playback.onprocessorerror=()=>fail(t('Gemini 回传播放已中断。'));
      this.playback.port.onmessage=({data})=>{
        if (data.error) return fail(t(data.error));
        this.playbackStats=data;
      };
      this.sink.onprocessorerror=()=>fail(t('Gemini 音频处理已中断。'));
      this.sink.port.onmessage=({data})=>{
        if (!this.ready || this.closed || backgroundPaused() ||
            ws.readyState!==WebSocket.OPEN || ws.bufferedAmount>=3840) return;
        // The bridge expects 320 mono PCM16 samples per 20 ms packet.
        if (!(data instanceof ArrayBuffer) || data.byteLength!==640)
          return fail(t('Gemini 麦克风音频格式异常，请刷新会议页面。'));
        ws.send(data);
      };
      ws.onopen=()=>ws.send('join');
      ws.onclose=()=>fail(this.ready?t('Gemini 的本地语音连接已断开。'):
        t('Gemini 本地连接已关闭，请检查是否有另一场通话还在进行。'),true);
      ws.onmessage=({data})=>{
        if (this.closed) return;
        try {
          if (typeof data!=='string') {
            if (this.ready) this.play(data);
            return;
          }
          const msg=JSON.parse(data);
          if (msg.type==='error') {
            // The server may still be serving an existing call during an update.
            // All outgoing packets were validated above, so its old ambiguous
            // error after ready means the input closed, not a bad packet.
            if (msg.retryable===undefined && this.ready &&
                [t('Gemini 送话帧无效。'),t('Gemini Live 通话已结束，请重新邀请。')].includes(t(msg.message)))
              return fail(t('Gemini Live 已停止收听。'),true);
            return fail(t(msg.message),msg.retryable===true);
          }
          if (msg.type==='progress') this.progress(t(msg.message));
          if (msg.type==='ready' && !this.ready) {
            this.ready=true;
            clearTimeout(this.timeout);
            resolve();
          }
        } catch { fail(t('无法播放 Gemini 语音，请重新邀请。')); }
      };
    });
  }

  play(data) {
    if (!(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength%2 || data.byteLength>96000)
      throw Error(t('Gemini 回传帧无效'));
    this.playback.port.postMessage(data,[data]);
  }

  interrupt() {
    if (!this.closed) this.playback?.port.postMessage('interrupt');
  }

  pause() {
    if (this.ready && this.ws.readyState===WebSocket.OPEN) this.ws.send('pause');
  }

  close() {
    if (this.closed) return;
    this.closed=true;
    clearTimeout(this.timeout);
    this.cancel?.();
    if (this.sink) {
      this.sink.port.postMessage('stop');
      this.sink.port.close();
      this.sink.disconnect();
    }
    if (this.playback) {
      this.playback.port.postMessage('stop');
      this.playback.port.close();
      this.playback.disconnect();
    }
    this.stream.getTracks().forEach(t=>t.stop());
    if (this.ws?.readyState===WebSocket.OPEN) this.ws.send('stop');
    this.ws?.close();
  }
}
