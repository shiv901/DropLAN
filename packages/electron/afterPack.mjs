import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses';

/**
 * electron-builder afterPack hook:
 * Flip production Electron security fuses on the packaged binary before DMG creation.
 * On macOS, stage into os.tmpdir() so iCloud/FileProvider FinderInfo xattrs in Desktop/Documents
 * do not break ad-hoc `codesign --force --deep`.
 */
export default async function afterPack(context) {
  const { electronPlatformName, appOutDir, packager } = context;
  const appName = packager.appInfo.productFilename;

  const fuseOptions = {
    version: FuseVersion.V1,
    strictlyRequireAllFuses: false,
    resetAdHocDarwinSignature: electronPlatformName === 'darwin',
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
  };

  if (electronPlatformName === 'darwin') {
    const targetPath = join(appOutDir, `${appName}.app`);
    const stageDir = mkdtempSync(join(tmpdir(), 'droplan-fuses-'));
    const stagedApp = join(stageDir, `${appName}.app`);
    try {
      execFileSync('ditto', ['--noextattr', '--noqtn', targetPath, stagedApp]);
      execFileSync('xattr', ['-cr', stagedApp]);
      await flipFuses(stagedApp, fuseOptions);
      rmSync(targetPath, { recursive: true, force: true });
      execFileSync('ditto', [stagedApp, targetPath]);
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
    }
    return;
  }

  const targetPath =
    electronPlatformName === 'win32'
      ? join(appOutDir, `${appName}.exe`)
      : join(appOutDir, appName.toLowerCase());

  await flipFuses(targetPath, fuseOptions);
}
