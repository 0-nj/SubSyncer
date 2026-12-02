/**
 * Total uncompressed size declared by an .xz file's indexes (every concatenated stream), read from the end
 * of the file without decompressing. Returns undefined when the layout is not a well-formed .xz file.
 * Used to refuse decompression bombs before any output is allocated.
 */
export function xzUncompressedSize(buf: Uint8Array): number | undefined {
 const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
 let end = buf.length, total = 0, streams = 0;
 while (end > 0) {
  // Stream padding: zero bytes in groups of four between or after streams.
  while (end >= 4 && view.getUint32(end - 4) === 0) end -= 4;
  if (end === 0) break;
  if (end < 24 || buf[end - 2] !== 0x59 || buf[end - 1] !== 0x5a) return; // footer magic "YZ"
  const footer = end - 12, indexSize = (view.getUint32(footer + 4, true) + 1) * 4, index = footer - indexSize;
  if (index < 12 || buf[index] !== 0) return;
  let pos = index + 1;
  const varint = () => {
   let value = 0, scale = 1;
   for (let i = 0; i < 9; i++) {
    if (pos >= footer) return;
    const byte = buf[pos++]!;
    value += (byte & 0x7f) * scale; scale *= 128;
    if (!(byte & 0x80)) return value;
   }
   return;
  };
  const records = varint();
  if (records === undefined || records > 100_000) return;
  let blocks = 0;
  for (let i = 0; i < records; i++) {
   const unpadded = varint(), uncompressed = varint();
   if (unpadded === undefined || uncompressed === undefined) return;
   blocks += Math.ceil(unpadded / 4) * 4;
   total += uncompressed;
   if (!Number.isSafeInteger(total) || !Number.isSafeInteger(blocks)) return;
  }
  const start = index - blocks - 12; // stream header is 12 bytes
  if (start < 0 || buf[start] !== 0xfd || buf[start + 1] !== 0x37 || buf[start + 2] !== 0x7a || buf[start + 3] !== 0x58 || buf[start + 4] !== 0x5a || buf[start + 5] !== 0x00) return;
  end = start;
  if (++streams > 64) return;
 }
 return streams ? total : undefined;
}
