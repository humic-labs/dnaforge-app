import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  adjustAnnotationsForDelete,
  adjustAnnotationsForInsert,
  mapAnnotationThroughSequenceEditTransition,
} from './annotation-coordinate-edit';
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
});
