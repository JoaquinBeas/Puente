// Servidor de Puente (punto de encuentro) y su clave de acceso.
// No hay ninguno por defecto: cada usuario monta el suyo (ver README) y lo
// escribe en Ajustes. Se guarda sólo en este equipo.
window.PUENTE_CONFIG = {
  signal: localStorage.getItem('puente.signal') || '',
  key: localStorage.getItem('puente.key') || '',
};
