function desktopPreviewUnavailable(): never {
  throw new Error('External document packages require the desktop app.');
}

export function createDesktopPreviewFallbacks() {
  return {
    openPreview: async () => desktopPreviewUnavailable(),
    adoptPreview: async () => desktopPreviewUnavailable(),
    releasePreview: async () => {},
    syncPreviewTabs: async () => {},
    savePreview: async () => desktopPreviewUnavailable(),
    readPreviewPackage: async () => desktopPreviewUnavailable(),
    resolvePreviewImportSource: async () => desktopPreviewUnavailable(),
    describeProjectPreviewPackage: async () => desktopPreviewUnavailable(),
    readPreviewPresentation: async () => desktopPreviewUnavailable(),
    readProjectPreviewPresentation: async () => desktopPreviewUnavailable(),
    readProjectPreviewPackage: async () => desktopPreviewUnavailable(),
  };
}
