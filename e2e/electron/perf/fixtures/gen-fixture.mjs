const PARA_TEMPLATES = [
  'Resuspended the lyophilized oligo pool in nuclease-free water to a working concentration of one hundred micromolar. Aliquoted ten microliter portions into individual tubes and stored at minus twenty degrees Celsius for routine use, with a backup set archived at minus eighty.',
  'Set up the standard restriction digest using the published reaction conditions, with two hundred nanograms of plasmid template, one microliter of enzyme, and the recommended buffer at the recommended temperature for one hour. Inactivated the enzyme by heating to sixty five degrees Celsius for twenty minutes before downstream cleanup.',
  'Ran the digest on a one percent agarose gel with the standard ladder in the first lane. Bands resolved cleanly at the expected sizes; no detectable star activity or partial digestion was visible. Excised the band of interest under long-wavelength ultraviolet light to minimize nicking.',
  'Performed the gel extraction following the spin-column protocol, eluting in thirty microliters of warm elution buffer. Quantified the eluate by spectrophotometry; yield was within the typical range for this construct family and the two-sixty over two-eighty ratio looked clean.',
  'Assembled the construct by isothermal one-pot reaction at fifty degrees Celsius for fifteen minutes, using equimolar fragment ratios and a stock master mix prepared the previous week. Transformed two microliters of the assembly into competent cells and recovered for an hour at thirty seven degrees Celsius.',
  'Plated dilutions of the recovery culture on selective agar plates and incubated overnight. Picked four colonies into two milliliter cultures the next morning and grew to saturation for miniprep. Recovered between five and ten micrograms of plasmid from each colony as expected.',
  'Verified the assembly junctions by Sanger sequencing using primers flanking each junction. Two of the four colonies had perfect reads through every junction; the other two showed the expected scar at one site but a single point mutation at another site, likely a synthesis error in the original oligo pool.',
  'Selected the cleanest clone for downstream work and prepared a glycerol stock at fifteen percent final glycerol concentration. Logged the stock location in the freezer index and updated the construct registry with the verified sequence.',
  'Measured the optical density of the overnight culture at six hundred nanometers and back-diluted into fresh media to start the day at the typical low density. Tracked growth every thirty minutes for the first two hours and then every fifteen minutes through the linear phase.',
  'Induced expression at the target density by adding the inducer stock to the standard final concentration. Continued incubation at the lower temperature for the remainder of the day and harvested the cells by centrifugation in the early evening.',
  'Lysed the cell pellet using the standard buffer with freshly added protease inhibitors and lysozyme. Sonicated on ice in three short bursts to avoid local heating, then clarified the lysate by high-speed centrifugation for thirty minutes at four degrees Celsius.',
  'Ran the clarified lysate over a small affinity column equilibrated with binding buffer. Washed with five column volumes of wash buffer and eluted in three column volumes of elution buffer, collecting half-milliliter fractions across the elution peak.',
  'Analyzed the elution fractions by polyacrylamide gel electrophoresis under denaturing conditions. The protein of interest ran at the expected apparent molecular weight with minimal contaminating bands. Pooled the cleanest fractions and exchanged into storage buffer using a desalting column.',
  'Concentrated the pooled and exchanged sample to the working concentration using a centrifugal concentrator with the appropriate molecular weight cutoff. Quantified the final preparation by absorbance at two-eighty using the predicted extinction coefficient.',
  'Aliquoted the final preparation into single-use portions, snap-froze in liquid nitrogen, and stored at minus eighty degrees Celsius. Reserved one aliquot at four degrees Celsius for the immediate downstream activity assay.',
  'Set up the activity assay in a ninety-six well plate with three technical replicates per condition. Substrate was added last, immediately before the plate reader run, and the reader was prewarmed to the assay temperature with the appropriate filter set selected.',
  'Collected kinetic traces over thirty minutes with reads every fifteen seconds. Initial rates extracted from the linear region of each trace gave activity values consistent with previous batches of the same construct, suggesting the preparation behaved as expected.',
  "Updated the lab notebook with the day's plate map, raw kinetic export, and analysis spreadsheet. Cross-referenced the construct identifier with the registry and the freezer location and confirmed all three were consistent.",
  'Scheduled the follow-up cell-based assay for the day after next, allowing time for the indicator cells to recover from passage. Prepared the media and additives in advance and stored them in the assay refrigerator labeled clearly with the project tag.',
  "Wrote a short summary of the day's results and circulated it to the project channel. Noted the two open questions that emerged: whether the lower-density induction would improve specific activity, and whether the alternative buffer system would reduce the apparent aggregation observed during concentration.",
];

const MENTION_FILLERS = [
  { entityType: 'page', entityId: 'page-1777086048520-uv11gul', label: 'Cas9 structure' },
  { entityType: 'page', entityId: 'page-1774217931767-0bu7z3k', label: 'earlier write-up' },
  { entityType: 'page', entityId: 'page-1774239130773-us2wx4e', label: 'method draft' },
  { entityType: 'page', entityId: 'page-1772996807672-4gcnill', label: 'induction notes' },
  { entityType: 'sequence', entityId: 'seq-fixture-1', label: 'pET-construct-A' },
  { entityType: 'sequence', entityId: 'seq-fixture-2', label: 'pET-construct-B' },
  { entityType: 'primer', entityId: 'primer-fixture-1', label: 'fwd-junction-1' },
  { entityType: 'primer', entityId: 'primer-fixture-2', label: 'rev-junction-1' },
  { entityType: 'page', entityId: 'page-1775103090857-hm32ftc', label: 'pilot run' },
  { entityType: 'page', entityId: 'page-1777053376351-yy13fpz', label: 'next-day plan' },
];

const EMBED_NODE = {
  type: 'embed',
  attrs: {
    type: 'structure3d',
    refId: 'structure3d-fixture-1',
    data: {
      _fresh: false,
      source: 'pdb',
      sourceId: '4OO8',
      label: '4OO8',
      title:
        'Crystal structure of Streptococcus pyogenes Cas9 in complex with guide RNA and target DNA',
      resolution: 2.5,
      method: 'X-RAY DIFFRACTION',
      cameraSnapshot: null,
      activePresetId: null,
      representation: 'illustrative',
      colorMode: 'bfactor',
      showWater: false,
      spin: false,
      enableOutlines: false,
      enableAO: false,
      showSurfaceOverlay: false,
    },
  },
};

function paragraphFromTemplate(text, mentions) {
  const content = [];
  if (mentions.length === 0) {
    return { type: 'paragraph', attrs: { indent: 0 }, content: [{ type: 'text', text }] };
  }
  const words = text.split(' ');
  const chunkSize = Math.max(3, Math.floor(words.length / (mentions.length + 1)));
  let cursor = 0;
  for (let i = 0; i < mentions.length; i++) {
    const chunk = words.slice(cursor, cursor + chunkSize).join(' ');
    cursor += chunkSize;
    if (chunk) content.push({ type: 'text', text: chunk + ' ' });
    content.push({
      type: 'mention',
      attrs: {
        id: mentions[i].entityId,
        label: mentions[i].label,
        entityType: mentions[i].entityType,
        entityId: mentions[i].entityId,
      },
    });
    content.push({ type: 'text', text: ' ' });
  }
  const tail = words.slice(cursor).join(' ');
  if (tail) content.push({ type: 'text', text: tail });
  return { type: 'paragraph', attrs: { indent: 0 }, content };
}

function headingNode(text, level = 2) {
  return { type: 'heading', attrs: { level }, content: [{ type: 'text', text }] };
}

const doc = { type: 'doc', content: [] };

let mentionIdx = 0;
let paragraphCount = 0;
let totalWords = 0;
const TARGET_WORDS = 3200;

doc.content.push(headingNode('Construct assembly and characterization', 1));

while (totalWords < TARGET_WORDS) {
  const template = PARA_TEMPLATES[paragraphCount % PARA_TEMPLATES.length];
  const mentionsThisPara =
    mentionIdx < MENTION_FILLERS.length ? [MENTION_FILLERS[mentionIdx++]] : [];
  doc.content.push(paragraphFromTemplate(template, mentionsThisPara));
  totalWords += template.split(/\s+/).length;
  paragraphCount++;
  if (paragraphCount % 5 === 0) {
    doc.content.push(headingNode(`Section ${paragraphCount / 5 + 1}`, 2));
  }
}

doc.content.push(EMBED_NODE);

doc.content.push({ type: 'paragraph', attrs: { indent: 0 } });

console.log(JSON.stringify(doc, null, 2));
