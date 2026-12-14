// Mono mix from the conference, never a second capture of the host microphone.
class GeminiMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage=({data})=>{ if (data==='stop') this.closed=true; };
    this.packet=new Int16Array(320);
    this.index=0;
    this.sum=this.count=0;
  }
  process(inputs,outputs) {
    if (this.closed) return false;
    const mix=inputs[0][0];
    for (let i=0;i<outputs[0][0].length;i++) {
      this.sum+=mix?.[i] || 0;
      if (++this.count<3) continue;
      this.packet[this.index++]=32767*Math.min(1,Math.max(-1,this.sum/3));
      this.sum=this.count=0;
      if (this.index===320) {
        this.port.postMessage(this.packet.buffer,[this.packet.buffer]);
        this.packet=new Int16Array(320);
        this.index=0;
      }
    }
    return true;
  }
}
registerProcessor('gemini-mic',GeminiMic);
