const DEFAULT_TYPE = "application/octet-stream";

const EXTENSIONS_OF_TYPES: Readonly<Record<string, string>> = {
  "application/dicom": "dcm",
  "application/efi": "efi",
  "application/epub+zip": "epub",
  "application/gzip": "gz",
  "application/json": "json",
  "application/manifest+json": "webmanifest",
  "application/msword": "doc dot wiz",
  "application/n-quads": "nq",
  "application/n-triples": "nt",
  "application/node": "cjs",
  "application/octet-stream": "bin a o obj so",
  "application/oda": "oda",
  "application/ogg": "ogx",
  "application/pdf": "pdf ai",
  "application/pkcs7-mime": "p7c",
  "application/postscript": "ps eps",
  "application/rtf": "rtf",
  "application/sql": "sql",
  "application/texinfo": "texi texinfo",
  "application/toml": "toml",
  "application/trig": "trig",
  "application/vnd.apple.mpegurl": "m3u m3u8",
  "application/vnd.microsoft.portable-executable": "dll exe",
  "application/vnd.ms-cab-compressed": "cab",
  "application/vnd.ms-excel": "xls xlb",
  "application/vnd.ms-fontobject": "eot",
  "application/vnd.ms-htmlhelp": "chm",
  "application/vnd.ms-officetheme": "thmx",
  "application/vnd.ms-powerpoint": "ppt pot ppa pps pwz",
  "application/vnd.oasis.opendocument.graphics": "odg",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.rar": "rar",
  "application/vnd.sqlite3": "sqlite3 sqlite",
  "application/wasm": "wasm",
  "application/x-7z-compressed": "7z",
  "application/x-bcpio": "bcpio",
  "application/x-cpio": "cpio",
  "application/x-csh": "csh",
  "application/x-debian-package": "deb",
  "application/x-dvi": "dvi",
  "application/x-gtar": "gtar",
  "application/x-hdf": "hdf",
  "application/x-hdf5": "h5",
  "application/x-httpd-php": "php",
  "application/x-latex": "latex",
  "application/x-mif": "mif",
  "application/x-netcdf": "cdf nc",
  "application/x-pkcs12": "p12 pfx",
  "application/x-pn-realaudio": "ram",
  "application/x-python-code": "pyc pyo",
  "application/x-rpm": "rpm",
  "application/x-sh": "sh",
  "application/x-shar": "shar",
  "application/x-shockwave-flash": "swf",
  "application/x-sv4cpio": "sv4cpio",
  "application/x-sv4crc": "sv4crc",
  "application/x-tar": "tar",
  "application/x-tcl": "tcl",
  "application/x-tex": "tex",
  "application/x-troff": "roff t tr",
  "application/x-troff-man": "man",
  "application/x-troff-me": "me",
  "application/x-troff-ms": "ms",
  "application/x-ustar": "ustar",
  "application/x-wais-source": "src",
  "application/xml": "xsl rdf wsdl xpdl",
  "application/yaml": "yaml yml",
  "application/zip": "zip",
  "audio/3gpp": "3gp 3gpp",
  "audio/3gpp2": "3g2 3gpp2",
  "audio/aac": "aac adts loas ass",
  "audio/basic": "au snd",
  "audio/flac": "flac",
  "audio/matroska": "mka",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3 mp2",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/vnd.wave": "wav",
  "audio/webm": "weba",
  "audio/x-aiff": "aif aifc aiff",
  "audio/x-pn-realaudio": "ra",
  "font/collection": "ttc",
  "font/otf": "otf",
  "font/ttf": "ttf",
  "font/woff": "woff",
  "font/woff2": "woff2",
  "haptics/hjif": "hjif",
  "haptics/hmpg": "hmpg",
  "haptics/ivs": "ivs",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/emf": "emf",
  "image/fits": "fits",
  "image/g3fax": "g3",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/ief": "ief",
  "image/jp2": "jp2",
  "image/jpeg": "jpg jpe jpeg",
  "image/jpm": "jpm",
  "image/jpx": "jpx",
  "image/jxl": "jxl",
  "image/png": "png",
  "image/svg+xml": "svg",
  "image/t38": "t38",
  "image/tiff": "tiff tif",
  "image/tiff-fx": "tfx",
  "image/vnd.microsoft.icon": "ico",
  "image/webp": "webp",
  "image/wmf": "wmf",
  "image/x-cmu-raster": "ras",
  "image/x-portable-anymap": "pnm",
  "image/x-portable-bitmap": "pbm",
  "image/x-portable-graymap": "pgm",
  "image/x-portable-pixmap": "ppm",
  "image/x-rgb": "rgb",
  "image/x-xbitmap": "xbm",
  "image/x-xpixmap": "xpm",
  "image/x-xwindowdump": "xwd",
  "message/rfc822": "eml mht mhtml nws",
  "model/gltf+json": "gltf",
  "model/gltf-binary": "glb",
  "model/stl": "stl",
  "text/css": "css",
  "text/csv": "csv",
  "text/html": "html htm",
  "text/javascript": "js mjs",
  "text/markdown": "md markdown",
  "text/n3": "n3",
  "text/plain": "txt bat c h ksh pl srt",
  "text/richtext": "rtx",
  "text/tab-separated-values": "tsv",
  "text/vtt": "vtt",
  "text/x-python": "py",
  "text/x-rst": "rst",
  "text/x-setext": "etx",
  "text/x-sgml": "sgm sgml",
  "text/x-vcard": "vcf",
  "text/xml": "xml",
  "video/matroska": "mkv",
  "video/matroska-3d": "mk3d",
  "video/mp4": "mp4",
  "video/mpeg": "mpeg m1v mpa mpe mpg",
  "video/ogg": "ogv",
  "video/quicktime": "mov qt",
  "video/vnd.avi": "avi",
  "video/webm": "webm",
  "video/x-m4v": "m4v",
  "video/x-ms-wmv": "wmv",
  "video/x-sgi-movie": "movie",
};

const TYPES = new Map<string, string>(
  Object.entries(EXTENSIONS_OF_TYPES).flatMap(([type, extensions]) =>
    extensions.split(" ").map((extension) => [`.${extension}`, type]),
  ),
);

const COMBINED_EXTENSIONS = new Map([
  [".svgz", ".svg.gz"],
  [".tgz", ".tar.gz"],
  [".taz", ".tar.gz"],
  [".tz", ".tar.gz"],
  [".tbz2", ".tar.bz2"],
  [".txz", ".tar.xz"],
]);

const COMPRESSION_EXTENSIONS: ReadonlySet<string> = new Set([".gz", ".Z", ".bz2", ".xz", ".br"]);

const REGISTRY_VALUE = /^ +Content Type +REG_SZ +(.+?)\r?$/m;

/** Returns the extension of a file name with its dot, or an empty string. The dots at the start belong to the name. */
export function extensionOf(name: string): string {
  const withoutDots = name.replace(/^\.+/, "");
  const dot = withoutDots.lastIndexOf(".");
  return dot < 0 ? "" : withoutDots.slice(dot);
}

function registeredType(extension: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  const reg = `${process.env.SystemRoot}\\System32\\reg.exe`;
  const { stdout } = Bun.spawnSync([reg, "query", `HKCR\\${extension}`, "/v", "Content Type"], { stderr: "ignore" });
  return REGISTRY_VALUE.exec(stdout.toString())?.[1];
}

/**
 * Guesses the content type of a file from its name; a compressed file has the type of the file inside.
 *
 * On Windows the type registered for the extension comes first, so that a file is sent with the type that other
 * programs of the computer use.
 */
export function guessContentType(fileName: string): string {
  let name = fileName;
  const combined = COMBINED_EXTENSIONS.get(extensionOf(name).toLowerCase());
  if (combined !== undefined) name = name.slice(0, -extensionOf(name).length) + combined;
  if (COMPRESSION_EXTENSIONS.has(extensionOf(name))) name = name.slice(0, -extensionOf(name).length);
  const extension = extensionOf(name).toLowerCase();
  if (extension === "") return DEFAULT_TYPE;
  return registeredType(extension) ?? TYPES.get(extension) ?? DEFAULT_TYPE;
}
