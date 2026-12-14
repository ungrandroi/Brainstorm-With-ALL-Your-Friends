import {t} from './i18n.js';
// Compare audio time with elapsed time. A late UI timer by itself does not
// mean audio fell behind. Ignore suspend/sleep and use hysteresis on recovery.
export class RenderHealth {
  slow=0;
  good=0;
  overloaded=false;
  sample(now,host,digital=host) {
    const prev=this.prev;
    this.prev={now,host,digital};
    if (!prev || now-prev.now<500 || now-prev.now>5000 ||
        host<prev.host || digital<prev.digital) {
      this.slow=this.good=0;
      this.speed=undefined;
      return;
    }
    this.speed=Math.min(host-prev.host,digital-prev.digital)*1000/(now-prev.now);
    this.slow=this.speed<.95?this.slow+1:0;
    this.good=this.speed>=.98?this.good+1:0;
    if (this.speed<.85 || this.slow>=2) this.overloaded=true;
    if (this.good>=4) this.overloaded=false;
  }
}

// Receiver counters only. No audio, transcripts or provider identifiers.
export class ReceiveBuffer {
  constructor(receiver,{initial=80,min=60,max=160}={}) {
    this.receiver=receiver;
    this.min=min;
    this.max=max;
    this.initial=initial;
    this.adjustable='jitterBufferTarget' in receiver;
    this.setTarget(initial);
    this.stable=0;
    this.metrics={target:this.target};
    if (receiver.getStats) this.timer=setInterval(()=>this.poll(),2000);
  }
  setTarget(ms) {
    if (!this.adjustable || this.target===ms) return;
    try {
      this.receiver.jitterBufferTarget=ms;
      this.target=ms;
    } catch {
      this.adjustable=false;
      this.target=undefined;
    }
  }
  async poll() {
    if (this.pending || this.closed) return;
    this.pending=true;
    try {
      const report=await this.receiver.getStats();
      if (this.closed) return;
      for (const row of report.values()) {
        if (row.type==='inbound-rtp' && row.kind==='audio') {
          this.observe(row);
          break;
        }
      }
    } catch {} // Optional statistics must not disconnect a live call.
    finally { this.pending=false; }
  }
  observe(row) {
    const prev=this.last;
    this.last=row;
    if (!prev || row.id!==prev.id) { this.stable=0; return; }
    const delta=key=>Math.max(0,row[key]-prev[key]);
    const emitted=delta('jitterBufferEmittedCount');
    const delay=emitted?1000*delta('jitterBufferDelay')/emitted:NaN;
    const lost=delta('packetsLost');
    const total=delta('totalSamplesReceived');
    const concealed=delta('concealedSamples');
    const silent=delta('silentConcealedSamples') || 0;
    const repair=total>0?Math.max(0,concealed-silent)/total:NaN;
    const jitter=1000*row.jitter;
    if (this.adjustable && total>0 && Number.isFinite(repair)) {
      // Increase quickly for non-silent concealment. Back off slowly only
      // during clean active playout, never merely because a call went idle.
      const {overloaded,priority}=this;
      const backlog=delay>this.target+50;
      const jitterRisk=jitter>25 && (lost>=2 || jitter*3>this.target);
      // A slow clock with a growing queue needs less work, not more delay.
      // Give the active speaker a small margin before the first dropout.
      if (overloaded && backlog) {
        this.setTarget(Math.max(this.min,this.target-10));
        this.stable=0;
      } else if (repair>.005 || jitterRisk || (overloaded && priority &&
          (repair>0 || jitter>10) && this.target<this.initial+20)) {
        const step=overloaded?(priority?20:10):20;
        this.setTarget(Math.min(this.max,this.target+step));
        this.stable=0;
      } else if (!overloaded && repair===0 && lost===0 && jitter<15 && delta('totalAudioEnergy')>0) {
        if (++this.stable>=10) {
          this.setTarget(Math.max(this.min,this.target-10));
          this.stable=0;
        }
      } else this.stable=0;
    }
    this.metrics={target:this.target,delay,lost,jitter,repair};
  }
  close() {
    this.closed=true;
    clearInterval(this.timer);
    this.last=null;
  }
}

export function qualityText(leg) {
  const rtc=leg?.bufferControl?.metrics, pcm=leg?.playbackStats;
  const load=leg?.renderHealth;
  const status=Number.isFinite(load?.speed)?t(' · 渲染 ')+Math.round(load.speed*100)+'%'+
    (load.overloaded?(leg.renderPriority?t(' · 发言优先'):t(' · 高负载')):''):'';
  if (pcm) return t('待播 ')+pcm.buffer+t(' ms · 起播目标 ')+pcm.target+t(' ms · 短时补缓冲 ')+pcm.gaps+t(' 次')+status;
  if (!rtc) return leg?.pc?t('等待接收统计'):t('本地音频线路');
  const fields=[];
  const route=leg.returnStats;
  if (route && Number.isSafeInteger(route.switches)) {
    fields.push(route.direct?t('音轨直传'):t('本地混音'),t('回传更新 ')+route.switches+t(' 次'));
  }
  if (Number.isFinite(rtc.delay)) fields.push(t('实际缓冲 ')+Math.round(rtc.delay)+' ms');
  if (rtc.target!==undefined) fields.push(t('目标 ')+rtc.target+' ms');
  if (Number.isFinite(rtc.jitter)) fields.push(t('抖动 ')+Math.round(rtc.jitter)+' ms');
  if (Number.isFinite(rtc.lost)) fields.push(t('丢包 ')+rtc.lost);
  if (Number.isFinite(rtc.repair)) fields.push(t('非静音补偿 ')+(rtc.repair*100).toFixed(1)+'%');
  return (fields.join(' · ') || t('浏览器自动缓冲'))+status;
}
