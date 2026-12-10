import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  constants,
  copyFileSync,
  createWriteStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const scriptPath = fileURLToPath(import.meta.url);
const repository = path.resolve(path.dirname(scriptPath), '../..');
const { values, tokens } = parseArgs({
  options: {
    arch: { type: 'string' },
    out: { type: 'string' },
    lock: { type: 'string' },
    plan: { type: 'boolean' },
  },
  tokens: true,
});
const seen = new Set();
for (const token of tokens) {
  if (seen.has(token.name)) throw new Error(`Duplicate option --${token.name}`);
  seen.add(token.name);
}
if (!['x64', 'arm64'].includes(values.arch) || !values.out?.trim())
  throw new Error(
    'Usage: node scripts/release/build-macos-vulkan-loader.mjs --arch x64|arm64 --out PATH [--lock PATH] [--plan]'
  );

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const target = values.arch;
const output = path.resolve(values.out);
const lockPath = path.resolve(
  values.lock ?? path.join(repository, '.ci/macos-vulkan-loader.lock.json')
);
const lockBytes = readFileSync(lockPath);
const lock = JSON.parse(lockBytes);
const repositories = { loader: 'Vulkan-Loader', headers: 'Vulkan-Headers' };
if (
  lock.schema !== 'dnaforge.macos-vulkan-inputs.v1' ||
  !/^\d+\.\d+\.\d+\.\d+$/.test(lock.version) ||
  lock.deploymentTarget !== '13.0' ||
  Object.keys(lock.sources ?? {})
    .sort()
    .join(',') !== 'headers,loader'
)
  throw new Error('Invalid macOS Vulkan source lock');
for (const [name, project] of Object.entries(repositories)) {
  const source = lock.sources[name];
  const expectedUrl = `https://github.com/KhronosGroup/${project}/archive/refs/tags/vulkan-sdk-${lock.version}.tar.gz`;
  if (source.url !== expectedUrl || !/^[a-f0-9]{64}$/.test(source.sha256))
    throw new Error(`Invalid pinned ${name} source`);
}

const cpu = target === 'x64' ? 'x86_64' : 'arm64';
function commands(work, toolchain) {
  const prefix = path.join(work, 'prefix');
  const common = [
    '-G',
    'Unix Makefiles',
    '-DCMAKE_BUILD_TYPE=Release',
    `-DCMAKE_INSTALL_PREFIX=${prefix}`,
    `-DCMAKE_OSX_ARCHITECTURES=${cpu}`,
    `-DCMAKE_OSX_DEPLOYMENT_TARGET=${lock.deploymentTarget}`,
    `-DCMAKE_OSX_SYSROOT=${toolchain.sdk.path}`,
    `-DCMAKE_C_COMPILER=${toolchain.compiler.path}`,
    `-DCMAKE_CXX_COMPILER=${toolchain.cxxCompiler.path}`,
    '-DCMAKE_FIND_USE_PACKAGE_REGISTRY=OFF',
    '-DCMAKE_FIND_USE_SYSTEM_PACKAGE_REGISTRY=OFF',
  ];
  return [
    [
      'cmake',
      '-S',
      path.join(work, 'headers'),
      '-B',
      path.join(work, 'headers-build'),
      ...common,
      '-DVULKAN_HEADERS_ENABLE_TESTS=OFF',
      '-DVULKAN_HEADERS_ENABLE_INSTALL=ON',
      '-DVULKAN_HEADERS_ENABLE_MODULE=OFF',
    ],
    ['cmake', '--install', path.join(work, 'headers-build'), '--config', 'Release'],
    [
      'cmake',
      '-S',
      path.join(work, 'loader'),
      '-B',
      path.join(work, 'loader-build'),
      ...common,
      `-DVULKAN_HEADERS_INSTALL_DIR=${prefix}`,
      `-DVulkanHeaders_DIR:PATH=${path.join(prefix, 'share/cmake/VulkanHeaders')}`,
      `-DPython3_EXECUTABLE=${toolchain.python.path}`,
      '-DUPDATE_DEPS=OFF',
      '-DBUILD_TESTS=OFF',
      '-DAPPLE_STATIC_LOADER=OFF',
      '-DCMAKE_INSTALL_NAME_DIR=@rpath',
      '-DCMAKE_BUILD_WITH_INSTALL_NAME_DIR=ON',
    ],
    [
      'cmake',
      '--build',
      path.join(work, 'loader-build'),
      '--config',
      'Release',
      '--target',
      'vulkan',
      '--parallel',
      '2',
    ],
  ];
}
const recipe = commands('<work>', {
  sdk: { path: '<macosx-sdk>' },
  compiler: { path: '<clang>' },
  cxxCompiler: { path: '<clang++>' },
  python: { path: '<python3>' },
});
const plan = {
  schema: 'dnaforge.macos-vulkan-loader-plan.v1',
  version: lock.version,
  arch: target,
  deploymentTarget: lock.deploymentTarget,
  output,
  nativeHostEligible: process.platform === 'darwin' && process.arch === target,
  sources: lock.sources,
  commands: recipe,
  files: ['libvulkan.1.dylib', 'LICENSE.txt', 'vulkan-loader-build.json'],
};

const capture = (command, args) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
function regularFile(file) {
  const info = lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Expected regular file: ${file}`);
  return info;
}
function fileRecord(file) {
  const info = regularFile(file);
  return { name: path.basename(file), sha256: sha256(readFileSync(file)), size: info.size };
}
function versionNumber(version) {
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) throw new Error(`Invalid macOS version: ${version}`);
  const [major, minor, patch = 0] = version.split('.').map(Number);
  return major * 65536 + minor * 256 + patch;
}
function inspectLibrary(file, sdk) {
  regularFile(file);
  const bytes = readFileSync(file);
  const expectedCpu = target === 'x64' ? 0x01000007 : 0x0100000c;
  const expectedSubtype = target === 'x64' ? 3 : 0;
  if (
    bytes.length < 32 ||
    bytes.readUInt32LE(0) !== 0xfeedfacf ||
    bytes.readUInt32LE(4) !== expectedCpu ||
    (bytes.readUInt32LE(8) & 0x00ffffff) !== expectedSubtype ||
    bytes.readUInt32LE(12) !== 6
  )
    throw new Error(`Expected native ${target} Mach-O MH_DYLIB`);
  const count = bytes.readUInt32LE(16);
  const end = 32 + bytes.readUInt32LE(20);
  if (end > bytes.length || count > (end - 32) / 8) throw new Error('Invalid Mach-O load commands');
  let offset = 32;
  const versions = [];
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    if (offset + 8 > end) throw new Error('Truncated Mach-O load command');
    const command = bytes.readUInt32LE(offset);
    const size = bytes.readUInt32LE(offset + 4);
    if (size < 8 || size % 8 !== 0 || offset + size > end)
      throw new Error('Invalid Mach-O load command size');
    if (command === 0x32) {
      if (size < 24 || bytes.readUInt32LE(offset + 8) !== 1)
        throw new Error('Expected macOS LC_BUILD_VERSION');
      versions.push([bytes.readUInt32LE(offset + 12), bytes.readUInt32LE(offset + 16)]);
    }
    if (command === 0x24) {
      if (size < 16) throw new Error('Invalid LC_VERSION_MIN_MACOSX');
      versions.push([bytes.readUInt32LE(offset + 8), bytes.readUInt32LE(offset + 12)]);
    }
    if (command === 0x0d) {
      if (size < 24) throw new Error('Invalid dylib identity command');
      const start = offset + bytes.readUInt32LE(offset + 8);
      const terminator = bytes.indexOf(0, start);
      if (start < offset + 24 || terminator < start || terminator >= offset + size)
        throw new Error('Invalid dylib identity');
      ids.push(bytes.toString('utf8', start, terminator));
    }
    offset += size;
  }
  if (
    offset !== end ||
    versions.length !== 1 ||
    versions[0][0] !== versionNumber(lock.deploymentTarget) ||
    versions[0][1] !== versionNumber(sdk)
  )
    throw new Error('Vulkan loader deployment target or SDK differs from the pinned build');
  if (ids.length !== 1 || ids[0] !== '@rpath/libvulkan.1.dylib')
    throw new Error('Vulkan loader must use its own @rpath install name');
  const dependencies = capture('/usr/bin/otool', ['-L', file])
    .split('\n')
    .slice(1)
    .map((line) => {
      const match = line.trim().match(/^(.+) \(compatibility version .+\)$/);
      if (!match) throw new Error(`Unreadable otool dependency: ${line}`);
      return match[1];
    });
  if (
    dependencies[0] !== ids[0] ||
    dependencies.some(
      (dependency) =>
        dependency !== ids[0] &&
        !(
          (dependency.startsWith('/usr/lib/') || dependency.startsWith('/System/Library/')) &&
          path.normalize(dependency) === dependency
        )
    )
  )
    throw new Error(`Non-system Vulkan dependency: ${dependencies.join(', ')}`);
  return dependencies;
}

const extractSource = String.raw`
import pathlib, shutil, sys, tarfile
archive, destination, expected = sys.argv[1:]
root = pathlib.Path(destination)
with tarfile.open(archive, 'r:gz') as source:
    members = source.getmembers()
    if len(members) > 50000 or sum(member.size for member in members) > 536870912:
        raise RuntimeError('Source archive exceeds extraction bounds')
    seen = set()
    for member in members:
        name = pathlib.PurePosixPath(member.name)
        if name.is_absolute() or '..' in name.parts or not name.parts or name.parts[0] != expected:
            raise RuntimeError('Unsafe source archive path: ' + member.name)
        if not (member.isfile() or member.isdir()) or member.name in seen:
            raise RuntimeError('Ambiguous or non-regular source archive entry: ' + member.name)
        seen.add(member.name)
    root.mkdir(mode=0o700)
    for member in members:
        relative = pathlib.PurePosixPath(member.name).parts[1:]
        if not relative:
            if not member.isdir():
                raise RuntimeError('Source archive root is not a directory')
            continue
        target = root.joinpath(*relative)
        if member.isdir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            with source.extractfile(member) as incoming, target.open('xb') as outgoing:
                shutil.copyfileobj(incoming, outgoing)
            target.chmod(0o755 if member.mode & 0o111 else 0o644)
`;
async function downloadSource(source, archive) {
  const response = await fetch(source.url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:')
    throw new Error(`Could not download pinned source: ${source.url} (${response.status})`);
  let size = 0;
  const limit = new Transform({
    transform(chunk, encoding, done) {
      size += chunk.length;
      done(
        size > 64 * 1024 * 1024 ? new Error('Source archive exceeds download bound') : null,
        chunk
      );
    },
  });
  await pipeline(
    Readable.fromWeb(response.body),
    limit,
    createWriteStream(archive, { flags: 'wx' })
  );
  if (sha256(readFileSync(archive)) !== source.sha256)
    throw new Error(`Source archive checksum differs: ${source.url}`);
}
function licenseText(work) {
  const parts = [];
  for (const name of Object.keys(repositories)) {
    const source = path.join(work, name);
    const files = readdirSync(source).filter((file) =>
      /^(LICENSE|COPYING|NOTICE)(?:\.|$)/i.test(file)
    );
    const licenses = path.join(source, 'LICENSES');
    files.push(...readdirSync(licenses).map((file) => `LICENSES/${file}`));
    for (const file of files.sort()) {
      const fullPath = path.join(source, file);
      regularFile(fullPath);
      parts.push(`${repositories[name]}/${file}\n\n${readFileSync(fullPath, 'utf8')}`);
    }
  }
  const cjson = readFileSync(path.join(work, 'loader/loader/cJSON.c'), 'utf8');
  const notice = cjson.slice(0, cjson.indexOf('*/') + 2);
  if (!notice.startsWith('/*') || !notice.includes('Permission is hereby granted'))
    throw new Error('Missing complete upstream cJSON license notice');
  parts.push(`Vulkan-Loader/loader/cJSON.c\n\n${notice}`);
  return `${parts.join('\n\n============================================================\n\n')}\n`;
}

async function main() {
  if (values.plan) {
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    return;
  }
  if (process.platform !== 'darwin' || process.arch !== target)
    throw new Error(
      `Build ${target} Vulkan loader only in a native ${target} Node process on Darwin`
    );
  const toolchain = {
    compiler: { path: capture('/usr/bin/xcrun', ['--sdk', 'macosx', '--find', 'clang']) },
    cxxCompiler: { path: capture('/usr/bin/xcrun', ['--sdk', 'macosx', '--find', 'clang++']) },
    sdk: {
      path: capture('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path']),
      version: capture('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version']),
      buildVersion: capture('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-build-version']),
    },
    cmake: capture('cmake', ['--version']),
    python: { path: capture('python3', ['-c', 'import sys; print(sys.executable)']) },
  };
  toolchain.compiler.version = capture(toolchain.compiler.path, ['--version']);
  toolchain.cxxCompiler.version = capture(toolchain.cxxCompiler.path, ['--version']);
  toolchain.python.version = capture(toolchain.python.path, ['--version']);
  const provenance = {
    builderSha256: sha256(readFileSync(scriptPath)),
    sourceLockSha256: sha256(lockBytes),
    recipeSha256: sha256(JSON.stringify(recipe)),
    sources: lock.sources,
    toolchain,
    commands: recipe,
  };
  const inputs = Object.fromEntries(
    Object.entries(lock.sources).map(([name, source]) => [name, source.sha256])
  );
  function verifyOutput() {
    const directory = lstatSync(output);
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      directory.uid !== process.getuid()
    )
      throw new Error('Existing Vulkan output is not an owned regular directory');
    if (readdirSync(output).sort().join(',') !== [...plan.files].sort().join(','))
      throw new Error('Existing Vulkan output is incomplete or ambiguous');
    for (const file of plan.files) regularFile(path.join(output, file));
    const receipt = JSON.parse(readFileSync(path.join(output, 'vulkan-loader-build.json'), 'utf8'));
    if (
      receipt.schema !== 'dnaforge.macos-vulkan-loader-build.v1' ||
      receipt.version !== lock.version ||
      receipt.arch !== target ||
      receipt.deploymentTarget !== lock.deploymentTarget ||
      receipt.sdk !== toolchain.sdk.version ||
      JSON.stringify(receipt.inputs) !== JSON.stringify(inputs) ||
      JSON.stringify(receipt.provenance) !== JSON.stringify(provenance)
    )
      throw new Error('Existing Vulkan output does not match the pinned build identity');
    for (const [name, file] of [
      ['library', 'libvulkan.1.dylib'],
      ['license', 'LICENSE.txt'],
    ]) {
      if (
        JSON.stringify(receipt.files?.[name]) !==
        JSON.stringify(fileRecord(path.join(output, file)))
      )
        throw new Error(`Existing Vulkan ${name} checksum or size differs`);
    }
    const dependencies = inspectLibrary(path.join(output, 'libvulkan.1.dylib'), receipt.sdk);
    if (JSON.stringify(dependencies) !== JSON.stringify(receipt.dependencies))
      throw new Error('Existing Vulkan dependency record differs');
  }
  let existing = false;
  try {
    lstatSync(output);
    existing = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (existing) {
    verifyOutput();
    process.stdout.write(`Verified existing Vulkan loader: ${output}\n`);
    return;
  }
  mkdirSync(path.dirname(output), { recursive: true });
  const work = mkdtempSync(path.join(path.dirname(output), '.dnaforge-vulkan-build-'));
  let publishing = false;
  try {
    for (const [name, project] of Object.entries(repositories)) {
      const archive = path.join(work, `${name}.tar.gz`);
      await downloadSource(lock.sources[name], archive);
      execFileSync(
        toolchain.python.path,
        [
          '-c',
          extractSource,
          archive,
          path.join(work, name),
          `${project}-vulkan-sdk-${lock.version}`,
        ],
        { stdio: 'inherit' }
      );
    }
    const environment = {
      ...process.env,
      CFLAGS: '',
      CXXFLAGS: '',
      CPPFLAGS: '',
      LDFLAGS: '',
      ARCHFLAGS: '',
      MACOSX_DEPLOYMENT_TARGET: lock.deploymentTarget,
      CMAKE_BUILD_PARALLEL_LEVEL: '2',
    };
    for (const [command, ...args] of commands(work, toolchain))
      execFileSync(command, args, { cwd: work, env: environment, stdio: 'inherit' });
    const headersDir = path.join(work, 'prefix/share/cmake/VulkanHeaders');
    const cache = readFileSync(path.join(work, 'loader-build/CMakeCache.txt'), 'utf8');
    if (!cache.split('\n').some((line) => line === `VulkanHeaders_DIR:PATH=${headersDir}`))
      throw new Error('Loader did not use the task-owned pinned headers package');
    const built = realpathSync(path.join(work, 'loader-build/loader/libvulkan.1.dylib'));
    if (!built.startsWith(`${path.join(work, 'loader-build')}${path.sep}`))
      throw new Error('Loader output escaped its task-owned build directory');
    const stage = path.join(work, 'output');
    mkdirSync(stage);
    const library = path.join(stage, 'libvulkan.1.dylib');
    copyFileSync(built, library, constants.COPYFILE_EXCL);
    const dependencies = inspectLibrary(library, toolchain.sdk.version);
    const license = path.join(stage, 'LICENSE.txt');
    writeFileSync(license, licenseText(work), { flag: 'wx' });
    const receipt = {
      schema: 'dnaforge.macos-vulkan-loader-build.v1',
      version: lock.version,
      arch: target,
      deploymentTarget: lock.deploymentTarget,
      sdk: toolchain.sdk.version,
      inputs,
      files: { library: fileRecord(library), license: fileRecord(license) },
      dependencies,
      provenance,
    };
    writeFileSync(
      path.join(stage, 'vulkan-loader-build.json'),
      `${JSON.stringify(receipt, null, 2)}\n`,
      { flag: 'wx' }
    );
    mkdirSync(output);
    publishing = true;
    for (const file of plan.files)
      copyFileSync(path.join(stage, file), path.join(output, file), constants.COPYFILE_EXCL);
    verifyOutput();
    publishing = false;
    process.stdout.write(`Built and verified Vulkan loader: ${output}\n`);
  } finally {
    if (publishing) rmSync(output, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
}

await main();
