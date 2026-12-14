import type { Locator } from '@playwright/test';

export type SettingsPickerStyle = {
  height: string;
  radius: string;
  font: string;
  weight: string;
  background: string;
  border: string;
  padding: string;
  caretColor: string;
  caretSize: string;
  stroke: string;
  path: string | null;
};

export async function settingsPickerStyle(picker: Locator): Promise<SettingsPickerStyle> {
  return picker.evaluate(async (node) => {
    getComputedStyle(node).backgroundColor;
    await Promise.all(
      node
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished.catch(() => undefined))
    );
    const field = getComputedStyle(node);
    const caret = node.querySelector('svg.wp-menu-caret');
    if (!caret) throw new Error('Picker bypassed the shared menu caret.');
    const glyph = getComputedStyle(caret);
    return {
      height: field.height,
      radius: field.borderRadius,
      font: field.fontSize,
      weight: field.fontWeight,
      background: field.backgroundColor,
      border: field.borderWidth,
      padding: `${field.paddingLeft} ${field.paddingRight}`,
      caretColor: glyph.color,
      caretSize: `${glyph.width} ${glyph.height}`,
      stroke: glyph.strokeWidth,
      path: caret.querySelector('path')?.getAttribute('d') ?? null,
    };
  });
}
