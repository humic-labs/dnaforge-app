import { dirname } from 'node:path';

function portableParent(path: string): string {
  return dirname(path).replaceAll('\\', '/');
}

export function addProjectionDirectory(
  directories: Set<string>,
  root: string,
  directory: string,
  parent = portableParent
): void {
  while (directory === root || directory.startsWith(`${root}/`)) {
    if (directories.has(directory)) return;
    directories.add(directory);
    if (directory === root) return;
    directory = parent(directory);
  }
}

export function directoriesForProjectionFiles(
  root: string,
  files: readonly string[],
  parent = portableParent
) {
  const directories = new Set([root]);
  for (const file of files) addProjectionDirectory(directories, root, parent(file), parent);
  return directories;
}
