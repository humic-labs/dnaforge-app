import { Page, Locator, expect } from '@playwright/test';

export class CloseConfirmationDialog {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  get dialog(): Locator {
    return this.page.locator('[role="dialog"]');
  }

  get title(): Locator {
    return this.page.locator('text=Do you want to save changes?');
  }

  get saveButton(): Locator {
    return this.dialog.getByRole('button', { name: 'Save', exact: true });
  }

  get dontSaveButton(): Locator {
    return this.page.locator('button:has-text("Don\'t Save")');
  }

  get cancelButton(): Locator {
    return this.dialog.locator('button:has-text("Cancel")');
  }

  getFilenameText(filename: string): Locator {
    return this.dialog.locator(`text=${filename}`);
  }

  async clickSave(): Promise<void> {
    await this.saveButton.click();
  }

  async clickDontSave(): Promise<void> {
    await this.dontSaveButton.click();
  }

  async clickCancel(): Promise<void> {
    await this.cancelButton.click();
  }

  async pressEscape(): Promise<void> {
    await this.page.keyboard.press('Escape');
  }

  async pressEnter(): Promise<void> {
    await this.page.keyboard.press('Enter');
  }

  async expectVisible(): Promise<void> {
    await expect(this.title).toBeVisible();
    await expect(this.saveButton).toBeVisible();
    await expect(this.dontSaveButton).toBeVisible();
    await expect(this.cancelButton).toBeVisible();
  }

  async expectNotVisible(timeout = 2000): Promise<void> {
    await expect(this.title).not.toBeVisible({ timeout });
  }

  async expectFilename(filename: string): Promise<void> {
    await expect(this.getFilenameText(filename)).toBeVisible();
  }
}
