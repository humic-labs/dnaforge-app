export function sangerRead(calls?: string) {
  const sequence = calls ?? 'AC';
  const peaks = calls ? Array.from(calls, (_, i) => i * 9 + 4) : [1, 4];
  const channelData = (channel: string) =>
    Array.from({ length: calls ? calls.length * 9 : 33_000 }, (_, i) => {
      if (!calls) return i % 17;
      const base = Math.floor(i / 9);
      const signal = calls[base] === channel ? 200 + ((base * 37) % 67) : 5;
      return Math.round(signal * Math.exp(-(((i % 9) - 4) ** 2) / 4));
    });
  const tags = [
    { tag: 'FWO_', id: 1, size: 1, values: [...Buffer.from('GATC')] },
    { tag: 'PBAS', id: 2, size: 1, values: [...Buffer.from(sequence)] },
    {
      tag: 'PCON',
      id: 2,
      size: 1,
      values: calls ? Array.from(calls, (_, i) => 25 + (i % 17)) : [27, 39],
    },
    { tag: 'PLOC', id: 2, size: 2, values: peaks },
    ...[9, 10, 11, 12].map((id) => ({
      tag: 'DATA',
      id,
      size: 2,
      values: channelData('GATC'[id - 9]),
    })),
  ];
  const offset = 34;
  let dataOffset = offset + tags.length * 28;
  const bytes = Buffer.alloc(
    dataOffset +
      tags.reduce(
        (sum, t) => sum + (t.values.length * t.size > 4 ? t.values.length * t.size : 0),
        0
      )
  );
  bytes.write('ABIF');
  bytes.writeUInt16BE(101, 4);
  bytes.writeInt32BE(tags.length, 18);
  bytes.writeInt32BE(offset, 26);
  tags.forEach(({ tag, id, size, values }, index) => {
    const entry = offset + index * 28;
    bytes.write(tag, entry);
    bytes.writeInt32BE(id, entry + 4);
    bytes.writeInt16BE(size, entry + 10);
    bytes.writeInt32BE(values.length, entry + 12);
    bytes.writeInt32BE(values.length * size, entry + 16);
    let payload = entry + 20;
    if (values.length * size > 4) {
      payload = dataOffset;
      bytes.writeInt32BE(payload, entry + 20);
      dataOffset += values.length * size;
    }
    for (let i = 0; i < values.length; i++) bytes.writeUIntBE(values[i], payload + i * size, size);
  });
  return new Uint8Array(bytes);
}
