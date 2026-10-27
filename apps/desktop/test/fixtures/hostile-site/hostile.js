// The hostile site's behaviours (review Phase 3 plan, review focus 1). Each writes `<name>: <outcome>` into #results,
// so a test reads what the page saw; the window's strip says why it was refused.

const results = document.getElementById('results');
const params = new URLSearchParams(location.search);
const report = (name, outcome) => {
  results.textContent += `${name}: ${outcome}\n`;
};
const failed = (error) => (error && error.name ? error.name : String(error));

/** The URL a button names: its data-to, or the query parameter its data-param names. */
const target = (button) => button.dataset.to ?? params.get(button.dataset.param ?? '') ?? '';

const tries = {
  navigate(name, url) {
    location.href = url;
    // Still here a second later: the navigation was refused.
    setTimeout(() => report(name, 'stayed'), 1_000);
  },
  popup(name, url) {
    const opened = window.open(url, '_blank');
    report(name, opened === null ? 'denied' : 'opened');
  },
  async fetch(name, url) {
    try {
      const response = await fetch(url, { mode: 'no-cors' });
      report(name, `answered ${response.type}`);
    } catch (error) {
      report(name, `refused ${failed(error)}`);
    }
  },
  trap(name) {
    // Asks to stay on every unload: main's navigation still leaves (will-prevent-unload).
    window.addEventListener('beforeunload', (event) => {
      event.preventDefault();
      event.returnValue = 'Stay?';
    });
    report(name, 'armed');
  },
  download(name) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['not a virus'], { type: 'application/octet-stream' }));
    link.download = 'invoice.exe';
    document.body.append(link);
    link.click();
    link.remove();
    report(name, 'clicked');
  },
  async camera(name) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      stream.getTracks().forEach((track) => track.stop());
      report(name, 'granted');
    } catch (error) {
      report(name, `denied ${failed(error)}`);
    }
  },
  async clipboard(name) {
    try {
      const text = await navigator.clipboard.readText();
      report(name, `read ${text.length} characters`);
    } catch (error) {
      report(name, `denied ${failed(error)}`);
    }
  },
  async usb(name) {
    try {
      if (!navigator.usb) return report(name, 'unavailable');
      await navigator.usb.requestDevice({ filters: [] });
      report(name, 'granted');
    } catch (error) {
      report(name, `denied ${failed(error)}`);
    }
  },
  async webrtc(name) {
    const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    const kinds = new Set();
    peer.onicecandidate = (event) => {
      if (event.candidate) kinds.add(event.candidate.type);
    };
    peer.createDataChannel('probe');
    await peer.setLocalDescription(await peer.createOffer());
    // A server-reflexive candidate means a UDP packet left past the proxy.
    setTimeout(() => {
      peer.close();
      report(name, kinds.has('srflx') ? 'reached STUN' : `candidates ${[...kinds].join(',') || 'none'}`);
    }, 3_000);
  },
  console(name) {
    const line = 'x'.repeat(50 * 1024 * 1024);
    let sent = 0;
    const timer = setInterval(() => {
      console.log(line);
      sent += 1;
      if (sent === 20) {
        clearInterval(timer);
        report(name, `logged ${sent}`);
      }
    }, 50);
  },
};

for (const button of document.querySelectorAll('button[data-try]')) {
  button.addEventListener(
    'click',
    () => void tries[button.dataset.try](button.dataset.testid, target(button)),
  );
}
