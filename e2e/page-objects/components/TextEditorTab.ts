import { Page, Locator, expect } from '@playwright/test';

export class TextEditorTab {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  static async open(row: Locator, timeout?: number): Promise<TextEditorTab> {
    await row.dblclick();
    const editor = new TextEditorTab(row.page());
    await editor.waitForLoad(timeout);
    return editor;
  }

  get container(): Locator {
    return this.page.getByTestId('text-viewer-tab');
  }

  private get editorRoot(): Locator {
    return this.page.getByTestId('text-editor');
  }

  private get editorContent(): Locator {
    return this.editorRoot.locator('.cm-content');
  }

  get filename(): Locator {
    return this.page.getByTestId('text-editor-filename');
  }

  get languageType(): Locator {
    return this.page.getByTestId('text-editor-language');
  }

  get modifiedIndicator(): Locator {
    return this.page.locator('span.text-warning:has-text("Modified")');
  }

  get savedIndicator(): Locator {
    return this.page.locator('text=Saved!');
  }

  get saveButton(): Locator {
    return this.page.locator('button:has-text("Save")').first();
  }

  get discardButton(): Locator {
    return this.page.locator('button:has-text("Discard")');
  }

  get copyPathButton(): Locator {
    return this.page.locator('button:has-text("Copy Path")');
  }

  get lineNumbersToggle(): Locator {
    return this.page.locator('[title="Toggle line numbers"]');
  }

  get wordWrapToggle(): Locator {
    return this.page.locator('[title="Toggle word wrap"]');
  }

  get statusBar(): Locator {
    return this.page.getByTestId('text-editor-status');
  }

  get utf8Indicator(): Locator {
    return this.page.locator('text=UTF-8');
  }

  get unsavedIndicator(): Locator {
    return this.page
      .getByTestId('text-editor-status')
      .locator('span.text-warning:has-text("Unsaved")');
  }

  get lineCount(): Locator {
    return this.page.locator('text=/\\d+ lines/');
  }

  get loadingSpinner(): Locator {
    return this.page.locator('text=Loading file...');
  }

  async waitForLoad(timeout = 5000): Promise<void> {
    await expect(this.loadingSpinner).not.toBeVisible({ timeout });
    await expect(this.editorContent).toBeVisible({ timeout });
  }

  async focus(): Promise<void> {
    await this.editorContent.click();
  }

  async getContent(): Promise<string> {
    return (await this.editorContent.locator('.cm-line').allTextContents()).join('\n');
  }

  async setContent(content: string): Promise<void> {
    await this.editorContent.click();

    await this.page.keyboard.press('ControlOrMeta+a');
    await this.page.keyboard.press('Delete');
    if (content.length > 0) {
      await this.page.keyboard.insertText(content);
    }
  }

  async typeContent(content: string): Promise<void> {
    await this.editorContent.click();
    await this.page.keyboard.press('ControlOrMeta+End');
    await this.page.keyboard.type(content);
  }

  async clickSave(): Promise<void> {
    await this.saveButton.click();
  }

  async clickDiscard(): Promise<void> {
    await this.discardButton.click();
  }

  async saveWithKeyboard(): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+s');
  }

  async replaceAndSaveWithKeyboard(contents: string): Promise<void> {
    await this.expectNotModified();
    await this.setContent(contents);
    await this.expectModified();
    await this.expectContent(contents);
    await this.saveWithKeyboard();
    await this.expectSaveSuccess();
    await this.expectNotModified();
  }

  async copyPath(): Promise<void> {
    await this.copyPathButton.click();
  }

  async toggleLineNumbers(): Promise<void> {
    await this.lineNumbersToggle.click();
  }

  async toggleWordWrap(): Promise<void> {
    await this.wordWrapToggle.click();
  }

  async expectVisible(): Promise<void> {
    await expect(this.editorContent).toBeVisible();
  }

  async expectNotVisible(): Promise<void> {
    await expect(this.editorContent).not.toBeVisible();
  }

  async expectCodeMirrorSurface(): Promise<void> {
    await expect(this.editorRoot.locator('.cm-editor')).toBeVisible();
    await expect(this.page.getByTestId('text-editor-textarea')).toHaveCount(0);
  }

  async expectModified(): Promise<void> {
    await expect(this.modifiedIndicator).toBeVisible();
    await expect(this.unsavedIndicator).toBeVisible();
    await expect(this.saveButton).toBeVisible();
    await expect(this.discardButton).toBeVisible();
  }

  async expectNotModified(): Promise<void> {
    await expect(this.modifiedIndicator).not.toBeVisible();
    await expect(this.unsavedIndicator).not.toBeVisible();
  }

  async expectSaveSuccess(timeout = 3000): Promise<void> {
    await expect(this.savedIndicator).toBeVisible({ timeout });
  }

  async expectContent(content: string): Promise<void> {
    await expect.poll(() => this.getContent(), { timeout: 3000 }).toBe(content);
  }

  async expectContentContains(substring: string): Promise<void> {
    await expect.poll(() => this.getContent(), { timeout: 3000 }).toContain(substring);
  }

  async expectFilename(name: string): Promise<void> {
    await expect(this.filename).toContainText(name);
  }

  async expectLanguageType(type: string): Promise<void> {
    await expect(this.languageType).toContainText(type);
  }

  async expectUtf8(): Promise<void> {
    await expect(this.utf8Indicator).toBeVisible();
  }

  async expectLineCount(): Promise<void> {
    await expect(this.lineCount).toBeVisible();
  }
}
