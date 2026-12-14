// PCM16 mono at 24 kHz from Gemini. One continuous timeline on the 48 kHz
// render clock, including interpolation across WebSocket message boundaries.
class GeminiPlayback extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring=new Int16Array(24000*15);
    this.clock=this.gaps=this.reportAt=this.stable=0;
    this.target=100;
    this.reset();
    this.port.onmessage=({data})=>{
      if (data==='stop') { this.closed=true;this.reset(); }
      else if (data==='interrupt') this.reset();
      else if (data?.type==='pressure') this.boost=data.boost;
      else if (!this.closed) this.enqueue(new Int16Array(data));
    };
  }
  reset() {
    this.head=this.size=this.age=this.ramp=0;
    this.started=false;
    this.half=false;
    this.emptySince=null;
    this.previous=0;
  }
  enqueue(samples) {
    if (!samples.length) return;
    const cap=this.ring.length;
    if (samples.length>cap-this.size) {
      this.reset();
      this.closed=true;
      this.port.postMessage({error:'Gemini 回传音频积压超过 15 秒，请重新邀请。'});
      return;
    }
    if (this.emptySince!==null) {
      // Silence between answers is normal. Count only brief refills. This
      // describes local buffer behaviour, not a confirmed network loss.
      if (this.clock-this.emptySince<12000) {
        this.gaps++;
        this.target=Math.min(160,this.target+20);
        this.stable=0;
      }
      this.emptySince=null;
    }
    const write=(this.head+this.size)%cap;
    const part=Math.min(samples.length,cap-write);
    this.ring.set(samples.subarray(0,part),write);
    if (part<samples.length) this.ring.set(samples.subarray(part));
    this.size+=samples.length;
  }
  process(inputs,outputs) {
    if (this.closed) return false;
    const out=outputs[0][0];
    for (let i=0;i<out.length;i++,this.clock++) {
      if (!this.size) {
        if (this.started) {
          this.reset();
          this.emptySince=this.clock;
        }
        continue;
      }
      if (!this.started) {
        if (this.age++<this.startTarget()*48) continue;
        this.started=true;
      }
      const value=this.ring[this.head]/32768;
      const sample=this.half?value:(value+this.previous)*.5;
      // Fade the edges, not each packet. The last 3 ms only fade when
      // the queue actually approaches empty.
      const left=this.size*2-Number(this.half);
      this.ramp=Math.min(144,this.ramp+1,left);
      out[i]=sample*this.ramp/144;
      if (this.half) {
        this.previous=value;
        if (++this.head===this.ring.length) this.head=0;
        this.size--;
      }
      this.half=!this.half;
      if (++this.stable>=480000) {
        this.stable=0;
        this.target=Math.max(100,this.target-10);
      }
    }
    if (this.clock>=this.reportAt) {
      this.reportAt=this.clock+48000;
      this.port.postMessage({target:this.startTarget(),buffer:Math.round(this.size/24),gaps:this.gaps});
    }
    return true;
  }
  startTarget() {
    return Math.min(160,this.target+(this.boost?20:0));
  }
}
registerProcessor('gemini-playback',GeminiPlayback);
