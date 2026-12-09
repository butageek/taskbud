// Writes the Windows resources of taskbud.exe as a COFF object the Go linker
// links into the main package: rsrc_windows_amd64.syso (gitignored: the build
// script regenerates it from package.json's version).
//
//   RT_GROUP_ICON  id 1    the icon group. mygo's window classes load icon
//                          resource 1 (LoadIconW(hInstance, 1)), and Explorer
//                          shows it for the exe, its shortcut and its taskbar
//                          button (tools/install.ps1 points the Start menu
//                          shortcut at "<exe>,0")
//   RT_ICON        id 1..  the group's images, the PNGs of icons/icon.ico
//   RT_VERSION     id 1    the version information: what Explorer's Details
//                          tab shows and PowerShell's .VersionInfo reads
//                          (tools/check_winres.py reads it back as a gate)
//   RT_MANIFEST    id 1    the manifest a mygo build embeds: per-monitor DPI
//                          awareness, common controls, UTF-8 code page
//
// Adapted from mygo's own resource builder (cmd/mygo/winres.go, MIT), so an
// exe built here carries what a `mygo build` exe would. Zero dependencies;
// scripts/build-exe.mjs drives it.

const RT_ICON = 3;
const RT_GROUP_ICON = 14;
const RT_VERSION = 16;
const RT_MANIFEST = 24;
// The one language the strings are written in: en-US, Unicode.
const LANGUAGE = 0x0409;

/**
 * Parses a .ico of PNG payloads into [[size, Buffer], …], smallest first.
 */
export function parseIco(ico) {
  if (ico.readUInt16LE(2) !== 1) throw new Error("not an .ico: the type is not icon");
  const count = ico.readUInt16LE(4);
  const images = [];
  for (let i = 0; i < count; i++) {
    const e = 6 + 16 * i;
    const size = ico[e] === 0 ? 256 : ico[e];
    const bytes = ico.readUInt32LE(e + 8);
    const offset = ico.readUInt32LE(e + 12);
    images.push([size, ico.subarray(offset, offset + bytes)]);
  }
  return images;
}

/** GRPICONDIR: the icon group that points at the RT_ICON resources. */
function groupIcon(images) {
  const group = Buffer.alloc(6 + 14 * images.length);
  group.writeUInt16LE(1, 2); // type: icon
  group.writeUInt16LE(images.length, 4);
  images.forEach(([size, png], i) => {
    const e = 6 + i * 14;
    const dim = size >= 256 ? 0 : size;
    group[e] = dim;
    group[e + 1] = dim;
    group.writeUInt16LE(1, e + 4); // color planes
    group.writeUInt16LE(32, e + 6); // bits per pixel
    group.writeUInt32LE(png.length, e + 8);
    group.writeUInt16LE(i + 1, e + 12); // the RT_ICON's id
  });
  return group;
}

/** `1.2.3` as the four numbers of a fixed file info. */
function windowsVersion(version) {
  const out = [0, 0, 0, 0];
  version.split("-")[0].split(".").slice(0, 4).forEach((part, i) => {
    out[i] = Number.parseInt(part, 10) || 0;
  });
  return out;
}

/**
 * A node of a version resource: its length, the length of its value, its
 * type, a UTF-16 key, the value and the children, each aligned on 32 bits
 * from the node's start. wValueLength counts characters for text and bytes
 * for binary values.
 */
function node(key, { value, text }, children = []) {
  let b = Buffer.concat([Buffer.alloc(6), Buffer.from(`${key}\0`, "utf16le")]);
  const pad = () => {
    while (b.length % 4 !== 0) b = Buffer.concat([b, Buffer.from([0])]);
  };
  pad();
  if (value) b = Buffer.concat([b, value]);
  for (const child of children) {
    pad();
    b = Buffer.concat([b, child]);
  }
  b.writeUInt16LE(b.length, 0);
  b.writeUInt16LE(value ? (text ? value.length / 2 : value.length) : 0, 2);
  b.writeUInt16LE(text ? 1 : 0, 4);
  return b;
}

/** VS_VERSIONINFO: the fixed file info, then the strings and the translation. */
function versionInfo(strings, version) {
  const v = windowsVersion(version);
  const fixed = Buffer.alloc(52);
  fixed.writeUInt32LE(0xfeef04bd, 0); // dwSignature
  fixed.writeUInt32LE(0x00010000, 4); // dwStrucVersion
  fixed.writeUInt32LE(v[0] * 0x10000 + v[1], 8); // dwFileVersionMS
  fixed.writeUInt32LE(v[2] * 0x10000 + v[3], 12); // dwFileVersionLS
  fixed.copy(fixed, 16, 8, 16); // dwProductVersion is the file version
  fixed.writeUInt32LE(0x3f, 24); // dwFileFlagsMask
  fixed.writeUInt32LE(0x00040004, 32); // dwFileOS: VOS_NT_WINDOWS32
  fixed.writeUInt32LE(1, 36); // dwFileType: VFT_APP

  const table = Object.entries(strings)
    .filter(([, value]) => value)
    .map(([name, value]) => node(name, { value: Buffer.from(`${value}\0`, "utf16le"), text: true }));
  // A table's key is its language and code page, 1200 for Unicode.
  const stringTable = node(`${LANGUAGE.toString(16).padStart(4, "0")}04b0`, { text: true }, table);
  const translation = Buffer.from([LANGUAGE & 0xff, LANGUAGE >> 8, 0xb0, 0x04]); // (language, code page 1200)
  return node("VS_VERSION_INFO", { value: fixed }, [
    node("StringFileInfo", { text: true }, [stringTable]),
    node("VarFileInfo", { text: true }, [node("Translation", { value: translation })]),
  ]);
}

/** The manifest of a mygo build, for the app's identifier and version. */
function manifest(identifier, version) {
  const name = identifier.replace(/[^a-zA-Z0-9.-]/g, "");
  const v = windowsVersion(version);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity type="win32" name="${name}" version="${v[0]}.${v[1]}.${v[2]}.${v[3]}" processorArchitecture="*"/>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
      <activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>
    </windowsSettings>
  </application>
</assembly>
`;
}

/**
 * The .rsrc section: three levels of directories (type, id, language), the
 * data entries, then the data. Directory entries point to subdirectories by
 * offset from the section's start (high bit set); data entries hold virtual
 * addresses, which the linker computes from relocations.
 */
function resourceSection(res) {
  const types = [...res.keys()].sort((a, b) => a - b);
  const dirSize = (n) => 16 + 8 * n;
  let size = dirSize(types.length);
  let count = 0;
  for (const t of types) {
    size += dirSize(res.get(t).size) + res.get(t).size * dirSize(1);
    count += res.get(t).size;
  }
  const entriesAt = size;
  const dataAt = entriesAt + 16 * count;

  const raw = Buffer.alloc(dataAt);
  const dir = (at, n) => raw.writeUInt16LE(n, at + 14); // NumberOfIdEntries
  const relocs = [];
  const data = [];
  let dataLen = 0;
  dir(0, types.length);
  let next = dirSize(types.length);
  let entry = entriesAt;
  for (const [i, t] of types.entries()) {
    raw.writeUInt32LE(t, 16 + 8 * i);
    // The high bit marks an offset to a subdirectory (JS bitwise OR would
    // make it a negative int32; arithmetic keeps it unsigned).
    raw.writeUInt32LE(next + 0x80000000, 16 + 8 * i + 4);
    const ids = [...res.get(t).keys()].sort((a, b) => a - b);
    const idDir = next;
    dir(idDir, ids.length);
    next += dirSize(ids.length);
    for (const [j, id] of ids.entries()) {
      raw.writeUInt32LE(id, idDir + 16 + 8 * j);
      raw.writeUInt32LE(next + 0x80000000, idDir + 16 + 8 * j + 4);
      dir(next, 1);
      raw.writeUInt32LE(LANGUAGE, next + 16);
      raw.writeUInt32LE(entry, next + 20);
      next += dirSize(1);

      while (dataLen % 8 !== 0) {
        data.push(Buffer.from([0]));
        dataLen += 1;
      }
      const blob = res.get(t).get(id);
      raw.writeUInt32LE(dataAt + dataLen, entry); // OffsetToData
      raw.writeUInt32LE(blob.length, entry + 4);
      relocs.push(entry);
      entry += 16;
      data.push(blob);
      dataLen += blob.length;
    }
  }
  const section = Buffer.concat([raw, ...data]);
  return { section: align4(section), relocs };
}

function align4(b) {
  while (b.length % 4 !== 0) b = Buffer.concat([b, Buffer.from([0])]);
  return b;
}

// The COFF machine and the relocation type of relative addresses.
const ARCHITECTURES = {
  amd64: { machine: 0x8664, relocation: 0x0003 }, // IMAGE_REL_AMD64_ADDR32NB
  arm64: { machine: 0xaa64, relocation: 0x0002 },
};

/**
 * Builds the COFF object holding the resources: a header, the .rsrc section,
 * its relocations (one per data entry, each resolved against the section
 * symbol), the section symbol and an empty string table.
 */
export function buildSyso({ images, version, strings, identifier, goarch = "amd64" }) {
  const arch = ARCHITECTURES[goarch];
  if (!arch) throw new Error(`no Windows resources for ${goarch}`);
  const icons = new Map();
  const res = new Map();
  images.forEach(([size, png], i) => icons.set(i + 1, png));
  res.set(RT_ICON, icons);
  res.set(RT_GROUP_ICON, new Map([[1, groupIcon(images)]]));
  res.set(RT_VERSION, new Map([[1, versionInfo(strings, version)]]));
  res.set(RT_MANIFEST, new Map([[1, Buffer.from(manifest(identifier, version))]]));

  const { section, relocs } = resourceSection(res);
  const headerSize = 20;
  const sectionHeaderSize = 40;
  const rawAt = headerSize + sectionHeaderSize;
  const relocAt = rawAt + section.length;
  const symbolsAt = relocAt + 10 * relocs.length;

  const out = [];
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(arch.machine, 0);
  header.writeUInt16LE(1, 2); // NumberOfSections
  header.writeUInt32LE(symbolsAt, 8); // PointerToSymbolTable
  header.writeUInt32LE(1, 12); // NumberOfSymbols
  out.push(header);

  const sh = Buffer.alloc(sectionHeaderSize);
  sh.write(".rsrc\0\0\0", 0, "latin1");
  sh.writeUInt32LE(section.length, 16); // SizeOfRawData
  sh.writeUInt32LE(rawAt, 20); // PointerToRawData
  sh.writeUInt32LE(relocAt, 24); // PointerToRelocations
  sh.writeUInt16LE(relocs.length, 32); // NumberOfRelocations
  sh.writeUInt32LE(0x40000040, 36); // IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ — and not DISCARDABLE, which the linker would drop
  out.push(sh, section);

  for (const r of relocs) {
    const rel = Buffer.alloc(10);
    rel.writeUInt32LE(r, 0); // VirtualAddress
    rel.writeUInt32LE(0, 4); // symbol 0: the section
    rel.writeUInt16LE(arch.relocation, 8);
    out.push(rel);
  }
  const symbol = Buffer.alloc(18);
  symbol.write(".rsrc\0\0\0", 0, "latin1");
  symbol.writeInt16LE(1, 12); // SectionNumber
  symbol.writeUInt8(3, 16); // IMAGE_SYM_CLASS_STATIC
  out.push(symbol);
  const strtab = Buffer.alloc(4);
  strtab.writeUInt32LE(4, 0);
  out.push(strtab);
  return Buffer.concat(out);
}

/**
 * The version strings from the project: package.json's description and
 * version, the copyright line of LICENSE, and the names that are contracts
 * (AGENTS.md "Names are contracts").
 */
export function versionStrings({ description, version, copyright }, { productName, exeName, companyName }) {
  const strings = {
    CompanyName: companyName,
    FileDescription: description,
    FileVersion: version,
    InternalName: exeName.replace(/\.exe$/, ""),
    LegalCopyright: copyright,
    OriginalFilename: exeName,
    ProductName: productName,
    ProductVersion: version,
  };
  for (const [name, value] of Object.entries(strings)) {
    if (!value) throw new Error(`the version string ${name} is empty`);
  }
  return strings;
}
