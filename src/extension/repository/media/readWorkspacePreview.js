import * as fs from 'node:fs';
import * as pa from 'node:path';
import { verifyCanonicalTarget } from '../../tools/shared/verifyCanonicalTarget.js';

var formats = new Map([
  ['.png', ['png', '89504e470d0a1a0a']], ['.jpg', ['jpeg', 'ffd8ff']],
  ['.jpeg', ['jpeg', 'ffd8ff']], ['.gif', ['gif', '47494638']], ['.webp', ['webp', '52494646']]
]);

// Only return bounded raster images from a verified, unchanged workspace file.
export function readWorkspacePreview(target) {
  var format = formats.get(pa.extname(target).toLowerCase());
  if (!format) return '';
  var fd;
  try {
    var stat = verifyCanonicalTarget(target);
    if (!stat.isFile() || stat.size > 5n * 1024n * 1024n || stat.size < 4n) return '';
    fd = fs.openSync(target, 'r');
    var opened = fs.fstatSync(fd, { bigint: true });
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size) return '';
    var data = Buffer.alloc(Number(stat.size));
    if (fs.readSync(fd, data, 0, data.length, 0) !== data.length) return '';
    verifyCanonicalTarget(target, stat);
    if (!data.toString('hex', 0, 8).startsWith(format[1])) return '';
    if (format[0] === 'webp' && data.toString('ascii', 8, 12) !== 'WEBP') return '';
    return 'data:image/' + format[0] + ';base64,' + data.toString('base64');
  } catch (error) {
    console.debug('[MEDIA] Workspace preview skipped', error.code || 'file changed');
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
