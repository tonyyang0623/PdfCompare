import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'node_modules', '@techstark', 'opencv-js', 'dist');
const dstDir = path.join(rootDir, 'public', 'vendor');

if (!fs.existsSync(srcDir)) {
  console.warn('[copy-vendor] opencv-js dist not found yet, skipping.');
  process.exit(0);
}

fs.mkdirSync(dstDir, { recursive: true });

for (const entry of fs.readdirSync(srcDir)) {
  const srcPath = path.join(srcDir, entry);
  const stat = fs.statSync(srcPath);
  if (stat.isFile()) {
    fs.copyFileSync(srcPath, path.join(dstDir, entry));
  }
}

console.log(`[copy-vendor] Copied @techstark/opencv-js dist files to ${dstDir}`);
