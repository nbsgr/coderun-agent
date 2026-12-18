// ==========================================
// EXTENSION VERSION LOADER
// ==========================================
// Resolves and caches the extension version from package.json with a safe fallback.

import * as fs from 'fs';
import * as pa from 'path';
import * as ur from 'url';

var DEFAULT_EXTENSION_VERSION = '2.0.4';
var _cachedExtensionVersion = '';

// Read the active CodeRun version string from package.json once per process.
export function getExtensionVersion() {
  if (_cachedExtensionVersion) {
    return _cachedExtensionVersion;
  }
  try {
    var moduleDir = pa.dirname(ur.fileURLToPath(import.meta.url));
    var pkgPath = pa.resolve(moduleDir, '../../../../package.json');
    var parsedPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (parsedPkg && typeof parsedPkg.version === 'string' && parsedPkg.version.trim()) {
      _cachedExtensionVersion = parsedPkg.version.trim();
      return _cachedExtensionVersion;
    }
  } catch (readErr) {
    console.debug('[VERSION] Falling back to default extension version:', readErr ? readErr.message : readErr);
  }
  _cachedExtensionVersion = DEFAULT_EXTENSION_VERSION;
  return _cachedExtensionVersion;
}
