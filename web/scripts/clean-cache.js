const fs = require('fs');
const path = require('path');

const cacheDir = path.join(__dirname, '..', '.next', 'cache');
try {
  if (fs.existsSync(cacheDir)) {
    fs.rmSync(cacheDir, { recursive: true, force: true });
    console.log('[build] Cleaned .next/cache to conserve server inodes.');
  }
} catch (err) {
  // Silent catch so it doesn't fail the build
}
