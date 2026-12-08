// Preloaded via NODE_OPTIONS=--require ./scripts/win-readlink-fix.js on Windows
// Normalizes non-NTFS (exFAT/FAT32/virtual drive) fs.readlink EISDIR -> EINVAL across all Next.js child workers.
const fs = require('fs');

function normalizeReadlinkError(err) {
  if (err && err.code === 'EISDIR') {
    err.code = 'EINVAL';
  }
  return err;
}

if (process.platform === 'win32' && !fs.__usiReadlinkPatched) {
  fs.__usiReadlinkPatched = true;

  const origSync = fs.readlinkSync;
  fs.readlinkSync = function patchedReadlinkSync(...args) {
    try {
      return origSync.apply(this, args);
    } catch (err) {
      throw normalizeReadlinkError(err);
    }
  };

  const origAsync = fs.readlink;
  fs.readlink = function patchedReadlink(p, opts, cb) {
    const callback = typeof opts === 'function' ? opts : cb;
    const wrappedCb =
      typeof callback === 'function'
        ? (err, res) => callback(err ? normalizeReadlinkError(err) : err, res)
        : callback;
    if (typeof opts === 'function') {
      return origAsync.call(this, p, wrappedCb);
    }
    return origAsync.call(this, p, opts, wrappedCb);
  };

  if (fs.promises && fs.promises.readlink) {
    const origProm = fs.promises.readlink;
    fs.promises.readlink = async function patchedPromisesReadlink(...args) {
      try {
        return await origProm.apply(this, args);
      } catch (err) {
        throw normalizeReadlinkError(err);
      }
    };
  }
}
