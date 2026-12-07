function installCanvasContext(createContext: () => object) {
  HTMLCanvasElement.prototype.getContext = ((id: string) =>
    id === '2d' ? createContext() : null) as typeof HTMLCanvasElement.prototype.getContext;
}

export function installTextMeasurementContext(characterWidth: number) {
  installCanvasContext(() => ({
    font: '',
    measureText: (text: string) => ({ width: text.length * characterWidth }),
  }));
}

export function installTextDrawingContext() {
  installCanvasContext(() => ({
    font: '',
    fillStyle: '',
    textBaseline: '',
    scale: () => undefined,
    measureText: (text: string) => ({ width: text.length * 6 }),
    fillText: () => undefined,
    clearRect: () => undefined,
  }));
}
