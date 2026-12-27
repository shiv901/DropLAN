import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  copyValidatedFileById,
  openValidatedFileById,
  previewValidatedFileById,
  resolveAndValidateDownloadFile,
  showValidatedFileInFolderById,
  trashValidatedFileById,
  type FileIpcDeps,
} from './fileIpc';

describe('Electron ID-Based File IPC Guards', () => {
  let dlDir: string;
  let outsideDir: string;

  beforeEach(() => {
    dlDir = mkdtempSync(join(tmpdir(), 'droplan-ipc-dl-'));
    outsideDir = mkdtempSync(join(tmpdir(), 'droplan-ipc-out-'));
  });

  afterEach(() => {
    rmSync(dlDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  function makeDeps(locations: Record<string, string>): FileIpcDeps {
    return {
      fetchFileLocation: async (fileId) =>
        fileId in locations ? { id: fileId, diskPath: locations[fileId] } : null,
      getDownloadFolder: () => dlDir,
      openPath: vi.fn(async () => ''),
      previewFile: vi.fn(),
      showItemInFolder: vi.fn(),
      copyFile: vi.fn(),
      trashItem: vi.fn(async () => {}),
      confirmDangerousOpen: vi.fn(async () => false),
    };
  }

  it('rejects unknown ids, deleted files, outside-folder paths, and files replaced by symlinks after upload', async () => {
    const validFile = join(dlDir, 'photo.jpg');
    writeFileSync(validFile, 'img');
    const outsideFile = join(outsideDir, 'secret.txt');
    writeFileSync(outsideFile, 'secret');
    const deletedPath = join(dlDir, 'gone.txt');
    const swappedLink = join(dlDir, 'swapped.txt');
    symlinkSync(outsideFile, swappedLink);

    const deps = makeDeps({
      'id-valid': validFile,
      'id-outside': outsideFile,
      'id-deleted': deletedPath,
      'id-swapped': swappedLink,
    });

    expect((await resolveAndValidateDownloadFile('id-unknown', deps)).ok).toBe(false);
    expect((await resolveAndValidateDownloadFile('../traversal', deps)).ok).toBe(false);
    expect((await resolveAndValidateDownloadFile('id-deleted', deps)).ok).toBe(false);
    expect((await resolveAndValidateDownloadFile('id-outside', deps)).ok).toBe(false);
    expect((await resolveAndValidateDownloadFile('id-swapped', deps)).ok).toBe(false);

    expect((await trashValidatedFileById('id-unknown', deps)).ok).toBe(false);
    expect((await trashValidatedFileById('id-deleted', deps)).ok).toBe(false);
    expect((await trashValidatedFileById('id-swapped', deps)).ok).toBe(false);
    expect(deps.trashItem).not.toHaveBeenCalled();

    expect((await copyValidatedFileById('id-unknown', deps)).ok).toBe(false);
    expect((await copyValidatedFileById('id-outside', deps)).ok).toBe(false);
    expect((await copyValidatedFileById('id-swapped', deps)).ok).toBe(false);
    expect(deps.copyFile).not.toHaveBeenCalled();
    expect(await copyValidatedFileById('id-valid', deps)).toEqual({ ok: true });
    expect(deps.copyFile).toHaveBeenCalledWith(expect.stringContaining('photo.jpg'));
  });

  it('prompts only for dangerous types on Open (Cancel blocks shell.openPath; Open anyway runs it) and never prompts on Preview or Reveal', async () => {
    const dangerousFile = join(dlDir, 'run.command');
    writeFileSync(dangerousFile, '#!/bin/sh\necho hi\n');
    const safePdf = join(dlDir, 'guide.pdf');
    writeFileSync(safePdf, '%PDF-1.4');

    const deps = makeDeps({
      'id-cmd': dangerousFile,
      'id-pdf': safePdf,
    });

    // Preview & Reveal never trigger confirmation prompt even on dangerous file
    expect(await previewValidatedFileById('id-cmd', deps)).toEqual({ ok: true });
    expect(deps.previewFile).toHaveBeenCalledWith(
      expect.stringContaining('run.command'),
      'run.command'
    );
    expect(await showValidatedFileInFolderById('id-cmd', deps)).toEqual({ ok: true });
    expect(deps.showItemInFolder).toHaveBeenCalledWith(expect.stringContaining('run.command'));
    expect(deps.confirmDangerousOpen).not.toHaveBeenCalled();

    // Open dangerous -> Cancel does NOT call openPath
    const cancelRes = await openValidatedFileById('id-cmd', deps);
    expect(cancelRes).toEqual({ ok: false, cancelled: true });
    expect(deps.confirmDangerousOpen).toHaveBeenCalledWith('run.command');
    expect(deps.openPath).not.toHaveBeenCalled();

    // Open dangerous -> Confirm calls openPath with resolved realPath
    vi.mocked(deps.confirmDangerousOpen).mockResolvedValueOnce(true);
    const confirmRes = await openValidatedFileById('id-cmd', deps);
    expect(confirmRes).toEqual({ ok: true });
    expect(deps.openPath).toHaveBeenCalledTimes(1);

    // Open normal PDF -> opens directly without confirmation prompt
    const pdfRes = await openValidatedFileById('id-pdf', deps);
    expect(pdfRes).toEqual({ ok: true });
    expect(deps.openPath).toHaveBeenCalledTimes(2);
    expect(deps.confirmDangerousOpen).toHaveBeenCalledTimes(2);
  });
});
