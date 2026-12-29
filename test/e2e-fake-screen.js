const { webFrame } = require('electron');
if (location.pathname.endsWith('/capture.html')) webFrame.executeJavaScript(`
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    // La petición real comprueba los permisos de la app. Que macOS no deje grabar
    // (NotReadableError) da igual aquí; que la app se lo niegue, no.
    try { (await real(constraints)).getTracks().forEach((t) => t.stop()); }
    catch (err) { if (err.name !== 'NotReadableError') throw err; }
    const c = document.createElement('canvas'); c.width = 1920; c.height = 1080;
    const g = c.getContext('2d'); let n = 0;
    setInterval(() => {
      g.fillStyle = '#2468b0'; g.fillRect(0, 0, 1920, 1080);
      g.fillStyle = '#e02020'; g.fillRect(0, 0, 200, 200);
      g.fillStyle = '#fff'; g.font = '80px sans-serif'; g.fillText('Escritorio de prueba ' + n++, 400, 540);
    }, 33);
    return c.captureStream(30);
  };`);
