import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { closeIndexedApp, launchIndexedApp } from '../indexed-view/harness';
import {
  defaultNodeAppDataRoot,
  DNAFORGE_REFERENCE_ASSET_CACHE_ROOT_ENV as cacheRootKey,
  DNAFORGE_REFERENCE_ASSET_ROOT_ENV as writableRootKey,
} from '../../../apps/desktop/src/main/reference-assets/reference-asset-cache-root';

export async function prepareCompleteGrch38(page: Page): Promise<void> {
  const prepared = await page.evaluate(async () => {
    const result = await window.electronAPI.referenceAssets.installHosted({
      catalogId: 'grch38',
      themeMode: 'light',
      intent: 'require-ready',
    });
    return {
      status: result.status,
      assemblyId: result.entry.id,
      members: result.entry.members.length,
    };
  });
  expect(prepared).toEqual({ status: 'ready', assemblyId: 'grch38', members: 24 });
}

export async function usePublishedGrch38(
  workerIndex: number,
  use: () => Promise<void>
): Promise<void> {
  const applicationData = join(defaultNodeAppDataRoot(), 'DNAForge');
  mkdirSync(applicationData, { recursive: true });
  const root = mkdtempSync(join(applicationData, 'grch38-e2e-'));
  const previousWritableRoot = process.env[writableRootKey];
  const previousCacheRoot = process.env[cacheRootKey];
  process.env[writableRootKey] = root;
  try {
    const indexed = await launchIndexedApp(`grch38-preparation-${process.pid}-${workerIndex}`, {
      sidecarMode: 'isolated',
    });
    try {
      await prepareCompleteGrch38(indexed.page);
    } finally {
      await closeIndexedApp(indexed);
    }
    delete process.env[writableRootKey];
    process.env[cacheRootKey] = root;
    await use();
  } finally {
    if (previousWritableRoot === undefined) delete process.env[writableRootKey];
    else process.env[writableRootKey] = previousWritableRoot;
    if (previousCacheRoot === undefined) delete process.env[cacheRootKey];
    else process.env[cacheRootKey] = previousCacheRoot;
    rmSync(root, { recursive: true, force: true });
  }
}
