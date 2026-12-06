import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { packager } from '@electron/packager';
import checksums from 'electron/checksums.json' with { type: 'json' };
import manifest from '../package.json' with { type: 'json' };

if (process.platform !== 'darwin') throw new Error('Cue’s macOS build must run on macOS.');

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const arch = process.arch;
const archSuffix = arch === 'x64' ? '' : `-${arch}`;
const appDir = join(dist, `mac${archSuffix}`);
const appName = 'Cue';
const bundleName = `${appName}.app`;
const appFiles = new Set(['main.js', 'preload.js', 'package.json', 'LICENSE', 'src', 'renderer', 'node_modules']);
const makeZip = process.argv.includes('--zip');
const zipName = `cue-${manifest.version}${archSuffix}-mac.zip`;
const signingIdentity = process.env.CUE_MAC_SIGNING_IDENTITY?.trim() || '-';
const adHoc = signingIdentity === '-';
const run = promisify(execFile);
await mkdir(dist, { recursive: true });
const staging = await mkdtemp(join(dist, '.cue-build-'));

try {
  const iconset = join(staging, `${appName}.iconset`);
  const icon = join(staging, `${appName}.icns`);
  const logo = join(root, 'assets', 'cue-icon.png');
  await mkdir(iconset);
  await Promise.all([16, 32, 128, 256, 512].flatMap((size) =>
    [1, 2].map((scale) => {
      const pixels = String(size * scale);
      const filename = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
      return run('sips', ['-z', pixels, pixels, logo, '--out', join(iconset, filename)]);
    })
  ));
  await run('iconutil', ['--convert', 'icns', '--output', icon, iconset]);

  const [packaged] = await packager({
    dir: root,
    out: staging,
    platform: 'darwin',
    arch,
    name: appName,
    icon,
    appBundleId: 'com.cue.overlay',
    appCategoryType: 'public.app-category.productivity',
    extendInfo: {
      NSMicrophoneUsageDescription: 'cue transcribes your microphone so it can help you in conversations.',
      NSCameraUsageDescription: 'cue does not use the camera.',
      NSAudioCaptureUsageDescription: 'cue captures system audio to transcribe the other participant in a call.'
    },
    osxSign: {
      identity: signingIdentity,
      identityValidation: !adHoc,
      // Ad-hoc builds lack the team identity hardened runtime needs for bundled frameworks.
      optionsForFile: () => ({ hardenedRuntime: !adHoc }),
      preEmbedProvisioningProfile: false,
      preAutoEntitlements: false,
      continueOnError: false
    },
    download: { cacheRoot: process.env.electron_config_cache, checksums },
    ignore: (file) => file !== '' && !appFiles.has(file.split('/')[1])
  });

  if (makeZip) {
    const zip = join(staging, zipName);
    await run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', join(packaged, bundleName), zip]);
  }
  await rm(appDir, { recursive: true, force: true });
  await rename(packaged, appDir);
  console.log(`Created dist/mac${archSuffix}/${bundleName}`);
  if (makeZip) {
    await rename(join(staging, zipName), join(dist, zipName));
    console.log(`Created dist/${zipName}`);
  }
} finally {
  await rm(staging, { recursive: true, force: true });
}
