// One render clock for all participants. No UI timer participates in arbitration.
const frames = seconds => Math.round(sampleRate * seconds);
const releaseAfter = frames(1.5), preRoll = frames(.065);
const confirmHost=frames(.045), fadeHost=frames(.012);

// A private prefix for the other assistants. The caller and minutes consume
// the undelayed clean output. Keep the start of the sentence during the prefix.
class Relay {
  constructor() {
    this.buffer=new Float32Array(frames(1.6));
    this.reset();
  }
  reset() {
    this.head=this.size=0;
  }
  write(x,n) {
    // Bound the delay even if repeated short pauses add extra pre-roll.
    n=Math.min(n,this.buffer.length-this.size);
    let pos=(this.head+this.size)%this.buffer.length;
    for (let i=0;i<n;i++) {
      this.buffer[pos]=x?x[i]:0;
      if (++pos===this.buffer.length) pos=0;
    }
    this.size+=n;
  }
  read(out) {
    const n=Math.min(out.length,this.size);
    for (let i=0;i<n;i++) {
      out[i]=this.buffer[this.head];
      if (++this.head===this.buffer.length) this.head=0;
    }
    this.size-=n;
  }
  start(label) {
    this.reset();
    if (label) {
      this.write(label,label.length);
      this.write(null,frames(.045));
    }
  }
}

class Lane {
  constructor() {
    this.pcm = new Float32Array(frames(30));
    this.breaks=[];
    this.reset();
  }
  reset(blocked=false) {
    this.read=this.size=this.attack=this.quiet=0;
    this.breaks.length=0;
    this.queued=this.full=false;
    this.blocked=blocked;
  }
  push(x, n, voice) {
    // Waiting speech can finish before it is played. Skip excess silence,
    // but keep the next comment as a separate turn in the same bounded ring.
    const followUp=this.queued && this.quiet>=releaseAfter;
    if (followUp && !voice) return;
    this.quiet=voice ? 0 : this.quiet+n;
    if (this.blocked) {
      if (this.quiet>=frames(.28)) this.reset();
      return;
    }
    if (this.full) return;
    this.attack=voice ? this.attack+n : 0;
    const cap=this.pcm.length;
    if (!this.queued && this.size>=preRoll) {
      this.read=(this.read+n)%cap;
      this.size-=n;
    }
    if (this.size+n>cap) {
      this.full=true;
      return;
    }
    const write=(this.read+this.size)%cap;
    if (followUp) this.breaks.push(write);
    const part=Math.min(n,cap-write);
    if (x && part===n) this.pcm.set(x,write);
    else if (!x) {
      this.pcm.fill(0,write,write+part);
      if (part<n) this.pcm.fill(0,0,n-part);
    } else {
      this.pcm.set(x.subarray(0,part),write);
      this.pcm.set(x.subarray(part));
    }
    this.size+=n;
  }
  play(out) {
    const untilBreak=this.breaks.length
      ? (this.breaks[0]-this.read+this.pcm.length)%this.pcm.length : this.size;
    const count=Math.min(out.length,untilBreak);
    for (let i=0;i<count;i++) {
      out[i]=this.pcm[this.read];
      if (++this.read===this.pcm.length) this.read=0;
    }
    this.size-=count;
    if (this.breaks.length && this.read===this.breaks[0]) {
      this.breaks.shift();
      return true;
    }
    return false;
  }
}

function loud(x, threshold) {
  if (!x?.length) return false;
  let power=0;
  for (let i=0;i<x.length;i++) power+=x[i]*x[i];
  return power > threshold*threshold*x.length;
}

class FloorProcessor extends AudioWorkletProcessor {
  constructor({numberOfInputs}) {
    super();
    this.lanes=Array.from({length:numberOfInputs},(_,i)=>i ? new Lane() : null);
    this.queue=[];
    this.labels=[];
    this.hostFeed=new Relay();
    this.peerFeed=new Relay();
    this.history=new Relay();
    this.clock=this.turn=0;
    this.owner=this.priority=this.hostUntil=this.waitUntil=this.attack=0;
    this.level=1;
    this.hosting=false;
    this.roundEnded=false;
    this.mode='off';
    this.sequence=0;
    this.allowed=[];
    this.clip=new Int16Array(16000*4);
    this.pre=new Float32Array(frames(.14));
    this.pos=0;
    this.port.onmessage=({data})=>this.command(data);
  }
  state() {
    this.port.postMessage({type:'state',owner:this.owner,queue:this.queue.slice(),
      host:this.hosting,priority:this.priority,roundEnded:this.roundEnded});
  }
  endRound() {
    if (this.mode!=='smart' || this.roundEnded) return;
    this.roundEnded=true;
    this.turn++;
    this.waitUntil=this.priority=this.priorityUntil=0;
    this.forget();
    this.peerFeed.reset();
    this.relaying=false;
    const ids=[];
    for (let i=1;i<this.lanes.length;i++) {
      // A remote response can still be generating before its first sample.
      if (this.allowed[i]) ids.push(i);
      const lane=this.lanes[i];
      this.discard(i,!!(lane.blocked || (lane.attack && !lane.quiet)));
    }
    if (ids.length) this.port.postMessage({type:'interrupt',ids});
    this.state();
  }
  discard(i, block=false) {
    if (this.draining===i) this.draining=0;
    if (this.review?.id===i) this.review=null;
    if (this.owner===i) { this.owner=0; this.level=1; this.peerFeed.reset(); }
    if (this.priority===i) this.priority=0;
    const index=this.queue.indexOf(i);
    if (index>=0) this.queue.splice(index,1);
    this.lanes[i].reset(block);
  }
  forget() {
    this.review=null;
    this.spoken=false;
    this.recorded=0;
    this.reference=null;
    this.port.postMessage({type:'forget'});
  }
  remember(out,ended) {
    if (!this.filter) return;
    this.reference??=new Float32Array(frames(6));
    const n=Math.min(out.length,this.reference.length-this.recorded);
    this.reference.set(n===out.length?out:out.subarray(0,n),this.recorded);
    this.recorded+=n;
    if (ended || this.recorded===this.reference.length) {
      if (this.recorded>=frames(.25)) {
        const pcm=this.reference.slice(0,this.recorded);
        this.port.postMessage({type:'reference',pcm},[pcm.buffer]);
      }
      this.recorded=0;
    }
  }
  // Inspect only the first queued utterance. Leave the PCM in the ring until
  // a decision so an accepted contribution still starts at its first syllable.
  waitForReview(id) {
    if (!this.filter || !this.spoken || this.priority===id) return false;
    const lane=this.lanes[id], cap=lane.pcm.length;
    const split=lane.breaks.length>0;
    const size=split?(lane.breaks[0]-lane.read+cap)%cap:lane.size;
    const complete=split || lane.quiet>=frames(.65);
    const voiceEnd=split?size-releaseAfter:size-lane.quiet;
    // Only screen short replies. A longer contribution can play immediately,
    // even if its opening was recognized as agreement.
    if (voiceEnd>frames(4)) return false;
    let r=this.review;
    if (!r || r.id!==id) {
      r=this.review={id,until:this.clock+frames(5)};
      this.port.postMessage({type:'checking',id});
    }
    if (this.clock>=r.until) return false;
    if (r.waiting) return this.clock<r.deadline;
    if (r.reason==='') return false;
    if (r.reason && complete && voiceEnd<=r.checked+frames(.08)) {
      const index=this.queue.indexOf(id);
      if (split) {
        lane.read=lane.breaks.shift();
        lane.size-=size;
        this.queue.splice(index,1);
        this.queue.push(id);
        this.review=null;
      } else this.discard(id);
      this.port.postMessage({type:'filtered',id,reason:r.reason});
      this.state();
      return true;
    }
    // A similar opening may lead to a disagreement or a new detail. Never
    // discard a partial sentence. Recheck the whole contribution at a pause.
    if (!complete && (r.reason || size<frames(2.4))) return true;
    const count=Math.min(size,voiceEnd+frames(.15));
    if (count<frames(.15)) return false;
    const pcm=new Float32Array(count);
    const part=Math.min(cap-lane.read,count);
    pcm.set(lane.pcm.subarray(lane.read,lane.read+part));
    if (part<count) pcm.set(lane.pcm.subarray(0,count-part),part);
    r.checked=voiceEnd;
    r.waiting=true;
    r.token=++this.sequence;
    r.deadline=this.clock+frames(1.5);
    this.port.postMessage({type:'review',token:r.token,pcm},[pcm.buffer]);
    return true;
  }
  command(msg) {
    if (msg.type==='close') {
      this.closed=true;
      this.lanes=[];
      return;
    }
    if (this.closed) return;
    if (msg.type==='pressure') {
      this.pressure=msg.high;
      return;
    }
    if (msg.type==='roster') {
      for (const slot of msg.removed) {
        this.discard(slot);
        this.allowed[slot]=false;
        this.labels[slot]=null;
        if (this.soloVoice===slot) this.soloVoice=0;
      }
      this.turn++;
      this.waitUntil=0;
      this.forget();
      this.port.postMessage({type:'roster',revision:msg.revision});
      this.state();
      return;
    }
    if (msg.type==='verdict') {
      if (this.review?.token===msg.token && this.review.waiting) {
        this.review.waiting=false;
        this.review.reason=msg.reason || '';
      }
      return;
    }
    if (msg.type==='label') {
      if (msg.clear) this.labels[msg.id]=null;
      if (msg.pcm?.length && msg.pcm.length<=frames(1.35)) this.labels[msg.id]=msg.pcm;
      return;
    }
    if (msg.type==='endRound') return this.endRound();
    if (msg.type==='startRound') {
      if (this.roundEnded) {
        this.roundEnded=false;
        this.state();
      }
      return;
    }
    if (msg.type==='target') {
      if (this.mode!=='smart' || msg.turn!==this.turn || this.clock>=this.waitUntil) return;
      if (msg.id>0 && this.allowed[msg.id]) {
        this.priority=msg.id;
        this.priorityUntil=this.clock+frames(4);
      }
      this.waitUntil=0;
      this.state();
      return;
    }
    const reset=this.mode!==msg.mode || msg.reset;
    if (msg.mode!=='smart') this.roundEnded=false;
    const carry=this.mode==='solo' && msg.mode==='smart'?this.soloVoice:0;
    const keepOwner=this.mode==='smart' && msg.mode==='smart' && !msg.shared && !msg.listen;
    if (this.mode==='smart' && msg.mode==='solo' && this.owner) {
      // A queued speaker can be seconds behind live input. Drain that audio
      // instead of cutting straight to the new live position on a departure.
      this.draining=this.owner;
      this.owner=0;
    }
    this.mode=msg.mode;
    this.attributed=this.mode==='smart' && !!msg.shared;
    const filter=this.attributed && !!msg.filter;
    if (reset || filter!==this.filter) this.forget();
    this.filter=filter;
    if (reset) {
      this.peerFeed.reset();
      this.relaying=false;
    }
    this.allowed=msg.allowed;
    this.listen=msg.listen;
    if (this.recognize && !msg.recognize) {
      this.turn++;
      this.waitUntil=this.priority=this.length=0;
      this.clip.fill(0);
      this.pre.fill(0);
    }
    this.recognize=msg.recognize;
    if (reset || !this.listen) {
      this.hostFeed.reset();
      this.history.reset();
      this.hosting=false;
      this.turn++;
      this.waitUntil=this.attack=this.hostUntil=this.priority=0;
      this.pre.fill(0);
      this.length=0;
    }
    for (let i=1;i<this.lanes.length;i++) {
      if ((reset && !this.roundEnded && !(keepOwner && i===this.owner) && i!==this.draining) || !this.allowed[i]) this.discard(i);
    }
    if (msg.mode==='smart' && (this.draining || (carry && this.allowed[carry]))) {
      this.owner=this.draining||carry;
      this.draining=0;
      this.lanes[this.owner].queued=true;
    } else if (this.draining && msg.mode!=='solo') {
      this.discard(this.draining);
    }
    if (msg.mode!=='solo' || !msg.allowed[this.soloVoice]) this.soloVoice=0;
    this.state();
  }
  sample(x) {
    if (this.length===this.clip.length) return;
    this.phase+=16000;
    this.sum+=x;
    this.count++;
    if (this.phase>=sampleRate) {
      this.phase-=sampleRate;
      this.clip[this.length++]=Math.max(-1,Math.min(1,this.sum/this.count))*32767;
      this.sum=this.count=0;
    }
  }
  host(x,n) {
    const voice=loud(x,.012);
    // A click, breath or short echo must not discard the speaker's entire
    // remaining answer. Tolerate small gaps in sustained host speech.
    this.attack=voice ? Math.min(confirmHost,this.attack+n) : Math.max(0,this.attack-2*n);
    if (voice) {
      this.hostUntil=this.clock+frames(.35);
      if (this.hosting && this.queue.length) {
        while (this.queue.length) this.discard(this.queue[0],true);
        this.state();
      }
    }
    if (!this.hosting && this.attack>=confirmHost) {
      this.roundEnded=false;
      if (this.filter) this.forget();
      this.hosting=true;
      if (this.attributed) {
        if (!this.hostFeed.size) this.hostFeed.start(this.labels[0]);
        // Retain the onset that preceded confirmation of host speech.
        while (this.history.size) {
          const count=Math.min(this.history.size,this.history.buffer.length-this.history.head);
          this.hostFeed.write(this.history.buffer.subarray(this.history.head,this.history.head+count),count);
          this.history.head=(this.history.head+count)%this.history.buffer.length;
          this.history.size-=count;
        }
      }
      this.turn++;
      this.priority=this.waitUntil=0;
      const ids=this.queue.slice();
      if (this.owner) ids.push(this.owner);
      if (ids.length) this.port.postMessage({type:'interrupt',ids});
      for (const i of ids) this.discard(i,this.lanes[i].quiet<frames(.28));
      this.phase=this.sum=this.count=this.length=0;
      if (this.recognize) {
        for (let k=0;k<this.pre.length;k++) this.sample(this.pre[(this.pos+k)%this.pre.length]);
      }
      this.state();
    }
    if (this.recognize) {
      for (let j=0;j<n;j++) {
        const value=x ? x[j] : 0;
        this.pre[this.pos]=value;
        if (++this.pos===this.pre.length) this.pos=0;
        if (this.hosting) this.sample(value);
      }
    }
    if (this.hosting && this.clock>=this.hostUntil) {
      this.hosting=false;
      if (this.recognize && this.length>=10400) {
        const pcm=this.clip.slice(0,this.length).buffer;
        this.clip.fill(0);
        this.waitUntil=this.clock+frames(1.3);
        this.port.postMessage({type:'name',pcm,turn:this.turn},[pcm]);
      }
      this.state();
    }
  }
  process(inputs,outputs) {
    if (this.closed) return false;
    const n=outputs[0][0].length;
    this.clock+=n;
    // Outside smart mode only observe the host for commands. Guest audio
    // remains pass-through, without preemption, queueing or recognition delay.
    if (this.listen && (this.mode==='smart' || this.recognize)) this.host(inputs[0][0],n);
    const relay=inputs.length-1;
    const toPeers=outputs.length>relay;
    if (toPeers && this.listen) {
      const x=inputs[0][0],out=outputs[relay][0];
      if (this.attributed) {
        if (this.hosting) this.hostFeed.write(x,n);
        this.hostFeed.read(out);
        this.history.write(x,n);
        if (this.history.size>preRoll) {
          this.history.head=(this.history.head+this.history.size-preRoll)%this.history.buffer.length;
          this.history.size=preRoll;
        }
      } else if (x) out.set(x);
    }
    if (this.mode!=='smart') {
      this.soloVoice=0;
      for (let i=1;i<inputs.length;i++) {
        if (this.allowed[i] && this.draining===i) {
          const lane=this.lanes[i],out=outputs[i-1][0],x=inputs[i][0];
          lane.push(x,n,loud(x,.006));
          lane.play(out);
          if (toPeers) outputs[relay+i][0].set(out);
          if (!lane.size && (lane.full || lane.quiet>=releaseAfter)) this.discard(i);
        } else if (this.allowed[i] && inputs[i][0]) {
          if (this.mode==='solo' && loud(inputs[i][0],.006)) this.soloVoice=i;
          outputs[i-1][0].set(inputs[i][0]);
          if (toPeers) outputs[relay+i][0].set(inputs[i][0]);
        }
      }
      return true;
    }
    // Under pressure, service the live speaker first. Idle listeners still
    // get voice detection and pre-roll, but need no repeated silence copies.
    const first=this.pressure?this.owner:0;
    for (let k=1;k<inputs.length;k++) {
      const i=k>first?k:k===1?first:k-1;
      if (!this.allowed[i]) continue;
      const lane=this.lanes[i], x=inputs[i][0];
      const voice=loud(x,.006);
      if (first && i!==first && !voice && !lane.queued && !lane.blocked && lane.quiet>=preRoll) continue;
      if (this.roundEnded || (this.hosting && this.hostUntil-this.clock>frames(.30))) {
        // A web call may continue producing old speech. Discard its samples,
        // then require a quiet boundary before accepting the next answer.
        if (voice) lane.reset(true);
        else if (lane.blocked) lane.push(x,n,false);
        continue;
      }
      const full=lane.full;
      lane.push(x,n,voice);
      if (lane.full && !full) this.port.postMessage({type:'limit',id:i});
      if (!lane.queued && lane.attack>=frames(.014)) {
        lane.queued=true;
        this.queue.push(i);
        this.state();
      }
    }
    if (this.hosting || this.clock<this.waitUntil || (this.attributed && this.hostFeed.size)) return true;
    if (this.priority && this.clock>=this.priorityUntil) {
      this.priority=0;
      this.state();
    }
    if (!this.owner && this.queue.length) {
      const index=this.priority ? this.queue.indexOf(this.priority) : 0;
      if (index<0) return true;
      if (this.waitForReview(this.queue[index])) return true;
      this.review=null;
      this.spoken=true;
      this.recorded=0;
      this.owner=this.queue.splice(index,1)[0];
      if (this.attributed) {
        const label=this.labels[this.owner];
        this.relaying=!!label;
        this.peerFeed.start(label);
      }
      this.priority=0;
      this.state();
    }
    if (this.owner) {
      const lane=this.lanes[this.owner];
      const out=outputs[this.owner-1][0];
      const hasFollowUp=lane.play(out);
      // Smooth the last few milliseconds before yielding to the host.
      const target=Math.max(0,Math.min(1,(confirmHost-this.attack-n)/fadeHost));
      if (this.level!==1 || target!==1) {
        const step=(target-this.level)/n;
        for (let k=0;k<n;k++) out[k]*=this.level+step*(k+1);
        this.level=target;
      }
      if (toPeers && this.attributed && this.relaying) {
        this.peerFeed.write(out,n);
        this.peerFeed.read(outputs[relay+this.owner][0]);
      }
      const finished=!lane.size && (lane.quiet>=releaseAfter || lane.full);
      this.remember(out,hasFollowUp || finished);
      if (hasFollowUp) {
        // Let others speak first and announce this seat again when it returns.
        this.queue.push(this.owner);
        this.owner=0;
        this.level=1;
        this.peerFeed.reset();
        this.state();
      } else if (finished) {
        this.discard(this.owner,lane.full);
        this.state();
      }
    }
    return true;
  }
}
registerProcessor('meeting-floor', FloorProcessor);
