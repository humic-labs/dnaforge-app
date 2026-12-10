import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  unlinkSync,
  writeSync,
  type Stats,
} from 'node:fs';
import { dirname, resolve } from 'node:path';

interface BuildEnvFailure {
  primaryPresent: boolean;
  primary: unknown;
  secondary: Array<{ stage: string; value: unknown }>;
}

function leafStat(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (value) {
    try {
      if (
        value instanceof Error &&
        Object.getOwnPropertyDescriptor(value, 'code')?.value === 'ENOENT'
      )
        return undefined;
    } catch {}
    throw value;
  }
}

function sameIdentity(a: Stats, b: Stats): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.uid === b.uid &&
    a.gid === b.gid &&
    a.mode === b.mode &&
    a.nlink === b.nlink &&
    a.birthtimeMs === b.birthtimeMs
  );
}

function sameSnapshot(a: Stats, b: Stats): boolean {
  return (
    sameIdentity(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
  );
}

function sameDirectoryIdentity(a: Stats, b: Stats): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.uid === b.uid &&
    a.gid === b.gid &&
    a.mode === b.mode &&
    a.birthtimeMs === b.birthtimeMs
  );
}

function readBytes(fd: number, size: number): Buffer {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const count = readSync(fd, bytes, offset, size - offset, offset);
    if (count === 0) throw new Error('Electron fixture build env changed during its read.');
    offset += count;
  }
  return bytes;
}

function writeBytes(fd: number, bytes: Buffer): void {
  ftruncateSync(fd, 0);
  let offset = 0;
  while (offset < bytes.length) {
    const count = writeSync(fd, bytes, offset, bytes.length - offset, offset);
    if (count === 0) throw new Error('Electron fixture build env write made no progress.');
    offset += count;
  }
}

export class FixtureBuildEnv {
  #state: 'new' | 'installed' | 'unresolved' | 'restored' = 'new';
  #parent?: Stats;
  #original?: { present: false } | { present: true; stat: Stats; bytes: Buffer };
  #installed?: Stats;
  #fd?: number;
  #bytes: Buffer;
  #failure: BuildEnvFailure = { primaryPresent: false, primary: undefined, secondary: [] };
  readonly path: string;

  constructor(path: string, apiPort: string) {
    this.path = resolve(path);
    this.#bytes = Buffer.from(`API_PORT=${apiPort}\n`);
  }

  get state(): 'new' | 'installed' | 'unresolved' | 'restored' {
    return this.#state;
  }

  get failure(): Readonly<BuildEnvFailure> {
    return this.#failure;
  }

  retainUnresolved(stage: string, value: unknown, primaryFailure?: { value: unknown }): void {
    this.#state = 'unresolved';
    if (primaryFailure && !this.#failure.primaryPresent) {
      this.#failure.primaryPresent = true;
      this.#failure.primary = primaryFailure.value;
    }
    if (!this.#failure.primaryPresent) {
      this.#failure.primaryPresent = true;
      this.#failure.primary = value;
    } else if (this.#failure.secondary.length < 8) {
      this.#failure.secondary.push({ stage, value });
    }
  }

  #assertParent(): void {
    const parent = dirname(this.path);
    const current = lstatSync(parent);
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      realpathSync(parent) !== parent ||
      (this.#parent && !sameDirectoryIdentity(current, this.#parent)) ||
      (process.getuid && current.uid !== process.getuid())
    ) {
      throw new Error('Electron fixture build env parent identity changed or is unsafe.');
    }
    this.#parent ??= current;
  }

  #assertFile(stat: Stats): void {
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      (process.getuid && stat.uid !== process.getuid())
    ) {
      throw new Error('Electron fixture build env is not an owned regular single-link file.');
    }
  }

  install(): void {
    let fd: number | undefined;
    let failed = false;
    try {
      if (this.#state !== 'new' || this.#fd !== undefined) {
        throw new Error('Electron fixture build env already has custody.');
      }
      this.#assertParent();
      const before = leafStat(this.path);
      if (before) this.#assertFile(before);
      else this.#original = { present: false };
      fd = openSync(
        this.path,
        constants.O_RDWR |
          (constants.O_NOFOLLOW ?? 0) |
          (before ? 0 : constants.O_CREAT | constants.O_EXCL),
        0o600
      );
      this.#fd = fd;
      const opened = fstatSync(fd);
      this.#assertFile(opened);
      if (before && !sameSnapshot(before, opened)) {
        throw new Error('Electron fixture build env changed before preimage capture.');
      }
      if (before)
        this.#original = { present: true, stat: opened, bytes: readBytes(fd, opened.size) };
      const current = leafStat(this.path);
      this.#assertParent();
      if (!current || !sameSnapshot(opened, fstatSync(fd)) || !sameSnapshot(opened, current)) {
        throw new Error('Electron fixture build env changed during preimage capture.');
      }
      writeBytes(fd, this.#bytes);
      this.#installed = fstatSync(fd);
      this.#assertFile(this.#installed);
      if (!readBytes(fd, this.#installed.size).equals(this.#bytes)) {
        throw new Error('Electron fixture build env write did not preserve the test port.');
      }
      this.#assertCurrent();
    } catch (value) {
      failed = true;
      this.retainUnresolved('build env installation', value);
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd);
          this.#fd = undefined;
        } catch (value) {
          failed = true;
          this.retainUnresolved('build env descriptor close', value);
        }
      }
    }
    if (failed) throw this.#failure.primary;
    this.#state = 'installed';
  }

  #assertCurrent(): void {
    this.#assertParent();
    const current = leafStat(this.path);
    if (!current || !this.#installed || !sameSnapshot(current, this.#installed)) {
      throw new Error(
        'Electron fixture build env was changed, replaced, or removed; custody retained.'
      );
    }
    this.#assertFile(current);
  }

  assertLaunchAllowed(): void {
    try {
      if (this.#state !== 'installed') {
        throw new Error('Electron fixture build env custody is unresolved; next launch refused.');
      }
      this.#assertCurrent();
    } catch (value) {
      this.retainUnresolved('build env next launch', value);
      throw value;
    }
  }

  restore(assertOwnedGenerationReleased: () => void, primaryFailure?: { value: unknown }): void {
    let fd: number | undefined;
    let failed = false;
    try {
      assertOwnedGenerationReleased();
      if (
        this.#state !== 'installed' ||
        this.#fd !== undefined ||
        !this.#original ||
        !this.#installed
      ) {
        throw new Error('Electron fixture build env restoration refused unresolved custody.');
      }
      this.#assertCurrent();
      fd = openSync(this.path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
      this.#fd = fd;
      const opened = fstatSync(fd);
      if (
        !sameSnapshot(opened, this.#installed) ||
        !readBytes(fd, opened.size).equals(this.#bytes)
      ) {
        throw new Error(
          'Electron fixture build env contents or ownership changed; custody retained.'
        );
      }
      this.#assertCurrent();
      if (this.#original.present) {
        writeBytes(fd, this.#original.bytes);
        fchmodSync(fd, this.#original.stat.mode & 0o7777);
        const restored = fstatSync(fd);
        if (
          !sameIdentity(restored, this.#original.stat) ||
          !readBytes(fd, restored.size).equals(this.#original.bytes)
        ) {
          throw new Error('Electron fixture build env preimage restoration did not complete.');
        }
        this.#installed = restored;
        this.#assertCurrent();
      } else {
        unlinkSync(this.path);
        this.#assertParent();
        if (leafStat(this.path)) throw new Error('Electron fixture build env leaf reappeared.');
      }
    } catch (value) {
      failed = true;
      this.retainUnresolved('build env restoration', value, primaryFailure);
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd);
          this.#fd = undefined;
        } catch (value) {
          failed = true;
          this.retainUnresolved('build env descriptor close', value, primaryFailure);
        }
      }
    }
    if (failed) throw this.#failure.primary;
    this.#state = 'restored';
  }
}
