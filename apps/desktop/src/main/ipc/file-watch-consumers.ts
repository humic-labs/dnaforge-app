export class FileWatchConsumers {
  private readonly files = new Map<string, { owners: number; stop: () => void }>();
  private readonly pathsBySender = new Map<number, Map<string, number>>();

  constructor(private readonly start: (path: string) => () => void = () => () => {}) {}

  acquire(filePath: string, senderId: number): boolean {
    const file = this.files.get(filePath) ?? { owners: 0, stop: this.start(filePath) };
    const paths = this.pathsBySender.get(senderId) ?? new Map<string, number>();
    this.pathsBySender.set(senderId, paths);
    const count = paths.get(filePath) ?? 0;
    paths.set(filePath, count + 1);
    if (count) return false;
    file.owners++;
    this.files.set(filePath, file);
    return file.owners === 1;
  }

  release(filePath: string, senderId: number, count = 1): boolean {
    const paths = this.pathsBySender.get(senderId);
    const held = paths?.get(filePath);
    if (!paths || held === undefined || count <= 0) return false;
    if (held > count) {
      paths.set(filePath, held - count);
      return false;
    }
    paths.delete(filePath);
    if (!paths.size) this.pathsBySender.delete(senderId);
    const file = this.files.get(filePath)!;
    if (--file.owners) return false;
    this.files.delete(filePath);
    file.stop();
    return true;
  }

  releaseSender(senderId: number): string[] {
    const stopped: string[] = [];
    for (const path of this.pathsBySender.get(senderId)?.keys() ?? []) {
      if (this.release(path, senderId, Infinity)) stopped.push(path);
    }
    return stopped;
  }

  clear(): void {
    for (const file of this.files.values()) file.stop();
    this.files.clear();
    this.pathsBySender.clear();
  }
}
