const EXTENSION_COLORS = [
  {
    ansi: '32',
    extensions: [
      'fa',
      'fasta',
      'fna',
      'ffn',
      'faa',
      'frn',
      'fq',
      'fastq',
      'gb',
      'gbk',
      'genbank',
      'gff',
      'gff3',
      'gtf',
      'bed',
      'sam',
      'bam',
      'cram',
      'vcf',
    ],
  },
  { ansi: '35', extensions: ['pdb', 'cif', 'mmcif', 'mol', 'sdf', 'mol2'] },
  {
    ansi: '36',
    extensions: ['csv', 'tsv', 'xlsx', 'xls', 'parquet', 'h5', 'hdf5', 'feather', 'sqlite', 'db'],
  },
  { ansi: '33', extensions: ['py', 'pyi', 'ipynb'] },
  { ansi: '33', extensions: ['js', 'jsx', 'mjs', 'cjs'] },
  {
    ansi: '34',
    extensions: ['ts', 'tsx', 'rs', 'go', 'r', 'c', 'cpp', 'h', 'hpp', 'java', 'swift', 'rb'],
  },
  {
    ansi: '35',
    extensions: ['json', 'yaml', 'yml', 'toml', 'xml', 'ini', 'cfg', 'conf', 'env'],
  },
  { ansi: '32', extensions: ['sh', 'bash', 'zsh', 'fish', 'ps1'] },
  {
    ansi: '35',
    extensions: ['png', 'jpg', 'jpeg', 'svg', 'gif', 'webp', 'tif', 'tiff'],
  },
  {
    ansi: '31',
    extensions: ['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar'],
  },
  { ansi: '36', extensions: ['md', 'markdown', 'rst', 'pdf', 'docx', 'txt'] },
] as const;

export const DEFAULT_TERMINAL_LS_COLORS = [
  'di=1;34',
  'ln=36',
  'ex=1;32',
  'or=1;31',
  'pi=33',
  'so=35',
  ...EXTENSION_COLORS.flatMap((group) =>
    group.extensions.map((extension) => `*.${extension}=${group.ansi}`)
  ),
].join(':');
