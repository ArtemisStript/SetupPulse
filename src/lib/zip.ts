import { inflateRawSync } from 'zlib';

export function extractCsvFromZipBuffer(buf: Buffer): string | null {
  let offset = 0;
  while (offset <= buf.length - 46) {
    if (buf.readUInt32LE(offset) === 0x02014b50) {
      const compressionMethod = buf.readUInt16LE(offset + 10);
      const compressedSize = buf.readUInt32LE(offset + 20);
      const fileNameLength = buf.readUInt16LE(offset + 28);
      const extraFieldLength = buf.readUInt16LE(offset + 30);
      const fileCommentLength = buf.readUInt16LE(offset + 32);
      const localHeaderOffset = buf.readUInt32LE(offset + 42);

      if (
        localHeaderOffset + 30 <= buf.length &&
        buf.readUInt32LE(localHeaderOffset) === 0x04034b50
      ) {
        const localFnLen = buf.readUInt16LE(localHeaderOffset + 26);
        const localExLen = buf.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + localFnLen + localExLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd <= buf.length) {
          const slice = buf.subarray(dataStart, dataEnd);
          if (compressionMethod === 8) {
            return inflateRawSync(slice).toString('utf8');
          }
          if (compressionMethod === 0) {
            return slice.toString('utf8');
          }
        }
      }
      offset += 46 + fileNameLength + extraFieldLength + fileCommentLength;
    } else {
      offset += 1;
    }
  }
  return null;
}
