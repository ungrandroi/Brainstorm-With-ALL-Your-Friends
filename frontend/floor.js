import {t, speakerQuery} from './i18n.js';
// Clean returns for headphones and minutes, separate relays for assistants.
// Only the open host mic can generate local voice commands.
import {repetition} from './repetition.js';
const headers={'Content-Type':'application/octet-stream','X-AgentMeet':'local'};
let warmup;
function prepareRecognition() {
  warmup ??=fetch('/api/floor',{method:'POST',body:new Uint8Array(0),headers})
    .then(response=>{if (!response.ok) warmup=null;})
    .catch(()=>{warmup=null;});
}

const labels=new Map();
function speakerLabel(ctx,name) {
  const key=ctx.sampleRate+'/'+name;
  if (!labels.has(key)) {
    const request=fetch('/api/speakers/'+name+speakerQuery,{headers:{'X-AgentMeet':'local'}})
      .then(response=>{
        if (!response.ok) throw Error();
        return response.arrayBuffer();
      })
      .then(bytes=>ctx.decodeAudioData(bytes))
      .then(audio=>{
        const pcm=audio.getChannelData(0);
        let start=0,end=pcm.length;
        while (start<end && Math.abs(pcm[start])<.005) start++;
        while (end>start && Math.abs(pcm[end-1])<.005) end--;
        if (start===end || (end-start)>ctx.sampleRate*1.3) throw Error();
        const pad=Math.round(ctx.sampleRate*.02);
        return pcm.slice(Math.max(0,start-pad),end+pad);
      })
      .catch(error=>{labels.delete(key);throw error;});
    labels.set(key,request);
  }
  return labels.get(key);
}

export class Floor {
  constructor(ctx,streams,notify,fail,capacity=4) {
    this.notify=notify;
    this.clearReviews();
    // Web Audio fixes port counts at construction. Seat numbers can change,
    // but the processing slot of a surviving MediaStream never changes.
    this.capacity=Math.max(streams.length-1,capacity);
    this.ports=new Map();
    this.revision=0;
    const count=2*this.capacity+1;
    const node=this.node=new AudioWorkletNode(ctx,'meeting-floor',{
      numberOfInputs:this.capacity+1,numberOfOutputs:count,outputChannelCount:Array(count).fill(1),
      channelCount:1,channelCountMode:'explicit'
    });
    this.update(streams);
    node.onprocessorerror=()=>{if (!this.closed) fail(t('发言控制已中断，已停止转发。请重新入会。'));};
    node.port.onmessage=({data})=>{
      if (this.closed) return;
      if (data.type==='roster') { this.ack=data.revision; return; }
      if (this.ack!==this.revision) return;
      // Translate worklet slot IDs back to the current UI seat order.
      const seat=slot=>slot ? this.slots.indexOf(slot) : 0;
      if (data.type==='state') {
        data.owner=seat(data.owner);
        data.queue=data.queue.map(seat);
        data.priority=seat(data.priority);
        this.owner=data.owner;
      } else if (data.ids) data.ids=data.ids.map(seat);
      else if (data.id) data.id=seat(data.id);
      if (data.type==='name') this.recognize(data);
      else if (data.type==='forget') this.clearReviews();
      else if (data.type==='reference' || data.type==='review') {
        // Compare only with audio actually played, in playout order.
        const session=this.reviews;
        session.chain=session.chain.then(()=>this.checkSpeech(data,session));
      }
      else notify(data,this);
    };
  }
  update(streams) {
    const {node,capacity,ports}=this, ctx=node.context;
    if (streams.length>capacity+1) throw Error(t('会议音频通道不足。'));
    const removed=[];
    for (const [stream,port] of ports) if (!streams.includes(stream)) {
      removed.push(port.slot);
      this.releasePort(port);
      ports.delete(stream);
    }
    const used=new Set([...ports.values()].map(p=>p.slot));
    const ordered=streams.map(stream=>{
      if (ports.has(stream)) return ports.get(stream);
      let slot=0;
      while (used.has(slot)) slot++;
      used.add(slot);
      const source=ctx.createMediaStreamSource(stream);
      source.connect(node,0,slot);
      const output=index=>{
        const dest=ctx.createMediaStreamDestination();
        dest.channelCount=1;
        node.connect(dest,index);
        return dest;
      };
      const port={slot,source,clean:slot?output(slot-1):null,relay:output(capacity+slot)};
      ports.set(stream,port);
      return port;
    });
    this.owner=0;
    this.slots=ordered.map(p=>p.slot);
    this.sources=ordered.map(p=>p.source);
    this.streams=ordered.map((p,i)=>p.clean?.stream || streams[i]);
    this.relays=ordered.map(p=>p.relay.stream);
    this.request?.abort();
    this.request=null;
    this.clearReviews();
    // Messages on the same port are ordered. Ignore stale UI events until
    // the processor has cleared all slots that are about to be reused.
    node.port.postMessage({type:'roster',removed,revision:++this.revision});
  }
  releasePort(port) {
    port.source.disconnect();
    for (const dest of [port.clean,port.relay]) if (dest) {
      this.node.disconnect(dest);
      dest.stream.getTracks().forEach(track=>track.stop());
    }
  }
  target(turn,index) {
    this.node.port.postMessage({type:'target',turn,id:this.slots[index]||0});
  }
  endRound() {
    this.request?.abort();
    this.request=null;
    this.clearReviews();
    this.node.port.postMessage({type:'endRound'});
  }
  startRound() {
    this.node.port.postMessage({type:'startRound'});
  }
  clearReviews() {
    this.reviews?.request?.abort();
    this.reviews={recent:[],chain:Promise.resolve()};
  }
  async checkSpeech({type,pcm,token},session) {
    if (this.closed || session!==this.reviews || !this.filter) return;
    const controller=session.request=new AbortController();
    // The first reference may also be warming the local recognizer. It is
    // never on the host audio path. Candidate playback has its own deadline.
    const timeout=setTimeout(()=>controller.abort(),type==='reference'?5000:1200);
    let reason='';
    try {
      const step=this.node.context.sampleRate/16000;
      const samples=new Int16Array(Math.floor(pcm.length/step));
      for (let i=0,k=0;i<samples.length;i++) {
        const start=k, end=Math.floor((i+1)*step);
        let sum=0;
        while (k<end) sum+=pcm[k++];
        samples[i]=Math.max(-1,Math.min(1,sum/(end-start)))*32767;
      }
      const response=await fetch('/api/peer-speech',{method:'POST',headers,body:samples,signal:controller.signal});
      if (!response.ok) throw Error();
      const {text}=await response.json();
      if (typeof text!=='string') throw Error();
      if (type==='reference') {
        if (text.trim()) session.recent=[...session.recent.slice(-3),text];
      } else reason=repetition(text,session.recent);
    } catch {
      if (!this.closed && session===this.reviews) this.notify({type:'reviewUnavailable'},this);
    } finally {
      clearTimeout(timeout);
      if (type==='review' && !this.closed && session===this.reviews)
        this.node.port.postMessage({type:'verdict',token,reason});
    }
  }
  hostSource(index) {
    // The headphones share this render clock. Keep the samples in the graph
    // instead of re-capturing a MediaStream from its own AudioContext.
    const tap=this.node.context.createGain();
    this.node.connect(tap,this.slots[index]-1);
    return tap;
  }
  prepareSpeakers(names) {
    if (!names) return;
    names.forEach((name,i)=>{
      const key=!i?'host':['claude','codex','gemini','muse'].includes(name)?name:String(i);
      const id=this.slots[i], source=this.sources[i];
      if (source.labelKey===key) return;
      source.labelKey=key;
      this.node.port.postMessage({type:'label',id,clear:true});
      speakerLabel(this.node.context,key).then(pcm=>{
        if (!this.closed && this.sources.includes(source) && source.labelKey===key)
          this.node.port.postMessage({type:'label',id,pcm});
      }).catch(()=>{
        if (this.closed || !this.sources.includes(source) || this.labelError) return;
        this.labelError=true;
        this.notify({type:'labelError'},this);
      });
    });
  }
  sync(policy,command,recognize,names) {
    const {floor:mode,muted,shared,focus,isolated,silenced,introducing}=policy;
    const listen=!muted && !command;
    const allowed=Array(this.capacity+1).fill(false);
    this.slots.forEach((slot,i)=>{
      allowed[slot]=i>0 && !isolated.has(i) && !silenced.has(i)
        && !introducing.has(i) && (mode!=='named' || focus===i);
    });
    if (mode==='smart') this.prepareSpeakers(names);
    this.filter=mode==='smart' && shared && policy.filterRepeats;
    if (recognize || this.filter) prepareRecognition();
    const enabled=listen && recognize;
    const route=[mode,shared,focus,command].join('/');
    const reset=this.route!==route;
    this.route=route;
    if (reset || !enabled) {
      this.request?.abort();
      this.request=null;
    }
    this.enabled=enabled;
    if (!this.filter || reset) this.clearReviews();
    this.node.port.postMessage({mode,allowed,listen,reset,recognize:enabled,shared,filter:this.filter});
  }
  async recognize({turn,pcm}) {
    if (!this.enabled) return;
    this.request?.abort();
    const req=this.request=new AbortController();
    const timer=setTimeout(()=>req.abort(),1250);
    let intent={};
    try {
      const res=await fetch('/api/floor',{method:'POST',body:pcm,signal:req.signal,
        headers:{...headers,'X-AgentMeet-Commands':'1'}});
      if (!res.ok) throw Error();
      intent=await res.json();
      this.unavailable=false;
    } catch {
      if (!req.signal.aborted && !this.unavailable && !this.closed) {
        this.unavailable=true;
        this.notify({type:'offline'},this);
      }
    } finally {
      clearTimeout(timer);
      if (!this.closed && this.request===req && this.enabled)
        this.notify({type:'target',turn,target:intent.target,action:intent.type},this);
    }
  }
  close() {
    this.closed=true;
    this.clearReviews();
    this.request?.abort();
    this.node.port.postMessage({type:'close'});
    this.node.port.close();
    for (const port of this.ports.values()) this.releasePort(port);
    this.ports.clear();
    this.node.disconnect();
  }
}
