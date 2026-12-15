import type { Page } from '@playwright/test';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

export interface SequenceState {
  sequence: string;
  length: number;
  annotations: Array<{
    name: string;
    type: string;
    start: number;
    end: number;
    direction?: number;
    qualifiers?: Record<string, string[]>;
  }>;
  circular?: boolean;
}

export class TestHarness {
  constructor(private page: Page) {}

  async getSequence(documentId: string): Promise<SequenceState | null> {
    return this.page.evaluate(
      (id) => (window as unknown as DesktopTestWindow).__testHarness?.getSequence(id) ?? null,
      documentId
    );
  }

  async getSequenceVersion(documentId: string): Promise<number> {
    return this.page.evaluate(
      (id) => (window as unknown as DesktopTestWindow).__testHarness?.getSequenceVersion(id) ?? 0,
      documentId
    );
  }

  async isDirty(documentId: string): Promise<boolean> {
    return this.page.evaluate(
      (id) => (window as unknown as DesktopTestWindow).__testHarness?.isDirty(id) ?? false,
      documentId
    );
  }

  async getFileContent(filePath: string): Promise<string | null> {
    return this.page.evaluate(
      (fp) => (window as unknown as DesktopTestWindow).__testHarness?.getFileContent(fp) ?? null,
      filePath
    );
  }

  async getOpenSequenceDocumentIds(): Promise<string[]> {
    return this.page.evaluate(
      () =>
        (window as unknown as DesktopTestWindow).__testHarness?.getOpenSequenceDocumentIds() ?? []
    );
  }

  async isAvailable(): Promise<boolean> {
    return this.page.evaluate(() => !!(window as unknown as DesktopTestWindow).__testHarness);
  }

  async injectFile(filePath: string, content: string): Promise<void> {
    await this.page.evaluate(
      ({ fp, c }) =>
        (window as unknown as DesktopTestWindow).__mockUtils?.setMockFileContent(fp, c),
      { fp: filePath, c: content }
    );
  }
}
