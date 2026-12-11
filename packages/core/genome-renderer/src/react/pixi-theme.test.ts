// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type { RenderState } from '@waypoint/genome-renderer';
import { installWebGLThemeObserver } from './pixi-theme';

afterEach(() => document.documentElement.classList.remove('dark'));

it('asks for a new frame each time the document theme changes', async () => {
  const stateRef = { current: { themeMode: 'light' } as RenderState };
  const onThemeChange = vi.fn();
  const dispose = installWebGLThemeObserver({ stateRef, appRef: { current: null }, onThemeChange });
  expect(onThemeChange).not.toHaveBeenCalled();

  document.documentElement.classList.add('dark');
  await vi.waitFor(() => expect(onThemeChange).toHaveBeenCalledTimes(1));
  expect(stateRef.current.themeMode).toBe('dark');

  document.documentElement.classList.add('unrelated');
  document.documentElement.classList.remove('dark');
  await vi.waitFor(() => expect(onThemeChange).toHaveBeenCalledTimes(2));
  expect(stateRef.current.themeMode).toBe('light');

  dispose?.();
  document.documentElement.classList.remove('unrelated');
});
