// Píldora flotante en el equipo controlado: quién controla, tiempo y botón para cortar.
// Windows la excluye de la captura, así que quien controla no la ve.
(() => {
  const api = window.puente;
  let started = Date.now();
  let timer = null;
  const tick = () => {
    const s = Math.floor((Date.now() - started) / 1000);
    document.getElementById('time').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  api.onOverlayInfo((info) => {
    document.getElementById('who').textContent = String((info && info.name) || 'Alguien').slice(0, 40);
    if (info && info.started) started = info.started;
    tick();
    clearInterval(timer);
    timer = setInterval(tick, 1000);
  });
  document.getElementById('end').addEventListener('click', () => api.overlayEnd());
})();
