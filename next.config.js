const fs = require('fs');

// Workaround for Windows exFAT/FAT32/virtual drives (like F:\) where Node's readlink returns
// EISDIR instead of EINVAL on regular files, breaking Webpack/Next.js snapshot & resolution.
function normalizeReadlinkError(err) {
  if (err && err.code === 'EISDIR') {
    err.code = 'EINVAL';
  }
  return err;
}

if (!fs.__usiReadlinkPatched) {
  fs.__usiReadlinkPatched = true;
  const origReadlinkSync = fs.readlinkSync;
  fs.readlinkSync = function patchedReadlinkSync(...args) {
    try {
      return origReadlinkSync.apply(this, args);
    } catch (err) {
      throw normalizeReadlinkError(err);
    }
  };

  const origReadlink = fs.readlink;
  fs.readlink = function patchedReadlink(p, opts, cb) {
    const callback = typeof opts === 'function' ? opts : cb;
    const wrappedCb = typeof callback === 'function'
      ? (err, res) => callback(err ? normalizeReadlinkError(err) : err, res)
      : callback;
    if (typeof opts === 'function') {
      return origReadlink.call(this, p, wrappedCb);
    }
    return origReadlink.call(this, p, opts, wrappedCb);
  };

  if (fs.promises && fs.promises.readlink) {
    const origPromisesReadlink = fs.promises.readlink;
    fs.promises.readlink = async function patchedPromisesReadlink(...args) {
      try {
        return await origPromisesReadlink.apply(this, args);
      } catch (err) {
        throw normalizeReadlinkError(err);
      }
    };
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
  compress: true,
  poweredByHeader: false,
  swcMinify: true,
  experimental: {
    optimizePackageImports: ['lucide-react', 'recharts', 'framer-motion', 'date-fns'],
    serverComponentsExternalPackages: ['pg', 'pg-native', 'mongoose'],
  },
  webpack: (config, { dev, isServer }) => {
    config.resolve.symlinks = false;
    if (config.resolveLoader) {
      config.resolveLoader.symlinks = false;
    }
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
        net: false,
        tls: false,
        dns: false,
        pg: false,
        'pg-native': false,
        'pg-connection-string': false,
      };
    }
    if (dev) {
      // Avoid PackFileCacheStrategy EISDIR/snapshot failures on non-NTFS / Windows external drives (F:\)
      config.cache = { type: 'memory' };
    }
    return config;
  },
};

module.exports = nextConfig;
