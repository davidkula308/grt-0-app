const crypto = require("crypto");
const zlib = require("zlib");

// Builds the Android download on the fly: the launcher name is written into
// the binary AndroidManifest.xml, the APK is re-zipped and signed with the
// APK Signature Scheme v2 so it installs as an update of the same app.

const ANDROID_NS = "http://schemas.android.com/apk/res/android";
const SIGNATURE_ALGORITHM_RSA_PKCS1_SHA256 = 0x0103;
const APK_SIGNING_BLOCK_ID_V2 = 0x7109871a;
const APK_SIGNING_BLOCK_MAGIC = Buffer.from("APK Sig Block 42", "utf8");
const DIGEST_CHUNK_SIZE = 1024 * 1024;

const ZIP_LOCAL_HEADER = 0x04034b50;
const ZIP_CENTRAL_HEADER = 0x02014b50;
const ZIP_EOCD = 0x06054b50;

const CHUNK_TYPE_STRING_POOL = 0x0001;
const CHUNK_TYPE_XML = 0x0003;
const CHUNK_TYPE_START_ELEMENT = 0x0102;
const CHUNK_TYPE_END_ELEMENT = 0x0103;
const TYPE_STRING = 0x03;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function findEndOfCentralDirectory(zip) {
  const minOffset = Math.max(0, zip.length - 22 - 0xffff);
  for (let i = zip.length - 22; i >= minOffset; i--) {
    if (zip.readUInt32LE(i) === ZIP_EOCD) return i;
  }
  throw new Error("Not a valid APK archive: central directory not found.");
}

function readZipEntries(zip) {
  const eocd = findEndOfCentralDirectory(zip);
  const count = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(offset) !== ZIP_CENTRAL_HEADER) throw new Error("Not a valid APK archive: corrupt central directory.");
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    entries.push({
      name: zip.toString("utf8", offset + 46, offset + 46 + nameLength),
      method: zip.readUInt16LE(offset + 10),
      compSize: zip.readUInt32LE(offset + 20),
      localOffset: zip.readUInt32LE(offset + 42),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipEntry(zip, entry) {
  if (zip.readUInt32LE(entry.localOffset) !== ZIP_LOCAL_HEADER) throw new Error("Not a valid APK archive: corrupt local header.");
  const start = entry.localOffset + 30 + zip.readUInt16LE(entry.localOffset + 26) + zip.readUInt16LE(entry.localOffset + 28);
  const raw = zip.subarray(start, start + entry.compSize);
  return entry.method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw);
}

function readStringPoolLayout(manifest) {
  const chunkOffset = manifest.readUInt16LE(2);
  if (manifest.readUInt16LE(chunkOffset) !== CHUNK_TYPE_STRING_POOL) throw new Error("Manifest has no string pool.");
  return {
    chunkOffset,
    headerSize: manifest.readUInt16LE(chunkOffset + 2),
    chunkSize: manifest.readUInt32LE(chunkOffset + 4),
    stringCount: manifest.readUInt32LE(chunkOffset + 8),
    styleCount: manifest.readUInt32LE(chunkOffset + 12),
    flags: manifest.readUInt32LE(chunkOffset + 16),
    stringsStart: manifest.readUInt32LE(chunkOffset + 20),
  };
}

function decodePoolString(manifest, layout, index) {
  const offset = manifest.readUInt32LE(layout.chunkOffset + layout.headerSize + index * 4);
  let pos = layout.chunkOffset + layout.stringsStart + offset;
  if (layout.flags & 0x100) {
    let charLength = manifest[pos++];
    if (charLength & 0x80) charLength = ((charLength & 0x7f) << 8) | manifest[pos++];
    let byteLength = manifest[pos++];
    if (byteLength & 0x80) byteLength = ((byteLength & 0x7f) << 8) | manifest[pos++];
    return { value: manifest.toString("utf8", pos, pos + byteLength), charLength };
  }
  let charLength = manifest.readUInt16LE(pos);
  pos += 2;
  if (charLength & 0x8000) {
    charLength = ((charLength & 0x7fff) << 16) | manifest.readUInt16LE(pos);
    pos += 2;
  }
  return { value: manifest.toString("utf16le", pos, pos + charLength * 2), charLength };
}

function encodePoolString(value, utf8) {
  if (utf8) {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([encodeLength8(value.length), encodeLength8(bytes.length), bytes, Buffer.from([0])]);
  }
  const bytes = Buffer.from(value, "utf16le");
  const length = bytes.length / 2;
  if (length > 0x7fff) throw new Error("Application name is too long for the Android manifest.");
  const prefix = Buffer.alloc(2);
  prefix.writeUInt16LE(length, 0);
  return Buffer.concat([prefix, bytes, Buffer.from([0, 0])]);
}

function encodeLength8(value) {
  if (value > 0x7fff) throw new Error("Application name is too long for the Android manifest.");
  return value > 0x7f ? Buffer.from([0x80 | ((value >>> 8) & 0x7f), value & 0xff]) : Buffer.from([value]);
}

function replaceStringPoolValue(manifest, targetIndex, newValue) {
  const layout = readStringPoolLayout(manifest);
  const utf8 = (layout.flags & 0x100) !== 0;
  const parts = [];
  const offsets = [];
  let dataLength = 0;
  for (let i = 0; i < layout.stringCount; i++) {
    const value = i === targetIndex ? newValue : decodePoolString(manifest, layout, i).value;
    const encoded = encodePoolString(value, utf8);
    offsets.push(dataLength);
    parts.push(encoded);
    dataLength += encoded.length;
  }
  const padding = (4 - (dataLength % 4)) % 4;
  const stringsStart = layout.headerSize + layout.stringCount * 4 + layout.styleCount * 4;
  const poolSize = stringsStart + dataLength + padding;
  const pool = Buffer.alloc(poolSize);
  pool.writeUInt16LE(CHUNK_TYPE_STRING_POOL, 0);
  pool.writeUInt16LE(layout.headerSize, 2);
  pool.writeUInt32LE(poolSize, 4);
  pool.writeUInt32LE(layout.stringCount, 8);
  pool.writeUInt32LE(layout.styleCount, 12);
  pool.writeUInt32LE(layout.flags, 16);
  pool.writeUInt32LE(stringsStart, 20);
  pool.writeUInt32LE(layout.styleCount ? layout.headerSize + layout.stringCount * 4 + layout.styleCount * 4 + dataLength + padding : 0, 24);
  offsets.forEach((offset, i) => pool.writeUInt32LE(offset, layout.headerSize + i * 4));
  let cursor = stringsStart;
  for (const part of parts) {
    part.copy(pool, cursor);
    cursor += part.length;
  }
  const rebuilt = Buffer.concat([manifest.subarray(0, layout.chunkOffset), pool, manifest.subarray(layout.chunkOffset + layout.chunkSize)]);
  rebuilt.writeUInt32LE(rebuilt.length, 4);
  return rebuilt;
}

// Walks the binary XML events and returns the string-pool index used by the
// <application android:label="..."> attribute.
function findApplicationLabelIndex(manifest) {
  const layout = readStringPoolLayout(manifest);
  const nameOf = (index) => decodePoolString(manifest, layout, index).value;
  const elementStack = [];
  let pos = layout.chunkOffset + layout.chunkSize;
  while (pos + 8 <= manifest.length) {
    const chunkType = manifest.readUInt16LE(pos);
    const chunkHeader = manifest.readUInt16LE(pos + 2);
    const chunkSize = manifest.readUInt32LE(pos + 4);
    if (!chunkSize) break;
    if (chunkType === CHUNK_TYPE_START_ELEMENT) {
      const ext = pos + chunkHeader;
      const elementName = nameOf(manifest.readUInt32LE(ext + 4));
      elementStack.push(elementName);
      if (elementName === "application") {
        const attributeStart = manifest.readUInt16LE(ext + 8);
        const attributeSize = manifest.readUInt16LE(ext + 10);
        const attributeCount = manifest.readUInt16LE(ext + 12);
        for (let i = 0; i < attributeCount; i++) {
          const attr = ext + attributeStart + i * attributeSize;
          const attrName = nameOf(manifest.readUInt32LE(attr + 4));
          const dataType = manifest[attr + 15];
          const data = manifest.readUInt32LE(attr + 16);
          if (attrName === "label" && dataType === TYPE_STRING) return data;
        }
        throw new Error("Manifest <application> has no string label to replace.");
      }
    } else if (chunkType === CHUNK_TYPE_END_ELEMENT) {
      elementStack.pop();
    }
    pos += chunkSize;
  }
  throw new Error("Manifest has no <application> element.");
}

function setManifestLabel(manifest, appLabel) {
  if (manifest.readUInt16LE(0) !== CHUNK_TYPE_XML) throw new Error("Not a binary Android manifest.");
  const labelIndex = findApplicationLabelIndex(manifest);
  return replaceStringPoolValue(manifest, labelIndex, appLabel);
}

function readManifestLabel(manifest) {
  const layout = readStringPoolLayout(manifest);
  return decodePoolString(manifest, layout, findApplicationLabelIndex(manifest)).value;
}

function writeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const stored = entry.store;
    const payload = stored ? entry.data : zlib.deflateRawSync(entry.data, { level: 9 });

    let extraLength = 0;
    if (stored) {
      const dataOffsetWithoutExtra = offset + 30 + name.length;
      const pad = (4 - (dataOffsetWithoutExtra % 4)) % 4;
      extraLength = pad === 0 ? 0 : pad < 4 ? pad + 4 : pad;
    }

    const local = Buffer.alloc(30 + name.length + extraLength);
    local.writeUInt32LE(ZIP_LOCAL_HEADER, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extraLength, 28);
    name.copy(local, 30);
    if (extraLength >= 4) {
      local.writeUInt16LE(0, 30 + name.length);
      local.writeUInt16LE(extraLength - 4, 32 + name.length);
    }

    chunks.push(local, payload);

    const record = Buffer.alloc(46 + name.length);
    record.writeUInt32LE(ZIP_CENTRAL_HEADER, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt16LE(stored ? 0 : 8, 10);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(payload.length, 20);
    record.writeUInt32LE(entry.data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    name.copy(record, 46);
    central.push(record);

    offset += local.length + payload.length;
  }

  const centralDirectory = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(ZIP_EOCD, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...chunks, centralDirectory, eocd]);
}

function lengthPrefixed(buffer) {
  const result = Buffer.alloc(4 + buffer.length);
  result.writeUInt32LE(buffer.length, 0);
  buffer.copy(result, 4);
  return result;
}

function algorithmWithValue(value) {
  const header = Buffer.alloc(4);
  header.writeUInt32LE(SIGNATURE_ALGORITHM_RSA_PKCS1_SHA256, 0);
  return Buffer.concat([header, lengthPrefixed(value)]);
}

// The chunked digest treats each section separately: the ZIP entries, the
// central directory, and the end-of-central-directory record. Each section is
// split into 1 MiB chunks (none for empty sections) and the chunk digests are
// combined into the final content digest.
function computeChunkedDigest(sections) {
  const digests = [];
  for (const section of sections) {
    for (let offset = 0; offset < section.length; offset += DIGEST_CHUNK_SIZE) {
      const chunk = section.subarray(offset, Math.min(offset + DIGEST_CHUNK_SIZE, section.length));
      const header = Buffer.alloc(5);
      header[0] = 0xa5;
      header.writeUInt32LE(chunk.length, 1);
      digests.push(crypto.createHash("sha256").update(header).update(chunk).digest());
    }
  }
  const header = Buffer.alloc(5);
  header[0] = 0x5a;
  header.writeUInt32LE(digests.length, 1);
  return crypto.createHash("sha256").update(header).update(Buffer.concat(digests)).digest();
}

function signZipV2(zip, privateKeyPem, certificateDer) {
  const eocdOffset = findEndOfCentralDirectory(zip);
  const centralDirectoryOffset = zip.readUInt32LE(eocdOffset + 16);
  const sections = [
    zip.subarray(0, centralDirectoryOffset),
    zip.subarray(centralDirectoryOffset, eocdOffset),
    zip.subarray(eocdOffset),
  ];
  const digest = computeChunkedDigest(sections);

  const digests = lengthPrefixed(lengthPrefixed(algorithmWithValue(digest)));
  const certificates = lengthPrefixed(lengthPrefixed(certificateDer));
  const additionalAttributes = lengthPrefixed(Buffer.alloc(0));
  const signedData = Buffer.concat([digests, certificates, additionalAttributes]);

  const privateKey = crypto.createPrivateKey(privateKeyPem);
  const signature = crypto.sign("sha256", signedData, privateKey);
  const signatures = lengthPrefixed(lengthPrefixed(algorithmWithValue(signature)));
  const publicKey = lengthPrefixed(crypto.createPublicKey(privateKey).export({ type: "spki", format: "der" }));

  const signer = Buffer.concat([lengthPrefixed(signedData), signatures, publicKey]);
  const v2BlockValue = lengthPrefixed(lengthPrefixed(signer));

  const pairHeader = Buffer.alloc(12);
  pairHeader.writeUInt32LE(4 + v2BlockValue.length, 0);
  pairHeader.writeUInt32LE(APK_SIGNING_BLOCK_ID_V2, 8);
  const pair = Buffer.concat([pairHeader, v2BlockValue]);

  const blockSize = pair.length + 8 + APK_SIGNING_BLOCK_MAGIC.length;
  const blockHeader = Buffer.alloc(8);
  blockHeader.writeUInt32LE(blockSize, 0);
  blockHeader.writeUInt32LE(0, 4);
  const blockFooter = Buffer.alloc(8);
  blockFooter.writeUInt32LE(blockSize, 0);
  blockFooter.writeUInt32LE(0, 4);
  const signingBlock = Buffer.concat([blockHeader, pair, blockFooter, APK_SIGNING_BLOCK_MAGIC]);

  const eocd = Buffer.from(zip.subarray(eocdOffset));
  eocd.writeUInt32LE(centralDirectoryOffset + signingBlock.length, 16);

  return Buffer.concat([zip.subarray(0, centralDirectoryOffset), signingBlock, zip.subarray(centralDirectoryOffset, eocdOffset), eocd]);
}

function extractManifest(apk) {
  const entry = readZipEntries(apk).find((item) => item.name === "AndroidManifest.xml");
  if (!entry) throw new Error("APK has no AndroidManifest.xml.");
  return readZipEntry(apk, entry);
}

function sanitizeLabel(appName) {
  const cleaned = String(appName || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 40);
  return cleaned || "Bot";
}

function buildSignedApk({ templateApk, appName, privateKeyPem, certificateDer }) {
  const label = sanitizeLabel(appName);
  const templateEntries = readZipEntries(templateApk);
  const entries = [];
  for (const entry of templateEntries) {
    if (entry.name.startsWith("META-INF/")) continue;
    let data = readZipEntry(templateApk, entry);
    if (entry.name === "AndroidManifest.xml") data = setManifestLabel(data, label);
    const store = entry.method === 0 && entry.name !== "AndroidManifest.xml";
    entries.push({ name: entry.name, data, store });
  }
  entries.sort((a, b) => {
    const order = (name) => (name === "AndroidManifest.xml" ? 0 : name === "classes.dex" ? 3 : name === "resources.arsc" ? 2 : 1);
    return order(a.name) - order(b.name) || a.name.localeCompare(b.name);
  });

  const unsignedZip = writeZip(entries);
  return {
    label,
    apk: signZipV2(unsignedZip, privateKeyPem, certificateDer),
  };
}

module.exports = {
  buildSignedApk,
  extractManifest,
  readManifestLabel,
  sanitizeLabel,
  setManifestLabel,
};
