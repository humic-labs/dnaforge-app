import { defineGroup, invoke } from './contract';

export const convertFileSrcContract = defineGroup(
  'convertFileSrc',
  {
    convertFileSrc: invoke<[filePath: string], string>().channel('fs:convertFileSrc'),
  },
  { mount: 'root' }
);
