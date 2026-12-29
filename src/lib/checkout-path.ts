/**
 * Paths from repository config are attacker-controlled in a pull request
 * checkout. A lexical check is not enough: a committed symlink such as
 * `.vertaaux-baseline.json -> /home/runner/.ssh/id_rsa` stays "inside" by name
 * (#1158). Resolve symlinks first, then require the real path to stay inside
 * the real checkout. For a file that does not exist yet (a baseline about to
 * be written), the nearest existing parent directory is checked instead; a
 * dangling symlink counts as existing and is refused, since writing to it
 * would create its target wherever it points.
 */
import * as fs from "fs";
import * as path from "path";

const GIT_DIR = ".git";
// macOS and Windows file systems ignore case by default, and Windows also
// answers to 8.3 short names such as GIT~1 (#1217).
const CASE_INSENSITIVE_PLATFORMS = new Set<NodeJS.Platform>(["darwin", "win32"]);
const WINDOWS_SHORT_GIT_NAME = /^git~\d+$/i;
// Win32 drops trailing dots and spaces from a name, and `name:stream` opens an
// NTFS stream of `name`, so `.git.` and `.git::$INDEX_ALLOCATION` reach `.git`.
const WINDOWS_TRAILING_DOTS_AND_SPACES = /[. ]+$/;

/** Whether a path relative to the checkout enters the git directory on `platform`. */
export function isInsideGitDir(relativePath: string, platform: NodeJS.Platform = process.platform): boolean {
  const separator = platform === "win32" ? /[\\/]/ : /\//;
  return relativePath.split(separator).some((segment) => isGitDirName(segment, platform));
}

/** Whether a path segment names the git directory on `platform`. */
export function isGitDirName(segment: string, platform: NodeJS.Platform = process.platform): boolean {
  if (!CASE_INSENSITIVE_PLATFORMS.has(platform)) return segment === GIT_DIR;
  const name = platform === "win32" ? toWin32BaseName(segment) : segment;
  if (name.toLowerCase() === GIT_DIR) return true;
  return platform === "win32" && WINDOWS_SHORT_GIT_NAME.test(name);
}

function toWin32BaseName(segment: string): string {
  const streamStart = segment.indexOf(":");
  const name = streamStart === -1 ? segment : segment.slice(0, streamStart);
  return name.replace(WINDOWS_TRAILING_DOTS_AND_SPACES, "");
}

/**
 * `basenamePattern` is re-checked against the resolved file: an allowed name
 * can be a link to a file with any other name inside the checkout.
 */
export function resolveInsideCheckout(relativePath: string, label: string, basenamePattern?: RegExp): string {
  const checkout = fs.realpathSync(path.resolve(process.cwd()));
  const lexical = path.resolve(checkout, relativePath);
  if (!isInside(checkout, lexical)) {
    throw new Error(`${label} must resolve inside the repository checkout (got: ${relativePath})`);
  }

  const real = realpathOfExistingPrefix(lexical);
  if (real === null || !isInside(checkout, real)) {
    throw new Error(`${label} must not point outside the repository checkout through a symlink (got: ${relativePath})`);
  }
  // A link to `.git/config` stays inside the checkout, but a baseline write
  // there would rewrite git metadata on the runner (#1203).
  if (isInsideGitDir(path.relative(checkout, real))) {
    throw new Error(`${label} must not point into the .git directory (got: ${relativePath})`);
  }
  if (basenamePattern && !basenamePattern.test(path.basename(real))) {
    throw new Error(`${label} must point to a file named like ${basenamePattern} (got: ${relativePath})`);
  }
  return real;
}

/**
 * Read a path from resolveInsideCheckout without following a symlink swapped
 * in after the check, and only if it is a regular file. O_NOFOLLOW is
 * POSIX-only; on Windows the flag is 0 and the earlier check is the guard.
 */
export function readFileNoFollow(realPath: string): string {
  const fd = fs.openSync(realPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    if (!fs.fstatSync(fd).isFile()) {
      throw new Error(`Not a regular file: ${realPath}`);
    }
    return fs.readFileSync(fd, "utf-8");
  } finally {
    fs.closeSync(fd);
  }
}

/** The real path of `target`, or null when a symlink on the way does not resolve. */
function realpathOfExistingPrefix(target: string): string | null {
  const missing: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...missing.reverse());
    } catch (error) {
      if (!isNotFound(error)) throw error;
      if (existsWithoutFollowing(current)) return null;
      const parent = path.dirname(current);
      if (parent === current) return target;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function existsWithoutFollowing(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

function isNotFound(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Write `content` to a path from resolveInsideCheckout without following a
 * symlink swapped in after the check. O_NOFOLLOW is POSIX-only; on Windows the
 * flag is 0 and the earlier check is the guard.
 */
export function writeFileNoFollow(realPath: string, content: string): void {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(realPath, flags, 0o644);
  try {
    fs.writeFileSync(fd, content, "utf-8");
  } finally {
    fs.closeSync(fd);
  }
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
