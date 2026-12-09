export function createNativeInvokeTransport(
  handlers: Map<string, (...args: unknown[]) => unknown>,
  sender: () => unknown,
  onInvoke?: (channel: string) => void
) {
  return {
    ipcMain: {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
        handlers.set(channel, handler),
    },
    ipcRenderer: {
      invoke: async (channel: string, ...args: unknown[]) => {
        onInvoke?.(channel);
        const handler = handlers.get(channel);
        if (!handler) throw new Error(`Missing native handler: ${channel}`);
        return handler({ sender: sender() }, ...args);
      },
    },
  };
}
