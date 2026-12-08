import {
  alignmentFrame,
  bindTrackSource,
  readFrame,
  referenceFrame,
  parseTrackStack,
  trackInstanceSchema,
  visibleTrackIds,
  type TrackInstance,
  type TrackStack,
} from '@waypoint/genome-data';
import type { SavedTrackViewState, TrackViewDocument } from './track-view';

type DataTrack = TrackViewDocument['dataTracks'][number];
type BamTrack = TrackViewDocument['bamTracks'][number];
type Hybrid = NonNullable<TrackViewDocument['signalReadPileupViews']>[number];

function presentation(track: DataTrack | BamTrack | Hybrid) {
  return {
    id: track.trackId,
    label: track.label,
    visible: track.visible,
    color: track.color,
    heightPx: track.trackPx,
    rowHeightPx: track.laneHeightPx,
    maxRows: track.maxLanes,
  };
}

function dataInstance(track: DataTrack, refId: string): TrackInstance {
  const common = { ...presentation(track), sourceId: track.trackId };
  if (track.source.scientificKind === 'quantitative')
    return {
      ...common,
      kind: 'quantitative',
      binding: bindTrackSource('quantitative-signal', referenceFrame(refId)),
      quantitative: track.quantitativePresentation,
    };
  if (track.source.scientificKind === 'peak')
    return {
      ...common,
      kind: 'peak',
      binding: bindTrackSource('peaks', referenceFrame(refId)),
      quantitative: track.quantitativePresentation,
    };
  return {
    ...common,
    kind: 'annotation',
    binding: bindTrackSource('features', referenceFrame(refId)),
    featureType: track.trackType,
  };
}

export function legacySavedTrackViewState(
  document: TrackViewDocument,
  resolvedStack?: TrackStack
): SavedTrackViewState {
  const refId = document.reference.assemblyId;
  const frame = referenceFrame(refId);
  const reference: TrackInstance = {
    binding: bindTrackSource('reference-sequence', frame),
    id: 'lane:reference',
    kind: 'reference',
    label: document.reference.name,
    sourceId: document.reference.assemblyId,
    visible: true,
  };
  const associations: SavedTrackViewState['associations'] = [
    { sequenceId: document.reference.assemblyId, role: 'reference' },
  ];
  if (resolvedStack)
    return { stack: parseTrackStack(resolvedStack), associations, archived: false };
  const seq = document.sequenceView;
  if (seq) {
    const known = new Map<string, TrackInstance>();
    for (const entry of seq.presentation?.sequenceAnnotationCatalogLayout?.tracks ?? []) {
      known.set(entry.id, {
        id: entry.id,
        kind: 'annotation',
        binding: bindTrackSource('features', frame),
        sourceId: entry.id,
        featureType: entry.kind,
        label: entry.label ?? entry.kind,
        visible: entry.visible,
        ...(entry.presentation.color && { color: parseInt(entry.presentation.color.slice(1), 16) }),
        rowHeightPx: entry.presentation.rowHeightPx ?? undefined,
        maxRows: entry.presentation.maxRows ?? undefined,
      });
    }
    for (const attachment of seq.attachments) {
      const id = 'sanger-attached-' + attachment.id;
      known.set(id, {
        id,
        sourceId: attachment.id,
        label: attachment.path.split(/[\\/]/).pop() || attachment.id,
        kind: 'sanger',
        binding: bindTrackSource('sanger-trace', frame),
        projection: 'reference-bases',
        visible: true,
      });
    }
    if (seq.referenceHasTrace)
      known.set('sanger-direct', {
        id: 'sanger-direct',
        sourceId: document.reference.assemblyId,
        label: document.reference.name,
        kind: 'sanger',
        binding: bindTrackSource('sanger-trace', readFrame(refId, refId)),
        projection: 'read-bases',
        visible: true,
      });
    const alignment = seq.alignment;
    for (const id of alignment?.trackIds ?? []) {
      const key = 'alignment-query-' + id;
      known.set(key, {
        id: key,
        sourceId: id,
        label: id,
        kind: 'alignment-row',
        binding: bindTrackSource(
          'aligned-read',
          alignmentFrame(refId, alignment!.axisRevision ?? alignment!.sessionId)
        ),
        visible:
          alignment?.alignmentVisible !== false &&
          !alignment?.hiddenTrackIds.includes(id) &&
          (alignment?.viewMode !== 'single' ||
            (alignment.selectedTrackId ?? alignment.trackIds?.[0]) === id),
      });
    }
    const rows: TrackInstance[] = [reference];
    const take = (key: string, groupId?: string) => {
      const track = known.get(key);
      if (!track) return;
      const pref = seq.layout.tracks[key];
      rows.push({
        ...track,
        groupId,
        visible: track.visible && pref?.visible !== false,
        heightPx: pref?.heightPx,
        ...(track.kind === 'sanger' &&
          typeof pref?.settings?.gain === 'number' && { gain: pref.settings.gain }),
      });
      known.delete(key);
    };
    for (const row of seq.layout.rows) {
      if (row.kind === 'track') take(row.id);
      else if (row.id.startsWith('alignment-sample:')) {
        row.trackIds.forEach((key) => take(key));
      } else if (row.trackIds.some((key) => known.has(key))) {
        rows.push({
          kind: 'group',
          groupType: 'user',
          id: row.id,
          label: row.label,
          visible: true,
        });
        row.trackIds.forEach((key) => take(key, row.id));
      }
    }
    for (const key of known.keys()) take(key);
    return { stack: parseTrackStack(rows), associations, archived: false };
  }
  const cytoband: TrackInstance = {
    id: 'cytoband-' + refId,
    kind: 'cytoband',
    label: 'Cytoband',
    sourceId: refId,
    visible: document.cytoband?.visible ?? true,
    binding: bindTrackSource('cytobands', frame),
  };
  const dataIds = new Set(document.dataTracks.map((track) => track.trackId));
  const annotations: TrackInstance[] = document.annotation.orderedTrackIds.map((id) => ({
    kind: 'annotation',
    binding: bindTrackSource('features', frame),
    id: 'annotation:' + id,
    sourceId: id,
    featureType: id,
    label: id,
    visible: document.annotation.visibilityByTrackId[id] !== false,
  }));
  const measurements: TrackInstance[] = (document.sequenceDataLayers?.layers ?? []).map(
    (layer) => ({
      kind: 'measurement',
      binding: bindTrackSource('base-measurements', frame),
      id: 'sequence-data-' + layer.id,
      sourceId: layer.id,
      label: layer.label ?? layer.presentation.sampleId,
      measurement: layer.presentation,
      visible: document.sequenceDataLayers!.visibleLayerIds.includes(layer.id),
    })
  );
  const variant = document.variantSource;
  const variants: TrackInstance[] = variant
    ? [
        {
          kind: 'variant',
          binding: bindTrackSource('variants', frame),
          id: 'variant:' + variant.sourceIdentity,
          sourceId: variant.sourceIdentity,
          label: variant.label,
          visible: true,
        },
      ]
    : [];
  const layers: { order?: number; track: TrackInstance }[] = [];
  for (const data of document.dataTracks)
    layers.push({ order: data.order, track: dataInstance(data, refId) });
  for (const bam of document.bamTracks)
    layers.push({
      order: bam.order,
      track: {
        ...presentation(bam),
        kind: 'pileup',
        binding: bindTrackSource('aligned-reads', frame),
        sourceId: bam.trackId,
        coverageCutoffDepth: bam.coverageCutoffDepth,
      },
    });
  for (const pair of document.signalReadPileupViews ?? []) {
    const signal = dataIds.has(pair.signalTrackId)
      ? { signalTrackId: pair.signalTrackId }
      : { signalSourceId: pair.signalTrackId };
    layers.push({
      order: pair.order,
      track: {
        ...presentation(pair),
        kind: 'signal-read-pileup',
        binding: bindTrackSource('signal-and-reads', frame),
        readsTrackId: pair.readsTrackId,
        ...signal,
        coverageCutoffDepth: pair.coverageCutoffDepth,
      },
    });
  }
  layers.sort(
    (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER)
  );
  return {
    stack: parseTrackStack([
      reference,
      cytoband,
      ...annotations,
      ...layers.map((layer) => layer.track),
      ...variants,
      ...measurements,
    ]),
    associations,
    archived: false,
  };
}

export function projectSavedTrackView(document: TrackViewDocument): TrackViewDocument {
  if (!document.state) return document;
  const data = new Map(document.dataTracks.map((track) => [track.trackId, track]));
  const bams = new Map(document.bamTracks.map((track) => [track.trackId, track]));
  const hybrids = new Map(document.signalReadPileupViews?.map((track) => [track.trackId, track]));
  const dataTracks: DataTrack[] = [],
    bamTracks: BamTrack[] = [],
    signalReadPileupViews: Hybrid[] = [];
  const sourceOrder = [
    ...document.dataTracks,
    ...document.bamTracks,
    ...(document.signalReadPileupViews ?? []),
  ]
    .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER))
    .map((track) => track.trackId);
  const orderedIds = document.state.stack
    .filter((track) => data.has(track.id) || bams.has(track.id) || hybrids.has(track.id))
    .map((track) => track.id);
  const reorder =
    JSON.stringify(sourceOrder.filter((id) => orderedIds.includes(id))) !==
    JSON.stringify(orderedIds);
  const annotationIds: string[] = [];
  const visibilityByTrackId: Record<string, boolean> = {};
  const measurements: NonNullable<TrackViewDocument['sequenceDataLayers']>['layers'] = [];
  const visibleLayerIds = new Set<string>();
  const seenLayers = new Set<string>();
  let cytoband = { visible: false };
  let variantSource: TrackViewDocument['variantSource'];
  const visibleIds = visibleTrackIds(document.state.stack);
  for (const instance of document.state.stack) {
    const visible = visibleIds.has(instance.id);
    const order = dataTracks.length + bamTracks.length + signalReadPileupViews.length;
    if (instance.kind === 'reference' || instance.kind === 'group') continue;
    if (instance.kind === 'cytoband') {
      cytoband = { visible };
      continue;
    }
    if (instance.kind === 'measurement') {
      const source = document.sequenceDataLayers?.layers.find(
        (row) => row.id === instance.sourceId
      );
      if (!source) throw new Error('Missing saved measurement source: ' + instance.sourceId);
      if (!seenLayers.has(source.id)) {
        measurements.push(source);
        seenLayers.add(source.id);
      }
      if (visible) visibleLayerIds.add(source.id);
      continue;
    }
    if (instance.kind === 'variant') {
      if (instance.sourceId !== document.variantSource?.sourceIdentity)
        throw new Error('Missing saved variant source: ' + instance.sourceId);
      if (visible) variantSource = { ...document.variantSource, label: instance.label };
      continue;
    }
    if (instance.kind === 'annotation' && !data.has(instance.sourceId)) {
      if (
        document.sequenceView?.presentation?.sequenceAnnotationCatalogLayout?.tracks.some(
          (entry) => entry.id === instance.sourceId
        )
      )
        continue;
      if (!document.annotation.orderedTrackIds.includes(instance.sourceId))
        throw new Error('Missing reference annotation: ' + instance.sourceId);
      annotationIds.push(instance.sourceId);
      if (!visible || instance.sourceId in document.annotation.visibilityByTrackId)
        visibilityByTrackId[instance.sourceId] = visible;
      continue;
    }
    const fields = {
      trackId: instance.id,
      label: instance.label,
      visible,
      ...(reorder && { order }),
      ...(instance.color !== undefined && { color: instance.color }),
      ...(instance.heightPx !== undefined && { trackPx: instance.heightPx }),
      ...(instance.rowHeightPx !== undefined && { laneHeightPx: instance.rowHeightPx }),
      ...(instance.maxRows !== undefined && { maxLanes: instance.maxRows }),
    };
    if (instance.kind === 'signal-read-pileup') {
      const source = hybrids.get(instance.id);
      if (!source) throw new Error('Missing signal pileup source: ' + instance.id);
      signalReadPileupViews.push({
        ...source,
        ...fields,
        readsTrackId: instance.readsTrackId,
        signalTrackId:
          'signalTrackId' in instance ? instance.signalTrackId : instance.signalSourceId,
        coverageCutoffDepth: instance.coverageCutoffDepth ?? source.coverageCutoffDepth,
      });
    } else if (instance.kind === 'pileup') {
      const source = bams.get(instance.sourceId);
      if (!source) throw new Error('Missing aligned reads source: ' + instance.sourceId);
      bamTracks.push({
        ...source,
        ...fields,
        coverageCutoffDepth: instance.coverageCutoffDepth ?? source.coverageCutoffDepth,
      });
    } else if (
      instance.kind === 'quantitative' ||
      instance.kind === 'peak' ||
      instance.kind === 'annotation'
    ) {
      const source = data.get(instance.sourceId);
      if (!source) throw new Error('Missing data track source: ' + instance.sourceId);
      dataTracks.push({
        ...source,
        ...fields,
        ...('quantitative' in instance &&
          instance.quantitative && {
            quantitativePresentation:
              instance.quantitative as DataTrack['quantitativePresentation'],
          }),
      });
    }
  }
  const sequenceDataLayers = document.sequenceDataLayers
    ? {
        ...document.sequenceDataLayers,
        layers: measurements,
        visibleLayerIds: [...visibleLayerIds],
        selectedLayerId: measurements.some(
          (layer) => layer.id === document.sequenceDataLayers!.selectedLayerId
        )
          ? document.sequenceDataLayers.selectedLayerId
          : null,
      }
    : undefined;
  return {
    ...document,
    cytoband,
    dataTracks,
    bamTracks,
    signalReadPileupViews,
    variantSource,
    sequenceDataLayers,
    annotation: {
      ...document.annotation,
      orderedTrackIds: annotationIds,
      visibilityByTrackId,
    },
  };
}

export function validateSavedTrackBindings(document: TrackViewDocument): void {
  const state = document.state;
  if (!state) return;
  const seq = document.sequenceView;
  const inputs = new Set(seq?.attachments.map((file) => file.id));
  const reads = new Map(seq?.alignment?.sources?.map((read) => [read.id, read]));
  const sampleIds = new Set(
    seq?.alignment?.sources?.flatMap((read) => (read.sampleId ? [read.sampleId] : []))
  );
  const data = new Map(document.dataTracks.map((track) => [track.trackId, track]));
  const bams = new Set(document.bamTracks.map((track) => track.trackId));
  const composites = new Map(
    document.signalReadPileupViews?.map((track) => [track.trackId, track])
  );
  const byId = new Map(state.stack.map((track) => [track.id, track]));
  for (const track of state.stack) {
    if (track.kind !== 'group') {
      const frame = track.binding.frame;
      if (frame.referenceId !== document.reference.assemblyId)
        throw new Error('The saved track binding belongs to a different reference.');
      if (
        frame.kind === 'alignment-columns' &&
        (!seq?.alignment?.axisRevision || seq.alignment.axisRevision !== frame.axisRevision)
      )
        throw new Error('The saved alignment track belongs to a different projection revision.');
    }
    let bound = false;
    switch (track.kind) {
      case 'group':
        bound = true;
        break;
      case 'reference':
        bound = track.sourceId === document.reference.assemblyId;
        break;
      case 'sanger':
        switch (track.projection) {
          case 'read-bases':
            bound =
              seq?.referenceHasTrace === true && track.sourceId === document.reference.assemblyId;
            break;
          case 'reference-bases':
            bound = inputs.has(track.sourceId);
            break;
          case 'alignment-columns':
            bound = reads.get(track.sourceId)?.kind === 'sanger';
            break;
        }
        break;
      case 'alignment-row':
        bound = reads.get(track.sourceId)?.kind === 'alignment-row';
        break;
      case 'consensus': {
        const group = track.groupId && byId.get(track.groupId);
        bound =
          !!group &&
          group.kind === 'group' &&
          group.groupType === 'sample' &&
          group.consensusTrackId === track.id &&
          sampleIds.has(track.sourceId);
        break;
      }
      case 'measurement':
        bound =
          document.sequenceDataLayers?.layers.some((layer) => layer.id === track.sourceId) === true;
        break;
      case 'cytoband':
        bound = !seq && track.sourceId === document.reference.assemblyId;
        break;
      case 'variant':
        bound = document.variantSource?.sourceIdentity === track.sourceId;
        break;
      case 'annotation':
        bound =
          seq?.presentation?.sequenceAnnotationCatalogLayout?.tracks.some(
            (entry) => entry.id === track.sourceId && entry.kind === track.featureType
          ) === true ||
          data.get(track.sourceId)?.trackType === track.featureType ||
          (track.sourceId === track.featureType &&
            document.annotation.orderedTrackIds.includes(track.sourceId));
        break;
      case 'peak':
      case 'quantitative': {
        const source = data.get(track.sourceId)?.source;
        bound = source?.scientificKind === track.kind;
        if ('projection' in track) {
          bound = bound && !!seq?.alignment && source?.formatId === 'bigwig' &&
            source.referenceReceipt.status === 'compatible' &&
            !!source.referenceReceipt.contigMap[track.projection.contig] &&
            document.reference.chromosomes.length === 1;
        }
        if (
          track.quantitative?.scale.transform === 'log1p' &&
          source?.quantitativeSummary &&
          source.quantitativeSummary.fullMin < 0
        )
          throw new Error('The saved signal contains negative values and cannot use log scaling.');
        break;
      }
      case 'pileup':
        bound = bams.has(track.sourceId);
        break;
      case 'signal-read-pileup': {
        const source = composites.get(track.id);
        const reads = byId.get(track.readsTrackId);
        const signal = 'signalTrackId' in track ? byId.get(track.signalTrackId) : undefined;
        const signalSourceId =
          'signalSourceId' in track
            ? track.signalSourceId
            : signal && 'sourceId' in signal
              ? signal.sourceId
              : undefined;
        bound =
          !!source &&
          reads?.kind === 'pileup' &&
          source.readsTrackId === reads.sourceId &&
          source.signalTrackId === signalSourceId;
        break;
      }
    }
    if (!bound) throw new Error('Unresolved source for saved track ' + track.id + '.');
    if (track.groupId && track.kind !== 'consensus') {
      const group = byId.get(track.groupId);
      if (group?.kind === 'group' && group.groupType === 'sample') {
        const consensus = byId.get(group.consensusTrackId);
        if (
          (track.kind !== 'alignment-row' && track.kind !== 'sanger') ||
          consensus?.kind !== 'consensus' ||
          reads.get(track.sourceId)?.sampleId !== consensus.sourceId
        )
          throw new Error('The saved sample group contains a read from a different sample.');
      }
    }
  }
}

function retainRows<T extends { trackId: string }>(current: T[], previous: T[] = []): T[] {
  const ids = new Set(current.map((track) => track.trackId));
  return [...current, ...previous.filter((track) => !ids.has(track.trackId))];
}

export function captureIndexedTrackView(
  captured: TrackViewDocument,
  previous?: TrackViewDocument
): TrackViewDocument {
  const capturedState = legacySavedTrackViewState(captured);
  const prior = previous?.state;
  if (!prior || !previous)
    return { ...captured, schema: 'dnaforge.track-view.v4', state: capturedState };
  const presented = projectSavedTrackView(previous);
  const priorRows = new Map(prior.stack.map((track) => [track.id, track]));
  const projected = legacySavedTrackViewState(presented).stack;
  const projectedIds = new Set(projected.map((track) => track.id));
  const liveRows = new Map(capturedState.stack.map((track) => [track.id, track]));
  const sourceFor = (id: string) => {
    const track = priorRows.get(id);
    return track && 'sourceId' in track ? track.sourceId : id;
  };
  const sourceInventory = <T extends { trackId: string }>(rows: T[], retained: T[]) => {
    const bySource = new Map(retained.map((track) => [track.trackId, track]));
    for (const row of rows) {
      const trackId = sourceFor(row.trackId);
      bySource.set(trackId, { ...row, trackId });
    }
    return [...bySource.values()];
  };
  const isMasked = (row: TrackInstance) =>
    row.groupId !== undefined && priorRows.get(row.groupId)?.visible === false;
  const mergedRow = (track: TrackInstance): TrackInstance => {
    const old = priorRows.get(track.id);
    if (old?.kind !== track.kind) return track;
    return trackInstanceSchema.parse({
      ...old,
      ...track,
      ...('sourceId' in old && { sourceId: old.sourceId }),
      visible: isMasked(old) ? old.visible : track.visible,
    });
  };
  const participatesInLaneOrder = (row: TrackInstance) =>
    row.kind !== 'measurement' && row.kind !== 'cytoband' && priorRows.has(row.id);
  const ids = capturedState.stack
    .filter((row) => participatesInLaneOrder(row) && projectedIds.has(row.id))
    .map((row) => row.id);
  const reordered =
    JSON.stringify(ids) !==
    JSON.stringify(
      projected
        .filter((row) => participatesInLaneOrder(row) && liveRows.has(row.id))
        .map((row) => row.id)
    );
  const stack: TrackInstance[] = [];
  const projectedLayers = new Map(presented.sequenceDataLayers?.layers.map((row) => [row.id, row]));
  const capturedLayers = new Set(captured.sequenceDataLayers?.layers.map((row) => row.id));
  const capturedVisible = new Set(captured.sequenceDataLayers?.visibleLayerIds);
  const projectedVisible = new Set(presented.sequenceDataLayers?.visibleLayerIds);
  for (const row of prior.stack) {
    if (row.kind === 'cytoband') {
      const visible = captured.cytoband?.visible;
      stack.push(visible === undefined || isMasked(row) ? row : { ...row, visible });
      continue;
    }
    if (row.kind === 'measurement') {
      if (!projectedLayers.has(row.sourceId) || capturedLayers.has(row.sourceId)) {
        const onlyInstance =
          prior.stack.filter(
            (track) => track.kind === 'measurement' && track.sourceId === row.sourceId
          ).length === 1;
        const changed =
          !isMasked(row) && onlyInstance && projectedVisible.has(row.sourceId) !== capturedVisible.has(row.sourceId);
        stack.push(changed ? { ...row, visible: capturedVisible.has(row.sourceId) } : row);
      }
      continue;
    }
    const current = liveRows.get(row.id);
    if (current) {
      const nextId = reordered && projectedIds.has(row.id) ? ids.shift() : undefined;
      const replacement = nextId ? liveRows.get(nextId)! : current;
      stack.push(mergedRow(replacement));
    } else if (!projectedIds.has(row.id)) stack.push(row);
  }
  for (const row of capturedState.stack) {
    if (priorRows.has(row.id) || row.kind === 'cytoband') continue;
    if (
      row.kind === 'measurement' &&
      prior.stack.some((track) => track.kind === 'measurement' && track.sourceId === row.sourceId)
    )
      continue;
    stack.push(row);
  }
  const layers = captured.sequenceDataLayers ?? previous.sequenceDataLayers;
  const savedLayers = new Map(
    previous.sequenceDataLayers?.layers.map((layer) => [layer.id, layer])
  );
  for (const layer of captured.sequenceDataLayers?.layers ?? []) savedLayers.set(layer.id, layer);
  return {
    ...captured,
    schema: 'dnaforge.track-view.v4',
    state: { ...prior, stack: parseTrackStack(stack) },
    dataTracks: sourceInventory(captured.dataTracks, previous.dataTracks),
    bamTracks: sourceInventory(captured.bamTracks, previous.bamTracks),
    signalReadPileupViews: retainRows(
      (captured.signalReadPileupViews ?? []).map((pair) => ({
        ...pair,
        readsTrackId: sourceFor(pair.readsTrackId),
        signalTrackId: sourceFor(pair.signalTrackId),
      })),
      previous.signalReadPileupViews
    ),
    variantSource: captured.variantSource ?? previous.variantSource,
    sequenceDataLayers: layers && { ...layers, layers: [...savedLayers.values()] },
    annotation: {
      ...captured.annotation,
      orderedTrackIds: [
        ...new Set([
          ...captured.annotation.orderedTrackIds,
          ...previous.annotation.orderedTrackIds,
        ]),
      ],
    },
  };
}
