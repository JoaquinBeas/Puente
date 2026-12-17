// Copia los archivos compartidos de src/renderer a la app móvil.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const target = path.join(root, 'mobile', 'www');
fs.mkdirSync(target, { recursive: true });
for (const f of ['config.js', 'core.js']) {
  fs.copyFileSync(path.join(root, 'src/renderer', f), path.join(target, f));
}
console.log('Archivos compartidos sincronizados.');
