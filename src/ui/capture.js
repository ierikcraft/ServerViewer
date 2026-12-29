'use strict';
const pc = new RTCPeerConnection();
const waiting = [];

pc.onicecandidate = (e) => { if (e.candidate) capture.rtc({ candidate: e.candidate.toJSON() }); };
pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') capture.rtc({ ended: true }); };

capture.onStart(async (sourceId) => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: {
        chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId,
        maxWidth: 2560, maxHeight: 1600, maxFrameRate: 30,
      } },
    });
    const [track] = stream.getVideoTracks();
    track.contentHint = 'detail'; // texto nítido antes que movimiento suave
    track.onended = () => capture.rtc({ ended: true });
    const sender = pc.addTrack(track, stream);
    const params = sender.getParameters();
    params.encodings = [{ maxBitrate: 15_000_000, maxFramerate: 30 }];
    await sender.setParameters(params).catch(() => {});
    await pc.setLocalDescription(await pc.createOffer());
    capture.rtc({ description: { type: 'offer', sdp: pc.localDescription.sdp } });
  } catch (err) { capture.rtc({ error: `No se puede capturar la pantalla: ${err.message}` }); }
});

capture.onSignal(async (data) => {
  try {
    if (data.description) {
      await pc.setRemoteDescription(data.description);
      for (const c of waiting.splice(0)) await pc.addIceCandidate(c);
    } else if (data.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate); else waiting.push(data.candidate);
    }
  } catch (err) { console.error(err); }
});
