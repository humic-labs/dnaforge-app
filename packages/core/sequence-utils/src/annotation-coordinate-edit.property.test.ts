import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  adjustAnnotationsForDelete,
  adjustAnnotationsForInsert,
  mapAnnotationThroughSequenceEditTransition,
} from './annotation-coordinate-edit';
import { isSplicedCDS } from './coding-sequence';
import {
  deriveSequenceEditTransition,
  type SequenceEditMarkerRange,
  type SequenceEditSubstitutionRange,
} from './sequence-edit-transition';
import type { Annotation } from './types';

const INSERTED = -1;

type Action = 'keep' | 'delete' | 'substitute';

interface EditedBase {
  insertedBefore: number;
  action: Action;
}

interface EditScript {
  baseline: string;
  bases: EditedBase[];
  insertedAfter: number;
}

interface DerivedEdit {
  baseline: string;
  draft: string;
  clean: string;
  cleanLabels: number[];
  besideDeletion: Set<number>;
  substituted: Set<number>;
  insertedRanges: SequenceEditMarkerRange[];
  deletedRanges: SequenceEditMarkerRange[];
  substitutedRanges: SequenceEditSubstitutionRange[];
}

const complement: Record<string, string> = { A: 'C', C: 'G', G: 'T', T: 'A' };

const editScript: fc.Arbitrary<EditScript> = fc.stringMatching(/^[ACGT]{1,48}$/).chain((baseline) =>
  fc.record({
    baseline: fc.constant(baseline),
    bases: fc.array(
      fc.record({
        insertedBefore: fc.oneof(
          { weight: 6, arbitrary: fc.constant(0) },
          { weight: 1, arbitrary: fc.integer({ min: 1, max: 3 }) }
        ),
        action: fc.oneof(
          { weight: 5, arbitrary: fc.constant<Action>('keep') },
          { weight: 2, arbitrary: fc.constant<Action>('delete') },
          { weight: 1, arbitrary: fc.constant<Action>('substitute') }
        ),
      }),
      { minLength: baseline.length, maxLength: baseline.length }
    ),
    insertedAfter: fc.oneof(
      { weight: 3, arbitrary: fc.constant(0) },
      { weight: 1, arbitrary: fc.integer({ min: 1, max: 3 }) }
    ),
  })
);

function pushRange(ranges: SequenceEditMarkerRange[], position: number) {
  const last = ranges[ranges.length - 1];
  if (last && last.end === position) last.end += 1;
  else ranges.push({ start: position, end: position + 1 });
}

function deriveEdit(script: EditScript): DerivedEdit {
  const edit: DerivedEdit = {
    baseline: script.baseline,
    draft: '',
    clean: '',
    cleanLabels: [],
    besideDeletion: new Set(),
    substituted: new Set(),
    insertedRanges: [],
    deletedRanges: [],
    substitutedRanges: [],
  };
  const insert = (count: number, nextDeleted: boolean) => {
    const previousDeleted =
      edit.deletedRanges[edit.deletedRanges.length - 1]?.end === edit.draft.length;
    for (let i = 0; i < count; i++) {
      if (previousDeleted || nextDeleted) edit.besideDeletion.add(edit.clean.length);
      pushRange(edit.insertedRanges, edit.draft.length);
      edit.draft += 'N';
      edit.clean += 'N';
      edit.cleanLabels.push(INSERTED);
    }
  };
  script.bases.forEach(({ insertedBefore, action }, index) => {
    insert(insertedBefore, action === 'delete');
    const original = script.baseline[index];
    if (action === 'delete') {
      pushRange(edit.deletedRanges, edit.draft.length);
      edit.draft += original;
      return;
    }
    if (action === 'substitute') {
      const last = edit.substitutedRanges[edit.substitutedRanges.length - 1];
      if (last && last.end === edit.draft.length) {
        last.end += 1;
        last.original += original;
      } else {
        edit.substitutedRanges.push({
          start: edit.draft.length,
          end: edit.draft.length + 1,
          original,
        });
      }
      edit.substituted.add(index);
      edit.draft += complement[original];
      edit.clean += complement[original];
    } else {
      edit.draft += original;
      edit.clean += original;
    }
    edit.cleanLabels.push(index);
  });
  insert(script.insertedAfter, false);
  return edit;
}

function insertionInside(labels: number[], position: number, covers: (label: number) => boolean) {
  let left = position - 1;
  while (left >= 0 && labels[left] === INSERTED) left--;
  let right = position + 1;
  while (right < labels.length && labels[right] === INSERTED) right++;
  return left >= 0 && right < labels.length && covers(labels[left]) && covers(labels[right]);
}

function coveredPositions(annotation: Annotation, length: number): number[] {
  const ranges = annotation.segments?.length
    ? annotation.segments
    : annotation.start <= annotation.end
      ? [{ start: annotation.start, end: annotation.end }]
      : [
          { start: annotation.start, end: length },
          { start: 1, end: annotation.end },
        ];
  const positions = new Set<number>();
  for (const range of ranges) {
    for (let position = range.start - 1; position < range.end; position++) {
      positions.add(position);
    }
  }
  return [...positions].sort((a, b) => a - b);
}

function annotationOn(start: number, end: number, segments?: Annotation['segments']): Annotation {
  return {
    name: 'feature',
    type: 'misc_feature',
    start,
    end,
    direction: 1,
    ...(segments ? { segments } : {}),
  };
}

const linearAnnotation = (length: number) =>
  fc
    .tuple(fc.integer({ min: 1, max: length }), fc.integer({ min: 1, max: length }))
    .map(([a, b]) => annotationOn(Math.min(a, b), Math.max(a, b)));

const originSpanningAnnotation = (length: number) =>
  fc
    .tuple(
      fc.integer({ min: 2, max: length }),
      fc.integer({ min: 1, max: length - 1 }),
      fc.boolean()
    )
    .filter(([start, end]) => start > end + 1)
    .map(([start, end, segmented]) =>
      annotationOn(
        start,
        end,
        segmented
          ? [
              { start, end: length },
              { start: 1, end },
            ]
          : undefined
      )
    );

function editLabels(length: number, edit: { at: number; insert: number; delete: number }) {
  const labels = Array.from({ length }, (_, index) => index);
  labels.splice(edit.at, edit.delete, ...Array.from({ length: edit.insert }, () => INSERTED));
  return labels;
}

describe('annotation coordinates through saved sequence edits', () => {
  it('replays the derived transition to the edited sequence', () => {
    fc.assert(
      fc.property(editScript, (script) => {
        const edit = deriveEdit(script);
        const transition = deriveSequenceEditTransition({
          baselineSequence: edit.baseline,
          draftSequence: edit.draft,
          cleanSequence: edit.clean,
          insertedRanges: edit.insertedRanges,
          deletedRanges: edit.deletedRanges,
          substitutedRanges: edit.substitutedRanges,
        });
        expect(transition.beforeLength).toBe(edit.baseline.length);
        expect(transition.afterLength).toBe(edit.clean.length);
        const replayed: number[] = [];
        const substituted = new Set<number>();
        let next = 0;
        for (const operation of transition.operations) {
          const start = operation.kind === 'insert' ? operation.at : operation.start;
          while (next < start) replayed.push(next++);
          if (operation.kind === 'insert') {
            for (let i = 0; i < operation.length; i++) replayed.push(INSERTED);
          } else if (operation.kind === 'delete') {
            next = operation.end;
          } else {
            for (let label = operation.start; label < operation.end; label++) {
              substituted.add(label);
              replayed.push(label);
            }
            next = operation.end;
          }
        }
        while (next < edit.baseline.length) replayed.push(next++);
        expect(replayed).toEqual(edit.cleanLabels);
        expect([...substituted].sort((a, b) => a - b)).toEqual(
          [...edit.substituted].sort((a, b) => a - b)
        );
      })
    );
  });

  it('keeps an annotation on exactly its surviving bases and the insertions between them', () => {
    fc.assert(
      fc.property(
        editScript.chain((script) =>
          fc.tuple(fc.constant(script), linearAnnotation(script.baseline.length))
        ),
        ([script, annotation]) => {
          const edit = deriveEdit(script);
          const transition = deriveSequenceEditTransition({
            baselineSequence: edit.baseline,
            draftSequence: edit.draft,
            cleanSequence: edit.clean,
            insertedRanges: edit.insertedRanges,
            deletedRanges: edit.deletedRanges,
            substitutedRanges: edit.substitutedRanges,
          });
          const covers = (label: number) =>
            label >= annotation.start - 1 && label <= annotation.end - 1;
          const mapped = mapAnnotationThroughSequenceEditTransition(annotation, transition);
          const covered = new Set(
            mapped.annotation ? coveredPositions(mapped.annotation, edit.clean.length) : []
          );
          edit.cleanLabels.forEach((label, position) => {
            if (label !== INSERTED) {
              expect(covered.has(position)).toBe(covers(label));
            } else if (!edit.besideDeletion.has(position)) {
              expect(covered.has(position)).toBe(
                insertionInside(edit.cleanLabels, position, covers)
              );
            }
          });
          expect(mapped.substitutionOverlap).toBe([...edit.substituted].some(covers));
        }
      )
    );
  });
});

describe('annotation coordinates through single edits on circular sequences', () => {
  const singleEdit = fc.integer({ min: 3, max: 60 }).chain((length) =>
    fc.record({
      length: fc.constant(length),
      annotation: fc.oneof(linearAnnotation(length), originSpanningAnnotation(length)),
      at: fc.integer({ min: 0, max: length }),
      insert: fc.integer({ min: 1, max: 8 }),
      remove: fc.integer({ min: 1, max: length }),
    })
  );

  it('extends an annotation over an insertion only when both neighbours are inside it', () => {
    fc.assert(
      fc.property(singleEdit, ({ length, annotation, at, insert }) => {
        const before = new Set(coveredPositions(annotation, length));
        const labels = editLabels(length, { at, insert, delete: 0 });
        const covers = (label: number) => before.has(label);
        const cyclic = annotation.start > annotation.end;
        const expected = labels.flatMap((label, position) => {
          if (label !== INSERTED) return covers(label) ? [position] : [];
          const left = at === 0 ? (cyclic ? length - 1 : -1) : at - 1;
          const right = at === length ? (cyclic ? 0 : -1) : at;
          return left >= 0 && right >= 0 && covers(left) && covers(right) ? [position] : [];
        });
        const [mapped] = adjustAnnotationsForInsert([annotation], at, insert, length);
        expect(coveredPositions(mapped, length + insert)).toEqual(expected);
      })
    );
  });

  it('keeps exactly the surviving bases of an annotation through a deletion', () => {
    fc.assert(
      fc.property(singleEdit, ({ length, annotation, at, remove }) => {
        const start = Math.min(at, length - 1);
        const end = Math.min(length, start + remove);
        const before = new Set(coveredPositions(annotation, length));
        const labels = editLabels(length, { at: start, insert: 0, delete: end - start });
        const expected = labels.flatMap((label, position) => (before.has(label) ? [position] : []));
        const mapped = adjustAnnotationsForDelete([annotation], start, end, length);
        if (expected.length === 0) {
          expect(mapped).toEqual([]);
          return;
        }
        expect(mapped).toHaveLength(1);
        expect(coveredPositions(mapped[0], length - (end - start))).toEqual(expected);
        expect(adjustAnnotationsForDelete([annotation], 0, length, length)).toEqual([]);
      })
    );
  });

  it('restores the original coordinates when an insertion is deleted again', () => {
    fc.assert(
      fc.property(singleEdit, ({ length, annotation, at, insert }) => {
        const [inserted] = adjustAnnotationsForInsert([annotation], at, insert, length);
        const [restored] = adjustAnnotationsForDelete([inserted], at, at + insert, length + insert);
        expect(restored).toMatchObject({ start: annotation.start, end: annotation.end });
        expect(coveredPositions(restored, length)).toEqual(coveredPositions(annotation, length));
      })
    );
  });

  it('returns the same annotations for empty edits', () => {
    fc.assert(
      fc.property(singleEdit, ({ length, annotation, at }) => {
        const annotations = [annotation];
        expect(adjustAnnotationsForInsert(annotations, at, 0, length)).toBe(annotations);
        expect(adjustAnnotationsForDelete(annotations, at, at, length)).toBe(annotations);
      })
    );
  });

  const joinedLinearScenario = fc.integer({ min: 8, max: 60 }).chain((length) =>
    fc
      .uniqueArray(fc.integer({ min: 1, max: length }), { minLength: 4, maxLength: 8 })
      .filter((points) => points.length % 2 === 0)
      .map((points) => points.sort((a, b) => a - b))
      .chain((points) => {
        const segments: Array<{ start: number; end: number }> = [];
        for (let i = 0; i < points.length; i += 2) {
          segments.push({ start: points[i], end: points[i + 1] });
        }
        return fc.record({
          length: fc.constant(length),
          segments: fc.constant(segments),
          direction: fc.constantFrom(1 as const, -1 as const),
          at: fc.integer({ min: 0, max: length }),
          insert: fc.integer({ min: 1, max: 6 }),
          remove: fc.integer({ min: 1, max: length }),
        });
      })
  );

  it('remaps joined linear segments, strips stale _locationString, and preserves other qualifiers', () => {
    fc.assert(
      fc.property(joinedLinearScenario, ({ length, segments, direction, at, insert, remove }) => {
        const start = segments[0].start;
        const end = segments[segments.length - 1].end;
        const joined: Annotation = {
          name: 'joined',
          type: 'CDS',
          start,
          end,
          direction,
          segments,
          qualifiers: {
            note: ['preserved'],
            _locationString: [
              `join(${segments.map((s) => `${s.start}..${s.end}`).join(',')})`,
            ],
          },
        };

        const before = new Set(coveredPositions(joined, length));
        const delStart = Math.min(at, length - 1);
        const delEnd = Math.min(length, delStart + remove);
        const delLabels = editLabels(length, { at: delStart, insert: 0, delete: delEnd - delStart });
        const expectedDel = delLabels.flatMap((label, pos) => (before.has(label) ? [pos] : []));
        const deleted = adjustAnnotationsForDelete([joined], delStart, delEnd, length);

        if (expectedDel.length === 0) {
          expect(deleted).toEqual([]);
        } else {
          expect(deleted).toHaveLength(1);
          const mapped = deleted[0];
          expect(coveredPositions(mapped, length - (delEnd - delStart))).toEqual(expectedDel);
          expect(mapped.segments?.length).toBeGreaterThan(0);
          expect(mapped.start).toBe(Math.min(...mapped.segments!.map((s) => s.start)));
          expect(mapped.end).toBe(Math.max(...mapped.segments!.map((s) => s.end)));
          for (let i = 0; i < mapped.segments!.length; i++) {
            expect(mapped.segments![i].start).toBeLessThanOrEqual(mapped.segments![i].end);
            if (i > 0) {
              expect(mapped.segments![i].start).toBeGreaterThan(mapped.segments![i - 1].end);
            }
          }
          expect(mapped.qualifiers?.note).toEqual(['preserved']);
          if (delStart < end) {
            expect(mapped.qualifiers?._locationString).toBeUndefined();
          }
        }

        const [inserted] = adjustAnnotationsForInsert([joined], at, insert, length);
        expect(inserted.segments).toHaveLength(segments.length);
        expect(inserted.start).toBe(Math.min(...inserted.segments!.map((s) => s.start)));
        expect(inserted.end).toBe(Math.max(...inserted.segments!.map((s) => s.end)));
        expect(inserted.qualifiers?.note).toEqual(['preserved']);
        if (at < end) {
          expect(inserted.qualifiers?._locationString).toBeUndefined();
        } else {
          expect(inserted).toBe(joined);
        }
        expect(adjustAnnotationsForDelete([joined], 0, length, length)).toEqual([]);
      })
    );
  });

  it('preserves empty-segment legacy ranges through deletes and inserts', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 4, max: 40 }).chain((length) =>
          fc.record({
            length: fc.constant(length),
            ann: linearAnnotation(length),
            at: fc.integer({ min: 0, max: length - 1 }),
            remove: fc.integer({ min: 1, max: length }),
          })
        ),
        ({ length, ann, at, remove }) => {
          const legacy: Annotation = { ...ann, segments: [] };
          const end = Math.min(length, at + remove);
          const mapped = adjustAnnotationsForDelete([legacy], at, end, length);
          const plain = adjustAnnotationsForDelete([ann], at, end, length);
          expect(mapped).toHaveLength(plain.length);
          if (mapped.length === 1) {
            expect(mapped[0].start).toBe(plain[0].start);
            expect(mapped[0].end).toBe(plain[0].end);
            expect(mapped[0].segments).toEqual([]);
          }
        }
      )
    );
  });

  it('refuses origin-spanning annotations and inconsistent length deltas in transition mapping', () => {
    fc.assert(
      fc.property(
        editScript
          .filter((script) => script.baseline.length >= 3)
          .chain((script) =>
            fc.record({
              script: fc.constant(script),
              wrapping: originSpanningAnnotation(script.baseline.length),
              linear: linearAnnotation(script.baseline.length),
              deltaOffset: fc.integer({ min: 1, max: 5 }),
            })
          ),
        ({ script, wrapping, linear, deltaOffset }) => {
          const edit = deriveEdit(script);
          const transition = deriveSequenceEditTransition({
            baselineSequence: edit.baseline,
            draftSequence: edit.draft,
            cleanSequence: edit.clean,
            insertedRanges: edit.insertedRanges,
            deletedRanges: edit.deletedRanges,
            substitutedRanges: edit.substitutedRanges,
          });
          expect(() => mapAnnotationThroughSequenceEditTransition(wrapping, transition)).toThrow(
            /Origin-spanning/
          );
          expect(() =>
            mapAnnotationThroughSequenceEditTransition(linear, {
              ...transition,
              afterLength: transition.afterLength + deltaOffset,
            })
          ).toThrow(/length delta/);
          expect(() => adjustAnnotationsForDelete([wrapping], 0, 1)).toThrow(/Origin-spanning/);
        }
      )
    );
  });

  const originInsertScenario = fc.integer({ min: 5, max: 48 }).chain((length) =>
    fc
      .tuple(fc.integer({ min: 3, max: length }), fc.integer({ min: 1, max: length - 2 }))
      .filter(([start, end]) => start > end + 1)
      .chain(([start, end]) =>
        fc.record({
          length: fc.constant(length),
          start: fc.constant(start),
          end: fc.constant(end),
          direction: fc.constantFrom(1 as const, -1 as const),
          insertPos: fc.oneof(
            { weight: 3, arbitrary: fc.constant(0) },
            { weight: 3, arbitrary: fc.constant(length) },
            { weight: 4, arbitrary: fc.integer({ min: 0, max: length }) }
          ),
          insertLen: fc.integer({ min: 1, max: 8 }),
        })
      )
  );

  it('keeps contiguous origin-spanning segmented annotations equivalent to plain bounds and unspliced across all insert positions', () => {
    fc.assert(
      fc.property(
        originInsertScenario,
        ({ length, start, end, direction, insertPos, insertLen }) => {
          const newLen = length + insertLen;
          const plain: Annotation = {
            name: 'origin',
            type: 'CDS',
            start,
            end,
            direction,
          };
          const segmented: Annotation = {
            ...plain,
            segments: [
              { start, end: length },
              { start: 1, end },
            ],
          };
          const [editedPlain] = adjustAnnotationsForInsert([plain], insertPos, insertLen, length);
          const [editedSegmented] = adjustAnnotationsForInsert(
            [segmented],
            insertPos,
            insertLen,
            length
          );
          expect(coveredPositions(editedSegmented, newLen)).toEqual(
            coveredPositions(editedPlain, newLen)
          );
          expect(isSplicedCDS(editedSegmented, newLen)).toBe(false);
          if (insertPos === 0) {
            expect(editedSegmented.segments).toEqual([
              { start: start + insertLen, end: newLen },
              { start: 1, end: end + insertLen },
            ]);
          } else if (insertPos === length) {
            expect(editedSegmented.segments).toEqual([
              { start, end: newLen },
              { start: 1, end },
            ]);
          }
        }
      )
    );
  });

  const originIntronScenario = fc.integer({ min: 7, max: 48 }).chain((length) =>
    fc.record({
      length: fc.constant(length),
      intronSide: fc.constantFrom('before-origin' as const, 'after-origin' as const),
      direction: fc.constantFrom(1 as const, -1 as const),
      insertPos: fc.oneof(
        { weight: 3, arbitrary: fc.constant(0) },
        { weight: 3, arbitrary: fc.constant(length) },
        { weight: 4, arbitrary: fc.integer({ min: 0, max: length }) }
      ),
      insertLen: fc.integer({ min: 1, max: 6 }),
      tailGap: fc.integer({ min: 1, max: 2 }),
      headGap: fc.integer({ min: 1, max: 2 }),
    })
  );

  it('preserves genuine origin-boundary introns and keeps isSplicedCDS true across inserts', () => {
    fc.assert(
      fc.property(
        originIntronScenario,
        ({ length, intronSide, direction, insertPos, insertLen, tailGap, headGap }) => {
          const seg1End = intronSide === 'before-origin' ? length - tailGap : length;
          const seg1Start = Math.max(Math.floor(length / 2) + 2, seg1End - 2);
          const seg2Start = intronSide === 'after-origin' ? 1 + headGap : 1;
          const seg2End = Math.min(Math.floor(length / 2), seg2Start + 2);
          fc.pre(seg1Start <= seg1End && seg2Start <= seg2End && seg1Start > seg2End + 1);

          const spliced: Annotation = {
            name: 'origin-intron',
            type: 'CDS',
            start: seg1Start,
            end: seg2End,
            direction,
            segments: [
              { start: seg1Start, end: seg1End },
              { start: seg2Start, end: seg2End },
            ],
          };
          expect(isSplicedCDS(spliced, length)).toBe(true);
          const [edited] = adjustAnnotationsForInsert([spliced], insertPos, insertLen, length);
          const newLen = length + insertLen;
          expect(isSplicedCDS(edited, newLen)).toBe(true);
          if (insertPos === 0) {
            expect(edited.segments).toEqual([
              { start: seg1Start + insertLen, end: seg1End + insertLen },
              { start: seg2Start + insertLen, end: seg2End + insertLen },
            ]);
          } else if (insertPos === length) {
            expect(edited.segments).toEqual([
              { start: seg1Start, end: seg1End },
              { start: seg2Start, end: seg2End },
            ]);
          }
        }
      )
    );
  });
});
