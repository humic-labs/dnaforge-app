import type { Clipboard, ClipboardBookmark } from 'electron';

type ClipboardPayload =
  | { kind: 'blob'; bytes: number[] }
  | { kind: 'bookmark'; value: ClipboardBookmark };

export type NativeClipboardFormats = Array<Record<string, ClipboardPayload>>;

export async function captureNativeClipboardFormats({
  clipboard,
}: {
  clipboard: Clipboard;
}): Promise<NativeClipboardFormats> {
  return Promise.all(
    (await clipboard.read())
      .filter((item) => item.types.length > 0)
      .map(async (item) =>
        Object.fromEntries(
          await Promise.all(
            [...item.types].sort().map(async (type) => {
              const value = await item.getType(type);
              const payload: ClipboardPayload =
                value instanceof Blob
                  ? { kind: 'blob', bytes: [...new Uint8Array(await value.arrayBuffer())] }
                  : { kind: 'bookmark', value: { title: value.title, url: value.url } };
              return [type, payload];
            })
          )
        )
      )
  );
}

export async function restoreNativeClipboardFormats(
  {
    clipboard,
    ClipboardItem,
  }: { clipboard: Clipboard; ClipboardItem: typeof import('electron').ClipboardItem },
  snapshot: NativeClipboardFormats
): Promise<void> {
  if (snapshot.length === 0) {
    clipboard.clear();
    return;
  }
  await clipboard.write(
    snapshot.map(
      (item) =>
        new ClipboardItem(
          Object.fromEntries(
            Object.entries(item).map(([type, payload]) => [
              type,
              payload.kind === 'blob'
                ? new Blob([new Uint8Array(payload.bytes)], { type })
                : payload.value,
            ])
          )
        )
    )
  );
}
