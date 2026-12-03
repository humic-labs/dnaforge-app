const admittedProjectRoots = new Set<string>();
const dialogGrantedPaths = new Set<string>();
const dialogWritablePaths = new Set<string>();

export function registerAdmittedProjectRoot(canonicalRoot: string): void {
  admittedProjectRoots.add(canonicalRoot);
}

export function getAdmittedProjectRoots(): string[] {
  return [...admittedProjectRoots];
}

export function registerDialogGrantedPath(canonicalPath: string): void {
  dialogGrantedPaths.add(canonicalPath);
}

export function getDialogGrantedPaths(): string[] {
  return [...dialogGrantedPaths];
}

export function registerDialogWritablePath(canonicalPath: string): void {
  dialogGrantedPaths.add(canonicalPath);
  dialogWritablePaths.add(canonicalPath);
}

export function getDialogWritablePaths(): string[] {
  return [...dialogWritablePaths];
}

export function clearDialogGrantedPathsForTest(): void {
  dialogGrantedPaths.clear();
  dialogWritablePaths.clear();
}
