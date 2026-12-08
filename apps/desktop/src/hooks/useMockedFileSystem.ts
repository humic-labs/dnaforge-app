import { platform, type PlatformBridge } from '../platform';

type FileReads = Pick<PlatformBridge['fs'], 'readFile' | 'readTextFile'>;

export async function getFileSystem(): Promise<FileReads> {
  return platform().fs;
}
