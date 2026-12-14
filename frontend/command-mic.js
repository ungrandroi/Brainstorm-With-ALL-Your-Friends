// Convert the device clock (including 44.1 and 48 kHz) to 32 ms PCM16 frames.
class MeetingMic extends AudioWorkletProcessor {
  constructor(){
    super();
    this.phase=0; this.sum=0; this.n=0;
    this.frame=new Int16Array(512); this.pos=0;
  }
  process(inputs){
    const samples=inputs[0][0];
    if(!samples)return true;
    for(const x of samples){
      this.phase+=16000;
      this.sum+=x; this.n++;
      if(this.phase>=sampleRate){
        this.phase-=sampleRate;
        this.frame[this.pos++]=Math.max(-1,Math.min(1,this.sum/this.n))*32767;
        this.sum=0; this.n=0;
        if(this.pos===512){
          this.port.postMessage(this.frame.buffer,[this.frame.buffer]);
          this.frame=new Int16Array(512); this.pos=0;
        }
      }
    }
    return true;
  }
}
registerProcessor('meeting-mic',MeetingMic);
