import type { Page } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import { observeAnimationFrames } from './sequence-wheel-submissions';
import type { DesktopTestWindow } from './desktop-test-window';

export async function recordScientificFrames(
  page: Page,
  drive: () => Promise<void>,
  options: { captureVertices?: boolean } = {}
) {
  await page.evaluate(({ captureVertices }) => {
    const w = window as unknown as DesktopTestWindow;
    const canvas = document.querySelector<HTMLCanvasElement>(
      '[data-testid="sequence-canvas-main"]'
    );
    const sc = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]');
    const gl = canvas?.getContext('webgl2');
    if (!canvas || !sc || !gl) throw Error('Native main-thread WebGL viewport is required');
    w.__canvasDrawnRowDiagnostics = true;
    w.__diag?.enable();
    const sequenceLength = w.__canvasContentReport.sequenceLength;
    const split = (start: number, end: number) =>
      start > end
        ? [
            [start, sequenceLength],
            [0, end],
          ]
        : [[start, end]];
    const features = w.__sequenceViewerDiagnostics
      .assemblyDisplay()
      .annotations.filter((feature: any) => feature.type === 'CDS')
      .flatMap((feature: any) => split(feature.start - 1, feature.end))
      .sort((a: number[], b: number[]) => a[0] - b[0]);
    const prefixEnd: number[] = [];
    features.forEach((feature: number[], i: number) =>
      prefixEnd.push(Math.max(feature[1], prefixEnd[i - 1] ?? 0))
    );
    const documentHasFeature = (start: number, end: number) =>
      split(start, end).some(([left, right]) => {
        let lo = 0,
          hi = features.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (features[mid][0] < right) lo = mid + 1;
          else hi = mid;
        }
        for (let i = lo - 1; i >= 0 && prefixEnd[i] > left; i--)
          if (features[i][1] > left) return true;
        return false;
      });
    const trace = {
      active: true,
      queued: false,
      frames: [] as any[],
      inputs: [] as any[],
      displayFrames: [] as any[],
      firstFailure: null as any,
      frameNo: 0,
      raf: 0,
      started: performance.now(),
      stop: () => {},
    };
    let boundBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
    const vertexBuffers = new WeakMap<WebGLBuffer, Float32Array>();
    let batches: any[] = [];
    const originalBindBuffer = gl.bindBuffer;
    gl.bindBuffer = function (...args: Parameters<WebGL2RenderingContext['bindBuffer']>) {
      originalBindBuffer.apply(gl, args);
      if (args[0] === gl.ARRAY_BUFFER) boundBuffer = args[1];
    };
    const originalBufferData = gl.bufferData;
    gl.bufferData = function (...args: Parameters<WebGL2RenderingContext['bufferData']>) {
      Reflect.apply(originalBufferData, gl, args);
      if (args[0] === gl.ARRAY_BUFFER && boundBuffer) {
        const data = args[1];
        if (data instanceof Float32Array) {
          const first = args[3] ?? 0;
          vertexBuffers.set(
            boundBuffer,
            data.slice(first, first + (args[4] ?? data.length - first))
          );
        } else vertexBuffers.delete(boundBuffer);
      }
    };
    const originalUpload = gl.bufferSubData;
    gl.bufferSubData = function (
      ...args: [number, number, AllowSharedBufferSource, number?, number?]
    ) {
      Reflect.apply(originalUpload, gl, args);
      if (args[0] === gl.ARRAY_BUFFER && boundBuffer && args[2] instanceof Float32Array) {
        const first = args[3] ?? 0;
        const data = args[2].subarray(first, first + (args[4] ?? args[2].length - first));
        const offset = args[1] / 4;
        const previous = vertexBuffers.get(boundBuffer);
        const copied = new Float32Array(Math.max(previous?.length ?? 0, offset + data.length));
        if (previous) copied.set(previous);
        copied.set(data, offset);
        vertexBuffers.set(boundBuffer, copied);
      }
    };
    const bounded = (list: any[], item: any) => {
      list.push(item);
      if (list.length > 1200) list.shift();
    };
    const capture = () => {
      trace.queued = false;
      if (!trace.active) return;
      const started = performance.now();
      const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
      const viewport = w.__sequenceViewerDiagnostics.viewportAnchor();
      const rect = canvas.getBoundingClientRect();
      const dpr = canvas.width / rect.width;
      const scans = new Map<number, any>();
      const previousRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      const visibleHeight = Math.min(canvas.height, Math.ceil(sc.clientHeight * dpr));
      const presentedPixels = new Uint8Array(canvas.width * visibleHeight * 4);
      gl.readPixels(
        0,
        canvas.height - visibleHeight,
        canvas.width,
        visibleHeight,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        presentedPixels
      );
      const scan = (cssY: number) => {
        const y = Math.round(cssY * dpr);
        if (y < 0 || y >= Math.min(canvas.height, sc.clientHeight * dpr)) return null;
        if (scans.has(y)) return scans.get(y);
        const offset = (visibleHeight - 1 - y) * canvas.width * 4;
        const scanline = presentedPixels.subarray(offset, offset + canvas.width * 4);
        let blue = 0,
          colored = 0,
          ink = 0;
        const bins = new Array(32).fill(0);
        for (let x = 0; x < canvas.width; x++) {
          const i = x * 4,
            r = scanline[i],
            g = scanline[i + 1],
            b = scanline[i + 2];
          if (!scanline[i + 3]) continue;
          if (Math.max(r, g, b) - Math.min(r, g, b) > 25) {
            colored++;
            bins[Math.min(31, Math.floor((x * 32) / canvas.width))]++;
            if (b > r + 35 && b > g + 5) blue++;
          }
          if (Math.max(r, g, b) - Math.min(r, g, b) > 25 || Math.max(r, g, b) < 190) ink++;
        }
        const value = { y: y / dpr, blue, colored, ink, bins };
        scans.set(y, value);
        return value;
      };
      for (let y = 0; y < sc.clientHeight; y += 8) scan(y);
      const rows = geometry.rows
        .filter(
          (row: any) =>
            row.y + (geometry.summary?.rowHeights[row.lineIndex] ?? row.naturalHeight ?? 0) >=
              sc.scrollTop && row.y < sc.scrollTop + sc.clientHeight
        )
        .map((row: any) => {
          const annotationTop = row.paintedTracks.annotationY - sc.scrollTop;
          const annotationHeight = Math.max(
            0,
            row.paintedTracks.translationY - row.paintedTracks.annotationY
          );
          const annotationBand = {
            top: annotationTop,
            bottom: annotationTop + annotationHeight,
            height: annotationHeight,
            fullyVisible: annotationTop >= 0 && annotationTop + annotationHeight <= sc.clientHeight,
            visibleHeight: Math.max(
              0,
              Math.min(sc.clientHeight, annotationTop + annotationHeight) -
                Math.max(0, annotationTop)
            ),
          };
          const sampleHeight = annotationHeight || 10;
          const sampleCount = Math.ceil(sampleHeight / 3);
          const annotationSamples = Array.from({ length: sampleCount }, (_, i) =>
            scan(annotationTop + ((i + 0.5) * sampleHeight) / sampleCount)
          ).filter(Boolean);
          const translationTop = row.paintedTracks.translationY - sc.scrollTop;
          const translationHeight = Math.max(
            0,
            row.paintedTracks.forwardOrfY - row.paintedTracks.translationY
          );
          const translationBand = {
            top: translationTop,
            bottom: translationTop + translationHeight,
            height: translationHeight,
            fullyVisible:
              translationTop >= 0 && translationTop + translationHeight <= sc.clientHeight,
            visibleHeight: Math.max(
              0,
              Math.min(sc.clientHeight, translationTop + translationHeight) -
                Math.max(0, translationTop)
            ),
          };
          const translationSampleHeight = translationHeight || 10;
          const translationSampleCount = Math.ceil(translationSampleHeight / 3);
          const translationSamples = Array.from({ length: translationSampleCount }, (_, i) =>
            scan(translationTop + ((i + 0.5) * translationSampleHeight) / translationSampleCount)
          ).filter(Boolean);
          const sequenceTop = row.paintedTracks.sequenceY - sc.scrollTop;
          const tracks = {
            annotation: annotationSamples,
            translation: translationSamples,
            sequence: scan(sequenceTop + Math.max(0.5, row.paintedSequenceHeight / 2)),
          };
          const density = geometry.config.overviewLod || geometry.config.lodLevel === 'density';
          const densityHeight = Math.max(1, Math.ceil(geometry.config.rowHeight));
          const densitySamples = density
            ? [0.25, 0.5, 0.75]
                .map((part) => scan(sequenceTop + densityHeight * part))
                .filter(Boolean)
            : [];
          const ownsAnnotationBand =
            documentHasFeature(row.startPos, row.endPos) &&
            geometry.config.showAnnotations &&
            !geometry.config.overviewLod &&
            geometry.config.lodLevel === 'feature' &&
            annotationBand.fullyVisible;
          const ownsTranslationBand =
            documentHasFeature(row.startPos, row.endPos) &&
            geometry.config.showTranslation &&
            !density &&
            (geometry.config.lodLevel !== 'feature' ||
              (geometry.config.cdsZoomPresentation && geometry.config.showTranslation)) &&
            translationBand.fullyVisible;
          const ownsDensityBand =
            density &&
            documentHasFeature(row.startPos, row.endPos) &&
            sequenceTop >= 0 &&
            sequenceTop + densityHeight < sc.clientHeight;
          const bluePixels = annotationSamples.reduce(
            (sum: number, sample: any) => sum + sample.blue,
            0
          );
          const translationBluePixels = translationSamples.reduce(
            (sum: number, sample: any) => sum + sample.blue,
            0
          );
          const cohesiveCds =
            geometry.config.cdsDetailProgress !== undefined &&
            (geometry.config.lodLevel !== 'feature' ||
              (geometry.config.cdsZoomPresentation && geometry.config.showTranslation)) &&
            !density;
          const visibleCdsBands = cohesiveCds
            ? (row.cds ?? []).flatMap((cds: any) => {
                const pose = cds.presentation;
                if (!pose) return [];
                const bands = [{ top: pose.barY - sc.scrollTop, height: pose.barHeight }];
                if (pose.colorAlpha > 0)
                  bands.push({ top: pose.aaY - sc.scrollTop, height: pose.aaHeight });
                for (const pill of [
                  ...(cds.namePills ?? []),
                  ...(cds.exonPills ?? []),
                  ...(cds.intronPills ?? []),
                ])
                  if (pill.y !== undefined)
                    bands.push({ top: pill.y - sc.scrollTop, height: pill.h ?? 14 });
                return bands
                  .map((band: any) => ({
                    ...band,
                    sampleY: w.__sequenceViewerDiagnostics.visiblePaintedBandMidpoint(
                      band.top,
                      band.height,
                      sc.clientHeight,
                      dpr
                    ),
                  }))
                  .filter((band: any) => band.sampleY !== null);
              })
            : [];
          const cdsSamples = visibleCdsBands.map((band: any) => scan(band.sampleY)).filter(Boolean);
          const missingCdsPose = !row.cds?.length || row.cds.some((cds: any) => !cds.presentation);
          const visibleCds = visibleCdsBands.length > 0;
          const completeRowVisible =
            row.y >= sc.scrollTop && row.paintedTracks.lineEndY - sc.scrollTop <= sc.clientHeight;
          const expectedCds =
            documentHasFeature(row.startPos, row.endPos) &&
            (geometry.config.showAnnotations || geometry.config.showTranslation) &&
            (completeRowVisible ||
              visibleCds ||
              (missingCdsPose && (ownsAnnotationBand || ownsTranslationBand)));
          return {
            ...row,
            viewportY: row.y - sc.scrollTop,
            annotationBand,
            translationBand,
            ownsAnnotationBand,
            ownsTranslationBand,
            ownsDensityBand,
            expectsScientificPixels: cohesiveCds
              ? expectedCds
              : ownsAnnotationBand || ownsTranslationBand || ownsDensityBand,
            completeRowVisible,
            visibleCds,
            missingCdsPose,
            tracks,
            densitySamples,
            bluePixels,
            translationBluePixels,
            cdsSamples,
            visibleCdsBands,
            scientificPixels: ownsDensityBand
              ? densitySamples.reduce((sum: number, sample: any) => sum + sample.colored, 0)
              : cohesiveCds
                ? cdsSamples.reduce((sum: number, sample: any) => sum + sample.colored, 0)
                : ownsTranslationBand
                  ? translationBluePixels
                  : bluePixels,
          };
        });
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previousRead);
      const preparedIndices = new Set(geometry.rows.map((row: any) => row.lineIndex));
      const missingRows: number[] = [];
      const offsets = geometry.summary?.rowYOffsets ?? [],
        heights = geometry.summary?.rowHeights ?? [];
      let lo = 0,
        hi = heights.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (offsets[mid] <= sc.scrollTop) lo = mid + 1;
        else hi = mid;
      }
      for (
        let i = Math.max(0, lo - 1);
        i < heights.length && offsets[i] < sc.scrollTop + sc.clientHeight;
        i++
      ) {
        if (offsets[i] + heights[i] > sc.scrollTop && !preparedIndices.has(i)) missingRows.push(i);
      }
      const {
        rowHeights: _rowHeights,
        rowYOffsets: _rowYOffsets,
        ...summary
      } = geometry.summary ?? {};
      const frame = {
        t: performance.now(),
        frameNo: trace.frameNo,
        zoom: w.__canvasContentReport?.zoomLevel,
        content: w.__canvasContentReport,
        config: geometry.config,
        summary,
        rows,
        missingRows,
        state: w.__sequenceViewerDiagnostics.frameState?.(),
        viewport,
        dom: {
          scrollTop: sc.scrollTop,
          width: sc.clientWidth,
          height: sc.clientHeight,
          scrollHeight: sc.scrollHeight,
          rect: sc.getBoundingClientRect().toJSON(),
        },
        canvas: {
          width: canvas.width,
          height: canvas.height,
          rect: rect.toJSON(),
          style: canvas.style.cssText,
          vertices: canvas.dataset.gpuVertices,
          status: canvas.dataset.renderStatus,
        },
        draw: w.__canvasLastDrawnFrame,
        surfaces: [...document.querySelectorAll<HTMLCanvasElement>('canvas[data-testid]')].map(
          (surface) => {
            const style = getComputedStyle(surface);
            return {
              id: surface.dataset.testid,
              width: surface.width,
              height: surface.height,
              rect: surface.getBoundingClientRect().toJSON(),
              dataset: { ...surface.dataset },
              style: {
                opacity: style.opacity,
                transform: style.transform,
                display: style.display,
                visibility: style.visibility,
                zIndex: style.zIndex,
                position: style.position,
              },
            };
          }
        ),
        batches,
        pixels: [...scans.values()],
        glError: gl.getError(),
        recordingMs: performance.now() - started,
      };
      bounded(trace.frames, frame);
      if (
        !trace.firstFailure &&
        (frame.glError !== 0 ||
          frame.missingRows.length > 0 ||
          Math.abs(frame.dom.scrollTop - frame.draw?.scrollTop) > 0.5 ||
          frame.config.charWidth !== frame.draw?.charWidth ||
          frame.state?.ackMatchesDisplayedLayout === false ||
          frame.rows.some((row: any) => row.expectsScientificPixels && row.scientificPixels === 0))
      )
        trace.firstFailure = frame;
      const oldFrame = trace.frames.at(-25);
      if (oldFrame && oldFrame !== trace.firstFailure) {
        for (const batch of oldFrame.batches) {
          batch.primitiveCount = batch.primitives.length;
          batch.primitives = [];
          batch.primitiveDetailExpired = true;
        }
      }
      batches = [];
    };
    const originalDraw = gl.drawArrays;
    gl.drawArrays = function (...args: Parameters<WebGL2RenderingContext['drawArrays']>) {
      originalDraw.apply(gl, args);
      const program = gl.getParameter(gl.CURRENT_PROGRAM);
      const offset = program && gl.getUniformLocation(program, 'drawOffsetX');
      const resolution = program && gl.getUniformLocation(program, 'resolution');
      const stride =
        offset !== null
          ? Number(gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_STRIDE)) /
            Float32Array.BYTES_PER_ELEMENT
          : 0;
      if (offset !== null && (!Number.isInteger(stride) || stride < 8))
        throw Error('Invalid scientific vertex stride');
      let uploaded = boundBuffer ? vertexBuffers.get(boundBuffer) : undefined;
      if (
        offset !== null &&
        boundBuffer &&
        (!uploaded || uploaded.length < (args[1] + args[2]) * stride)
      ) {
        uploaded = new Float32Array((args[1] + args[2]) * stride);
        gl.getBufferSubData(gl.ARRAY_BUFFER, 0, uploaded);
        vertexBuffers.set(boundBuffer, uploaded);
      }
      const bounds = [Infinity, Infinity, -Infinity, -Infinity];
      const primitives: any[] = [];
      if (offset !== null && uploaded && uploaded.length >= (args[1] + args[2]) * stride) {
        for (let vertex = args[1]; vertex < args[1] + args[2]; vertex += 3) {
          const triangle = [Infinity, Infinity, -Infinity, -Infinity];
          for (let j = 0; j < 3; j++) {
            const index = (vertex + j) * stride,
              x = uploaded[index],
              y = uploaded[index + 1];
            triangle[0] = Math.min(triangle[0], x);
            triangle[1] = Math.min(triangle[1], y);
            triangle[2] = Math.max(triangle[2], x);
            triangle[3] = Math.max(triangle[3], y);
          }
          bounds[0] = Math.min(bounds[0], triangle[0]);
          bounds[1] = Math.min(bounds[1], triangle[1]);
          bounds[2] = Math.max(bounds[2], triangle[2]);
          bounds[3] = Math.max(bounds[3], triangle[3]);
          primitives.push({
            bounds: triangle,
            ...(captureVertices
              ? {
                  points: [0, 1, 2].map((j) => [
                    uploaded![(vertex + j) * stride],
                    uploaded![(vertex + j) * stride + 1],
                  ]),
                }
              : {}),
            textured: [1, 2].some(
              (j) =>
                uploaded![(vertex + j) * stride + 2] !== uploaded![vertex * stride + 2] ||
                uploaded![(vertex + j) * stride + 3] !== uploaded![vertex * stride + 3]
            ),
            color: Array.from(uploaded.subarray(vertex * stride + 4, vertex * stride + 8)),
          });
        }
      }
      batches.push({
        t: performance.now(),
        mode: args[0],
        first: args[1],
        count: args[2],
        bounds,
        target: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) ? 'retained-ink' : 'visible',
        viewport: Array.from(gl.getParameter(gl.VIEWPORT)),
        drawOffset: offset === null ? null : gl.getUniform(program, offset),
        resolution: resolution === null ? null : Array.from(gl.getUniform(program, resolution)),
        presentation: Object.fromEntries(
          ['sceneResolution', 'sceneLeftPad', 'hasBackground'].map((name) => {
            const location = gl.getUniformLocation(program, name);
            const value = location === null ? null : gl.getUniform(program, location);
            return [name, ArrayBuffer.isView(value) ? Array.from(value as Float32Array) : value];
          })
        ),
        scissorEnabled: gl.isEnabled(gl.SCISSOR_TEST),
        scissor: Array.from(gl.getParameter(gl.SCISSOR_BOX)),
        stencilEnabled: gl.isEnabled(gl.STENCIL_TEST),
        stencilRef: gl.getParameter(gl.STENCIL_REF),
        primitives,
      });
      if (!trace.queued && trace.active) {
        trace.queued = true;
        queueMicrotask(capture);
      }
    };
    const onInput = (event: Event) => {
      const e = event as KeyboardEvent & WheelEvent;
      bounded(trace.inputs, {
        t: performance.now(),
        type: e.type,
        key: e.key,
        code: e.code,
        repeat: e.repeat,
        meta: e.metaKey,
        ctrl: e.ctrlKey,
        shift: e.shiftKey,
        alt: e.altKey,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaMode: e.deltaMode,
        x: e.clientX,
        y: e.clientY,
        target: (e.target as HTMLElement)?.dataset?.testid ?? (e.target as HTMLElement)?.tagName,
        zoom: w.__canvasContentReport?.zoomLevel,
      });
    };
    for (const type of ['keydown', 'keyup', 'wheel', 'input', 'change'])
      window.addEventListener(type, onInput, { capture: true });
    const tick = () => {
      if (!trace.active) return;
      trace.frameNo++;
      bounded(trace.displayFrames, {
        t: performance.now(),
        frameNo: trace.frameNo,
        zoom: w.__canvasContentReport?.zoomLevel,
        viewport: w.__sequenceViewerDiagnostics?.viewportAnchor?.(),
        scrollTop: sc.scrollTop,
        paintT: trace.frames.at(-1)?.t ?? null,
        draw: w.__canvasLastDrawnFrame,
      });
      trace.raf = requestAnimationFrame(tick);
    };
    trace.raf = requestAnimationFrame(tick);
    trace.stop = () => {
      trace.active = false;
      cancelAnimationFrame(trace.raf);
      gl.drawArrays = originalDraw;
      gl.bufferSubData = originalUpload;
      gl.bindBuffer = originalBindBuffer;
      gl.bufferData = originalBufferData;
      for (const type of ['keydown', 'keyup', 'wheel', 'input', 'change'])
        window.removeEventListener(type, onInput, { capture: true });
    };
    w.__scientificFrameTrace = trace;
  }, options);
  try {
    await page.waitForFunction(
      () =>
        (window as unknown as DesktopTestWindow).__scientificFrameTrace?.displayFrames.length > 0
    );
    await drive();
    const observationEnd = await page.evaluate(() => performance.now() + 500);
    await page.waitForFunction(
      (end) =>
        (window as unknown as DesktopTestWindow).__scientificFrameTrace?.displayFrames.at(-1)?.t >=
        end,
      observationEnd
    );
  } finally {
    await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__scientificFrameTrace?.stop()
    );
  }
  const compressed = await page.evaluate(async () => {
    const w = window as unknown as DesktopTestWindow,
      trace = w.__scientificFrameTrace;
    const receipt = {
      started: trace.started,
      frames: trace.frames,
      inputs: trace.inputs,
      displayFrames: trace.displayFrames,
      firstFailure: trace.firstFailure,
      finalViewport: w.__sequenceViewerDiagnostics.viewportAnchor(),
      events: w.__diag?.events?.().filter((event: any) => event.t >= trace.started),
      perf: w.__zoomPerf,
      errors: trace.frames.filter((frame: any) => frame.glError !== 0),
      staleFrames: trace.frames.filter(
        (frame: any) =>
          Math.abs(frame.dom.scrollTop - frame.draw?.scrollTop) > 0.5 ||
          frame.config.charWidth !== frame.draw?.charWidth ||
          frame.state?.ackMatchesDisplayedLayout === false
      ),
      missingRows: trace.frames.flatMap((frame: any) =>
        frame.missingRows.map((index: number) => ({ t: frame.t, zoom: frame.zoom, index }))
      ),
      emptyRows: trace.frames.flatMap((frame: any) =>
        frame.rows
          .filter((row: any) => row.expectsScientificPixels && row.scientificPixels === 0)
          .map((row: any) => ({
            t: frame.t,
            zoom: frame.zoom,
            index: row.lineIndex,
            start: row.startPos,
            end: row.endPos,
            y: row.viewportY,
            xOffset: row.xOffset,
          }))
      ),
    };
    const blob = new Blob([JSON.stringify(receipt)]);
    const bytes = new Uint8Array(
      await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
    );
    const chunks: string[] = [];
    for (let i = 0; i < bytes.length; i += 32768)
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
    return btoa(chunks.join(''));
  });
  return JSON.parse(gunzipSync(Buffer.from(compressed, 'base64')).toString('utf8'));
}

export async function recordWorkerScientificFrames(page: Page, drive: () => Promise<void>) {
  const worker = page
    .workers()
    .find((candidate) => candidate.url().includes('canvas-render-worker'));
  if (!worker) throw Error('Sequence canvas worker is required');
  const groundTruth = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    return {
      length: w.__canvasContentReport.sequenceLength,
      features: w.__sequenceViewerDiagnostics
        .assemblyDisplay()
        .annotations.filter((feature: any) => feature.type === 'CDS')
        .map((feature: any) => [feature.start - 1, feature.end]),
    } as { length: number; features: Array<[number, number]> };
  });
  await worker.evaluate(({ length, features }) => {
    const w = self as any;
    const split = (start: number, end: number) =>
      start > end
        ? [
            [start, length],
            [0, end],
          ]
        : [[start, end]];
    const intervals = features
      .flatMap(([start, end]) => split(start, end))
      .sort((a, b) => a[0] - b[0]);
    const prefixEnd: number[] = [];
    intervals.forEach((interval, i) =>
      prefixEnd.push(Math.max(interval[1], prefixEnd[i - 1] ?? 0))
    );
    const hasFeature = (start: number, end: number) =>
      split(start, end).some(([left, right]) => {
        let lo = 0,
          hi = intervals.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (intervals[mid][0] < right) lo = mid + 1;
          else hi = mid;
        }
        for (let i = lo - 1; i >= 0 && prefixEnd[i] > left; i--)
          if (intervals[i][1] > left) return true;
        return false;
      });
    let params: any = null,
      positions: any[] = [],
      viewport: any = null;
    let dpr = 1,
      version = 0,
      presentation = 0,
      ack: any = null,
      queued = false;
    const trace = {
      active: true,
      frames: [] as any[],
      messages: [] as any[],
      stop: () => {},
      redrawStationaryPose: () => Promise.resolve(),
    };
    const bounded = (list: any[], item: any) => {
      list.push(item);
      if (list.length > 1200) list.shift();
    };
    const onMessage = (event: Event) => {
      const msg = (event as MessageEvent).data;
      if (msg.type === 'render') {
        params = msg.params;
        positions = msg.viewportLinePositions ?? msg.precomputedLinePositions ?? [];
        viewport = params.viewport;
        version = msg.renderVersion ?? version + 1;
        presentation = msg.presentationVersion ?? 0;
      } else if (msg.type === 'viewport') {
        if (msg.viewportLinePositions) positions = msg.viewportLinePositions;
        viewport = { scrollTop: msg.scrollTop, height: msg.height };
        if (msg.renderVersion === version) presentation = msg.presentationVersion ?? presentation;
      } else if (msg.type === 'present-rows' && msg.renderVersion === version) {
        presentation = msg.presentationVersion;
      } else return;
      dpr = msg.dpr ?? dpr;
      bounded(trace.messages, {
        t: performance.now(),
        type: msg.type,
        version,
        presentation,
        viewport,
        bands: msg.presentationBands ?? msg.bands,
      });
    };
    w.addEventListener('message', onMessage);
    let capture: (() => void) | null = null;
    let stationaryAck: (() => void) | null = null;
    const originalPost = w.postMessage;
    w.postMessage = function (...args: any[]) {
      const msg = args[0];
      if (msg.type === 'render-complete' || msg.type === 'present-complete') {
        ack = {
          ...ack,
          type: msg.type,
          version: msg.renderVersion,
          presentation: msg.presentationVersion,
          ...(msg.scrollTop === undefined ? {} : { scrollTop: msg.scrollTop, height: msg.height }),
          gpu: msg.gpu,
        };
        const readPixels = capture;
        capture = null;
        readPixels?.();
        stationaryAck?.();
        stationaryAck = null;
      }
      return Reflect.apply(originalPost, w, args);
    };
    const originalDraw = WebGL2RenderingContext.prototype.drawArrays;
    WebGL2RenderingContext.prototype.drawArrays = function (
      this: WebGL2RenderingContext,
      ...args: Parameters<WebGL2RenderingContext['drawArrays']>
    ) {
      originalDraw.apply(this, args);
      if (queued || !trace.active || !params) return;
      queued = true;
      capture = () => {
        queued = false;
        if (!trace.active) return;
        const { config } = params;
        const density = config.overviewLod || config.lodLevel === 'density';
        const canvas = this.canvas;
        const scanline = new Uint8Array(canvas.width * 4);
        const oldRead = this.getParameter(this.READ_FRAMEBUFFER_BINDING);
        this.bindFramebuffer(this.READ_FRAMEBUFFER, null);
        const scan = (cssY: number) => {
          const y = Math.round(cssY * dpr);
          if (y < 0 || y >= Math.min(canvas.height, viewport.height * dpr)) return null;
          this.readPixels(
            0,
            canvas.height - 1 - y,
            canvas.width,
            1,
            this.RGBA,
            this.UNSIGNED_BYTE,
            scanline
          );
          let blue = 0,
            colored = 0;
          for (let x = 0; x < canvas.width; x++) {
            const i = x * 4,
              r = scanline[i],
              g = scanline[i + 1],
              b = scanline[i + 2];
            if (!scanline[i + 3]) continue;
            if (Math.max(r, g, b) - Math.min(r, g, b) > 25) colored++;
            if (b > r + 35 && b > g + 5) blue++;
          }
          return { y: y / dpr, blue, colored };
        };
        const rows = positions
          .filter((p) => p.lineEndY > 0 && p.annotationY < viewport.height)
          .map((p) => {
            const band = density
              ? 'density'
              : config.lodLevel === 'feature'
                ? 'annotation'
                : 'translation';
            const offset = (index: number, natural: number) =>
              p.line.trackMorph?.painted[index] ?? natural * (p.line.heightScale ?? 1);
            const annotationHeight = Math.max(0, offset(1, p.translationY - p.annotationY));
            const translationTop = p.annotationY + annotationHeight;
            const translationHeight = Math.max(
              0,
              offset(2, p.forwardOrfY - p.annotationY) - annotationHeight
            );
            const sequenceTop = p.annotationY + offset(5, p.sequenceY - p.annotationY);
            const top = density
              ? sequenceTop
              : band === 'translation'
                ? translationTop
                : p.annotationY;
            const bandHeight = density
              ? Math.max(1, Math.ceil(config.rowHeight))
              : band === 'translation'
                ? translationHeight
                : annotationHeight;
            const sampleHeight = bandHeight || 10;
            const sampleCount = Math.ceil(sampleHeight / 3);
            const samples = (
              density
                ? [0.25, 0.5, 0.75].map((f) => top + bandHeight * f)
                : Array.from(
                    { length: sampleCount },
                    (_, i) => top + ((i + 0.5) * sampleHeight) / sampleCount
                  )
            )
              .map(scan)
              .filter(Boolean);
            const expected =
              hasFeature(p.line.startPos, p.line.endPos) &&
              (density ||
                (band === 'annotation' ? config.showAnnotations : config.showTranslation)) &&
              top >= 0 &&
              top + bandHeight <= viewport.height;
            return {
              index: p.line.lineIndex,
              start: p.line.startPos,
              end: p.line.endPos,
              top,
              band,
              bandHeight,
              fullyVisible: top >= 0 && top + bandHeight <= viewport.height,
              visibleBandHeight: Math.max(
                0,
                Math.min(viewport.height, top + bandHeight) - Math.max(0, top)
              ),
              density,
              expected,
              xOffset: p.line.xOffset,
              annotationY: p.annotationY,
              translationY: p.translationY,
              sequenceY: p.sequenceY,
              lineEndY: p.lineEndY,
              trackMorph: p.line.trackMorph,
              samples,
              scientificPixels: samples.reduce(
                (sum, sample: any) => sum + (density ? sample.colored : sample.blue),
                0
              ),
            };
          });
        this.bindFramebuffer(this.READ_FRAMEBUFFER, oldRead);
        bounded(trace.frames, {
          t: performance.now(),
          version,
          presentation,
          ack,
          viewport,
          config,
          rows,
          preparedIndices: positions.map((p) => p.line.lineIndex),
          width: canvas.width,
          height: canvas.height,
          glError: this.getError(),
        });
      };
    };
    trace.stop = () => {
      trace.active = false;
      WebGL2RenderingContext.prototype.drawArrays = originalDraw;
      w.postMessage = originalPost;
      w.removeEventListener('message', onMessage);
    };
    trace.redrawStationaryPose = () =>
      new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          stationaryAck = null;
          reject(Error('Stationary worker presentation was not acknowledged'));
        }, 5000);
        stationaryAck = () => {
          clearTimeout(timeout);
          resolve();
        };
        w.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'present-rows',
              renderVersion: version,
              presentationVersion: presentation,
              bands: [],
              dpr,
            },
          })
        );
      });
    w.__workerScientificFrameTrace = trace;
  }, groundTruth);
  await page.evaluate((length) => {
    const w = window as unknown as DesktopTestWindow;
    const summaries: Record<number, any> = {};
    const originalPost = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: [any, (Transferable[] | StructuredSerializeOptions)?]
    ) {
      const msg = args[0];
      if (msg.type === 'render' && msg.params?.sequenceLength === length) {
        const version = msg.renderVersion;
        const charWidth = msg.params.config.charWidth;
        const cpr = msg.params.config.charsPerLine;
        queueMicrotask(() => {
          const geometry = w.__sequenceViewerDiagnostics.layoutGeometry();
          summaries[version] = {
            charWidth: geometry.config.charWidth,
            cpr: geometry.config.charsPerLine,
            matchesMessage:
              charWidth === geometry.config.charWidth && cpr === geometry.config.charsPerLine,
            offsets: Array.from(geometry.summary?.rowYOffsets ?? []),
            heights: Array.from(geometry.summary?.rowHeights ?? []),
          };
        });
      }
      return Reflect.apply(originalPost, this, args);
    };
    w.__workerScientificSummaries = {
      summaries,
      stop: () => {
        Worker.prototype.postMessage = originalPost;
      },
    };
  }, groundTruth.length);
  let driveError: string | null = null;
  let displayFrames: Awaited<ReturnType<typeof observeAnimationFrames>> | null = null;
  try {
    await drive();
    const sample = await page.evaluateHandle(() => () => {
      const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
      return { viewport: diagnostics.viewportAnchor(), frame: diagnostics.frameState() };
    });
    displayFrames = await observeAnimationFrames(page, sample, 500);
  } catch (error) {
    driveError = error instanceof Error ? error.message : String(error);
  } finally {
    await worker.evaluate(() => (self as any).__workerScientificFrameTrace.stop());
    await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__workerScientificSummaries.stop()
    );
  }
  const finalState = await page.evaluate(() => ({
    viewport: (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor(),
    frame: (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.frameState(),
    worker: (window as unknown as DesktopTestWindow).__canvasWorkerDebug,
  }));
  const receipt = await worker.evaluate(() => {
    const trace = (self as any).__workerScientificFrameTrace;
    return {
      frames: trace.frames,
      messages: trace.messages,
      errors: trace.frames.filter((frame: any) => frame.glError !== 0),
      staleFrames: trace.frames.filter(
        (frame: any) =>
          frame.ack?.version !== frame.version ||
          frame.ack?.presentation !== frame.presentation ||
          Math.abs(frame.ack?.scrollTop - frame.viewport.scrollTop) > 0.5
      ),
      emptyRows: trace.frames.flatMap((frame: any) =>
        frame.rows
          .filter((row: any) => row.expected && row.scientificPixels === 0)
          .map((row: any) => ({ t: frame.t, version: frame.version, ...row }))
      ),
    };
  });
  const summaries = await page.evaluate(
    () => (window as unknown as DesktopTestWindow).__workerScientificSummaries.summaries
  );
  const frames = receipt.frames.map((frame: any) => {
    const summary = summaries[frame.version];
    const matchesSummary =
      summary?.matchesMessage &&
      summary.charWidth === frame.config.charWidth &&
      summary.cpr === frame.config.charsPerLine;
    const offsets: number[] = matchesSummary ? summary.offsets : [];
    const heights: number[] = matchesSummary ? summary.heights : [];
    const prepared = new Set(frame.preparedIndices);
    const missingRows: number[] = [];
    let lo = 0,
      hi = heights.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid] <= frame.viewport.scrollTop) lo = mid + 1;
      else hi = mid;
    }
    for (
      let i = Math.max(0, lo - 1);
      i < heights.length && offsets[i] < frame.viewport.scrollTop + frame.viewport.height;
      i++
    )
      if (offsets[i] + heights[i] > frame.viewport.scrollTop && !prepared.has(i))
        missingRows.push(i);
    return { ...frame, summaryRows: heights.length, matchesSummary, missingRows };
  });
  return {
    ...receipt,
    frames,
    missingRows: frames.flatMap((frame: any) => frame.missingRows),
    driveError,
    displayFrames,
    finalState,
  };
}
