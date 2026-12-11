export function createProjectionCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  canvas.getBoundingClientRect = () => ({
    x: 10,
    y: 20,
    left: 10,
    top: 20,
    right: 510,
    bottom: 320,
    width: 500,
    height: 300,
    toJSON: () => ({}),
  });
  Object.defineProperty(document, 'elementFromPoint', { value: () => canvas, configurable: true });
  return canvas;
}

export function pointer(canvas: HTMLCanvasElement, type: string, x: number, y: number) {
  canvas.dispatchEvent(
    new MouseEvent(type, { clientX: 10 + x / 2, clientY: 20 + y / 2, button: 0, bubbles: true })
  );
}
