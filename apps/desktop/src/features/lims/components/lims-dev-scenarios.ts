export const PRIMER_CSV_SCENARIO_SOURCE_NAME = 'primers-alt-headers.csv';
export const PRIMER_CSV_SCENARIO_TEXT = [
  'Primer ID,Oligo Sequence,Notes,Melting Temp',
  'OL001,ATGCGATCGATCGATCG,Colony PCR forward,54.2',
  'OL002,GCTAGCTAGCTAGCTAG,Colony PCR reverse,52.8',
  'OL003,AATTCCGGAATTCCGG,Restriction site check,51.5',
  'OL004,GGATCCGGATCCGGATCC,BamHI site verification,58.3',
  'OL005,GAATTCGAATTCGAATTC,EcoRI site verification,52.1',
  'OL006,CTCGAGCTCGAGCTCGAG,XhoI site verification,58.0',
  'OL007,AAGCTTAAGCTTAAGCTT,HindIII site verification,50.4',
  'OL008,GCGGCCGCGGCCGCGGCC,NotI site verification,72.5',
].join('\n');

export const MESSY_PRIMER_CSV_SCENARIO_SOURCE_NAME = 'messy-primer-order-sheet.csv';
export const MESSY_PRIMER_CSV_SCENARIO_TEXT = [
  'Primer ID,Oligo Sequence,Owner,Order Date,Supplier,Plate,Well,Project,Notes,Melting Temp,QC Flag,Freezer Box,Legacy ID',
  'MP001,GTAAAACGACGGCCAGT,Peter,2026-06-01,IDT,Plate-7,A01,pUC19 checks,M13 forward control,54.1,pass,Box A,old-001',
  'MP002,CAGGAAACAGCTATGAC,Peter,2026-06-01,IDT,Plate-7,A02,pUC19 checks,M13 reverse control,52.9,pass,Box A,old-002',
  'MP003,ATGACCATGATTACGCCAAG,Alex,2026-06-03,IDT,Plate-8,B01,colony PCR,Screening forward,58.4,review,Box C,legacy-F3',
].join('\n');
