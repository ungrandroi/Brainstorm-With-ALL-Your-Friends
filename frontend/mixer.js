import {t, speakerName} from './i18n.js';
import {RenderHealth} from './audio-quality.js';

// Hiding the tab is independent of ending a meeting or losing an audio device.
export function backgroundPaused() {
  return document.hidden && !document.getElementById('keepCall')?.checked;
}

// Index 0 is the human host. Digital destinations share one render clock.
// A destination never gets a source node for its own input.
export function level(from, to, {focus, shared, muted, isolated, silenced, introducing, floor}) {
  if (introducing?.has(from) || introducing?.has(to)) return 0;
  if (from === to || silenced?.has(from) || isolated.has(from) || isolated.has(to)) return 0;
  if (from && floor==='named' && focus!==from) return 0;
  if (to === 0) return 1;
  if (from === 0) return !muted && (shared || focus === to) ? 1 : 0;
  return shared ? 1 : 0;
}

export function connectOutput(ctx, destination, inputs, edges, meters, sink=ctx.destination) {
  const limiter = outputLimiter(ctx,sink);
  inputs.forEach((create, from) => {
    if (from === destination) return;
    const source = create(ctx);
    const gate = connectGate(ctx,source,limiter);
    if (!meters[from]) meters[from]=analyse(source);
    edges.push({from, to:destination, gate, source, limiter});
  });
}

function outputLimiter(ctx,sink) {
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 4;
  limiter.ratio.value = 12;
  limiter.connect(sink);
  return limiter;
}
function analyse(source) {
  const meter=source.context.createAnalyser();
  meter.fftSize=512;
  source.connect(meter);
  return meter;
}
function connectGate(ctx,source,limiter) {
  const gate=ctx.createGain();
  gate.gain.value=0;
  source.connect(gate).connect(limiter);
  return gate;
}

export function applyMix(edges, policy) {
  for (const edge of edges) {
    const {from,to,gate}=edge;
    const enabled=level(from,to,policy);
    if (edge.enabled===enabled) continue;
    edge.enabled=enabled;
    const now = gate.context.currentTime;
    gate.gain.cancelScheduledValues(now);
    // A new route fades in over 4 ms. Mute and isolation cut immediately.
    if (!enabled) gate.gain.setValueAtTime(0,now);
    else {
      gate.gain.setValueAtTime(gate.gain.value,now);
      gate.gain.linearRampToValueAtTime(1,now+.004);
    }
  }
}

export function validate(lines) {
  const inputs = new Set(), outputs = new Set(), names = new Set();
  for (const line of lines) {
    if (!line.name || names.has(line.name)) throw Error(t('请给每一路通话填写不同的名称。'));
    names.add(line.name);
    if (!line.output || !line.input || ['default','communications'].includes(line.output)
        || ['default','communications'].includes(line.input))
      throw Error(t('请为「')+speakerName(line.name)+t('」选择具体的输入和输出，不能使用系统默认设备。'));
    if (inputs.has(line.input) || outputs.has(line.output))
      throw Error(t('每一路都需要独立设备。请检查「')+speakerName(line.name)+t('」是否重复使用了输入或输出。'));
    inputs.add(line.input);
    outputs.add(line.output);
  }
}

export function release(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
const device = (line,output) => t('「')+speakerName(line.name)+t('」')+(output?t('输出'):t('输入'))+t('（')+
  ((output?line.outputLabel:line.inputLabel)||t('指定设备'))+t('）');

export class Mixer {
  constructor(onFailure, onRecovery=()=>{}) {
    this.contexts = [];
    this.streams = [];
    this.edges = [];
    this.meters = [];
    this.onFailure = onFailure;
    this.onRecovery = onRecovery;
    this.closed = false;
    this.retried = false;
  }
  check() {
    if (this.closed) throw Error(t('已取消接线。'));
  }
  // The room owns the digital clock. Disposing one participant must never
  // close another participant's audio or the host output during recovery.
  virtualAudio() {
    this.check();
    if (!this.digital) {
      const ctx=new AudioContext({sinkId:{type:'none'},sampleRate:48000,latencyHint:'balanced'});
      this.digital=ctx;
      ctx.addEventListener('error',()=>{
        if (!this.closed && this.digital===ctx) this.onFailure(t('会议内部音频已中断，请重新入会。'));
      });
    }
    return this.digital;
  }
  async readInput(line,index) {
    let stream;
    try {
      stream = line.stream || await navigator.mediaDevices.getUserMedia({
        audio:{deviceId:{exact:line.input},echoCancellation:index===0,
               noiseSuppression:index===0,autoGainControl:false}
      });
    } catch (error) {
      if (error.name==='NotAllowedError') throw error;
      throw Error(device(line,false)+t('无法打开。请检查是否被其他程序独占。[')+error.name+']');
    }
    if (this.closed) release(stream);
    this.check();
    this.streams.push(stream);
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState !== 'live' ||
        (!line.stream && track.getSettings().deviceId !== line.input))
      throw Error(device(line,false)+t('不可用，请重新选择声音来源。'));
    if (index === 0) track.enabled = false;
    // Only audio enters the graph. The tab picker owns the display track.
    track.addEventListener('ended',()=>{
      if (!this.closed) this.onFailure(device(line,false)+t('已停止。请检查麦克风权限或设备占用，再重新接通。'));
    });
  }
  async open(lines, guest=false) {
    this.guest=guest;
    validate(lines);
    try {
      for (const [index,line] of lines.entries()) await this.readInput(line,this.guest?1:index);
      this.localLines=lines.slice();
      await this.startOutputs(this.localLines);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  removeLocal(index) {
    if (index<=0 || index>=this.streams.length) return;
    this.localLines.splice(index,1);
    release(this.streams.splice(index,1)[0]);
    this.contexts.splice(index,1)[0]?.close().catch(()=>{});
  }
  clearGraph() {
    clearInterval(this.monitor);
    this.monitor=null;
    this.load=null;
    this.pressure=false;
    for (const route of this.routes?.values()||[]) this.disconnectRoute(route);
    this.routes=null;
    this.inputs=null;
    this.floor?.close();
    this.floor=null;
    this.audible=null;
    this.edges=[];
    this.meters=[];
  }
  measureLoad() {
    const host=this.contexts[0];
    if (!host || this.closed) return;
    const digital=this.digital?.state==='running'?this.digital:host;
    if (host.state!=='running' || this.measured!==digital) {
      this.measured=digital;
      this.load.prev=null;
    }
    if (host.state!=='running') return;
    this.load.sample(performance.now(),host.currentTime,digital.currentTime);
    const high=this.load.overloaded;
    if (this.pressure!==high) {
      this.pressure=high;
      this.floor?.node.port.postMessage({type:'pressure',high});
    }
    this.prioritize();
  }
  prioritize() {
    const high=!!this.pressure;
    this.remotes.forEach((leg,i)=>{
      const priority=this.remotes.length+this.streams.length===2 ||
        this.floor?.owner===this.streams.length+i;
      leg.renderHealth=this.load;
      leg.renderPriority=priority;
      if (leg.bufferControl) {
        leg.bufferControl.overloaded=high;
        leg.bufferControl.priority=priority;
      }
      const boost=high && priority;
      if (leg.playback && leg.boost!==boost) {
        leg.boost=boost;
        leg.playback.port.postMessage({type:'pressure',boost});
      }
    });
  }
  disconnectRoute(route) {
    for (const {source,gate} of route.incoming.values()) {
      source.disconnect(gate);
      gate.disconnect();
    }
    route.limiter.disconnect();
  }
  // One route per destination stream, one gate per source/destination pair.
  // Never use a changing UI index as an audio connection's identity.
  wire(remotes=[]) {
    this.remotes=remotes;
    if (this.guest || !this.contexts.length) return;
    const streams=[...this.streams,...remotes.map(r=>r.stream)];
    const destinations=[...this.contexts.map(context=>({context})),...remotes];
    const host=this.contexts[0];
    if (this.Floor && streams.length>1) {
      if (!this.floor) this.floor=new this.Floor(host,streams,(data,floor)=>{
        if (data.type==='state') this.prioritize();
        this.onFloor(data,floor);
      },this.onFailure,this.streams.length+3);
      else this.floor.update(streams);
    } else if (this.floor) {
      this.clearGraph();
    }
    this.audible=this.floor?.streams || streams;
    const routes=this.routes??=new Map();
    for (const [key,route] of routes) {
      const dest=destinations[streams.indexOf(key)];
      if (!dest || route.ctx!==dest.context || route.sink!==dest.sink) {
        this.disconnectRoute(route);
        routes.delete(key);
      } else for (const [input,edge] of route.incoming) if (!streams.includes(input)) {
        edge.source.disconnect(edge.gate);
        edge.gate.disconnect();
        route.incoming.delete(input);
      }
    }
    const previous=this.inputs||new Map();
    const inputs=this.inputs=new Map();
    this.meters=streams.map((stream,index)=>{
      const input=previous.get(stream)||{taps:new Map()};
      inputs.set(stream,input);
      if (!input.meter && this.floor) {
        if (index) input.host=this.floor.hostSource(index);
        input.meter=analyse(index?input.host:this.floor.sources[0]);
      }
      return input.meter;
    });
    for (const [stream,input] of previous) {
      if (!inputs.has(stream) && input.host && this.floor) this.floor.node.disconnect(input.host);
      for (const [ctx,tap] of input.taps) if (!inputs.has(stream) ||
          !destinations.some(d=>d.context===ctx)) {
        tap.disconnect();
        input.taps.delete(ctx);
      }
    }
    this.edges=[];
    if (streams.length<2) { this.meters=[];return; }
    if (!this.monitor && this.floor) {
      this.load=new RenderHealth();
      this.measureLoad();
      this.monitor=setInterval(()=>this.measureLoad(),1000);
    }
    this.prioritize();
    destinations.forEach(({context:ctx,sink},to)=>{
      if (!ctx) return; // This destination alone is recovering.
      let route=routes.get(streams[to]);
      if (!route) {
        route={ctx,sink,limiter:outputLimiter(ctx,sink||ctx.destination),incoming:new Map()};
        routes.set(streams[to],route);
      }
      streams.forEach((stream,from)=>{
        if (from===to) return;
        let edge=route.incoming.get(stream);
        if (!edge) {
          const input=inputs.get(stream);
          let source=input.host && ctx===host?input.host:input.taps.get(ctx);
          if (!source) {
            source=ctx.createMediaStreamSource(this.floor?.relays[from]||stream);
            input.taps.set(ctx,source);
          }
          if (!this.meters[from]) this.meters[from]=input.meter=analyse(source);
          const gate=connectGate(ctx,source,route.limiter);
          edge={gate,source,limiter:route.limiter};
          route.incoming.set(stream,edge);
        }
        edge.from=from;
        edge.to=to;
        this.edges.push(edge);
      });
    });
  }
  clearOutputs() {
    this.clearGraph();
    for (const ctx of this.contexts.splice(0)) ctx.close().catch(()=>{});
  }
  async startOutputs(lines) {
    this.check();
    let starting = true, failure, rejectStart, timeout;
    const aborted = new Promise((_,reject)=>{ rejectStart=reject; });
    const fail = message => {
      if (failure || this.closed) return;
      failure = Error(message);
      if (starting) rejectStart(failure);
      else this.recover(lines,failure).catch(error=>{
        if (!this.closed) this.onFailure(error.message);
      });
    };
    try {
      for (const line of lines) {
        const label = device(line,true);
        const output = line.output;
        try {
          // Choose the requested device at construction, before any audio is routed.
          // A little scheduling headroom for the host and the virtual device
          // drivers. Keep the higher-latency fallback for output recovery.
          const ctx = new AudioContext({sinkId:output,latencyHint:this.retried?'playback':'balanced'});
          this.contexts.push(ctx);
          ctx.onsinkchange = () => {
            if (this.contexts.includes(ctx) && ctx.sinkId !== output) fail(label+t('被系统切换'));
          };
          ctx.addEventListener('error',()=>{
            if (this.contexts.includes(ctx)) fail(label+t('播放设备报错'));
          });
          timeout = setTimeout(()=>fail(label+t('启动超时')),4500);
          if (ctx.sinkId !== output) await Promise.race([ctx.setSinkId(output),aborted]);
          this.check();
          if (ctx.sinkId !== output) throw Error(t('设备不匹配'));
          await Promise.race([ctx.resume(),aborted]);
          this.check();
          if (ctx.sinkId !== output || ctx.state!=='running') throw Error(t('设备未就绪'));
        } catch (error) {
          throw failure || Error(label+t('无法启动 [')+error.message+']');
        } finally { clearTimeout(timeout); }
      }
      // Recheck the entire set before creating even a muted connection.
      if (failure) throw failure;
      this.contexts.forEach((ctx,i)=>{
        if (ctx.sinkId!==lines[i].output) throw Error(device(lines[i],true)+t('已变更'));
      });
      if (this.onFloor && !this.guest) {
        const [module]=await Promise.all([import('/floor.js'),
          this.contexts[0].audioWorklet.addModule('/floor-worklet.js')]);
        this.check();
        this.Floor=module.Floor;
      }
      this.wire(this.remotes);
      starting = false;
    } catch (error) {
      this.check();
      await this.recover(lines,error);
    }
  }
  async recover(lines,error) {
    if (!this.guest) this.streams[0].getAudioTracks()[0].enabled = false;
    this.clearOutputs();
    if (this.retried) throw Error(error.message+t('。重连失败，请检查该设备是否被独占，或在「我的设备」中更换。'));
    this.retried = true;
    this.onRecovery(true,error.message);
    await delay(550);
    this.check();
    await this.startOutputs(lines);
    this.check();
    this.onRecovery(false,error.message);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.clearOutputs();
    this.digital?.close().catch(()=>{});
    this.digital=null;
    this.remotes=[];
    this.streams.forEach(release);
  }
}

// Only a browser tab can supply a guest's return audio. Never accept a monitor
// or the system mix, even when the chooser ignores the constraints.
export async function captureTab(media) {
  let stream;
  try {
    if (!media.getDisplayMedia || !media.getSupportedConstraints().suppressLocalAudioPlayback)
      throw Error(t('此浏览器不支持独立标签页音频，请使用虚拟设备。'));
    stream = await media.getDisplayMedia({
      video:true,audio:{suppressLocalAudioPlayback:true},selfBrowserSurface:'exclude',
      systemAudio:'exclude',surfaceSwitching:'exclude',monitorTypeSurfaces:'exclude'
    });
    const video = stream.getVideoTracks()[0], audio = stream.getAudioTracks()[0];
    if (video?.getSettings().displaySurface !== 'browser' || !audio)
      throw Error(t('请只选通话标签页，并勾选分享标签页音频。'));
    // Chrome requires a video track to request tab audio. Never read or forward frames.
    video.enabled = false;
    return stream;
  } catch (error) {
    release(stream);
    throw error;
  }
}

// Each listed pair represents one independent path through a virtual cable.
// Extended Banana buses are opt-in: Windows lists them even when inactive.
export function cablePairs(devices, extended=false) {
  const specs = [
    ['B1','Voicemeeter Input','Voicemeeter Out B1'],
    ['B2','Voicemeeter AUX Input','Voicemeeter Out B2']
  ];
  for (const cable of ['CABLE','CABLE-A','CABLE-B','CABLE-C','CABLE-D']) {
    specs.unshift([cable,cable+' Input',cable+' Output']);
  }
  if (extended) specs.unshift(['A2','Voicemeeter In 2','Voicemeeter Out A2'],
    ['A3','Voicemeeter In 3','Voicemeeter Out A3']);
  function match(kind,name) {
    const found=devices.filter(d=>d.kind===kind && d.deviceId && !['default','communications'].includes(d.deviceId) &&
      d.label.split('(')[0].trim().toLowerCase()===name.toLowerCase());
    return found.length===1 ? found[0].deviceId : null;
  }
  return specs.map(([key,speaker,mic])=>({key,speaker,mic,
    output:match('audiooutput',speaker),input:match('audioinput',mic)
  })).filter(p=>p.input && p.output);
}
