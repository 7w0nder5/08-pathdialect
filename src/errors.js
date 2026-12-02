export class PathDialectError extends Error {
  constructor(message) {
    super(message);
    this.name = "PathDialectError";
  }
}

export const ERROR_MESSAGES = Object.freeze({
  usage: "usage: pathdialect check <root>",
  root: "root must be an existing ordinary directory",
  inputEncoding: "directory contains a name that is not valid UTF-8",
  inputUnicode: "directory contains a name that is not valid Unicode",
  io: "unable to inspect the directory tree",
  race: "directory tree changed while it was being inspected",
  entryLimit: "directory tree exceeds 100000 entries",
  depthLimit: "directory tree exceeds 256 relative path segments",
});

export function safeOperationalError(error) {
  if (error instanceof PathDialectError) {
    return error;
  }

  return new PathDialectError(ERROR_MESSAGES.io);
}
