import { existsSync, readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

function readVersionFromPackageJson(candidatePath: string): string | null {
  if (!existsSync(candidatePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(candidatePath, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version ? parsed.version : null;
  } catch {
    return null;
  }
}

/** Resolve DropLAN version from Electron env or nearest package.json. */
export function getAppVersion(): string {
  const envVersion = process.env['DROPLAN_APP_VERSION'];
  if (envVersion && envVersion.trim()) return envVersion.trim();

  const moduleDir =
    typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(moduleDir, '../package.json'),
    resolve(moduleDir, '../../package.json'),
    resolve(moduleDir, '../../packages/server/package.json'),
    resolve(process.cwd(), 'packages/server/package.json'),
    resolve(process.cwd(), 'package.json'),
  ];
  for (const candidate of candidates) {
    const ver = readVersionFromPackageJson(candidate);
    if (ver) return ver;
  }
  return '0.0.0';
}
