const busyLimitMs = 5;
const runTask = 'ThreadControllerImpl::RunTask';
const scheduleDeadline = 'Scheduler::ScheduleBeginImplFrameDeadline';

function resolveDropContext(trace, surface, frameSource, problems) {
  const { pid, surfaceId } = surface.target;
  const events = trace.traceEvents;
  const begins = events.filter(
    (event) => event.pid === pid && event.name === 'PipelineReporter' && event.ph === 'b'
  );
  const targetBegins = new Set(
    begins.filter((event) => {
      const meta = event.args?.frame_reporter;
      return (
        meta?.frame_source === frameSource && String(meta.layer_tree_host_id) === String(surfaceId)
      );
    })
  );
  const tids = new Set([...targetBegins].map((event) => event.tid));
  const [tid] = tids;
  if (
    tids.size !== 1 ||
    !Number.isSafeInteger(tid) ||
    begins.some((event) => event.tid === tid && !targetBegins.has(event))
  ) {
    problems.push('ambiguous-surface-compositor');
    return null;
  }
  const compositor = events
    .filter((event) => event.pid === pid && event.tid === tid)
    .sort((a, b) => a.ts - b.ts);
  const scheduler = compositor.filter(
    (event) => event.name === 'Scheduler::BeginFrame' || event.name === 'Scheduler::BeginImplFrame'
  );
  const sources = new Set(scheduler.map((event) => event.args?.args?.source_id));
  if (
    sources.size !== 1 ||
    !Number.isSafeInteger([...sources][0]) ||
    scheduler.some((event) => !Number.isSafeInteger(event.args?.args?.sequence_number))
  )
    problems.push('ambiguous-frame-scheduler');
  const threads = { compositor: { pid, tid } };
  for (const name of ['CrRendererMain', 'CrGpuMain', 'VizCompositorThread']) {
    const matches = events.filter(
      (event) =>
        event.ph === 'M' &&
        event.name === 'thread_name' &&
        event.args?.name === name &&
        (name !== 'CrRendererMain' || event.pid === pid)
    );
    if (matches.length === 1) threads[name] = matches[0];
    else problems.push(`thread-unresolved:${name}`);
  }
  const tasks = {};
  for (const [name, thread] of Object.entries(threads)) {
    tasks[name] = events
      .filter(
        (event) =>
          event.pid === thread.pid &&
          event.tid === thread.tid &&
          event.ph === 'X' &&
          event.name === runTask &&
          Number.isFinite(event.ts) &&
          Number.isFinite(event.dur)
      )
      .sort((a, b) => a.ts - b.ts);
    if (!tasks[name].length) problems.push(`thread-tasks-missing:${name}`);
  }
  return {
    tasks,
    scheduler,
    skips: compositor.filter((event) => event.name === 'LayerTreeHostImpl::DidNotProduceFrame'),
    deadlines: compositor.filter((event) => event.ph === 'X' && event.name === scheduleDeadline),
  };
}

function classifyDrop(frameSequence, reporters, context) {
  const { scheduler, skips, deadlines, tasks } = context;
  const frame = scheduler.filter((event) => event.args?.args?.sequence_number === frameSequence);
  const begin = frame.find((event) => event.name === 'Scheduler::BeginFrame');
  const impl = frame.find((event) => event.name === 'Scheduler::BeginImplFrame');
  const skip = skips.find(
    (event) =>
      (event.args?.args?.sequence_number ?? event.args?.['Frame Sequence Number']) ===
        frameSequence && event.args.FrameSkippedReason === 'kRecoverLatency'
  );
  const arrivalUs =
    begin?.ts ?? Math.min(...reporters.map((reporter) => reporter.beginTraceTimestampUs));
  const superseded = begin && !impl && skip;
  const dropUs = superseded
    ? skip.ts
    : Math.max(...reporters.map((reporter) => reporter.endTraceTimestampUs));
  const schedule = superseded ? deadlines.filter((event) => event.ts <= dropUs).at(-1) : null;
  const deadlineUs = schedule?.args?.['new deadline'];
  const deadlineRun = Number.isFinite(deadlineUs)
    ? tasks.compositor.find(
        (event) =>
          event.ts >= schedule.ts && event.args?.src_func === 'ScheduleBeginImplFrameDeadline'
      )
    : null;
  const startUs = Number.isFinite(deadlineUs) ? Math.min(arrivalUs, deadlineUs) : arrivalUs;
  const endUs = deadlineRun ? Math.max(dropUs, deadlineRun.ts) : dropUs;
  if (!Number.isFinite(startUs) || !Number.isFinite(endUs) || endUs < startUs) {
    return { kind: 'unclassified', record: { frameSequence, reason: 'invalid-drop-window' } };
  }
  const busyMs = {};
  for (const [name, events] of Object.entries(tasks)) {
    const overlapUs = events.reduce(
      (sum, task) =>
        sum + Math.max(0, Math.min(endUs, task.ts + task.dur) - Math.max(startUs, task.ts)),
      0
    );
    busyMs[name] = overlapUs / 1000;
  }
  const busyThreads = Object.keys(busyMs).filter((name) => busyMs[name] > busyLimitMs);
  const heldDeadline =
    Number.isFinite(deadlineUs) &&
    tasks.compositor.some(
      (event) => event.ts <= deadlineUs && event.ts + event.dur - deadlineUs > busyLimitMs * 1000
    );
  const record = {
    frameSequence,
    startUs,
    endUs,
    arrivalUs,
    dropUs,
    deadlineUs,
    deadlineRunUs: deadlineRun?.ts,
    busyMs,
  };
  if (busyThreads.length || heldDeadline) {
    return { kind: 'appCaused', record: { ...record, busyThreads, heldDeadline } };
  }
  if (!begin && !impl)
    return { kind: 'machineCaused', record: { ...record, reason: 'begin-frame-not-delivered' } };
  if (superseded && deadlineRun?.ts > deadlineUs) {
    return {
      kind: 'machineCaused',
      record: { ...record, reason: 'superseded-behind-late-deadline' },
    };
  }
  return { kind: 'unclassified', record };
}

export function attributeSequenceDrops(surface, score, trace) {
  const result = {
    busyLimitMs,
    droppedFrameCount: score.droppedFrameCount,
    problems: [],
    machineCaused: [],
    appCaused: [],
    unclassified: [],
  };
  if (
    surface.status !== 'valid' ||
    score.status === 'invalid' ||
    trace.dataLossOccurred !== false
  ) {
    result.problems.push('incomplete-surface-trace');
    return result;
  }
  const dropped = new Map();
  for (const reporter of surface.pipeline.reporters) {
    if (reporter.state !== 'DROPPED') continue;
    if (!dropped.has(reporter.frameSequence)) dropped.set(reporter.frameSequence, []);
    dropped.get(reporter.frameSequence).push(reporter);
  }
  if (dropped.size !== score.droppedFrameCount)
    result.problems.push('dropped-frame-count-mismatch');
  if (!dropped.size) return result;
  const context = resolveDropContext(trace, surface, score.frameSource, result.problems);
  for (const [sequence, reporters] of dropped) {
    if (result.problems.length)
      result.unclassified.push({ frameSequence: sequence, reason: 'trace-incomplete' });
    else {
      const { kind, record } = classifyDrop(sequence, reporters, context);
      result[kind].push(record);
    }
  }
  return result;
}
