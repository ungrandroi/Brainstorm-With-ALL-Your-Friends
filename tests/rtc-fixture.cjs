module.exports=function installTestPeers(allowWeb) {
  // The fake CLI returns a marker. Replace that answer with a real local
  // peer which returns its received audio over the same WebRTC transceiver.
  const Peer=RTCPeerConnection;
  window.RTCPeerConnection=class extends Peer {
    constructor(...args) { super(...args);window.localPeer=this; }
    async setRemoteDescription(desc) {
      if (allowWeb && desc.sdp!=='test-answer') return super.setRemoteDescription(desc);
      if (desc.sdp!=='test-answer') throw Error('Expected mock signaling only');
      const echo=this.echo=new Peer();
      window.lastPeer=this;
      const waitIce=async pc=>{
        if (pc.iceGatheringState==='complete') return;
        await new Promise(done=>pc.addEventListener('icegatheringstatechange',()=>{
          if(pc.iceGatheringState==='complete')done();
        }));
      };
      await waitIce(this);
      await echo.setRemoteDescription(this.localDescription);
      const leg=echo.getTransceivers()[0];
      leg.direction='sendrecv';
      await leg.sender.replaceTrack(leg.receiver.track);
      await echo.setLocalDescription(await echo.createAnswer());
      await waitIce(echo);
      return super.setRemoteDescription(echo.localDescription);
    }
    close(){this.echo?.close();super.close();}
  };
};
